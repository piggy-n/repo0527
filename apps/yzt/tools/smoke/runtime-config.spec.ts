import { crc32, deflateSync } from 'node:zlib';
import type { Page } from 'playwright/test';
import { CURRENT_MAP_URL, expect, test } from './fixtures.ts';

// 唯一构建产物的运行时配置（ADR 0198）：产物默认按内网安全态发布（tianditu: null）；
// 公网服务器由 nginx 覆写 /runtime-config.json 开启天地图，跳过 /basemap/ 探测；配置损坏时安全回退内网

const PUBLIC_KEY = '0123456789abcdef0123456789abcdef';
const TIANDITU_ORIGIN = /^https:\/\/t\d\.tianditu\.gov\.cn$/;
const TILE_SIZE = 256;

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function solidPng(red: number, green: number, blue: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(TILE_SIZE, 0);
  header.writeUInt32BE(TILE_SIZE, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.alloc(1 + TILE_SIZE * 3);
  for (let x = 0; x < TILE_SIZE; x++) {
    row[1 + x * 3] = red;
    row[2 + x * 3] = green;
    row[3 + x * 3] = blue;
  }
  const pixels = Buffer.concat(Array.from({ length: TILE_SIZE }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const SAMPLE_TILE = solidPng(0x80, 0xb0, 0xd0);

async function login(page: Page): Promise<void> {
  await page.getByPlaceholder('请输入账号').fill('smoke');
  await page.getByPlaceholder('请输入密码').fill('smoke-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

async function measured(page: Page, name: string, timeout: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(entry => performance.getEntriesByName(entry, 'measure').length > 0, name), {
      message: `等到 ${name}`,
      timeout
    })
    .toBe(true);
}

test('发布目录里的 runtime-config.json 默认是内网安全态 {"tianditu":null}', async ({ request }) => {
  const response = await request.get('/runtime-config.json');

  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('json');
  await expect(response.json()).resolves.toStrictEqual({ tianditu: null });
});

test('同一份产物覆写 runtime-config.json 开启天地图：跳过 /basemap/ 探测，默认矢量并可切三维影像', async ({
  context,
  page
}) => {
  test.setTimeout(180_000);
  const basemapRequests: string[] = [];
  const tiandituRequests: string[] = [];

  await context.route('**/runtime-config.json*', route => route.fulfill({ json: { tianditu: { key: PUBLIC_KEY } } }));
  // 后注册的路由优先于 fixtures.ts 的全局外联拦截，这里模拟公网天地图瓦片，不访问真实公网
  await context.route(
    url => TIANDITU_ORIGIN.test(url.origin),
    route => {
      tiandituRequests.push(route.request().url());
      return route.fulfill({ body: SAMPLE_TILE, contentType: 'image/png' });
    }
  );
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/basemap/')) {
      basemapRequests.push(url.pathname);
    }
  });

  await page.goto('/login');
  await login(page);
  await expect(page).toHaveURL(CURRENT_MAP_URL);
  await measured(page, 'login-to-map:settled', 45_000);
  await expect(page.locator('[data-map-status]')).toHaveCount(0);

  const card = page.locator('button[aria-label^="底图："]');
  await expect(card).toHaveAttribute('aria-label', '底图：矢量底图');
  expect(basemapRequests, '启用天地图时不探测 /basemap/').toEqual([]);
  expect(tiandituRequests.some(url => url.includes(`tk=${PUBLIC_KEY}`)), '按配置的 key 请求天地图瓦片').toBe(true);

  await card.click();
  const options = page.getByRole('group', { name: '底图', exact: true }).locator('button[aria-label$="底图"]');
  const names = await Promise.all((await options.all()).map(option => option.getAttribute('aria-label')));
  expect(names).toEqual(['矢量底图', '影像底图', '无底图']);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '三维', exact: true }).click();
  await measured(page, 'switch-to-3d:settled', 60_000);
  await expect(card).toHaveAttribute('aria-label', '底图：影像底图');

  await page.getByRole('button', { name: '二维', exact: true }).click();
  await expect(card).toHaveAttribute('aria-label', '底图：矢量底图');
});

test('runtime-config.json 异常（回退成网页）时记一条警告并安全回退到内网模式，不发公网请求', async ({
  context,
  page
}) => {
  const warnings: string[] = [];
  page.on('console', message => {
    if (message.type() === 'warning' && message.text().includes('[runtime-config]')) {
      warnings.push(message.text());
    }
  });
  await context.route('**/runtime-config.json*', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>fallback</title>' })
  );

  await page.goto('/login');
  await login(page);
  await expect(page).toHaveURL(CURRENT_MAP_URL);
  await measured(page, 'login-to-map:settled', 45_000);

  await expect(page.locator('button[aria-label^="底图："]')).toHaveAttribute('aria-label', '底图：静态底图');
  expect(warnings.length).toBeGreaterThan(0);
});
