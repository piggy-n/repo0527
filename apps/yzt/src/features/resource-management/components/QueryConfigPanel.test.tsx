import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { ElMessage } from 'element-plus';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { createPinia, setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import { configureHttp } from '@/shared/http/configure';
import { required } from '@/shared/testing/required';
import { useQueryConfig } from '../composables/useQueryConfig';
import { resourceConfigResponse, resourceDetailResponse, resourceRow } from '../test-data';
import { DictionaryPickDialog } from './DictionaryPickDialog';
import { QueryConfigPanel } from './QueryConfigPanel';

const server = setupServer();
const clients: QueryClient[] = [];
const releases = new Set<() => void>();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  releases.forEach(release => release());
  releases.clear();
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
  configureHttp({});
});
afterAll(() => server.close());

async function mountPanel() {
  let attributes: Record<string, unknown>[] = resourceDetailResponse('layer-1').data.attributes;
  const baseConfigs = resourceConfigResponse().data;
  const configs = [
    ...baseConfigs,
    {
      ...required(baseConfigs[1], '第二个配置'),
      attrId: 'attr-3',
      name: '占地面积',
      code: 'ZDMJ',
      fieldType: 'Double',
      enable: 'true',
      dict: null,
      control: 'AREA',
      dictName: null
    },
    {
      ...required(baseConfigs[1], '第二个配置'),
      attrId: 'attr-4',
      name: '更新时间',
      code: 'GXSJ',
      fieldType: 'Date',
      enable: 'true',
      dict: null,
      control: 'DATE',
      dictName: null
    }
  ];
  const state = { hold: false, fail: false, writes: 0, treeReads: 0 };
  const dictNames = new Map([
    ['dict-1', '地类编码'],
    ['dict-2', '权属性质']
  ]);
  server.use(
    mock.get('/backend/resource-management/layer/config', () => HttpResponse.json({ code: 200, data: configs })),
    mock.get('/backend/resource-management/layer/struct', ({ request }) => {
      const response = resourceDetailResponse(new URL(request.url).searchParams.get('id') ?? '');
      return HttpResponse.json({ ...response, data: { ...response.data, attributes } });
    }),
    mock.post('/backend/resource-management/layer/config/update-status', async ({ request }) => {
      const form = new URLSearchParams(await request.text());
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '状态修改失败' });
      }
      const target = configs.find(item => item.attrId === form.get('attrId'));
      if (target) {
        target.enable = form.get('status') ?? target.enable;
      }
      return HttpResponse.json({ code: 200, data: null });
    }),
    mock.post('/backend/resource-management/layer/config/bind-dict', ({ request }) => {
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '关联失败' });
      }
      const query = new URL(request.url).searchParams;
      const target = configs.find(item => item.attrId === query.get('attrId'));
      const dict = query.get('dict');
      if (target) {
        if (dict) {
          target.dict = dict;
          target.dictName = dictNames.get(dict) ?? dict;
          target.control = 'SELECT';
        } else {
          target.dict = ' ';
          target.dictName = null;
          target.control = 'INPUT';
        }
      }
      return HttpResponse.json({ code: 200, data: null });
    }),
    mock.put('/backend/resource-management/layer/edit-struct', async ({ request }) => {
      state.writes++;
      const body = (await request.json()) as Record<string, unknown>[];
      if (state.hold) {
        await new Promise<void>(resolve => releases.add(resolve));
      }
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '名称不合法' });
      }
      attributes = body;
      for (const attr of body) {
        const matched = configs.find(item => item.code === attr.code);
        if (matched) {
          matched.name = (attr.name as string | null) ?? null;
        }
      }
      return HttpResponse.json({ code: 200, data: null });
    }),
    mock.get('/backend/zd-category/tree', () => {
      state.treeReads++;
      return HttpResponse.json({
        code: 200,
        data: [
          {
            id: 'cat-1',
            name: '国土调查',
            parentId: null,
            children: [
              { id: 'dict-1', name: '地类编码', parentId: 'cat-1', children: null },
              { id: 'dict-2', name: '权属性质', parentId: 'cat-1', children: null }
            ]
          }
        ]
      });
    }),
    mock.get('/backend/type/item/list', ({ request }) => {
      const categoryId = new URL(request.url).searchParams.get('categoryId');
      if (categoryId === 'dict-1') {
        return HttpResponse.json({
          code: 200,
          data: [
            { id: 'item-1', categoryId: 'dict-1', mc: '耕地', dm: '01', xh: 1, bz: '', pdm: null },
            { id: 'item-2', categoryId: 'dict-1', mc: '水田', dm: '0101', xh: 2, bz: '', pdm: 'item-1' }
          ]
        });
      }
      return HttpResponse.json({ code: 200, data: [] });
    })
  );
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  const configured: (string | null)[] = [];
  let owner!: ReturnType<typeof useQueryConfig>;
  mount(
    defineComponent(() => {
      owner = useQueryConfig();
      return () => (
        <>
          {owner.target.value && (
            <QueryConfigPanel owner={owner} onConfigureDictionary={id => configured.push(id)} />
          )}
          <DictionaryPickDialog owner={owner} />
        </>
      );
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] }, attachTo: document.body }
  );
  owner.open(resourceRow({ id: 'layer-1', name: '地类图斑' }));
  await vi.waitFor(() => expect(rows()).toHaveLength(4));
  return { owner, configured, state, configs };
}

function rows(root: ParentNode = document.querySelector('[data-query-config]') ?? document) {
  return [...root.querySelectorAll('.el-table__body tr')].map(row =>
    [...row.querySelectorAll('td .cell')].map(cell => cell.textContent?.trim() ?? ''));
}

const tableRow = (index: number) =>
  required(document.querySelectorAll<HTMLElement>('[data-query-config] .el-table__body tr')[index], `第 ${index + 1} 行`);

const button = (root: ParentNode | null | undefined, name: string) =>
  [...(root?.querySelectorAll('button') ?? [])].find(
    item => item.textContent?.trim() === name || item.getAttribute('aria-label') === name
  );

async function click(root: ParentNode | null | undefined, name: string) {
  required(button(root, name), `按钮${name}`).click();
  await flushPromises();
}

const headerButtons = () =>
  [...document.querySelectorAll('[data-query-config] header button')].map(item => item.textContent?.trim());

const openDialog = () =>
  [...document.querySelectorAll<HTMLElement>('.el-overlay')].find(overlay => overlay.style.display !== 'none');

const nameInput = () => document.querySelector<HTMLInputElement>('[data-query-config] input[aria-label$="的字段名称"]');

async function editName(label: string, value: string) {
  await click(document, `编辑${label}的名称`);
  const input = required(nameInput(), '名称输入框');
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await flushPromises();
  return input;
}

const controlsDisabled = () => [
  button(document, '返回')?.disabled,
  button(document, '导入')?.disabled,
  tableRow(1).querySelector<HTMLButtonElement>('button[aria-label$="的名称"]')?.disabled,
  tableRow(1).querySelector<HTMLInputElement>('[role="switch"]')?.disabled,
  tableRow(1).querySelector<HTMLButtonElement>('button[aria-label$="关联字典"]')?.disabled,
  button(tableRow(1), '配置字典项')?.disabled
];

async function press(input: HTMLInputElement, key: string) {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  await flushPromises();
}

describe('查询配置面板', () => {
  it('控件类型为只读展示（无下拉），不打开弹窗时不请求字典树；开关走后端接口更新状态', async () => {
    const { configured, state } = await mountPanel();
    const panel = document.querySelector('[data-query-config]');

    expect(panel?.querySelector('h2')?.textContent).toBe('地类图斑');
    expect(headerButtons()).toEqual(['返回']);
    expect(state.treeReads).toBe(0);
    expect(panel?.querySelectorAll('.el-table__body .el-select')).toHaveLength(0);
    expect(rows()).toEqual([
      ['-', 'BSM', 'Long', '输入框', '', '未关联', '配置字典项'],
      ['图斑名称', 'TBMC', 'String', '输入框', '', '未关联', '配置字典项'],
      ['占地面积', 'ZDMJ', 'Double', '面积型', '', '未关联', '配置字典项'],
      ['更新时间', 'GXSJ', 'Date', '日期型', '', '未关联', '配置字典项']
    ]);

    required(tableRow(0).querySelector<HTMLElement>('.el-switch'), 'BSM 的开关').click();
    await vi.waitFor(() =>
      expect(tableRow(0).querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false')
    );

    await click(tableRow(1), '配置字典项');
    expect(configured).toEqual([null]);
  });

  it('关联弹窗按需加载字典树与字典项预览；确定关联后变为选择框，已关联行（含选择框）均可解除关联', async () => {
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    const { configured, state } = await mountPanel();

    await click(document, '图斑名称关联字典');
    await vi.waitFor(() => expect(openDialog()?.querySelectorAll('.el-radio')).toHaveLength(2));
    expect(state.treeReads).toBe(1);
    const dialog = openDialog();
    expect(dialog?.querySelector('h2')?.textContent).toBe('图斑名称关联字典');
    expect([...(dialog?.querySelectorAll('.el-radio') ?? [])].map(item => item.textContent?.trim())).toEqual([
      '地类编码',
      '权属性质'
    ]);
    expect(button(dialog, '确定关联')?.disabled).toBe(true);
    expect(button(dialog, '解除关联')).toBeUndefined();

    required(dialog?.querySelector<HTMLElement>('.el-radio'), '地类编码的单选框').click();
    await vi.waitFor(() => expect(rows(required(dialog, '弹窗'))).toHaveLength(2));
    expect(rows(required(dialog, '弹窗'))).toEqual([
      ['耕地', '01', ''],
      ['水田', '0101', '']
    ]);
    await click(dialog, '确定关联');

    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await vi.waitFor(() => expect(rows()[1]?.slice(3, 6)).toEqual(['选择框', '', '地类编码']));
    await click(tableRow(1), '配置字典项');
    expect(configured).toEqual(['dict-1']);

    // 已关联字段（包括选择框）打开弹窗有「解除关联」按钮，点击后恢复输入框与未关联
    await click(document, '图斑名称关联字典');
    await vi.waitFor(() => expect(button(openDialog(), '解除关联')).toBeDefined());
    expect(openDialog()?.querySelector('.el-radio.is-checked')?.textContent?.trim()).toBe('地类编码');
    await click(openDialog(), '解除关联');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await vi.waitFor(() => expect(rows()[1]?.slice(3, 6)).toEqual(['输入框', '', '未关联']));
  });

  it('改名：回车提交、焦点回到编辑按钮；保存中按钮转圈、导入不能点；Esc 不提交；点到别处也提交', async () => {
    const { state } = await mountPanel();
    state.hold = true;

    const input = await editName('图斑名称', '图斑');
    expect(document.activeElement).toBe(input);
    await press(input, 'Enter');
    expect(nameInput()).toBeNull();
    expect(rows()[1]?.[0]).toBe('图斑');
    const saving = required(button(document, '正在保存图斑的名称'), '保存中的按钮');
    expect(saving.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(saving);
    expect(button(document, '导入')?.disabled).toBe(true);
    saving.click();
    await flushPromises();
    expect(nameInput()).toBeNull();

    releases.forEach(release => release());
    await vi.waitFor(() => expect(button(document, '编辑图斑的名称')).toBeDefined());
    expect(button(document, '导入')?.disabled).toBe(false);
    expect(state.writes).toBe(1);
    state.hold = false;

    const cancelled = await editName('BSM', '不要了');
    await press(cancelled, 'Escape');
    expect(nameInput()).toBeNull();
    expect(rows()[0]?.[0]).toBe('-');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('编辑BSM的名称');
    expect(state.writes).toBe(1);

    const blurred = await editName('BSM', '标识码');
    blurred.dispatchEvent(new FocusEvent('blur'));
    await flushPromises();
    expect(nameInput()).toBeNull();
    await vi.waitFor(() => expect(state.writes).toBe(2));
    expect(rows()[0]?.[0]).toBe('标识码');
  });

  it('改名失败：提示原因，名称回到原来的', async () => {
    const { state } = await mountPanel();
    const error = vi.spyOn(ElMessage, 'error').mockReturnValue({ close: () => undefined });
    state.fail = true;

    await press(await editName('图斑名称', '新名称'), 'Enter');

    await vi.waitFor(() => expect(error).toHaveBeenCalledWith('「图斑名称」的名称保存失败：名称不合法'));
    expect(rows()[1]?.[0]).toBe('图斑名称');
    expect(button(document, '编辑图斑名称的名称')).toBeDefined();
  });

  it('导入紧跟属性结构描述表标题：上传中返回、改名、开关、关联、配置字典项都不能点，成功后显示结果并重读配置', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    server.use(
      mock.post('/backend/resource-management/layer/create-attribute-by-excel', async () => {
        await gate;
        return HttpResponse.json({ code: 200, data: null });
      })
    );
    const { owner, configs } = await mountPanel();
    let reads = 0;
    server.use(
      mock.get('/backend/resource-management/layer/config', () => {
        reads++;
        const updated = [...configs];
        updated[1] = { ...required(configs[1], '第二条字段配置'), name: '导入后的名称' };
        return HttpResponse.json({ code: 200, data: updated });
      })
    );
    const section = required(document.querySelector('[data-query-config] h3')?.parentElement?.parentElement, '区块标题行');
    expect(section.textContent).toBe('属性结构描述表导入（支持 .xlsx、.xls）');

    const input = required(document.querySelector<HTMLInputElement>('input[type="file"]'), '文件输入框');
    Object.defineProperty(input, 'files', { value: [new File(['内容'], '属性规范.xlsx')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(owner.importer.pending.value).toBe(true);
    expect(controlsDisabled()).toEqual([true, true, true, true, true, true]);

    release();
    await vi.waitFor(() => expect(document.querySelector('[data-query-config] [role="status"]')?.textContent).toBe('导入成功'));
    await vi.waitFor(() => expect(rows()[1]?.[0]).toBe('导入后的名称'));
    expect(controlsDisabled()).toEqual([false, false, false, false, false, false]);
    expect(reads).toBe(1);
  });
});
