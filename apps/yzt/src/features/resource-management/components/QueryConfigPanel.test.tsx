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
import { useDictionaryStore } from '@/shared/dictionary/store';
import { configureHttp } from '@/shared/http/configure';
import { required } from '@/shared/testing/required';
import { useQueryConfig } from '../composables/useQueryConfig';
import { resourceDetailResponse, resourceRow } from '../test-data';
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

// 两个字段：BSM 没有名称，TBMC 是图斑名称；一个分类下两个字典，地类编码有两个字典项。整表保存可以挂起、失败
async function mountPanel() {
  let attributes: Record<string, unknown>[] = resourceDetailResponse('layer-1').data.attributes;
  const state = { hold: false, fail: false, writes: 0 };
  server.use(
    mock.get('/backend/resource-management/layer/struct', ({ request }) => {
      const response = resourceDetailResponse(new URL(request.url).searchParams.get('id') ?? '');
      return HttpResponse.json({ ...response, data: { ...response.data, attributes } });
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
      return HttpResponse.json({ code: 200, data: null });
    })
  );
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const dictionaries = useDictionaryStore();
  const category = required(dictionaries.addCategory('国土调查'), '分类');
  const landClass = required(dictionaries.addDictionary(category, '地类编码'), '字典');
  dictionaries.addDictionary(category, '权属性质');
  dictionaries.addItem(landClass, { name: '耕地', code: '01', sort: 1, remark: '' });
  dictionaries.addItem(landClass, { name: '水田', code: '0101', sort: 2, remark: '' });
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
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  return { owner, configured, landClass, dictionaries, state };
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

// 点名称后的编辑按钮，输入框出现后改成 value
async function editName(label: string, value: string) {
  await click(document, `编辑${label}的名称`);
  const input = required(nameInput(), '名称输入框');
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await flushPromises();
  return input;
}

// 返回、导入和第二行的改名、控件、开关、关联、配置字典项是否不能点；导入后名称会变，按 aria-label 的结尾找
const controlsDisabled = () => [
  button(document, '返回')?.disabled,
  button(document, '导入')?.disabled,
  tableRow(1).querySelector<HTMLButtonElement>('button[aria-label$="的名称"]')?.disabled,
  tableRow(1).querySelector('.el-select__wrapper')?.classList.contains('is-disabled'),
  tableRow(1).querySelector<HTMLInputElement>('[role="switch"]')?.disabled,
  tableRow(1).querySelector<HTMLButtonElement>('button[aria-label$="关联字典"]')?.disabled,
  button(tableRow(1), '配置字典项')?.disabled
];

async function press(input: HTMLInputElement, key: string) {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  await flushPromises();
}

describe('查询配置面板', () => {
  it('没有全局编辑：头部只有返回；控件是下拉框、开关能点、每行有关联按钮；配置字典项带上关联的字典', async () => {
    const { configured } = await mountPanel();
    const panel = document.querySelector('[data-query-config]');

    expect(panel?.querySelector('h2')?.textContent).toBe('地类图斑');
    expect(headerButtons()).toEqual(['返回']);
    expect(rows()).toEqual([
      ['-', 'BSM', 'Long', '输入框', '', '未关联', '配置字典项'],
      ['图斑名称', 'TBMC', 'String', '输入框', '', '未关联', '配置字典项']
    ]);
    expect(panel?.querySelectorAll('.el-table__body .el-select')).toHaveLength(2);
    expect([...document.querySelectorAll<HTMLInputElement>('[role="switch"]')].map(item => item.disabled)).toEqual([
      false,
      false
    ]);

    required(tableRow(0).querySelector<HTMLElement>('.el-switch'), 'BSM 的开关').click();
    await flushPromises();
    expect(tableRow(0).querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');

    await click(tableRow(1), '配置字典项');
    expect(configured).toEqual([null]);
  });

  it('关联弹窗：只有字典能选、预览字典项；确定后立即显示字典名称；输入框行已关联的可以解除', async () => {
    const { configured, landClass } = await mountPanel();

    await click(document, '图斑名称关联字典');
    const dialog = openDialog();
    expect(dialog?.querySelector('h2')?.textContent).toBe('图斑名称关联字典');
    // 分类没有单选框，两个字典各一个
    expect([...(dialog?.querySelectorAll('.el-radio') ?? [])].map(item => item.textContent?.trim())).toEqual([
      '地类编码',
      '权属性质'
    ]);
    expect(button(dialog, '确定关联')?.disabled).toBe(true);
    expect(button(dialog, '解除关联')).toBeUndefined();

    required(dialog?.querySelector<HTMLElement>('.el-radio'), '地类编码的单选框').click();
    await flushPromises();
    expect(rows(required(dialog, '弹窗'))).toEqual([
      ['耕地', '01', ''],
      ['水田', '0101', '']
    ]);
    await click(dialog, '确定关联');

    expect(openDialog()).toBeUndefined();
    expect(rows()[1]?.[5]).toBe('地类编码');
    await click(tableRow(1), '配置字典项');
    expect(configured).toEqual([landClass]);

    await click(document, '图斑名称关联字典');
    expect(openDialog()?.querySelector('.el-radio.is-checked')?.textContent?.trim()).toBe('地类编码');
    await click(openDialog(), '解除关联');
    expect(rows()[1]?.[5]).toBe('未关联');
  });

  it('改成下拉先选字典：弹窗没有解除关联，取消后仍是输入框；选定后一起生效；下拉没字典时未关联是警告色', async () => {
    const { owner, landClass, dictionaries } = await mountPanel();

    owner.setControl('TBMC', 'single');
    await flushPromises();
    expect(openDialog()?.querySelector('h2')?.textContent).toBe('图斑名称关联字典');
    expect(button(openDialog(), '解除关联')).toBeUndefined();
    await click(openDialog(), '取消');
    expect(rows()[1]?.slice(3, 6)).toEqual(['输入框', '', '未关联']);

    owner.setControl('TBMC', 'single');
    await flushPromises();
    required(openDialog()?.querySelector<HTMLElement>('.el-radio'), '地类编码的单选框').click();
    await flushPromises();
    await click(openDialog(), '确定关联');
    expect(rows()[1]?.slice(3, 6)).toEqual(['下拉单选', '', '地类编码']);

    // 下拉控件的关联弹窗也没有解除关联
    await click(document, '图斑名称关联字典');
    expect(button(openDialog(), '解除关联')).toBeUndefined();
    await click(openDialog(), '取消');

    dictionaries.removeDictionary(landClass);
    await flushPromises();
    const tag = tableRow(1).querySelector('.el-tag');
    expect(tag?.textContent?.trim()).toBe('未关联');
    expect(tag?.classList.contains('el-tag--warning')).toBe(true);
    expect(tableRow(0).querySelector('.el-tag')?.classList.contains('el-tag--info')).toBe(true);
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
    // 保存中点了不进入编辑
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

  it('导入紧跟属性结构描述表标题：上传中返回、改名、控件、开关、关联、配置字典项都不能点，成功后显示结果并重读字段', async () => {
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
    const { owner } = await mountPanel();
    // 导入成功后重读的字段：第二个字段换了名称
    let reads = 0;
    server.use(
      mock.get('/backend/resource-management/layer/struct', ({ request }) => {
        reads++;
        const response = resourceDetailResponse(new URL(request.url).searchParams.get('id') ?? '');
        const [first, second] = response.data.attributes;
        return HttpResponse.json({
          ...response,
          data: { ...response.data, attributes: [required(first, '第一个字段'), { ...required(second, '第二个字段'), name: '导入后的名称' }] }
        });
      })
    );
    const section = required(document.querySelector('[data-query-config] h3')?.parentElement?.parentElement, '区块标题行');
    expect(section.textContent).toBe('属性结构描述表导入（支持 .xlsx、.xls）');

    const input = required(document.querySelector<HTMLInputElement>('input[type="file"]'), '文件输入框');
    Object.defineProperty(input, 'files', { value: [new File(['内容'], '属性规范.xlsx')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(owner.importer.pending.value).toBe(true);
    expect(controlsDisabled()).toEqual([true, true, true, true, true, true, true]);

    release();
    await vi.waitFor(() => expect(document.querySelector('[data-query-config] [role="status"]')?.textContent).toBe('导入成功'));
    await vi.waitFor(() => expect(rows()[1]?.[0]).toBe('导入后的名称'));
    expect(controlsDisabled()).toEqual([false, false, false, false, false, false, false]);
    expect(reads).toBe(1);
  });
});
