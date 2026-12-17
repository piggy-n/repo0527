import type { ViewKind } from '@mx/map-core';
import { computed, type ComputedRef, type MaybeRefOrGetter, type ShallowRef, shallowReadonly, shallowRef, toValue } from 'vue';
import {
  LABEL_FONT_NAMES,
  LABEL_HALO_WIDTHS,
  LABEL_SIZES,
  LABEL_ZOOM_RANGE,
  type LabelColorField
} from '@/shared/map/label-style';
import type { Resource, ResourceCatalog } from '@/shared/resource-catalog/catalog';
import type { PreferenceScope } from '@/shared/storage/preference-scope';
import { usePreference } from '@/shared/storage/use-preference';
import { classItems } from '../classification';
import { labelFieldsOf } from '../label-fields';
import {
  type LabelOverride,
  nextLabelOverride,
  PLACEMENTS_OF,
  type ResourceLabel
} from '../labels';
import { POINT_SHAPES } from '../point-shapes';
import type { YearOverrideOf } from '../resource-layers';
import {
  codeOfKey,
  compactTarget,
  effectiveOverride,
  fromStoredSymbols,
  isYearKey,
  pruneOverride,
  RESOURCE_SYMBOLS_PREFERENCE,
  RESOURCE_SYMBOLS_VERSION,
  RESOURCE_YEAR_SYMBOLS_PREFERENCE,
  RESOURCE_YEAR_SYMBOLS_VERSION,
  type ResourceSymbolOverride,
  sameTarget,
  storedSymbolsSchema,
  symbolKey,
  type SymbolMode,
  type SymbolOverrideOf,
  type SymbolOverrides,
  type SymbolPreview,
  type SymbolTarget,
  targetOverride,
  toStoredSymbols,
  withoutYearOutline,
  withTargetOverride,
  withYearOutlinePatch,
  yearBaseOverride,
  yearOutlineOverrideOf
} from '../resource-symbols';
import {
  activeTheme,
  classDefaultSymbol,
  defaultLabel,
  defaultSymbol,
  defaultSymbolMode,
  fixedModeOf,
  overlayDefaultSymbol,
  resourceLabel,
  resourceStyle,
  symbolModeOf,
  themeStyle
} from '../style-registry';
import {
  DEFAULT_YEAR_OUTLINE,
  resolveYearOutline,
  type YearOutline,
  type YearOutlineOverride,
  yearColor
} from '../year-styles';
import {
  COLOR_FIELDS,
  type ColorField,
  colorOf,
  FILL_STYLES,
  LINE_DASHES,
  nextOverride,
  normalizeColor,
  normalizeSize,
  POINT_STROKE_WIDTHS,
  type ResourceSymbol,
  resolveSymbol,
  SIZE_REFERENCES,
  type SizeKind,
  SYMBOL_FIELDS,
  type SymbolField,
  type SymbolOverride,
  type SymbolSize
} from '../symbols';
import { OVERLAY_FIELDS, valueOverlaysOf } from '../value-overlays';

/** 资源图层的符号（ADR 0044 第 5 节）：页面把它交给 useResourceLayers 一起推导，图例通过 props 拿到它编辑 */
export interface ResourceSymbols {
  /** 确认过的覆盖，按资源（键 code）和单独改过的年份（键 code@year，ADR 0195 第 3 节）；只记和默认不同的部分 */
  readonly overrides: ComputedRef<SymbolOverrides>;
  /** 拖动取色时的临时预览，同一时间只有一个 */
  readonly preview: Readonly<ShallowRef<SymbolPreview | null>>;
  /** 推导用的覆盖：确认的覆盖再叠加预览 */
  readonly overrideOf: SymbolOverrideOf;
  /** 单独改过的一年推导用的覆盖，叠加预览；没改过（跟着资源）时为 undefined */
  readonly yearOverrideOf: YearOverrideOf;
  /**
   * 按属性配色的资源的样式方式，按维度固定的按当前维度；目录里没有、不按属性配色的资源为 null。
   * 下面带 year 的操作改这一年，不带的改资源
   */
  readonly modeOf: (code: string, year?: number) => SymbolMode | null;
  /**
   * 确认过的符号（不含预览），编辑器按它显示，取色器拖动中的颜色由取色器自己显示；
   * 目录里没有的资源、规则里没有的取值为 null
   */
  readonly symbolOf: (target: SymbolTarget) => ResourceSymbol | null;
  /** 改目标的字段并保存；参数不合法时抛错，同时清掉这个目标的预览 */
  readonly setSymbol: (target: SymbolTarget, patch: SymbolOverride) => void;
  /** 拖动取色时的预览，不保存；和确认的颜色相同时清掉这个字段的预览；颜色解析不了、这个几何没有该字段时抛错 */
  readonly previewColor: (target: SymbolTarget, field: ColorField, color: string) => void;
  /** 丢弃这个目标的预览（编辑器卸载、换了目标）；预览已经属于别的目标时不动 */
  readonly clearPreview: (target: SymbolTarget) => void;
  /** 切换按属性配色的资源的样式方式，两种方式的覆盖都保留；不是按属性配色、样式方式按维度固定的资源时抛错 */
  readonly setMode: (code: string, mode: SymbolMode, year?: number) => void;
  /** 当前专题；基本专题、没登记专题的资源为 undefined */
  readonly themeOf: (code: string, year?: number) => string | undefined;
  /**
   * 切换专题（undefined 是基本专题），各专题的覆盖都保留，清掉这个资源的取色预览；不是按属性配色的资源、
   * 登记里没有这个专题时抛错
   */
  readonly setTheme: (code: string, theme: string | undefined, year?: number) => void;
  /** 恢复一个目标的默认符号 */
  readonly resetSymbol: (target: SymbolTarget) => void;
  /** 恢复一个叠加项的默认：描边和徽标一起 */
  readonly resetOverlay: (code: string, overlay: string, year?: number) => void;
  /** 恢复一个资源的全部默认：样式方式、专题、统一样式、各专题的取值和叠加项，单独改过的年份也回到跟着资源 */
  readonly resetResource: (code: string) => void;
  /** 恢复这一年的默认：删掉这一年的覆盖和单独的年份轮廓，回到跟着资源 */
  readonly resetYear: (code: string, year: number) => void;
  /** 恢复全部资源的默认 */
  readonly resetAll: () => void;
  /**
   * 资源的符号有没有覆盖（选了统一样式、别的专题、改了叠加项、年份轮廓、单独改过哪一年都算），图例的"改过符号"按它；
   * 只改了标注不算，标注在标注编辑器里恢复（ADR 0160）。带 year 时是这一年有没有单独改过（本体或年份轮廓）
   */
  readonly isCustomized: (code: string, year?: number) => boolean;
  /**
   * 图例行尾的样式设置要不要标"改过"（current-map-reference.md 的"图例的浏览与编辑"）：不带 year 同 isCustomized；
   * 带 year 时是这一年的样式设置里有没有改过的：这一年单独改过，或者资源本身改过（没单独改的年份跟着它）
   */
  readonly isEdited: (code: string, year?: number) => boolean;
  /** 目标有没有覆盖 */
  readonly hasOverride: (target: SymbolTarget) => boolean;
  /**
   * 确认过的标注（ADR 0160，不含预览），标注编辑器按它显示；目录里没有、没有登记标注字段的资源为 null。
   * 标注的样式存在资源的覆盖里，跟着"恢复默认"和发布的默认符号走
   */
  readonly labelOf: (code: string) => ResourceLabel | null;
  /** 改标注并保存；参数不合法时抛错，同时清掉这个资源标注的预览 */
  readonly setLabel: (code: string, patch: LabelOverride) => void;
  /** 拖动取色时的标注颜色预览，不保存；和确认的颜色相同时清掉预览；颜色解析不了、资源没有标注时抛错 */
  readonly previewLabelColor: (code: string, field: LabelColorField, color: string) => void;
  /** 丢弃这个资源标注的预览（编辑器卸载、换了资源） */
  readonly clearLabelPreview: (code: string) => void;
  /** 恢复这个资源的默认标注 */
  readonly resetLabel: (code: string) => void;
  /** 标注有没有覆盖 */
  readonly hasLabelOverride: (code: string) => boolean;
  /**
   * 年份轮廓（ADR 0196、0197）：叠加覆盖后确认过的设置（不含预览）；year 不传时是资源的，传了时是这一年用的
   * （单独设过的用自己的，没有时跟着资源）
   */
  readonly yearOutlineOf: (code: string, year?: number) => YearOutline;
  /**
   * 改年份轮廓并保存，和默认相同的项不记；year 传了时只改这一年（第一次改时从这一年当前的样子起步）。
   * 颜色解析不了、目录里没有这个资源时抛错；同时清掉这个资源轮廓颜色的预览
   */
  readonly setYearOutline: (code: string, patch: YearOutlineOverride, year?: number) => void;
  /** 恢复年份轮廓的默认（不画）；year 传了时只恢复这一年，这一年仍单独设置、不回到跟着资源 */
  readonly resetYearOutline: (code: string, year?: number) => void;
  /** 年份轮廓和默认不同（"恢复年份轮廓的默认"能不能点）；year 传了时看这一年用的，跟着资源的也算 */
  readonly hasYearOutlineOverride: (code: string, year?: number) => boolean;
  /** 拖动取色时轮廓颜色的预览，不保存；和确认的颜色相同时清掉预览；颜色解析不了时抛错 */
  readonly previewYearOutlineColor: (code: string, color: string, year?: number) => void;
  /** 丢弃这个资源轮廓颜色的预览（编辑器卸载、换了目标） */
  readonly clearYearOutlinePreview: (code: string) => void;
}

const isEmptyRecord = (record: object | undefined) => !record || Object.keys(record).length === 0;

// 轮廓颜色规范化；解析不了时抛错
function outlineColor(color: string): string {
  const normalized = normalizeColor(color);
  if (normalized === null) {
    throw new Error(`年份轮廓的颜色解析不了：${color}`);
  }
  return normalized;
}

// 拖动取色时轮廓颜色的预览：资源或它的一年
interface YearOutlinePreview {
  readonly code: string;
  readonly year: number | undefined;
  readonly color: string;
}

export interface ResourceSymbolsOptions {
  /** 资源目录，通常是 useResourceCatalogQuery 的 data */
  readonly catalog: MaybeRefOrGetter<ResourceCatalog | undefined>;
  /** 页面提供时按用户保存（ADR 0042）；不提供时不读不写 */
  readonly preferences?: PreferenceScope | null;
  /** 当前的维度：样式方式按维度固定的资源（classifiedInScene）按它取；默认二维 */
  readonly dimension?: MaybeRefOrGetter<ViewKind>;
}

const STROKE_WIDTHS: readonly number[] = POINT_STROKE_WIDTHS;
const LABEL_SIZE_VALUES: readonly number[] = LABEL_SIZES;
const LABEL_HALO_VALUES: readonly number[] = LABEL_HALO_WIDTHS;

// 拖动取色时标注颜色的临时预览，同符号的预览（ADR 0044 第 6 节）
interface LabelPreview {
  readonly code: string;
  readonly field: LabelColorField;
  readonly color: string;
}

const isZoom = (value: number) =>
  Number.isInteger(value) && value >= LABEL_ZOOM_RANGE.min && value <= LABEL_ZOOM_RANGE.max;

// 标注的改动按资源校验（界面先校验，这里是最后一道）；合并后最小级别不能比最大级别大
function checkLabelPatch(resource: Resource, current: ResourceLabel, patch: LabelOverride): void {
  const { field, font, size, color, haloColor, haloWidth, placement, minzoom, maxzoom } = patch;
  if (field !== undefined && !labelFieldsOf(resource.code).some(option => option.field === field)) {
    throw new Error(`资源 ${resource.code} 的标注没有字段 ${field}`);
  }
  if (font !== undefined && !LABEL_FONT_NAMES.includes(font)) {
    throw new Error(`没有字体 ${font}`);
  }
  if (size !== undefined && !LABEL_SIZE_VALUES.includes(size)) {
    throw new RangeError(`字号只能是 ${LABEL_SIZES.join('、')}，收到 ${size}`);
  }
  if (haloWidth !== undefined && !LABEL_HALO_VALUES.includes(haloWidth)) {
    throw new RangeError(`描边宽度只能是 ${LABEL_HALO_WIDTHS.join('、')}，收到 ${haloWidth}`);
  }
  for (const value of [color, haloColor]) {
    if (value !== undefined && normalizeColor(value) === null) {
      throw new Error(`不是颜色：${value}`);
    }
  }
  if (placement !== undefined && !PLACEMENTS_OF[resource.geometry].includes(placement)) {
    throw new Error(`资源 ${resource.code} 的标注不能放在${placement}`);
  }
  const from = minzoom ?? current.minzoom;
  const to = maxzoom ?? current.maxzoom;
  if (!isZoom(from) || !isZoom(to) || from > to) {
    const { min, max } = LABEL_ZOOM_RANGE;
    throw new RangeError(`显示级别应是 ${min}～${max} 之间的整数、从小到大，收到 ${from}～${to}`);
  }
}

// 自定义大小按步长取整，越界时抛错
function requireSize(kind: SizeKind, size: SymbolSize): SymbolSize {
  const normalized = normalizeSize(kind, size);
  if (normalized === null) {
    const { min, max } = SIZE_REFERENCES[kind];
    throw new RangeError(`大小只能是 ${min}～${max}，收到 ${size}`);
  }
  return normalized;
}

// 改动按目标能调的字段（几何的，或者叠加项这个部分的）校验、自定义大小取整；不合法时抛错（界面先校验，这里是最后一道）。
// 颜色由 nextOverride 规范化
function checkedPatch({ resource, fields }: ResolvedTarget, patch: SymbolOverride): SymbolOverride {
  const allowed: readonly string[] = fields;
  const unknown = Object.keys(patch).find(field => !allowed.includes(field));
  if (unknown) {
    throw new Error(`资源 ${resource.code} 的这个符号没有 ${unknown}`);
  }
  for (const field of COLOR_FIELDS) {
    const value = patch[field];
    if (value !== undefined && normalizeColor(value) === null) {
      throw new Error(`${field} 不是颜色：${value}`);
    }
  }
  if (patch.strokeWidth !== undefined && !STROKE_WIDTHS.includes(patch.strokeWidth)) {
    throw new RangeError(`描边宽度只能是 ${STROKE_WIDTHS.join('、')}，收到 ${patch.strokeWidth}`);
  }
  for (const dash of [patch.dash, patch.outlineDash]) {
    if (dash !== undefined && !Object.hasOwn(LINE_DASHES, dash)) {
      throw new Error(`没有线型 ${dash}`);
    }
  }
  if (patch.fillStyle !== undefined && !Object.hasOwn(FILL_STYLES, patch.fillStyle)) {
    throw new Error(`没有填充方式 ${patch.fillStyle}`);
  }
  if (patch.shape !== undefined && !Object.hasOwn(POINT_SHAPES, patch.shape)) {
    throw new Error(`没有形状 ${patch.shape}`);
  }
  return {
    ...patch,
    ...(patch.size === undefined ? {} : { size: requireSize('circle', patch.size) }),
    ...(patch.width === undefined ? {} : { width: requireSize('line', patch.width) }),
    ...(patch.outlineWidth === undefined ? {} : { outlineWidth: requireSize('outline', patch.outlineWidth) })
  };
}

const sameOverride = (a: ResourceSymbolOverride | undefined, b: ResourceSymbolOverride | undefined) =>
  JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

// 用户没调过时的样式方式，整理覆盖时用它判断要不要记下选的方式（ADR 0154）；键可以带年份
const defaultModeOf = (key: string) => defaultSymbolMode(resourceStyle(codeOfKey(key)));

// 目标对应的资源、默认符号和能调的字段
interface ResolvedTarget {
  readonly resource: Resource;
  readonly defaults: ResourceSymbol;
  readonly fields: readonly SymbolField[];
}

/** 创建资源图层的符号拥有者，在 provideMap 所在组件的 setup 中调用；存下的覆盖读到后替换一次 */
export function useResourceSymbols(options: ResourceSymbolsOptions): ResourceSymbols {
  // 资源的覆盖和按年份的覆盖各一张表、各存一项偏好：一项读回来时不能让另一项的快照变（会被当成读回之前改过、放弃恢复）
  const resourcePart = shallowRef<SymbolOverrides>(new Map());
  const yearPart = shallowRef<SymbolOverrides>(new Map());
  const partFor = (key: string) => (isYearKey(key) ? yearPart : resourcePart);
  const overrides = computed((): SymbolOverrides => new Map([...resourcePart.value, ...yearPart.value]));
  const preview = shallowRef<SymbolPreview | null>(null);
  const labelPreview = shallowRef<LabelPreview | null>(null);
  const outlinePreview = shallowRef<YearOutlinePreview | null>(null);
  const resources = computed(() => toValue(options.catalog)?.resources);

  if (options.preferences) {
    usePreference(options.preferences, {
      name: RESOURCE_SYMBOLS_PREFERENCE,
      version: RESOURCE_SYMBOLS_VERSION,
      schema: storedSymbolsSchema,
      snapshot: () => toStoredSymbols(resourcePart.value),
      restore: stored => {
        if (stored) {
          resourcePart.value = new Map([...fromStoredSymbols(stored, defaultModeOf)].filter(([key]) => !isYearKey(key)));
        }
      }
    });
    usePreference(options.preferences, {
      name: RESOURCE_YEAR_SYMBOLS_PREFERENCE,
      version: RESOURCE_YEAR_SYMBOLS_VERSION,
      schema: storedSymbolsSchema,
      snapshot: () => toStoredSymbols(yearPart.value),
      restore: stored => {
        if (stored) {
          // 改回全部默认的一年存的是空对象，照样留着：这一年仍是单独改过的
          const entries = Object.entries(stored)
            .filter(([key]) => isYearKey(key))
            .map(([key, value]) => [key, pruneOverride(value, defaultModeOf(key)) ?? {}] as const);
          yearPart.value = new Map(entries);
        }
      }
    });
  }

  // 目标确认过的覆盖：单独改过的一年用它自己的，没改过的一年从资源的抄一份作起点
  const committedOverride = (code: string, year?: number): ResourceSymbolOverride | undefined => {
    const own = overrides.value.get(symbolKey(code, year));
    return own ?? (year === undefined ? undefined : yearBaseOverride(overrides.value.get(code)));
  };

  // 统一样式对任何资源都有；取值只属于按属性配色的资源，键要在这个专题规则的取值里；
  // 叠加项要在登记里，资源的几何画得出这个部分
  const resolveTarget = (target: SymbolTarget): ResolvedTarget | null => {
    const { code } = target;
    const resource = resources.value?.get(code);
    if (!resource) {
      return null;
    }
    if (target.overlay !== undefined) {
      const { overlay: id, part } = target;
      const overlay = valueOverlaysOf(code).find(entry => entry.id === id);
      const defaults = overlay && overlayDefaultSymbol(resource, overlay, part, resourceStyle(code));
      return defaults ? { resource, defaults, fields: OVERLAY_FIELDS[part] } : null;
    }
    const { item, theme } = target;
    const fields = SYMBOL_FIELDS[resource.geometry];
    if (item === undefined) {
      return { resource, defaults: defaultSymbol(resource), fields };
    }
    const style = themeStyle(resourceStyle(code), theme);
    const rule = style?.color;
    const classItem = rule && classItems(rule).find(entry => entry.key === item);
    return style && classItem ? { resource, defaults: classDefaultSymbol(resource, classItem, style), fields } : null;
  };

  const requireTarget = (target: SymbolTarget): ResolvedTarget => {
    const resolved = resolveTarget(target);
    if (!resolved) {
      const what = target.overlay === undefined ? `取值 ${target.item}` : `叠加项 ${target.overlay} 的 ${target.part}`;
      throw new Error(`资源 ${target.code} 不在目录里，或者没有${what}`);
    }
    return resolved;
  };

  const committedSymbol = ({ defaults }: ResolvedTarget, target: SymbolTarget) =>
    resolveSymbol(defaults, targetOverride(committedOverride(target.code, target.year), target));

  // 写回一个键；按年份的改成全部默认时留一个空对象（这一年仍是单独改过的，不回到跟着资源）
  const replace = (key: string, next: ResourceSymbolOverride | undefined) => {
    const part = partFor(key);
    const current = part.value;
    const stored = next ?? (isYearKey(key) ? {} : undefined);
    if (current.has(key) === (stored !== undefined) && sameOverride(current.get(key), stored)) {
      return;
    }
    const map = new Map(current);
    if (stored) {
      map.set(key, stored);
    } else {
      map.delete(key);
    }
    part.value = map;
  };

  // 资源本身的符号改过（标注不算；各年单独的年份轮廓也不算，它们只管那一年）
  const resourceCustomized = (code: string) => {
    const { uniform, mode, items, theme, themes, overlays, yearOutline } = resourcePart.value.get(code) ?? {};
    return Boolean(uniform ?? mode ?? items ?? theme ?? themes ?? overlays ?? yearOutline);
  };
  // 这一年单独改过：本体或年份轮廓
  const yearCustomized = (code: string, year: number) =>
    yearPart.value.has(symbolKey(code, year)) || resourcePart.value.get(code)?.yearOutlines?.[String(year)] !== undefined;
  const customizedWithYears = (code: string) =>
    resourceCustomized(code) ||
    !isEmptyRecord(resourcePart.value.get(code)?.yearOutlines) ||
    [...yearPart.value.keys()].some(key => codeOfKey(key) === code);

  // 删掉一些键（恢复资源、恢复一年）
  const removeKeys = (matches: (key: string) => boolean) => {
    for (const part of [resourcePart, yearPart]) {
      if ([...part.value.keys()].some(matches)) {
        part.value = new Map([...part.value].filter(([key]) => !matches(key)));
      }
    }
  };

  const clearPreviewIf = (matches: (current: SymbolPreview) => boolean) => {
    if (preview.value && matches(preview.value)) {
      preview.value = null;
    }
  };

  const setSymbol = (target: SymbolTarget, patch: SymbolOverride) => {
    const resolved = requireTarget(target);
    const current = committedOverride(target.code, target.year);
    const next = nextOverride(resolved.defaults, targetOverride(current, target), checkedPatch(resolved, patch));
    clearPreviewIf(previewing => sameTarget(previewing, target));
    replace(symbolKey(target.code, target.year), withTargetOverride(current, target, next, defaultModeOf(target.code)));
  };

  const previewColor = (target: SymbolTarget, field: ColorField, color: string) => {
    const resolved = requireTarget(target);
    if (!resolved.fields.includes(field)) {
      throw new Error(`资源 ${target.code} 的这个符号没有 ${field}`);
    }
    const normalized = normalizeColor(color);
    if (normalized === null) {
      throw new Error(`${field} 不是颜色：${color}`);
    }
    // 取色器取消（Esc、点外面、失焦）时把颜色重置回确认的值并再报一次，打开时也会报一次换了写法的确认值（ADR 0044 第 6 节）
    const committed = colorOf(committedSymbol(resolved, target), field);
    if (committed !== undefined && normalizeColor(committed) === normalized) {
      clearPreviewIf(previewing => sameTarget(previewing, target) && previewing.field === field);
      return;
    }
    preview.value = { ...compactTarget(target), field, color: normalized };
  };

  // 确认过的标注；目录里没有、没有登记标注字段时为 null
  const committedLabel = (code: string) => {
    const resource = resources.value?.get(code);
    return resource ? resourceLabel(resource, overrides.value.get(code)) : null;
  };

  const clearLabelPreviewOf = (code: string) => {
    if (labelPreview.value?.code === code) {
      labelPreview.value = null;
    }
  };

  const setLabel = (code: string, patch: LabelOverride) => {
    const resource = resources.value?.get(code);
    const defaults = resource && defaultLabel(resource);
    const current = committedLabel(code);
    if (!resource || !defaults || !current) {
      throw new Error(`资源 ${code} 不在目录里，或者没有可标注的字段`);
    }
    checkLabelPatch(resource, current, patch);
    const override = overrides.value.get(code);
    const label = nextLabelOverride(defaults, override?.label, patch);
    clearLabelPreviewOf(code);
    replace(code, pruneOverride({ ...override, label }, defaultModeOf(code)));
  };

  const previewLabelColor = (code: string, field: LabelColorField, color: string) => {
    const current = committedLabel(code);
    if (!current) {
      throw new Error(`资源 ${code} 不在目录里，或者没有可标注的字段`);
    }
    const normalized = normalizeColor(color);
    if (normalized === null) {
      throw new Error(`${field} 不是颜色：${color}`);
    }
    // 取色器取消时把颜色重置回确认的值并再报一次（ADR 0044 第 6 节）
    if (normalizeColor(current[field]) === normalized) {
      if (labelPreview.value?.code === code && labelPreview.value.field === field) {
        labelPreview.value = null;
      }
      return;
    }
    labelPreview.value = { code, field, color: normalized };
  };

  // 样式方式按维度固定的资源：方式写成当前维度的，只用来推导，不存进覆盖
  const withFixedMode = (code: string, override: ResourceSymbolOverride | undefined) => {
    const mode = fixedModeOf(resourceStyle(code), toValue(options.dimension) ?? '2d');
    return mode ? { ...override, mode } : override;
  };

  // 推导用的覆盖：符号的预览之外，再叠加标注颜色的预览
  const overrideOf: SymbolOverrideOf = code => {
    const override = withFixedMode(
      code,
      effectiveOverride(overrides.value, preview.value, code, defaultModeOf(code))
    );
    const previewing = labelPreview.value;
    const color: Partial<Record<LabelColorField, string>> =
      previewing?.code === code ? { [previewing.field]: previewing.color } : {};
    const labeled = previewing?.code === code ? { ...override, label: { ...override?.label, ...color } } : override;
    const outline = outlinePreview.value;
    return outline?.code === code ? withYearOutlinePatch(labeled, outline.year, { color: outline.color }) : labeled;
  };

  const clearYearOutlinePreview = (code: string) => {
    if (outlinePreview.value?.code === code) {
      outlinePreview.value = null;
    }
  };
  // 确认过的年份轮廓
  const committedYearOutline = (code: string, year?: number) =>
    resolveYearOutline(yearOutlineOverrideOf(resourcePart.value.get(code), year));
  const writeYearOutline = (code: string, year: number | undefined, patch: YearOutlineOverride, reset: boolean) => {
    if (!resources.value?.has(code)) {
      throw new Error(`资源 ${code} 不在目录里`);
    }
    clearYearOutlinePreview(code);
    const next = withYearOutlinePatch(resourcePart.value.get(code), year, patch, reset);
    replace(code, pruneOverride(next, defaultModeOf(code)));
  };


  // 单独改过的一年，或者正在预览这一年时（还没改过，从资源的抄一份再叠预览）
  const yearOverrideOf: YearOverrideOf = (code, year) => {
    const key = symbolKey(code, year);
    const previewing = preview.value;
    const touched = previewing?.code === code && previewing.year === year;
    if (!overrides.value.has(key) && !touched) {
      return undefined;
    }
    const committed = committedOverride(code, year);
    return withFixedMode(code, effectiveOverride(overrides.value, previewing, key, defaultModeOf(code), committed)) ?? {};
  };

  const setMode = (code: string, mode: SymbolMode, year?: number) => {
    if (!resources.value?.has(code) || !resourceStyle(code).color) {
      throw new Error(`资源 ${code} 不在目录里，或者不按属性配色`);
    }
    if (resourceStyle(code).classifiedInScene) {
      throw new Error(`资源 ${code} 的样式方式按维度固定，不能切换`);
    }
    clearPreviewIf(previewing => previewing.code === code && previewing.year === year);
    replace(symbolKey(code, year), pruneOverride({ ...committedOverride(code, year), mode }, defaultModeOf(code)));
  };

  const setTheme = (code: string, theme: string | undefined, year?: number) => {
    const style = resourceStyle(code);
    if (!resources.value?.has(code) || !style.color) {
      throw new Error(`资源 ${code} 不在目录里，或者不按属性配色`);
    }
    if (!themeStyle(style, theme)) {
      throw new Error(`资源 ${code} 没有专题 ${theme}`);
    }
    clearPreviewIf(previewing => previewing.code === code && previewing.year === year);
    replace(symbolKey(code, year), pruneOverride({ ...committedOverride(code, year), theme }, defaultModeOf(code)));
  };

  return {
    overrides,
    preview: shallowReadonly(preview),
    overrideOf,
    yearOverrideOf,
    modeOf: (code, year) => {
      const style = resourceStyle(code);
      return resources.value?.has(code) && style.color
        ? symbolModeOf(style, withFixedMode(code, committedOverride(code, year)))
        : null;
    },
    symbolOf: target => {
      const resolved = resolveTarget(target);
      return resolved ? committedSymbol(resolved, target) : null;
    },
    setSymbol,
    previewColor,
    clearPreview: target => {
      clearPreviewIf(previewing => sameTarget(previewing, target));
    },
    setMode,
    themeOf: (code, year) => activeTheme(resourceStyle(code), committedOverride(code, year)),
    setTheme,
    resetSymbol: target => {
      clearPreviewIf(previewing => sameTarget(previewing, target));
      const { code, year } = target;
      replace(symbolKey(code, year), withTargetOverride(committedOverride(code, year), target, {}, defaultModeOf(code)));
    },
    resetOverlay: (code, overlay, year) => {
      clearPreviewIf(
        previewing => previewing.code === code && previewing.year === year && previewing.overlay === overlay
      );
      const override = committedOverride(code, year);
      if (override?.overlays?.[overlay]) {
        const overlays = Object.fromEntries(Object.entries(override.overlays).filter(([id]) => id !== overlay));
        replace(symbolKey(code, year), pruneOverride({ ...override, overlays }, defaultModeOf(code)));
      }
    },
    resetResource: code => {
      clearPreviewIf(previewing => previewing.code === code);
      clearLabelPreviewOf(code);
      clearYearOutlinePreview(code);
      removeKeys(key => codeOfKey(key) === code);
    },
    resetYear: (code, year) => {
      clearPreviewIf(previewing => previewing.code === code && previewing.year === year);
      clearYearOutlinePreview(code);
      removeKeys(key => key === symbolKey(code, year));
      const override = resourcePart.value.get(code);
      if (override?.yearOutlines?.[String(year)]) {
        replace(code, pruneOverride(withoutYearOutline(override, year), defaultModeOf(code)));
      }
    },
    resetAll: () => {
      preview.value = null;
      labelPreview.value = null;
      outlinePreview.value = null;
      removeKeys(() => true);
    },
    isCustomized: (code, year) => (year === undefined ? customizedWithYears(code) : yearCustomized(code, year)),
    isEdited: (code, year) =>
      year === undefined ? customizedWithYears(code) : yearCustomized(code, year) || resourceCustomized(code),
    hasOverride: target => targetOverride(committedOverride(target.code, target.year), target) !== undefined,
    labelOf: committedLabel,
    setLabel,
    previewLabelColor,
    clearLabelPreview: clearLabelPreviewOf,
    resetLabel: code => {
      clearLabelPreviewOf(code);
      const override = overrides.value.get(code);
      if (override?.label) {
        replace(code, pruneOverride({ ...override, label: undefined }, defaultModeOf(code)));
      }
    },
    hasLabelOverride: code => overrides.value.get(code)?.label !== undefined,
    yearOutlineOf: committedYearOutline,
    setYearOutline: (code, patch, year) => {
      const color = patch.color === undefined ? {} : { color: outlineColor(patch.color) };
      writeYearOutline(code, year, { ...patch, ...color }, false);
    },
    resetYearOutline: (code, year) => writeYearOutline(code, year, {}, true),
    hasYearOutlineOverride: (code, year) => {
      const outline = committedYearOutline(code, year);
      return Object.entries(DEFAULT_YEAR_OUTLINE).some(([key, value]) => outline[key as keyof YearOutline] !== value) ||
        outline.color !== undefined;
    },
    previewYearOutlineColor: (code, color, year) => {
      const normalized = outlineColor(color);
      // 取色器取消时把颜色重置回确认的值并再报一次（ADR 0044 第 6 节）；没选过颜色时确认的是这一年的年份色，
      // 资源的设置管着几年时没有确认的颜色
      const chosen = committedYearOutline(code, year).color;
      const current = chosen ?? (year === undefined ? null : normalizeColor(yearColor(year)));
      if (current === normalized) {
        clearYearOutlinePreview(code);
        return;
      }
      outlinePreview.value = { code, year, color: normalized };
    },
    clearYearOutlinePreview
  };
}
