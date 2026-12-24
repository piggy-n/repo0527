import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import type { ResourceLayers } from '../composables/useResourceLayers';
import type { ResourceSymbols } from '../composables/useResourceSymbols';
import { useSelectedItems } from '../composables/useSelectedItems';
import { type LegendEntry, legendEntry } from '../legend';
import { shownYear } from '../resource-layers';
import { symbolKey } from '../resource-symbols';
import { INITIAL_LANDUSE_BROWSE, type LanduseBrowse, LanduseLegend } from './LanduseLegend';
import { LegendSettings } from './LegendSettings';
import { OverlayLegend } from './OverlayLegend';
import { ThemeTabs } from './ThemeTabs';
import { ValueLegend } from './ValueLegend';
import styles from './LayerLegend.module.scss';

/**
 * 按类别配色的图例有子图例可以看，有叠加项的也有叠加项可以看；单一符号、统一配色又没有叠加项的没有，
 * 图层浮层一打开就是样式设置（用户 2026-11-24）
 */
export function hasLegendItems(entry: LegendEntry): boolean {
  return (entry.kind !== 'symbol' && entry.mode === 'classified') || entry.overlays !== undefined;
}

/**
 * 当前图层浮层里一个资源的图例（ADR 0157、0175）：configuring（浮层标题上的样式设置按下）时是样式设置，和右侧"图例"页的
 * 同一个视图，只是没有标题和"返回图例"那一行（再点标题栏的样式设置回到图例，用户 2026-11-25）；否则是图例本身——按类别配色的子图例，点一类进这一类的样式设置；单一符号、统一配色没有内容（符号在标题栏）。
 * 有叠加项的资源在后面列出叠加项（统一配色时也有），点一项进样式设置、聚焦这一项。
 * 浏览状态（搜索）、样式设置里选中的类别按资源保管，换一个资源再换回来时照旧。
 * 按分类过滤着时（ADR 0173）照样列出全部类别，过滤掉的淡显
 */
export const LayerLegend = defineComponent({
  name: 'LayerLegend',
  props: {
    layers: { type: Object as PropType<ResourceLayers>, required: true },
    symbols: { type: Object as PropType<ResourceSymbols>, required: true },
    code: { type: String, required: true },
    /** 选中的是年份子行时是这一年：图例和样式设置都是这一年的（ADR 0195 第 3 节）；资源行不传，改资源的样式 */
    year: { type: Number as PropType<number | undefined>, default: undefined },
    /** 样式设置：浮层标题上的按钮按下 */
    configuring: { type: Boolean, default: false }
  },
  emits: {
    /** 点子图例的一类进样式设置时报 true；回到图例由标题栏的样式设置负责 */
    'update:configuring': (configuring: boolean) => typeof configuring === 'boolean'
  },
  setup(props, { emit }) {
    const selectedItems = useSelectedItems(props.symbols);
    const landuseBrowse = ref<ReadonlyMap<string, LanduseBrowse>>(new Map());
    // 从叠加项进的样式设置：那一块标上 data-settings-focus，页面进设置时把焦点给它；回到图例时清掉
    const focusOverlay = ref<string | null>(null);
    watch(
      () => props.configuring,
      configuring => {
        if (!configuring) {
          focusOverlay.value = null;
        }
      }
    );

    const entry = computed(() => {
      if (props.year !== undefined) {
        return props.layers.legendOf(props.code, props.year);
      }
      const resource = props.layers.state.value.catalog?.resources.get(props.code);
      const display = props.layers.state.value.displays.get(props.code);
      return resource && display
        ? legendEntry(resource, shownYear(display), props.symbols.overrideOf(props.code), display.filter)
        : null;
    });

    // 点子图例的一类：选中它，进样式设置
    const edit = (code: string, item: string) => {
      selectedItems.select(code, item, entry.value?.styleYear);
      focusOverlay.value = null;
      emit('update:configuring', true);
    };

    // 点叠加项：进样式设置、聚焦这一项
    const editOverlay = (id: string) => {
      focusOverlay.value = id;
      emit('update:configuring', true);
    };

    const renderOverlays = (current: LegendEntry) =>
      current.overlays && <OverlayLegend key="overlays" overlays={current.overlays} onEdit={editOverlay} />;

    const renderItems = (current: Exclude<LegendEntry, { kind: 'symbol' }>) => {
      if (current.kind === 'landuse') {
        const browseKey = symbolKey(current.code, current.styleYear);
        return (
          <LanduseLegend
            key="classes"
            code={current.code}
            swatches={current.swatches}
            excluded={current.excluded}
            browse={landuseBrowse.value.get(browseKey) ?? INITIAL_LANDUSE_BROWSE}
            onUpdate:browse={(browse: LanduseBrowse) =>
              (landuseBrowse.value = new Map([...landuseBrowse.value, [browseKey, browse]]))
            }
            onEdit={(item: string) => edit(current.code, item)}
          />
        );
      }
      return (
        <ValueLegend
          key="classes"
          code={current.code}
          values={current.values}
          onEdit={(item: string) => edit(current.code, item)}
        />
      );
    };

    return () => {
      const current = entry.value;
      if (!current) {
        return null;
      }
      if (props.configuring) {
        return (
          <div class={styles.legend}>
            <LegendSettings
              layers={props.layers}
              symbols={props.symbols}
              entry={current}
              heading={false}
              focusOverlay={focusOverlay.value}
              selected={selectedItems.selectedOf(current.code, current.styleYear)}
              onUpdate:selected={(key: string) => selectedItems.select(current.code, key, current.styleYear)}
            />
          </div>
        );
      }
      // 单一符号、统一配色没有子图例，符号已经在标题栏：不在样式设置里时只有叠加项，没有叠加项时没有内容，
      // 浮层只剩标题栏（用户 2026-11-24）
      if (current.kind === 'symbol' || current.mode === 'uniform') {
        return current.overlays ? (
          <div class={styles.legend} data-layer-legend={current.code}>
            {renderOverlays(current)}
          </div>
        ) : null;
      }
      // 登记了专题的资源在子图例最上面一行切换专题；包一层，和子图例的间距同右侧"图例"页
      return (
        <div class={styles.legend} data-layer-legend={current.code}>
          <div>
            {current.themes && (
              <ThemeTabs
                key="themes"
                themes={current.themes}
                theme={current.theme}
                onSelect={(theme: string | undefined) => props.symbols.setTheme(current.code, theme, current.styleYear)}
              />
            )}
            {renderItems(current)}
            {renderOverlays(current)}
          </div>
        </div>
      );
    };
  }
});
