import { ref } from 'vue';
import type { ResourceSymbols } from './useResourceSymbols';

// 选中的一类和选它时的专题
interface SelectedItem {
  readonly theme: string | undefined;
  readonly item: string;
}

/**
 * 样式设置里选中的类别，按资源记，同时记下选的时候是哪个专题：右侧"图例"页和图层的图例浮层各记一份，
 * 在一处切了专题，另一处记的类别属于原来的专题，不再算数，进样式设置时是新专题的第一类
 */
export function useSelectedItems(symbols: Pick<ResourceSymbols, 'themeOf'>) {
  const selected = ref<ReadonlyMap<string, SelectedItem>>(new Map());
  return {
    select(code: string, item: string) {
      selected.value = new Map([...selected.value, [code, { theme: symbols.themeOf(code), item }]]);
    },
    selectedOf(code: string): string | undefined {
      const current = selected.value.get(code);
      return current && current.theme === symbols.themeOf(code) ? current.item : undefined;
    }
  };
}
