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
import * as scroll from '@/shared/map/layer-panel/scroll';
import { required } from '@/shared/testing/required';
import { useQueryConfig } from '../composables/useQueryConfig';
import { resourceConfigResponse, resourceRow } from '../test-data';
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
  const state = {
    hold: false,
    fail: false,
    writes: 0,
    nameWrites: [] as { attrId: string | null; name: string | null }[],
    importantWrites: [] as { attrId: unknown; status: unknown }[],
    treeReads: 0
  };
  const dictNames = new Map([
    ['dict-1', '地类编码'],
    ['dict-2', '权属性质']
  ]);
  server.use(
    mock.get('/backend/resource-management/layer/config', () => HttpResponse.json({ code: 200, data: configs })),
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
    mock.post('/backend/resource-management/layer/config/important-status', async ({ request }) => {
      const form = await request.formData();
      state.importantWrites.push({ attrId: form.get('attrId'), status: form.get('status') });
      if (state.hold) {
        await new Promise<void>(resolve => releases.add(resolve));
      }
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '重要字段修改失败' });
      }
      const target = configs.find(item => item.attrId === form.get('attrId'));
      if (target) {
        target.enableImportant = form.get('status') === 'true' ? 'true' : 'false';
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
    mock.post('/backend/resource-management/layer/edit/field', async ({ request }) => {
      state.writes++;
      const form = await request.formData();
      const attrId = typeof form.get('attrId') === 'string' ? (form.get('attrId') as string) : null;
      const name = typeof form.get('name') === 'string' ? (form.get('name') as string) : null;
      state.nameWrites.push({ attrId, name });
      if (state.hold) {
        await new Promise<void>(resolve => releases.add(resolve));
      }
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '名称不合法' });
      }
      const matched = configs.find(item => item.attrId === attrId);
      if (matched) {
        matched.name = name || null;
      }
      return HttpResponse.json({ success: true, code: 200, data: null, msg: '操作成功' });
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
  let owner!: ReturnType<typeof useQueryConfig>;
  mount(
    defineComponent(() => {
      owner = useQueryConfig();
      return () => (
        <>
          {owner.target.value && <QueryConfigPanel owner={owner} />}
          <DictionaryPickDialog owner={owner} />
        </>
      );
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] }, attachTo: document.body }
  );
  owner.open(resourceRow({ id: 'layer-1', name: '地类图斑' }));
  await vi.waitFor(() => expect(rows()).toHaveLength(4));
  return { owner, state, configs };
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

const switchOf = (row: number, name: string) =>
  required(tableRow(row).querySelector<HTMLElement>(`[role="switch"][aria-label$="${name}"]`), `${name}的开关`);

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
  tableRow(1).querySelector<HTMLInputElement>('[role="switch"][aria-label$="启用"]')?.disabled,
  tableRow(1).querySelector<HTMLInputElement>('[role="switch"][aria-label$="重要字段"]')?.disabled,
  tableRow(1).querySelector<HTMLButtonElement>('button[aria-label$="关联字典"]')?.disabled
];

async function press(input: HTMLInputElement, key: string) {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  await flushPromises();
}

describe('查询配置面板', () => {
  it('控件类型为只读展示（无下拉），不打开弹窗时不请求字典树；启用、重要字段的开关走后端接口；没有操作列', async () => {
    const { state } = await mountPanel();
    const panel = document.querySelector('[data-query-config]');

    expect(panel?.querySelector('h2')?.textContent).toBe('地类图斑');
    expect(headerButtons()).toEqual(['返回']);
    expect(state.treeReads).toBe(0);
    expect(panel?.querySelectorAll('.el-table__body .el-select')).toHaveLength(0);
    expect(rows()).toEqual([
      ['-', 'BSM', 'Long', '输入框', '', '', '未关联'],
      ['图斑名称', 'TBMC', 'String', '输入框', '', '', '未关联'],
      ['占地面积', 'ZDMJ', 'Double', '面积型', '', '', '未关联'],
      ['更新时间', 'GXSJ', 'Date', '日期型', '', '', '未关联']
    ]);
    expect([...document.querySelectorAll('[data-query-config] th')].map(cell => cell.textContent?.trim())).toEqual([
      '字段名称',
      '字段代码',
      '字段类型',
      '控件类型',
      '启用状态',
      '重要字段',
      '关联字典'
    ]);
    expect(switchOf(0, '重要字段').getAttribute('aria-checked')).toBe('false');
    expect(switchOf(1, '重要字段').getAttribute('aria-checked')).toBe('true');

    required(switchOf(0, '启用').closest<HTMLElement>('.el-switch'), 'BSM 的启用开关').click();
    await vi.waitFor(() => expect(switchOf(0, '启用').getAttribute('aria-checked')).toBe('false'));
    expect(switchOf(0, '重要字段').getAttribute('aria-checked')).toBe('false');

    required(switchOf(0, '重要字段').closest<HTMLElement>('.el-switch'), 'BSM 的重要字段开关').click();
    await vi.waitFor(() => expect(switchOf(0, '重要字段').getAttribute('aria-checked')).toBe('true'));
    expect(state.importantWrites).toEqual([{ attrId: 'attr-1', status: 'true' }]);
    expect(button(document, '配置字典项')).toBeUndefined();
  });

  it('重要字段修改失败：提示原因，开关回到原来的', async () => {
    const { state } = await mountPanel();
    const error = vi.spyOn(ElMessage, 'error').mockReturnValue({ close: () => undefined });
    state.fail = true;
    required(switchOf(1, '重要字段').closest<HTMLElement>('.el-switch'), '图斑名称的重要字段开关').click();

    await vi.waitFor(() => expect(error).toHaveBeenCalledWith('「图斑名称」重要字段修改失败：重要字段修改失败'));
    expect(switchOf(1, '重要字段').getAttribute('aria-checked')).toBe('true');
  });

  it('关联弹窗按需加载字典树与字典项预览；确定关联后变为选择框，已关联行（含选择框）均可解除关联', async () => {
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    const { state } = await mountPanel();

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

    // 搜索字典、分类：分类命中时它下面的都留下
    const search = required(dialog?.querySelector<HTMLInputElement>('input[aria-label="搜索分类、字典"]'), '搜索框');
    const searched = async (value: string) => {
      search.value = value;
      search.dispatchEvent(new Event('input'));
      await flushPromises();
      return [...(dialog?.querySelectorAll<HTMLElement>('.el-tree-node') ?? [])]
        .filter(item => item.style.display !== 'none')
        .flatMap(item => item.querySelector(':scope > .el-tree-node__content')?.textContent?.trim() ?? []);
    };
    expect(await searched('权属')).toEqual(['国土调查', '权属性质']);
    expect(await searched('国土')).toEqual(['国土调查', '地类编码', '权属性质']);
    expect(await searched('没有这个')).toEqual([]);
    expect(dialog?.textContent).toContain('没有匹配的字典');
    expect(await searched('')).toEqual(['国土调查', '地类编码', '权属性质']);

    required(dialog?.querySelector<HTMLElement>('.el-radio'), '地类编码的单选框').click();
    await vi.waitFor(() => expect(rows(required(dialog, '弹窗'))).toHaveLength(2));
    expect(rows(required(dialog, '弹窗'))).toEqual([
      ['耕地', '01', ''],
      ['水田', '0101', '']
    ]);
    await click(dialog, '确定关联');

    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await vi.waitFor(() => expect(rows()[1]?.slice(3, 7)).toEqual(['选择框', '', '', '地类编码']));

    // 已关联字段（包括选择框）打开弹窗有「解除关联」按钮，点击后恢复输入框与未关联
    await click(document, '图斑名称关联字典');
    await vi.waitFor(() => expect(button(openDialog(), '解除关联')).toBeDefined());
    expect(openDialog()?.querySelector('.el-radio.is-checked')?.textContent?.trim()).toBe('地类编码');
    await click(openDialog(), '解除关联');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await vi.waitFor(() => expect(rows()[1]?.slice(3, 7)).toEqual(['输入框', '', '', '未关联']));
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
    expect(state.nameWrites).toEqual([
      { attrId: 'attr-2', name: '图斑' },
      { attrId: 'attr-1', name: '标识码' }
    ]);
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

  it('开关保存中不能导入；字段重读失败时名称也不能改（改了也不会保存）', async () => {
    const { owner, state } = await mountPanel();
    state.hold = true;
    required(switchOf(0, '重要字段').closest<HTMLElement>('.el-switch'), 'BSM 的重要字段开关').click();
    await vi.waitFor(() => expect(state.importantWrites).toHaveLength(1));
    expect(button(document, '导入')?.disabled).toBe(true);
    releases.forEach(release => release());
    await vi.waitFor(() => expect(button(document, '导入')?.disabled).toBe(false));

    server.use(
      mock.get('/backend/resource-management/layer/config', () => HttpResponse.json({ code: 500, msg: '系统异常' }))
    );
    await owner.query.refetch();
    await flushPromises();
    expect(owner.query.isError.value).toBe(true);
    expect(tableRow(1).querySelector<HTMLButtonElement>('button[aria-label$="的名称"]')?.disabled).toBe(true);
  });

  it('导入紧跟属性结构描述表标题：上传中返回、改名、两个开关、关联都不能点，携带 layerId 成功后显示结果并重读配置', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const bodies: string[] = [];
    server.use(
      mock.post('/backend/resource-management/layer/create-attribute-by-excel', async ({ request }) => {
        bodies.push(await request.text());
        await gate;
        return HttpResponse.json({ success: true, code: 200, data: null, msg: '请求成功' });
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
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('name="layerId"\r\n\r\nlayer-1');
    expect(bodies[0]).toContain('name="year"\r\n\r\n2022');
    expect(bodies[0]).not.toContain('name="datasetCode"');
    expect(controlsDisabled()).toEqual([false, false, false, false, false, false]);
    expect(reads).toBe(1);
  });

  it('关联字典弹窗首次冷启动：分类树接口晚于打开动画返回时，数据就绪后仍自动滚动到已关联字典', async () => {
    const revealSpy = vi.spyOn(scroll, 'revealInScroll');
    let releaseTree: (() => void) | undefined;
    const treeGate = new Promise<void>(resolve => {
      releaseTree = resolve;
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    useSessionStore().start({
      token: createTestJwtExpiringAt(Date.now() + 3_600_000),
      user: { loginName: 'admin', role: Role.admin }
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    clients.push(client);
    const configs = resourceConfigResponse().data;
    const second = required(configs[1], '第二条字段配置');
    second.dict = 'dict-2';
    second.dictName = '权属性质';
    second.control = 'SELECT';

    server.use(
      mock.get('/backend/resource-management/layer/config', () => HttpResponse.json({ code: 200, data: configs })),
      mock.get('/backend/zd-category/tree', async () => {
        await treeGate;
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
      mock.get('/backend/type/item/list', () => HttpResponse.json({ code: 200, data: [] }))
    );

    let owner: ReturnType<typeof useQueryConfig> | undefined;
    mount(
      defineComponent(() => {
        const config = useQueryConfig();
        owner = config;
        return () => (
          <>
            {config.target.value && <QueryConfigPanel owner={config} />}
            <DictionaryPickDialog owner={config} />
          </>
        );
      }),
      {
        global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]], stubs: { transition: false } },
        attachTo: document.body
      }
    );
    required(owner, '查询配置拥有者').open(resourceRow({ id: 'layer-1', name: '地类图斑' }));
    await vi.waitFor(() => expect(rows()).toHaveLength(2));

    // 打开弹窗：动画结束后树接口尚未返回
    await click(document, '图斑名称关联字典');
    await flushPromises();
    expect(revealSpy).not.toHaveBeenCalled();

    // 树接口返回后，应自动补滚到已关联的“权属性质”单选框
    required(releaseTree, '释放字典树请求')();
    await vi.waitFor(() => expect(revealSpy).toHaveBeenCalledTimes(1));
    expect(revealSpy.mock.calls[0]?.[0].textContent?.trim()).toBe('权属性质');
  });
});
