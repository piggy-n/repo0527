import { reactive, readonly, shallowRef } from 'vue';
import { type DictionaryItem, useDictionaryStore } from '@/shared/dictionary/store';

/** 字典项弹窗的输入；排序清空时是 null，由表单校验拦下 */
export interface DictionaryItemFormModel {
  name: string;
  code: string;
  sort: number | null;
  remark: string;
}

interface FormTarget {
  dictionaryId: string;
  // 修改时是字典项 ID，新增时没有
  itemId?: string;
}

/** 字典项的新增与修改：弹窗的目标和输入在这里，校验规则由组件的表单负责，写入交给字典 store；不渲染、不提示 */
export function useDictionaryItemForm() {
  const store = useDictionaryStore();
  const target = shallowRef<FormTarget | null>(null);
  const form = reactive<DictionaryItemFormModel>({ name: '', code: '', sort: null, remark: '' });

  // 新增时排序默认排在最后
  function nextSort(dictionaryId: string): number {
    const items = store.findDictionary(dictionaryId)?.dictionary.items ?? [];
    return items.reduce((max, item) => Math.max(max, item.sort), 0) + 1;
  }

  function open(dictionaryId: string, item?: DictionaryItem) {
    target.value = { dictionaryId, itemId: item?.id };
    Object.assign(form, {
      name: item?.name ?? '',
      code: item?.code ?? '',
      sort: item?.sort ?? nextSort(dictionaryId),
      remark: item?.remark ?? ''
    });
  }

  function close() {
    target.value = null;
  }

  /** 代码在当前字典里是否已被别的字典项使用 */
  function codeTaken(code: string): boolean {
    const current = target.value;
    return current !== null && store.itemCodeTaken(current.dictionaryId, code, current.itemId);
  }

  /** 成功时关闭弹窗；字典或字典项已被删除、输入不合规则时返回 false */
  function submit(): boolean {
    const current = target.value;
    if (!current || form.sort === null) {
      return false;
    }
    const draft = { name: form.name, code: form.code, sort: form.sort, remark: form.remark };
    if (!store.saveItem(current.dictionaryId, draft, current.itemId)) {
      return false;
    }
    close();
    return true;
  }

  return { target: readonly(target), form, open, close, codeTaken, submit };
}
