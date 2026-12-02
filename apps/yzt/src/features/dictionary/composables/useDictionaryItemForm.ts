import { computed, reactive, readonly, shallowRef } from 'vue';
import { type DictionaryItem, useDictionaryStore } from '@/shared/dictionary/store';

/** 字典项弹窗的输入；排序清空时是 null，由表单校验拦下 */
export interface DictionaryItemFormModel {
  name: string;
  code: string;
  sort: number | null;
  remark: string;
}

// 新增时记上级（null 是一级），修改时记字典项 ID
type FormTarget =
  | { kind: 'add'; dictionaryId: string; parentId: string | null }
  | { kind: 'edit'; dictionaryId: string; itemId: string };

/** 字典项的新增、添加子项与修改：弹窗的目标和输入在这里，校验规则由组件的表单负责，写入交给字典 store；不渲染、不提示 */
export function useDictionaryItemForm() {
  const store = useDictionaryStore();
  const target = shallowRef<FormTarget | null>(null);
  const form = reactive<DictionaryItemFormModel>({ name: '', code: '', sort: null, remark: '' });

  const items = (dictionaryId: string) => store.findDictionary(dictionaryId)?.dictionary.items ?? [];

  /** 添加子项时上级的路径（含上级自己），如"耕地 / 水浇地"；其余情况是空字符串 */
  const parentPath = computed(() => {
    const current = target.value;
    if (current?.kind !== 'add' || current.parentId === null) {
      return '';
    }
    const byId = new Map(items(current.dictionaryId).map(item => [item.id, item]));
    const names: string[] = [];
    for (let item = byId.get(current.parentId); item; item = item.parentId ? byId.get(item.parentId) : undefined) {
      names.unshift(item.name);
    }
    return names.join(' / ');
  });

  // 新增时排序默认排在同级的最后
  function nextSort(dictionaryId: string, parentId: string | null): number {
    const siblings = items(dictionaryId).filter(item => item.parentId === parentId);
    return siblings.reduce((max, item) => Math.max(max, item.sort), 0) + 1;
  }

  /** 新增字典项；parentId 是上级，不传是一级 */
  function openAdd(dictionaryId: string, parentId: string | null = null) {
    target.value = { kind: 'add', dictionaryId, parentId };
    Object.assign(form, { name: '', code: '', sort: nextSort(dictionaryId, parentId), remark: '' });
  }

  function openEdit(dictionaryId: string, item: DictionaryItem) {
    target.value = { kind: 'edit', dictionaryId, itemId: item.id };
    Object.assign(form, { name: item.name, code: item.code, sort: item.sort, remark: item.remark });
  }

  function close() {
    target.value = null;
  }

  /** 代码在当前字典里是否已被别的字典项使用 */
  function codeTaken(code: string): boolean {
    const current = target.value;
    const exceptId = current?.kind === 'edit' ? current.itemId : undefined;
    return current !== null && store.itemCodeTaken(current.dictionaryId, code, exceptId);
  }

  /** 成功时关闭弹窗；字典、上级或字典项已被删除，输入不合规则时返回 false */
  function submit(): boolean {
    const current = target.value;
    if (!current || form.sort === null) {
      return false;
    }
    const draft = { name: form.name, code: form.code, sort: form.sort, remark: form.remark };
    const saved =
      current.kind === 'add'
        ? store.addItem(current.dictionaryId, draft, current.parentId) !== null
        : store.updateItem(current.dictionaryId, current.itemId, draft);
    if (!saved) {
      return false;
    }
    close();
    return true;
  }

  return { target: readonly(target), form, parentPath, openAdd, openEdit, close, codeTaken, submit };
}
