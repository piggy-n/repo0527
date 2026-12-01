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
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
  configureHttp({});
});
afterAll(() => server.close());

// 两个字段：BSM 没有名称，TBMC 是图斑名称；一个分类下两个字典，地类编码有两个字典项
async function mountPanel() {
  server.use(
    mock.get('/backend/resource-management/layer/struct', ({ request }) =>
      HttpResponse.json(resourceDetailResponse(new URL(request.url).searchParams.get('id') ?? '')))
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
  dictionaries.saveItem(landClass, { name: '耕地', code: '01', sort: 1, remark: '' });
  dictionaries.saveItem(landClass, { name: '水田', code: '0101', sort: 2, remark: '' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  const configured: (string | null)[] = [];
  let owner!: ReturnType<typeof useQueryConfig>;
  const wrapper = mount(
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
  return { owner, wrapper, configured, landClass };
}

function rows(root: ParentNode = document.querySelector('[data-query-config]') ?? document) {
  return [...root.querySelectorAll('.el-table__body tr')].map(row =>
    [...row.querySelectorAll('td .cell')].map(cell => cell.textContent?.trim() ?? ''));
}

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
const focused = () => document.activeElement?.textContent?.trim();

const openDialog = () =>
  [...document.querySelectorAll<HTMLElement>('.el-overlay')].find(overlay => overlay.style.display !== 'none');

describe('查询配置面板', () => {
  it('查看时：控件类型是文字、开关不能点、没有关联按钮；配置字典项带上关联的字典（未关联是 null）', async () => {
    const { configured } = await mountPanel();
    const panel = document.querySelector('[data-query-config]');

    expect(panel?.querySelector('h2')?.textContent).toBe('地类图斑');
    expect(rows()).toEqual([
      ['', 'BSM', 'Long', '输入框', '', '未关联', '配置字典项'],
      ['图斑名称', 'TBMC', 'String', '输入框', '', '未关联', '配置字典项']
    ]);
    expect([...document.querySelectorAll<HTMLInputElement>('[role="switch"]')].map(item => item.disabled)).toEqual([
      true,
      true
    ]);
    expect(button(panel, '图斑名称关联字典')).toBeUndefined();

    await click(document.querySelectorAll('.el-table__body tr')[1], '配置字典项');
    expect(configured).toEqual([null]);
  });

  it('编辑：关联弹窗只有字典能选，预览字典项；确认后显示字典名称，保存后配置字典项带上它', async () => {
    const { configured, landClass } = await mountPanel();
    const success = vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    await click(document, '编辑');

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
    await click(document, '保存');
    expect(success).toHaveBeenCalledWith('查询配置已保存');
    await click(document.querySelectorAll('.el-table__body tr')[1], '配置字典项');
    expect(configured).toEqual([landClass]);
  });

  it('已关联的字段可以解除关联；下拉控件没有关联字典时保存失败并显示原因', async () => {
    const { owner, landClass } = await mountPanel();
    await click(document, '编辑');
    owner.startLink('BSM');
    owner.finishLink(landClass);
    await flushPromises();

    await click(document, 'BSM关联字典');
    expect(openDialog()?.querySelector('.el-radio.is-checked')?.textContent?.trim()).toBe('地类编码');
    await click(openDialog(), '解除关联');
    expect(rows()[0]?.[5]).toBe('未关联');

    owner.setControl('BSM', 'multiple');
    await flushPromises();
    await click(document, '保存');

    expect(document.querySelector('[data-query-config] .el-alert')?.textContent).toContain('下拉控件要关联字典：BSM');
    expect(owner.editing.value).toBe(true);
  });

  it('头部原位切换：查看时返回、编辑；编辑时换成取消编辑、保存，不显示返回、没有底栏；焦点交给换上来的按钮', async () => {
    const { owner } = await mountPanel();
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    expect(headerButtons()).toEqual(['返回', '编辑']);

    await click(document, '编辑');
    expect(headerButtons()).toEqual(['取消编辑', '保存']);
    expect(document.querySelector('[data-query-config] footer')).toBeNull();
    expect(focused()).toBe('取消编辑');
    expect(button(document, '保存')?.disabled).toBe(true);

    // 没有修改：直接退出编辑，焦点回到「编辑」
    await click(document, '取消编辑');
    expect(headerButtons()).toEqual(['返回', '编辑']);
    expect(focused()).toBe('编辑');

    // 有修改时确认放弃后才退出
    await click(document, '编辑');
    owner.setEnabled('BSM', false);
    await flushPromises();
    await click(document, '取消编辑');
    expect(owner.confirming.value).toBe(true);
    owner.answerDiscard(true);
    await flushPromises();
    expect(headerButtons()).toEqual(['返回', '编辑']);
    expect(focused()).toBe('编辑');

    // 保存后同样回到「编辑」
    await click(document, '编辑');
    owner.setEnabled('BSM', false);
    await flushPromises();
    await click(document, '保存');
    expect(headerButtons()).toEqual(['返回', '编辑']);
    expect(focused()).toBe('编辑');
  });

  it('导入紧跟属性结构描述表标题：编辑中不能导入；上传中返回、编辑、配置字典项不能点，成功后显示结果并重读字段', async () => {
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

    await click(document, '编辑');
    expect(button(document, '导入')?.disabled).toBe(true);
    await click(document, '取消编辑');
    expect(button(document, '导入')?.disabled).toBe(false);

    const input = required(document.querySelector<HTMLInputElement>('input[type="file"]'), '文件输入框');
    Object.defineProperty(input, 'files', { value: [new File(['内容'], '属性规范.xlsx')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(owner.importer.pending.value).toBe(true);
    expect(button(document, '返回')?.disabled).toBe(true);
    expect(button(document, '编辑')?.disabled).toBe(true);
    expect(button(document, '导入')?.disabled).toBe(true);
    expect(button(document.querySelector('.el-table__body tr'), '配置字典项')?.disabled).toBe(true);

    release();
    await vi.waitFor(() => expect(document.querySelector('[data-query-config] [role="status"]')?.textContent).toBe('导入成功'));
    expect(button(document, '返回')?.disabled).toBe(false);
    expect(button(document, '编辑')?.disabled).toBe(false);
    expect(button(document.querySelector('.el-table__body tr'), '配置字典项')?.disabled).toBe(false);
    await vi.waitFor(() => expect(rows()[1]?.[0]).toBe('导入后的名称'));
    expect(reads).toBe(1);
  });
});
