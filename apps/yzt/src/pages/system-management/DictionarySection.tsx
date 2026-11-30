import { defineComponent, type PropType } from 'vue';
import { useRouter } from 'vue-router';
import { DictionaryItemPanel } from '@/features/dictionary/components/DictionaryItemPanel';
import { DictionaryTreePanel } from '@/features/dictionary/components/DictionaryTreePanel';
import { useDictionaryStore } from '@/shared/dictionary/store';
import { navigate } from '@/shared/router/navigate';
import { RouteName } from '@/shared/router/route-names';
import styles from './DictionarySection.module.scss';

/**
 * 字典项管理栏目：左边字典分类树，右边选中字典的字典项。选中的字典是路由的查询参数 dict，
 * 查询配置的"配置字典项"带着它跳过来；在树上换字典时 replace，不在历史记录里多留
 */
export const DictionarySection = defineComponent({
  name: 'DictionarySection',
  props: {
    dictionaryId: { type: String as PropType<string | null>, default: null }
  },
  setup(props) {
    const router = useRouter();
    const store = useDictionaryStore();
    // 参数里的字典可能已被删除，或刷新后内存里的字典没了，当作没有选中
    const selected = () => (props.dictionaryId && store.findDictionary(props.dictionaryId) ? props.dictionaryId : null);

    function select(id: string | null) {
      const query = id ? { dict: id } : {};
      void navigate(router, { name: RouteName.systemManagementDictionaries, query, replace: true });
    }

    return () => (
      <div class={styles.root}>
        <DictionaryTreePanel class={styles.tree} selected={selected()} onSelect={select} />
        <DictionaryItemPanel class={styles.items} dictionaryId={selected()} />
      </div>
    );
  }
});
