import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { createPinia, setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defineComponent, shallowRef } from 'vue';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import type { DictionaryCategory } from '@/shared/dictionary/api';
import { useDictionaryEditor } from './useDictionaryEditor';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

function host(initial: readonly DictionaryCategory[]) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  const categories = shallowRef<readonly DictionaryCategory[]>(initial);
  let editor!: ReturnType<typeof useDictionaryEditor>;
  mount(
    defineComponent(() => {
      editor = useDictionaryEditor(categories);
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  return { editor, categories };
}

describe('useDictionaryEditor', () => {
  it('重命名时找不到分类或字典不打开弹窗；提交前字典消失不把 parentId: null 发给后端', async () => {
    const edits: unknown[] = [];
    server.use(
      mock.post('/backend/zd-category/edit', async ({ request }) => {
        edits.push(await request.json());
        return HttpResponse.json({ code: 200, data: null });
      }),
      mock.get('/backend/zd-category/tree', () => HttpResponse.json({ code: 200, data: [] }))
    );

    const { editor, categories } = host([
      {
        id: 'cat-1',
        name: '国土调查',
        dictionaries: [{ id: 'dict-1', name: '地类编码', categoryId: 'cat-1' }]
      }
    ]);

    editor.open('rename-category', 'missing-cat');
    expect(editor.visible.value).toBe(false);
    editor.open('rename-dictionary', 'missing-dict');
    expect(editor.visible.value).toBe(false);

    // 正常打开后树刷新导致该字典消失，提交被拦截、不发送 edit 请求
    editor.open('rename-dictionary', 'dict-1');
    expect(editor.visible.value).toBe(true);
    editor.setName('地类编码新');
    categories.value = [{ id: 'cat-1', name: '国土调查', dictionaries: [] }];

    expect(await editor.submit()).toEqual({ saved: false });
    expect(edits).toEqual([]);
    expect(editor.error.value).toContain('字典已变化');
  });
});
