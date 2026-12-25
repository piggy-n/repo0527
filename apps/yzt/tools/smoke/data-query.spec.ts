import type { Page } from 'playwright/test';
import { CURRENT_MAP_URL, expect, test as base } from './fixtures.ts';

// 发给后端的 GeoJSON 几何，只读用到的字段
interface QueryGeometry {
  readonly type: string;
  readonly coordinates: number[][][];
}

interface Backend {
  // 查询瓦片的地址参数，按请求顺序
  tiles: URLSearchParams[];
  // 查询瓦片请求带的 token，按请求顺序
  tileTokens: (string | undefined)[];
  // 查询瓦片返回的状态码
  tileStatus: number;
  // 结果表分页的接口和参数
  pages: { readonly endpoint: string; readonly params: URLSearchParams }[];
  // 空间查询命中要素时收到的几何和条件
  geometries: { readonly geometry: QueryGeometry; readonly conditions: string | null }[];
  // 导出的接口和请求体
  exports: { readonly endpoint: string; readonly body: unknown }[];
}

// 资源目录的样本（结构同 /resource-map/base/tree 的实测）：学校点层一年，地类图斑两年
const layer = (code: string, name: string, geoType: string, yearList: number[]) => ({
  code,
  name,
  geoType,
  yearList,
  resource: '土地资源'
});
const TREE = [
  {
    code: null,
    name: '基础库',
    children: [
      {
        code: 'tdzy',
        name: '土地资源',
        children: [
          layer('csxhjctb_xxp', '学校点层', 'Point', [2022]),
          layer('bgdc_dltb', '地类图斑', 'Polygon', [2022, 2023])
        ]
      }
    ]
  }
];

const SCHOOL_GUID_A = '0000007508924045a3420bf70c036cbb';

// 本地接口样本：结构按 2026-10-28 只读核对的真实接口（docs/archive/migration.md），成功时没有信封
const SCHOOLS = [
  { guid: SCHOOL_GUID_A, cc: '08H213', ccn: '中小学', name: '南京市琅琊路小学', type: '小学', iftc: '否' },
  { cc: '08H213', ccn: '中小学', name: '南京市拉萨路小学', type: '小学', iftc: '-9999' }
];

const SCHOOL_DETAIL = [
  { code: 'name', name: '学校名称', value: '南京市琅琊路小学', important: 'true' },
  { code: 'type', name: '类型', value: '小学', important: 'false' },
  { code: 'ccn', name: '细化类型', value: '中小学', important: 'false' }
];

const resultPage = (list: readonly unknown[]) => ({
  total: list.length, list, pageNum: 1, pageSize: 100, size: list.length, startRow: 1, endRow: list.length, pages: 1
});

const FEATURES = [
  { guid: SCHOOL_GUID_A, geom: '{"type":"Point","coordinates":[118.78,32.06]}' },
  { guid: '0000007508924045a3420bf70c036cbc', geom: '{"type":"Point","coordinates":[118.77,32.05]}' }
];

// 属性条件的字段（结构同 2026-12-08 实测的 attribute-dict）：学校有一个重要字段，地类图斑没启用字段
const SCHOOL_FIELDS = [
  {
    attrId: 'a1',
    name: '学校名称',
    code: 'NAME',
    fieldType: 'Char',
    enable: 'true',
    enableImportant: 'true',
    control: 'INPUT',
    dict: null,
    dictName: null,
    dictItems: []
  }
];

const SCHOOL_CONDITIONS = "NAME LIKE '%琅琊%'";

// 产物测试只使用本地接口样本，不导入源码；没有列出的接口交给公共夹具
const test = base.extend<{ backend: Backend }>({
  backend: [async ({ context }, use) => {
    const backend: Backend = { tiles: [], tileTokens: [], tileStatus: 200, pages: [], geometries: [], exports: [] };
    await context.route('**/backend/resource-map/base/tree', route => route.fulfill({ json: { code: 200, data: TREE } }));
    await context.route('**/backend/resource-management/layer/attribute-dict?*', route => {
      const property = new URL(route.request().url()).searchParams.get('property');
      return route.fulfill({
        json: { code: 200, success: true, data: property === 'csxhjctb_xxp' ? SCHOOL_FIELDS : [] }
      });
    });
    await context.route('**/backend/api/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const endpoint = url.pathname.slice('/backend'.length);
      if (endpoint === '/api/query/mvt' && request.method() === 'GET') {
        // 空瓦片：只确认地址，地图上没有要素
        backend.tiles.push(url.searchParams);
        backend.tileTokens.push(request.headers().token);
        await route.fulfill({ status: backend.tileStatus, contentType: 'application/x-protobuf', body: Buffer.alloc(0) });
      } else if (endpoint === '/api/query/attr/page' || endpoint === '/api/query/scope/geojson/page') {
        backend.pages.push({ endpoint, params: url.searchParams });
        await route.fulfill({ json: resultPage(SCHOOLS) });
      } else if (endpoint === '/api/query/attr/byId' && request.method() === 'GET') {
        await route.fulfill({ json: SCHOOL_DETAIL });
      } else if (endpoint === '/api/query/scope/geojson' && request.method() === 'GET') {
        const conditions = url.searchParams.get('conditions');
        if (conditions === `"guid" = '${SCHOOL_GUID_A}'`) {
          await route.fulfill({ json: [FEATURES[0]] });
          return;
        }
        backend.geometries.push({
          geometry: JSON.parse(url.searchParams.get('geometry') ?? 'null') as QueryGeometry,
          conditions
        });
        await route.fulfill({ json: FEATURES });
      } else if (endpoint.startsWith('/api/export/') && request.method() === 'POST') {
        backend.exports.push({ endpoint, body: request.postDataJSON() });
        await route.fulfill({
          status: 200,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          body: Buffer.from('xlsx')
        });
      } else {
        await route.fallback();
      }
    });
    await use(backend);
  }, { auto: true }]
});

async function openQuery(page: Page, path = '/data-query') {
  await page.goto('/login');
  await page.getByPlaceholder('请输入账号').fill('smoke');
  await page.getByPlaceholder('请输入密码').fill('smoke-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(CURRENT_MAP_URL);
  await page.goto(path);
  await expect(page.locator('[data-data-query-page] .maplibregl-canvas')).toBeVisible();
}

// 打开资源目录（默认不打开）：面板换成资源目录
async function openPicker(page: Page) {
  await page.locator('[data-data-query-panel]').getByRole('button', { name: '+ 选择资源' }).click();
  await expect(page.locator('[data-resource-picker]')).toBeVisible();
}

// 点资源名下面的年份标签：加入这一年
async function addYear(page: Page, name: string, year: number) {
  await openPicker(page);
  await page.locator('[data-resource-picker]').getByRole('button', { name: `${name} ${year}`, exact: true }).click();
}

// 关上资源目录，回到面板
async function closePicker(page: Page) {
  await page.locator('[data-resource-picker]').getByRole('button', { name: '完成' }).click();
  await expect(page.locator('[data-resource-picker]')).toHaveCount(0);
}

// 属性条件默认空：点添加条件，从展开的列表里选字段
async function addCondition(page: Page, name: string) {
  const panel = page.locator('[data-data-query-panel]');
  await panel.getByRole('button', { name: '+ 添加条件' }).click();
  await panel.locator('[data-condition-add]').getByRole('option', { name }).click();
  await expect(panel.locator('[data-condition-add]')).toHaveCount(0);
}

// 面板底栏的查询按钮
const submitButton = (page: Page) =>
  page.locator('[data-data-query-panel] footer').getByRole('button', { name: '查询' });

test('MapLibre 在 Worker 里发出的瓦片请求带登录 token', async ({ page, backend }) => {
  await openQuery(page);
  await addYear(page, '学校点层', 2022);
  await expect.poll(() => backend.tileTokens.length).toBeGreaterThan(0);

  const token = await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('yzt.session') ?? '{}') as { token?: string };
    return session.token;
  });
  expect(token).toBeTruthy();
  expect(new Set(backend.tileTokens)).toEqual(new Set([token]));
});

test('瓦片返回 401 时结束会话，提示后回到登录页', async ({ page, backend }) => {
  await openQuery(page);
  backend.tileStatus = 401;
  await addYear(page, '学校点层', 2022);

  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText('登录状态已过期，请重新登录')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('yzt.session'))).toBeNull();
});

test('四个专题原来的地址跳到数据查询；顶栏"查询统计"里数据查询直接是链接', async ({ page }) => {
  await openQuery(page, '/space-monitoring-query');
  await expect(page).toHaveURL(/\/data-query$/);

  await page.getByRole('button', { name: '查询统计' }).click();
  await expect(page.getByRole('link', { name: '数据查询', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '数据查询', exact: true })).toHaveCount(0);
});

test('全省查询：加入对象先请求全省的预览瓦片；改条件不查，点查询后才查，带条件；改了条件结果过时；导出以"资源名-年份"下载', async ({ page, backend }) => {
  await openQuery(page);
  const panel = page.locator('[data-data-query-panel]');
  await addYear(page, '学校点层', 2022);
  await closePicker(page);
  await expect(panel.locator('[data-object-row="csxhjctb_xxp_2022"]')).toContainText('学校点层');
  // 预览是全省、不带条件的查询瓦片，用对象的颜色画浅的（ADR 0188）
  await expect.poll(() => backend.tiles.some(params =>
    params.get('layerCode') === 'csxhjctb_xxp_2022' && params.get('xzqdm') === '320000' && params.get('conditions') === ''
  )).toBe(true);

  // 条件默认空，经添加条件加上（重要字段带星）；填了值不自动查询
  await addCondition(page, '学校名称');
  await panel.getByRole('textbox', { name: '学校名称' }).fill('琅琊');
  // 条件表达式默认收起，展开是整句中文，能切到 SQL
  const expression = panel.locator('[data-condition-expression]');
  await expression.getByRole('button', { name: '展开' }).click();
  await expect(expression.locator('[data-condition-sentence]')).toHaveText('查询江苏省范围内2022年 学校点层数据，且满足：学校名称包含"琅琊"');
  await expression.getByRole('radio', { name: 'SQL' }).click();
  await expect(expression.locator('[data-condition-sql]')).toHaveText(`SELECT * FROM csxhjctb_xxp_2022\nWHERE ${SCHOOL_CONDITIONS}`);
  expect(backend.pages).toEqual([]);

  await submitButton(page).click();
  const result = page.locator('[data-query-result]');
  await expect(result).toContainText('学校点层 2022');
  await expect(result).toContainText('2 条');
  await expect(result.locator('[data-condition-sentence]')).toHaveAttribute('title', '江苏省 范围内，且满足：学校名称 包含 "琅琊"');
  await expect(result.locator('.el-table__body tr')).toHaveCount(2);
  await expect(result.locator('.el-table__body')).toContainText('南京市琅琊路小学');
  // 动态全量表头：已配置名称显示中文，未配置显示字段代码；最右侧固定操作列支持定位并打开详情卡（默认重要字段 + 展开全部）
  await expect(result.locator('.el-table__header')).toContainText('学校名称');
  await expect(result.locator('.el-table__header')).toContainText('ccn');
  await expect(result.locator('.el-table__header')).toContainText('操作');
  const locateButtons = result.getByRole('button', { name: '定位', exact: true });
  await expect(locateButtons).toHaveCount(2);
  await expect(locateButtons.nth(0)).toBeEnabled();
  await expect(locateButtons.nth(1)).toBeDisabled();
  await locateButtons.nth(0).click();
  const detailWin = page.locator('[data-query-detail-window]');
  await expect(detailWin).toBeVisible();
  await expect(detailWin.locator('dt')).toHaveText(['学校名称']);
  await detailWin.getByRole('button', { name: '显示全部' }).click();
  await expect(detailWin.locator('dt')).toHaveText(['学校名称', '类型', '细化类型']);
  expect(backend.pages.map(({ endpoint, params }) => [endpoint, params.get('conditions'), params.get('pageSize')]))
    .toEqual([['/api/query/attr/page', SCHOOL_CONDITIONS, '100']]);
  await expect.poll(() => backend.tiles.some(params => params.get('conditions') === SCHOOL_CONDITIONS)).toBe(true);

  await panel.getByRole('textbox', { name: '学校名称' }).fill('拉萨');
  // 过时标在结果栏（图标，悬停看说明），查询按钮上没有圆点
  await expect(result.locator('[data-query-stale]')).toBeVisible();
  await expect(submitButton(page).locator('[aria-label="条件已改动"]')).toHaveCount(0);
  expect(backend.pages).toHaveLength(1);

  await result.getByRole('button', { name: '导出' }).click();
  const popover = page.locator('.el-popover').filter({ has: page.locator('[data-export-popover]') });
  await expect(popover.locator('.el-checkbox.is-checked')).toHaveText(['Excel']);
  const downloading = page.waitForEvent('download');
  await popover.getByRole('button', { name: '导出', exact: true }).click();
  expect((await downloading).suggestedFilename()).toBe('学校点层-2022.xlsx');
  // 导出的是上一次查询的条件，不是改过还没查的
  expect(backend.exports).toEqual([{
    endpoint: '/api/export/region',
    body: {
      layerCode: 'csxhjctb_xxp_2022',
      xzqdm: '320000',
      relation: '',
      conditions: SCHOOL_CONDITIONS,
      format: 'excel',
      fileName: '学校点层-2022'
    }
  }]);

  // 底部的清空结果同结果栏的关闭：结果区和过时的标记都没了，按钮变灰
  const clearResults = page.locator('[data-data-query-panel] footer').getByRole('button', { name: '清空结果' });
  await clearResults.click();
  await expect(result).toHaveCount(0);
  await expect(page.locator('[data-query-stale]')).toHaveCount(0);
  await expect(clearResults).toBeDisabled();
});

test('资源的全选：两个年份都是查询对象，一次查询两个都查；结果表只请求当前对象的，点另一个对象或结果的页签再请求，① ③ 跟着换；没勾的标"未勾选"、不查', async ({ page, backend }) => {
  await openQuery(page);
  await openPicker(page);
  const picker = page.locator('[data-resource-picker]');
  // 点资源这一行全选（名称后面的复选框只是图形，同现状底图的资源树）
  const parcel = picker.locator('[data-resource="bgdc_dltb"]');
  await parcel.getByTitle('地类图斑', { exact: true }).click();
  await expect(parcel).toHaveAttribute('data-selection', 'all');
  await closePicker(page);
  const panel = page.locator('[data-data-query-panel]');
  await expect(panel.locator('[data-object-row]')).toHaveCount(2);

  await submitButton(page).click();
  const result = page.locator('[data-query-result]');
  await expect(result).toContainText('2 条');
  // 只请求当前对象的结果表，换到另一个对象时才请求它的
  const layerCodes = () => backend.pages.map(({ params }) => params.get('layerCode') ?? '');
  const first = await panel.locator('[data-object-row][aria-selected="true"]').getAttribute('data-object-row');
  const second = first === 'bgdc_dltb_2022' ? 'bgdc_dltb_2023' : 'bgdc_dltb_2022';
  await expect.poll(layerCodes).toEqual([first]);

  await panel.locator(`[data-object-row="${second}"]`).click();
  await expect(result).toContainText(`地类图斑 ${second.slice(-4)}`);
  await expect.poll(layerCodes).toEqual([first, second]);
  expect(backend.pages.every(({ params }) => params.get('conditions') === '')).toBe(true);
  // 结果栏的页签：两个对象各一个，点了换结果，① 的当前行和 ③ 的页签跟着换
  const resultTabs = result.getByRole('tablist', { name: '查询结果的对象' });
  await expect(resultTabs.getByRole('tab')).toHaveCount(2);
  await resultTabs.locator(`[data-object-tab="${first}"]`).click();
  await expect(resultTabs.locator(`[data-object-tab="${first}"]`)).toHaveAttribute('aria-selected', 'true');
  await expect(panel.locator(`[data-object-row="${first}"]`)).toHaveAttribute('aria-selected', 'true');
  const conditionTabs = panel.getByRole('tablist', { name: '属性条件的对象' });
  await expect(conditionTabs.locator(`[data-object-tab="${first}"]`)).toHaveAttribute('aria-selected', 'true');

  // 取消勾选当前对象：③ 标上"未勾选"，再查只查勾着的那个
  const conditions = panel.locator('[data-query-step="conditions"]');
  await expect(conditions.locator('[data-object-off]')).toHaveCount(0);
  await panel.locator(`[data-object-row="${first}"] .el-checkbox`).click();
  await expect(conditions.locator('[data-object-off]')).toHaveText('未勾选');
  const before = backend.pages.length;
  await submitButton(page).click();
  await expect.poll(() => layerCodes().slice(before)).toEqual([second]);

  // 移出查过的对象：结果区随之清掉，提示一条；移出没查过的不提示
  await panel.getByRole('button', { name: `移除：地类图斑 ${first?.slice(-4)}` }).click();
  await expect(result).toHaveCount(1);
  await expect(page.locator('.el-message')).toHaveCount(0);
  await panel.getByRole('button', { name: `移除：地类图斑 ${second.slice(-4)}` }).click();
  await expect(result).toHaveCount(0);
  await expect(page.locator('.el-message')).toHaveText(`已移除 地类图斑 ${second.slice(-4)} 的查询结果`);
});

test('框选：画完不查，点查询才查，带条件，报命中数，发给后端的是闭合的矩形', async ({ page, backend }) => {
  await openQuery(page);
  const panel = page.locator('[data-data-query-panel]');
  await addYear(page, '学校点层', 2022);
  await closePicker(page);
  await addCondition(page, '学校名称');
  await panel.getByRole('textbox', { name: '学校名称' }).fill('琅琊');
  const rectangle = panel.getByRole('radio', { name: '框选' });
  await rectangle.click();
  await expect(rectangle).toHaveAttribute('aria-checked', 'true');

  // 提示出现说明视图已就绪、工具在用
  const canvas = page.locator('[data-data-query-page] .maplibregl-canvas');
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error('地图画布没有尺寸');
  }
  const [x, y] = [box.x + box.width * 0.6, box.y + box.height / 3];
  await page.mouse.move(x, y);
  await expect(page.locator('[data-pointer-hint]')).toContainText('按下鼠标左键并拖动');
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 80, { steps: 5 });
  await page.mouse.move(x + 200, y + 140, { steps: 5 });
  await page.mouse.up();

  await expect(panel.locator('[data-query-scope]')).toContainText('框选');
  expect(backend.geometries).toEqual([]);
  await submitButton(page).click();

  await expect(page.locator('.el-message').filter({ hasText: '空间查询成功，已绘制 2 个结果' })).toBeVisible();
  await expect(page.locator('[data-query-result]')).toContainText('2 条');
  expect(backend.pages.map(({ endpoint, params }) => [endpoint, params.get('layerCode'), params.get('conditions')]))
    .toEqual([['/api/query/scope/geojson/page', 'csxhjctb_xxp_2022', SCHOOL_CONDITIONS]]);
  expect(backend.geometries).toHaveLength(1);
  const [{ geometry, conditions } = { geometry: null, conditions: null }] = backend.geometries;
  expect(conditions).toBe(SCHOOL_CONDITIONS);
  expect(geometry?.type).toBe('Polygon');
  const ring = geometry?.coordinates[0] ?? [];
  expect(ring).toHaveLength(5);
  expect(ring.at(-1)).toEqual(ring[0]);
});
