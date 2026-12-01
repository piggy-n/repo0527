import { computed, type Ref, shallowRef } from 'vue';
import type { FeatureRecord } from '@/features/resource-map/api';
import type { FeatureSearch, FeatureSearchState } from '@/features/resource-map/composables/useFeatureSearch';
import { type PickResource, type SearchLabels, serverCandidates } from '@/features/resource-map/feature-query';
import { targetOf } from './sample-details';
import { SAMPLE_CATALOG } from './samples';

/** 要素搜索样例的场景 */
export type SampleSearchScene =
  | 'results'
  | 'long'
  | 'filtered'
  | 'searching'
  | 'updating'
  | 'empty'
  | 'failed'
  | 'more-loading'
  | 'more-failed'
  | 'unavailable';

/** 切换的场景和按钮上的名称 */
export const SEARCH_SCENES: readonly { readonly id: SampleSearchScene; readonly label: string }[] = [
  { id: 'results', label: '结果' },
  { id: 'long', label: '长名称' },
  { id: 'filtered', label: '过滤着' },
  { id: 'searching', label: '搜索中' },
  { id: 'updating', label: '换关键字' },
  { id: 'empty', label: '没有结果' },
  { id: 'failed', label: '失败' },
  { id: 'more-loading', label: '加载更多中' },
  { id: 'more-failed', label: '加载更多失败' },
  { id: 'unavailable', label: '没有可搜索的图层' }
];

// 学校点层（没登记详情字段，名称、分类取 name、type）和产业面（按登记取产业类型、空间类型）
const SCHOOL = targetOf(SAMPLE_CATALOG, 'csxhjctb_xxp');
const PARK = targetOf(SAMPLE_CATALOG, 'csxhjctb_cya');

// 搜索框的提示用的叫法：学校点的连起来 13 个字，接近 294 宽放得下的上限，看截不截断
const LABELS: Readonly<Record<string, SearchLabels>> = {
  [SCHOOL.resource.code]: { name: '学校名称', code: '统一社会信用代码' },
  [PARK.resource.code]: { name: '产业类型', code: null }
};

const DISTRICTS = ['鼓楼区', '玄武区', '秦淮区', '建邺区', '栖霞区', '雨花台区', '江宁区', '浦口区', '六合区', '溧水区'];
const SCHOOL_KINDS = [
  ['第一实验小学', '小学'],
  ['第二中学', '初级中学'],
  ['外国语学校', '完全中学'],
  ['中心小学', '小学'],
  ['高级中学', '高级中学']
] as const;

const guid = (prefix: number, index: number) => `${prefix}${index.toString(16).padStart(31, '0')}`;

// 普通的学校：南京各区几种学校轮着排，一共 57 个
const schools: FeatureRecord[] = Array.from({ length: 57 }, (_, index) => {
  const [suffix, type] = SCHOOL_KINDS[index % SCHOOL_KINDS.length] ?? SCHOOL_KINDS[0];
  const district = DISTRICTS[Math.floor(index / SCHOOL_KINDS.length) % DISTRICTS.length];
  return { guid: guid(1, index), name: `南京市${district}${suffix}`, type };
});

// 长名称、长分类、没有名称的学校
const longSchools: FeatureRecord[] = [
  { guid: guid(2, 1), name: '南京市鼓楼区第一实验小学教育集团江北新区分校', type: '九年一贯制学校' },
  { guid: guid(2, 2), name: '南京师范大学附属中学江宁分校国际部', type: '十二年一贯制学校（含附设幼儿园）' },
  { guid: guid(2, 3), name: null, type: '小学' },
  ...schools.slice(0, 6)
];

const parks: FeatureRecord[] = [
  ['新一代信息技术', '工业空间'],
  ['高端装备制造', '工业空间'],
  ['生物医药', '研发空间'],
  ['现代物流', '仓储空间'],
  ['新材料', '工业空间'],
  ['软件和信息服务', '研发空间']
].map(([type, ccn], index) => ({ guid: guid(3, index), type, ccn }));

const recordsOf = (target: PickResource) => (target === PARK ? parks : schools);

const ignore = () => undefined;

/**
 * 固定状态的搜索：场景和"两个可搜索的图层"由样例页切换，不查接口。输入、换资源、清空只改本地的状态，
 * 关键字清空时是 idle；提交、加载更多、重试什么也不做
 */
export function sampleFeatureSearch(scene: Readonly<Ref<SampleSearchScene>>, twoTargets: Readonly<Ref<boolean>>) {
  const keyword = shallowRef('南京');
  const chosen = shallowRef<string | null>(null);
  const targets = computed((): readonly PickResource[] => {
    if (scene.value === 'unavailable') {
      return [];
    }
    return twoTargets.value ? [SCHOOL, PARK] : [SCHOOL];
  });
  const target = computed(
    () => targets.value.find(item => item.resource.code === chosen.value) ?? targets.value[0] ?? null
  );

  const state = computed((): FeatureSearchState => {
    const current = target.value;
    const text = keyword.value.trim();
    if (!current) {
      return { kind: 'unavailable' };
    }
    if (!text) {
      return { kind: 'idle' };
    }
    const key = { layerCode: current.layerCode, conditions: `name LIKE '%${text}%'`, match: text, text };
    const records = scene.value === 'long' && current === SCHOOL ? longSchools : recordsOf(current);
    const listed = serverCandidates(current, records.slice(0, 20));
    const base = {
      kind: 'results',
      key,
      candidates: listed,
      total: Math.max(records.length, listed.length),
      scanned: listed.length,
      filtered: false,
      stale: false,
      hasMore: records.length > listed.length,
      more: { kind: 'idle' }
    } as const;
    switch (scene.value) {
      case 'searching':
        return { kind: 'searching' };
      case 'failed':
        return { kind: 'failed', error: new Error('网络连接超时') };
      case 'empty':
        return { ...base, candidates: [], total: 0, scanned: 0, hasMore: false };
      case 'filtered':
        return { ...base, candidates: listed.slice(0, 12), total: 57, scanned: 20, filtered: true, hasMore: true };
      case 'updating':
        // 换了关键字、新的结果还没到：列表是上一次的，一直盖着遮罩
        return { ...base, stale: true, hasMore: false };
      case 'more-loading':
        return { ...base, hasMore: true, more: { kind: 'loading' } };
      case 'more-failed':
        return { ...base, hasMore: true, more: { kind: 'failed', error: new Error('网络连接超时') } };
      case 'results':
      case 'long':
      case 'unavailable':
        break;
    }
    return base;
  });

  const search: FeatureSearch = {
    targets,
    target,
    labels: computed(() => (target.value ? (LABELS[target.value.resource.code] ?? null) : null)),
    keyword,
    state,
    choose: code => {
      chosen.value = code;
    },
    input: value => {
      keyword.value = value;
    },
    submit: ignore,
    loadMore: ignore,
    retry: ignore,
    clear: () => {
      keyword.value = '';
    }
  };
  return search;
}
