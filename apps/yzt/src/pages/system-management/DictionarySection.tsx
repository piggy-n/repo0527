import { Plus } from '@element-plus/icons-vue';
import { MxPanel } from '@mx/ui';
import { useElementSize } from '@vueuse/core';
import { ElButton, ElEmpty } from 'element-plus';
import { computed, defineComponent, nextTick, onMounted, onScopeDispose, type PropType, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { DictionaryItems } from '@/features/dictionary/components/DictionaryItems';
import { DictionaryNameDialog } from '@/features/dictionary/components/DictionaryNameDialog';
import { DictionaryNav } from '@/features/dictionary/components/DictionaryNav';
import { type DictionaryEditKind, useDictionaryEditor } from '@/features/dictionary/composables/useDictionaryEditor';
import { useSessionStore } from '@/shared/auth/session-store';
import { useDictionaryStore } from '@/shared/dictionary/store';
import { navigate } from '@/shared/router/navigate';
import { RouteName } from '@/shared/router/route-names';
import styles from './DictionarySection.module.scss';

// 两栏需要的正文宽：导航列 320（含内边距和竖线）、字典项区左右内边距 32、表格最小 596
const TWO_COLUMN_MIN_WIDTH = 948;

/**
 * 字典项管理栏目：一张面板，左边导航列找字典，右边是选中字典的字典项（设计见 docs/modules/dictionary.md）。
 * 选中的字典是路由的查询参数 dict，查询配置的"配置字典项"带着它跳过来；换字典时 replace，不在历史记录里多留
 */
export const DictionarySection = defineComponent({
  name: 'DictionarySection',
  props: {
    dictionaryId: { type: String as PropType<string | null>, default: null }
  },
  setup(props) {
    const router = useRouter();
    const session = useSessionStore();
    const store = useDictionaryStore();
    const editor = useDictionaryEditor();
    const nav = ref<{ reveal(id: string): Promise<void>; focusRow(id: string): Promise<void> } | null>(null);
    const items = ref<{ focusBack(): void } | null>(null);
    const body = ref<HTMLElement>();
    const { width } = useElementSize(body);
    // 正文放不下两栏时单栏：没选字典时只有导航，选了只有字典项；量到宽度之前按两栏显示，但不自动选字典
    const single = computed(() => width.value > 0 && width.value < TWO_COLUMN_MIN_WIDTH);
    // 参数里的字典可能已被删除，或刷新后内存里的字典没了，当作没有选中
    const selected = computed(() =>
      props.dictionaryId && store.findDictionary(props.dictionaryId) ? props.dictionaryId : null
    );
    const firstDictionary = computed(
      () => store.categories.find(category => category.dictionaries.length > 0)?.dictionaries[0]?.id ?? null
    );
    let disposed = false;
    onScopeDispose(() => {
      disposed = true;
    });

    // 进行中的换字典：完成前不按旧参数纠正选中，否则删掉选中的字典时，选相邻字典的导航会被"选第一个"顶掉
    let pending: Promise<boolean> | null = null;

    function select(id: string | null): Promise<boolean> {
      const query = id ? { dict: id } : {};
      const current = navigate(router, { name: RouteName.systemManagementDictionaries, query, replace: true });
      pending = current;
      void afterSelect(current);
      return current;
    }

    // 成功以后再看一次；失败（被别的导航顶掉、被守卫拦下）不再纠正，免得一直失败的导航变成循环
    async function afterSelect(current: Promise<boolean>) {
      const done = await current;
      if (pending === current) {
        pending = null;
        if (done) {
          normalize();
        }
      }
    }

    // 没有选中或参数里的字典不在了：两栏选第一个字典，单栏回到导航；量到宽度以后才判断，单栏不自动选。
    // 会话结束时字典 store 会清空：不再纠正地址，免得抢掉去登录页的导航
    function normalize() {
      if (disposed || !session.isActive() || pending || selected.value || width.value === 0) {
        return;
      }
      const target = single.value ? null : firstDictionary.value;
      if (target !== props.dictionaryId) {
        void select(target);
      }
    }
    // 宽度也算进来：挂载时量到的宽度可能被 useElementSize 换目标时清零，等 ResizeObserver 再报
    onMounted(normalize);
    watch([() => props.dictionaryId, selected, width, firstDictionary], normalize);

    // 选字典；单栏时导航随之藏起来，焦点移到"返回"
    async function open(id: string) {
      if ((await select(id)) && single.value) {
        await nextTick();
        items.value?.focusBack();
      }
    }

    function saved(kind: DictionaryEditKind, id: string) {
      // 新增的字典直接选中，接着维护字典项（被搜索滤掉时清空搜索）；新增的分类让它在导航里露出来
      if (kind === 'add-dictionary') {
        void open(id).then(() => nav.value?.reveal(id));
      } else if (kind === 'add-category') {
        void nextTick(() => nav.value?.reveal(id));
      }
    }

    // 删掉了选中的字典：选同分类相邻的字典，没有时选第一个。单栏时导航只在没选字典时出现，不会删到选中的
    function removed(_id: string, neighbor: string | null) {
      void select(neighbor);
    }

    // 单栏的"返回"：回到导航，焦点落到刚才看的字典上
    async function back() {
      const from = selected.value;
      if ((await select(null)) && from) {
        await nextTick();
        await nav.value?.focusRow(from);
      }
    }

    function renderNoCategories() {
      return (
        <ElEmpty key="none" class={styles.empty} imageSize={64} description="暂无字典分类">
          <ElButton type="primary" icon={Plus} onClick={() => editor.open('add-category')}>
            新增分类
          </ElButton>
        </ElEmpty>
      );
    }

    // 有分类但一个字典都没有：两栏放在右栏，单栏放在导航的树下面
    function renderNoDictionaries() {
      return (
        <ElEmpty class={styles.empty} imageSize={64} description="暂无字典">
          <ElButton type="primary" icon={Plus} onClick={() => editor.open('add-dictionary')}>
            新增字典
          </ElButton>
        </ElEmpty>
      );
    }

    function renderMain(current: string | null) {
      if (current) {
        return (
          <DictionaryItems
            ref={items}
            dictionaryId={current}
            compact={single.value}
            onBack={() => void back()}
          />
        );
      }
      return firstDictionary.value ? null : renderNoDictionaries();
    }

    // 导航一直挂着，单栏选了字典时只藏起来：返回时搜索词、收起的分类和滚动位置都还在
    function renderNav(current: string | null) {
      const noDictionaries = single.value && !firstDictionary.value;
      return (
        <div key="nav" class={[styles.navColumn, single.value && current && styles.hidden]}>
          <DictionaryNav
            ref={nav}
            owner={editor}
            selected={current}
            onSelect={id => void open(id)}
            onRemoved={removed}
          >
            {{ after: noDictionaries ? renderNoDictionaries : undefined }}
          </DictionaryNav>
        </div>
      );
    }

    return () => {
      const current = selected.value;
      return (
        <MxPanel headerTone="muted" title="字典项管理" flush>
          <div ref={body} class={[styles.body, single.value && styles.single]}>
            {store.categories.length > 0
              ? [
                renderNav(current),
                (!single.value || current) && (
                  <div key="main" class={styles.mainColumn}>
                    {renderMain(current)}
                  </div>
                )
              ]
              : renderNoCategories()}
          </div>
          <DictionaryNameDialog owner={editor} onSaved={saved} />
        </MxPanel>
      );
    };
  }
});
