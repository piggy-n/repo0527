import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../auth/roles';
import { useSessionStore } from '../auth/session-store';
import { createTestJwtExpiringAt } from '../auth/testing';
import { required } from '../testing/required';
import { type DictionaryItemDraft, useDictionaryStore } from './store';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

function startSession(token = createTestJwtExpiringAt(Date.now() + 3_600_000)) {
  useSessionStore().start({ token, user: { loginName: 'admin', role: Role.admin } });
}

function setup() {
  setActivePinia(createPinia());
  startSession();
  const store = useDictionaryStore();
  const categoryId = required(store.addCategory(' 国土调查 '), '分类');
  const dictionaryId = required(store.addDictionary(categoryId, ' 地类编码 '), '字典');
  return { store, categoryId, dictionaryId };
}

const item = (patch: Partial<DictionaryItemDraft> = {}): DictionaryItemDraft => ({
  name: '耕地',
  code: '01',
  sort: 1,
  remark: '',
  ...patch
});

describe('useDictionaryStore', () => {
  it('分类和字典的名称去掉首尾空白；普通 HTTP 内网没有 randomUUID 也能新增', () => {
    vi.stubGlobal('crypto', {});
    const { store, dictionaryId } = setup();

    expect(store.findDictionary(dictionaryId)).toMatchObject({
      category: { name: '国土调查' },
      dictionary: { name: '地类编码', items: [] }
    });
  });

  it('分类名称不能为空或重复；字典名称在所有分类里都不能重复', () => {
    const { store, categoryId, dictionaryId } = setup();
    const other = required(store.addCategory('林业'), '另一个分类');

    expect(store.addCategory('  ')).toBeNull();
    expect(store.addCategory('国土调查')).toBeNull();
    expect(store.renameCategory(other, ' 国土调查')).toBe(false);
    expect(store.addDictionary(other, '地类编码')).toBeNull();
    expect(store.addDictionary('missing', '权属性质')).toBeNull();
    // 改成自己原来的名字不算重复
    expect(store.renameDictionary(dictionaryId, '地类编码')).toBe(true);
    expect(store.renameCategory(categoryId, '三调')).toBe(true);
    expect(store.categories.map(category => category.name)).toEqual(['三调', '林业']);
  });

  it('字典项按排序显示，排序相同时保持加入的先后；代码在字典里不能重复', () => {
    const { store, dictionaryId } = setup();

    expect(store.saveItem(dictionaryId, item({ name: '水田', code: '0101', sort: 2 }))).toBe(true);
    expect(store.saveItem(dictionaryId, item({ name: ' 耕地 ', code: ' 01 ', sort: 1, remark: ' 一级类 ' }))).toBe(true);
    expect(store.saveItem(dictionaryId, item({ name: '水浇地', code: '0102', sort: 2 }))).toBe(true);
    expect(store.saveItem(dictionaryId, item({ name: '重复', code: '01' }))).toBe(false);

    const items = store.findDictionary(dictionaryId)?.dictionary.items ?? [];
    expect(items.map(({ name, code, remark }) => [name, code, remark])).toEqual([
      ['耕地', '01', '一级类'],
      ['水田', '0101', ''],
      ['水浇地', '0102', '']
    ]);
  });

  it('修改字典项后重新排序；排序不是非负整数、名称或代码为空、已删除的项都不能保存', () => {
    const { store, dictionaryId } = setup();
    store.saveItem(dictionaryId, item({ name: '耕地', code: '01', sort: 1 }));
    store.saveItem(dictionaryId, item({ name: '园地', code: '02', sort: 2 }));
    const [first] = store.findDictionary(dictionaryId)?.dictionary.items ?? [];
    const id = required(first, '第一个字典项').id;

    expect(store.saveItem(dictionaryId, item({ sort: -1 }), id)).toBe(false);
    expect(store.saveItem(dictionaryId, item({ sort: 1.5 }), id)).toBe(false);
    expect(store.saveItem(dictionaryId, item({ name: ' ' }), id)).toBe(false);
    expect(store.saveItem(dictionaryId, item({ code: '' }), id)).toBe(false);
    // 改成自己原来的代码不算重复
    expect(store.saveItem(dictionaryId, item({ sort: 3 }), id)).toBe(true);
    expect(store.findDictionary(dictionaryId)?.dictionary.items.map(entry => entry.code)).toEqual(['02', '01']);

    expect(store.removeItem(dictionaryId, id)).toBe(true);
    expect(store.saveItem(dictionaryId, item(), id)).toBe(false);
    expect(store.removeItem(dictionaryId, id)).toBe(false);
  });

  it('删除分类时连同下面的字典一起删除', () => {
    const { store, categoryId, dictionaryId } = setup();

    expect(store.removeCategory(categoryId)).toBe(true);
    expect(store.findDictionary(dictionaryId)).toBeUndefined();
    expect(store.removeCategory(categoryId)).toBe(false);
    expect(store.removeDictionary(dictionaryId)).toBe(false);
  });

  it('换会话时清空，不留给下一个账号', () => {
    const { store, dictionaryId } = setup();

    startSession(createTestJwtExpiringAt(Date.now() + 7_200_000));

    expect(store.categories).toEqual([]);
    expect(store.findDictionary(dictionaryId)).toBeUndefined();
  });
});
