import { computed, shallowRef } from 'vue';
import type {
  FeatureDetailStatus,
  FeaturePick,
  FeaturePickState
} from '@/features/resource-map/composables/useFeaturePick';
import { FEATURE_PICK_TOOL } from '@/shared/map/toolbar/toolbar-items';
import type { DetailSample } from './sample-details';

// 样例不挂地图：打开、返回列表、加载更多、重试、定位、关闭都什么也不做
const ignore = () => undefined;

/** 固定状态的点选：只给详情窗口显示，show 换一种详情 */
export function samplePick(initial: DetailSample): {
  readonly pick: FeaturePick;
  readonly show: (sample: DetailSample) => void;
} {
  const state = shallowRef<FeaturePickState>({ kind: 'detail', candidate: initial.candidate, back: null });
  const detail = shallowRef<FeatureDetailStatus | null>(initial.detail);
  const pick: FeaturePick = {
    state,
    boxDraft: computed(() => null),
    hint: computed(() => null),
    detail: computed(() => detail.value),
    tools: { [FEATURE_PICK_TOOL]: { persistent: true } },
    choose: ignore,
    open: ignore,
    back: ignore,
    loadMore: ignore,
    retry: ignore,
    locate: ignore,
    close: ignore,
    deriveGroup: () => ({ sources: {}, layers: [] }),
    labelEmphasis: computed(() => null),
    deriveLabelsGroup: () => ({ sources: {}, layers: [] })
  };
  const show = (sample: DetailSample) => {
    state.value = { kind: 'detail', candidate: sample.candidate, back: null };
    detail.value = sample.detail;
  };
  return { pick, show };
}
