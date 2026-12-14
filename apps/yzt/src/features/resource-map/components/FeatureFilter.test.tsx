import { mount, type VueWrapper } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { OTHER_ITEM } from '../classification';
import { type FeatureFilter as Filter, NO_FILTER, normalizedFilter } from '../feature-filter';
import { CLASS_FIELD, filterFieldsOf } from '../filter-fields';
import { EMPTY_RESOURCE_LAYERS, mergeDisplayState, type ResourceLayersState } from '../resource-layers';
import { RANGE_CODE, STATUS_CODE } from '../test-filter-fields';
import { FeatureFilter } from './FeatureFilter';

// 测试里登记的过滤字段：test_status 的"状态"分了组、只勾"正常"、兜底叫"没有状态"，test_ranges 的"人数"是数值分档
// （test-filter-fields.ts），别的资源照登记表
vi.mock('../filter-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('../filter-fields')>();
  const fields = await import('../test-filter-fields');
  const registered = new Map([
    [fields.STATUS_CODE, [actual.registeredFilterField(fields.STATUS_FIELD)]],
    [fields.RANGE_CODE, [actual.rangeFilterField(fields.STAFF_FIELD)]]
  ]);
  return {
    ...actual,
    filterFieldsOf: (code: string) => registered.get(code) ?? actual.filterFieldsOf(code)
  };
});

const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      { code: 'csxhjctb_xxa', name: '学校面层', geoType: 'Polygon', yearList: [2025] },
      { code: 'bgdc_dltb', name: '地类图斑', geoType: 'Polygon', yearList: [2022] },
      { code: 'csxhjctb_cya', name: '产业面', geoType: 'Polygon', yearList: [2026] },
      { code: STATUS_CODE, name: '状态点', geoType: 'Point', yearList: [2026] },
      { code: RANGE_CODE, name: '人数点', geoType: 'Point', yearList: [2026] }
    ]
  }
]);

// 拥有者只用到状态和 setFilter：同拥有者，按能过滤的字段整理后写进显示状态；不给条件时是合并目录得出的（新出现的资源的默认条件）
function setup(code: string, filter?: Filter) {
  const merged = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);
  const withFilter = (state: ResourceLayersState, next: Filter): ResourceLayersState => {
    const display = state.displays.get(code);
    if (!display) {
      throw new Error(`没有 ${code}`);
    }
    const normalized = normalizedFilter(filterFieldsOf(code), next);
    return { ...state, displays: new Map([...state.displays, [code, { ...display, filter: normalized }]]) };
  };
  const state = shallowRef(filter ? withFilter(merged, filter) : merged);
  const setFilter = vi.fn<(target: string, next: Filter) => void>((target, next) => {
    expect(target).toBe(code);
    state.value = withFilter(state.value, next);
  });
  const wrapper = mount(FeatureFilter, {
    props: { layers: { state, setFilter }, symbols: { overrideOf: () => undefined }, code }
  });
  const filterOf = () => state.value.displays.get(code)?.filter;
  return { wrapper, setFilter, filterOf };
}

const value = (wrapper: VueWrapper, key: string) => wrapper.get(`[data-filter-value="${key}"]`);
const checked = (wrapper: VueWrapper, key: string) =>
  value(wrapper, key).get<HTMLInputElement>('input').element.checked;
const allBox = (wrapper: VueWrapper) => wrapper.get('[data-filter-all]');
const foot = (wrapper: VueWrapper) => wrapper.get('[data-filter-foot]');
const clearButton = (wrapper: VueWrapper) => foot(wrapper).findAll('button').find(item => item.text() === '清空过滤');

describe('FeatureFilter（ADR 0173）', () => {
  it('字段：分类在前、登记的办学类型在后；打开时先看有条件的字段；只有一个字段时只写名称', () => {
    const { wrapper } = setup('csxhjctb_xxa', { type: ['小学'] });
    const tabs = wrapper.findAll('[data-filter-field]');
    expect(tabs.map(tab => tab.text())).toStrictEqual(['分类', '办学类型1']);
    expect(tabs.map(tab => tab.attributes('aria-selected'))).toStrictEqual(['false', 'true']);
    expect(checked(wrapper, '小学')).toBe(true);
    expect(checked(wrapper, '幼儿园')).toBe(false);

    const single = setup('bgdc_dltb').wrapper;
    expect(single.findAll('[data-filter-field]')).toHaveLength(0);
    expect(single.text()).toContain('按地类');
  });

  it('勾掉一项立即交给拥有者；"全选"半选，点了恢复全勾（不再过滤）', async () => {
    const { wrapper, filterOf } = setup('csxhjctb_xxa');
    expect(clearButton(wrapper)?.attributes('disabled')).toBeDefined();

    await value(wrapper, '08H214').get('input').setValue(false);
    expect(filterOf()).toStrictEqual({ [CLASS_FIELD]: ['08H211', '08H212', '08H213', '08H215', '08H216', OTHER_ITEM] });
    expect(clearButton(wrapper)?.attributes('disabled')).toBeUndefined();
    expect(allBox(wrapper).find('.is-indeterminate').exists()).toBe(true);
    expect(allBox(wrapper).text()).toContain('6/7');

    await allBox(wrapper).get('input').setValue(true);
    expect(filterOf()).toBe(NO_FILTER);
  });

  it('"仅此项"只留这一项；"清空过滤"去掉全部条件', async () => {
    const { wrapper, filterOf } = setup('csxhjctb_xxa');
    await wrapper.findAll('[data-filter-field]')[1]?.trigger('click');
    await value(wrapper, '小学').get('[data-filter-only]').trigger('click');
    expect(filterOf()).toStrictEqual({ type: ['小学'] });
    expect(wrapper.findAll('[data-filter-field]')[1]?.text()).toBe('办学类型1');

    await clearButton(wrapper)?.trigger('click');
    expect(filterOf()).toBe(NO_FILTER);
  });

  it('取值多于 10 个时可以搜索：只列搜到的，"全选"只管搜到的；换字段时清空搜索', async () => {
    const { wrapper, filterOf } = setup('csxhjctb_xxa');
    expect(wrapper.find('input[aria-label="搜索分类的取值"]').exists()).toBe(false);
    await wrapper.findAll('[data-filter-field]')[1]?.trigger('click');

    await wrapper.get('input[aria-label="搜索办学类型的取值"]').setValue('高级中学');
    expect(wrapper.findAll('[data-filter-value]').map(item => item.attributes('data-filter-value'))).toStrictEqual([
      '高级中学',
      '高级中学/初级中学',
      '初级中学/高级中学'
    ]);
    expect(allBox(wrapper).text()).toContain('全选搜索结果');
    await allBox(wrapper).get('input').setValue(false);
    expect(filterOf()?.type).toHaveLength(23);
    expect(filterOf()?.type).not.toContain('高级中学');

    await wrapper.findAll('[data-filter-field]')[0]?.trigger('click');
    await wrapper.findAll('[data-filter-field]')[1]?.trigger('click');
    expect(wrapper.get<HTMLInputElement>('input[aria-label="搜索办学类型的取值"]').element.value).toBe('');
  });

  it('产业面有 4 个字段；产业类型可以搜索，"仅此项"只留这一个行业', async () => {
    const { wrapper, filterOf } = setup('csxhjctb_cya');
    const tabs = () => wrapper.findAll('[data-filter-field]');
    expect(tabs().map(tab => tab.text())).toStrictEqual(['空间类型', '利用状态', '产业阶段', '产业类型']);

    await tabs()[3]?.trigger('click');
    await wrapper.get('input[aria-label="搜索产业类型的取值"]').setValue('汽车');
    expect(wrapper.findAll('[data-filter-value]').map(item => item.attributes('data-filter-value'))).toStrictEqual([
      '汽车制造业'
    ]);
    await value(wrapper, '汽车制造业').get('[data-filter-only]').trigger('click');
    expect(filterOf()).toStrictEqual({ type: ['汽车制造业'] });
    expect(tabs()[3]?.text()).toBe('产业类型1');
  });

  it('地类按一级类分组，组能整组勾掉、再整组勾上；地类写编码', async () => {
    const { wrapper, filterOf } = setup('bgdc_dltb');
    const group = wrapper.get('[data-filter-group="耕地"]');
    expect(group.text()).toContain('3/3');
    expect(value(wrapper, '0101').text()).toContain('0101');
    expect(value(wrapper, '0101').text()).toContain('水田');

    await group.get('input').setValue(false);
    expect(filterOf()?.[CLASS_FIELD]).not.toContain('0101');
    expect(filterOf()?.[CLASS_FIELD]).not.toContain('0103');
    expect(wrapper.get('[data-filter-group="耕地"]').text()).toContain('0/3');

    await wrapper.get('[data-filter-group="耕地"]').get('input').setValue(true);
    expect(filterOf()).toBe(NO_FILTER);
  });

  it('登记了分组的字段：只有一项的组和兜底平铺，兜底用登记的叫法；新出现时只勾默认的，"清空过滤"就是全部显示', async () => {
    const { wrapper, filterOf } = setup(STATUS_CODE);
    const rows = () =>
      wrapper
        .findAll('[data-filter-value], [data-filter-group]')
        .map(row => row.attributes('data-filter-group') ?? row.attributes('data-filter-value'));
    expect(rows()).toStrictEqual(['正常', '异常', '吊销', '注销', OTHER_ITEM]);
    expect(value(wrapper, OTHER_ITEM).text()).toContain('没有状态');
    expect(wrapper.get('[data-filter-group="异常"]').text()).toContain('0/2');
    expect(['正常', '吊销', '注销', OTHER_ITEM].map(key => checked(wrapper, key))).toStrictEqual([
      true,
      false,
      false,
      false
    ]);
    expect(allBox(wrapper).text()).toContain('1/4');

    await clearButton(wrapper)?.trigger('click');
    expect(filterOf()).toBe(NO_FILTER);
    expect(['正常', '吊销', '注销', OTHER_ITEM].map(key => checked(wrapper, key))).toStrictEqual([true, true, true, true]);
  });

  it('数值分档的字段：各档平铺、最后是"没有值"，没有搜索；"仅此项"只留这一档', async () => {
    const { wrapper, filterOf } = setup(RANGE_CODE);
    expect(wrapper.findAll('[data-filter-value]').map(row => row.attributes('data-filter-value'))).toStrictEqual([
      '0-10',
      '10-50',
      '50-100',
      '100-',
      OTHER_ITEM
    ]);
    expect(wrapper.find('[data-filter-group]').exists()).toBe(false);
    expect(value(wrapper, OTHER_ITEM).text()).toContain('没有值');
    expect(value(wrapper, '10-50').text()).toContain('10～49');
    expect(wrapper.find('input[aria-label="搜索人数的取值"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('按人数');
    expect(allBox(wrapper).text()).toContain('5/5');

    await value(wrapper, '10-50').get('[data-filter-only]').trigger('click');
    expect(filterOf()).toStrictEqual({ staff: ['10-50'] });
  });

  it('只有字段、取值和"清空过滤"：不写图例怎么跟，底部不写条件（用户 2026-11-24）；一项都没勾时"全选"写 0 项', () => {
    const { wrapper } = setup('csxhjctb_xxa', { [CLASS_FIELD]: [] });
    expect(foot(wrapper).text()).toBe('清空过滤');
    expect(wrapper.text()).not.toContain('图例');
    expect(wrapper.text()).not.toContain('一项都没选');
    expect(allBox(wrapper).text()).toContain('0/7');
    expect(clearButton(wrapper)?.attributes('disabled')).toBeUndefined();
  });
});
