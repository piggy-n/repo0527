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

  it('字典项同级按排序显示，排序相同时保持加入的先后；代码在整个字典（所有级）里不能重复', () => {
    const { store, dictionaryId } = setup();

    const farmland = required(store.addItem(dictionaryId, item({ name: ' 耕地 ', code: ' 01 ', remark: ' 一级类 ' })), '耕地');
    expect(store.addItem(dictionaryId, item({ name: '水浇地', code: '0102', sort: 2 }), farmland)).not.toBeNull();
    expect(store.addItem(dictionaryId, item({ name: '水田', code: '0101', sort: 1 }), farmland)).not.toBeNull();
    expect(store.addItem(dictionaryId, item({ name: '旱地', code: '0103', sort: 2 }), farmland)).not.toBeNull();
    // 一级的代码在下级里也不能用
    expect(store.addItem(dictionaryId, item({ name: '重复', code: '01' }), farmland)).toBeNull();
    expect(store.addItem(dictionaryId, item({ name: '重复', code: '0101' }))).toBeNull();

    const items = store.findDictionary(dictionaryId)?.dictionary.items ?? [];
    expect(items.map(({ name, code, remark, parentId }) => [name, code, remark, parentId])).toEqual([
      ['耕地', '01', '一级类', null],
      ['水田', '0101', '', farmland],
      ['水浇地', '0102', '', farmland],
      ['旱地', '0103', '', farmland]
    ]);
  });

  it('最多三级：三级下面、不存在的上级都不能添加', () => {
    const { store, dictionaryId } = setup();
    const first = required(store.addItem(dictionaryId, item({ code: '01' })), '一级');
    const second = required(store.addItem(dictionaryId, item({ code: '0102' }), first), '二级');
    const third = required(store.addItem(dictionaryId, item({ code: '010201' }), second), '三级');

    expect(store.addItem(dictionaryId, item({ code: '01020101' }), third)).toBeNull();
    expect(store.addItem(dictionaryId, item({ code: '09' }), 'missing')).toBeNull();
    expect(store.findDictionary(dictionaryId)?.dictionary.items).toHaveLength(3);
  });

  it('修改字典项后重新排序、上级不变；排序不是非负整数、名称或代码为空、已删除的项都不能保存', () => {
    const { store, dictionaryId } = setup();
    const id = required(store.addItem(dictionaryId, item({ name: '耕地', code: '01', sort: 1 })), '耕地');
    store.addItem(dictionaryId, item({ name: '园地', code: '02', sort: 2 }));
    const child = required(store.addItem(dictionaryId, item({ name: '水田', code: '0101', sort: 1 }), id), '水田');

    expect(store.updateItem(dictionaryId, id, item({ sort: -1 }))).toBe(false);
    expect(store.updateItem(dictionaryId, id, item({ sort: 1.5 }))).toBe(false);
    expect(store.updateItem(dictionaryId, id, item({ name: ' ' }))).toBe(false);
    expect(store.updateItem(dictionaryId, id, item({ code: '' }))).toBe(false);
    expect(store.updateItem(dictionaryId, id, item({ code: '0101' }))).toBe(false);
    // 改成自己原来的代码不算重复
    expect(store.updateItem(dictionaryId, id, item({ sort: 3 }))).toBe(true);
    expect(store.updateItem(dictionaryId, child, item({ name: '水田', code: '0101', sort: 5 }))).toBe(true);
    expect(store.findDictionary(dictionaryId)?.dictionary.items.map(entry => [entry.code, entry.parentId])).toEqual([
      ['02', null],
      ['01', null],
      ['0101', id]
    ]);

    expect(store.removeItem(dictionaryId, child)).toBe(true);
    expect(store.updateItem(dictionaryId, child, item({ code: '0101' }))).toBe(false);
    expect(store.removeItem(dictionaryId, child)).toBe(false);
  });

  it('删除字典项时连同全部下级一起删除，别的不动', () => {
    const { store, dictionaryId } = setup();
    const farmland = required(store.addItem(dictionaryId, item({ name: '耕地', code: '01' })), '耕地');
    const irrigated = required(store.addItem(dictionaryId, item({ name: '水浇地', code: '0102' }), farmland), '水浇地');
    store.addItem(dictionaryId, item({ name: '渠灌地', code: '010201' }), irrigated);
    store.addItem(dictionaryId, item({ name: '旱地', code: '0103', sort: 2 }), farmland);
    store.addItem(dictionaryId, item({ name: '林地', code: '03', sort: 2 }));

    expect(store.removeItem(dictionaryId, irrigated)).toBe(true);
    expect(store.findDictionary(dictionaryId)?.dictionary.items.map(entry => entry.name)).toEqual([
      '耕地',
      '旱地',
      '林地'
    ]);
    expect(store.removeItem(dictionaryId, farmland)).toBe(true);
    expect(store.findDictionary(dictionaryId)?.dictionary.items.map(entry => entry.name)).toEqual(['林地']);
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
