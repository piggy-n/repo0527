import { type DOMWrapper, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INDUSTRY_SPACE_TYPES } from '../class-dictionaries';
import type { IndustryRow, IndustryStats, IndustryStatsState } from '../industry-stats';
import { IndustryStatsView } from './IndustryStatsView';

const [INDUSTRIAL, STORAGE, RESEARCH] = INDUSTRY_SPACE_TYPES;

const industry = (name: string, hectares: number, parcels: number, enterprises: number): IndustryRow => ({
  name,
  parcels,
  area: hectares * 10_000,
  enterprises
});

// 南京市玄武区：三个行业（一个只有企业）、两类空间；仓储没有占地面积、没有建筑面积
const STATS: IndustryStats = {
  year: 2025,
  xzqdm: '320102',
  parcels: { count: 16, area: 400_000 },
  enterprises: 52,
  buildings: { count: 61, floorArea: 1_250_000 },
  industries: [
    industry('医药制造业', 10, 4, 9),
    industry('只有企业的行业', 0, 0, 7),
    industry('计算机、通信和其他电子设备制造业', 40, 12, 36)
  ],
  spaces: [
    { code: STORAGE?.value ?? '', parcels: 2, area: 0, buildings: 0, floorArea: 0, footprint: 0 },
    { code: RESEARCH?.value ?? '', parcels: 3, area: 50_000, buildings: 9, floorArea: 250_000, footprint: 60_000 },
    {
      code: INDUSTRIAL?.value ?? '',
      parcels: 11,
      area: 350_000,
      buildings: 52,
      floorArea: 1_000_000,
      footprint: 120_000
    }
  ]
};

// 写进 style 以后的颜色（jsdom 把十六进制换成 rgb）
function cssColor(color: string | undefined): string {
  const probe = document.createElement('i');
  probe.style.backgroundColor = color ?? '';
  return probe.style.backgroundColor;
}

const ready = (stats: IndustryStats = STATS, stale = false): IndustryStatsState => ({ kind: 'ready', stats, stale });

function mountView(state: IndustryStatsState) {
  return mount(IndustryStatsView, { props: { state } });
}

const texts = (wrapper: ReturnType<typeof mountView>, selector: string) =>
  wrapper.findAll(selector).map(item => item.text());

// 区块的标题和行
function section(wrapper: ReturnType<typeof mountView>, title: string) {
  const found = wrapper.findAll('section').find(item => item.find('h3').text() === title);
  return found ?? null;
}

// 条的 style；没有画时为 null
function styleOf(row: DOMWrapper<Element>, selector: string): string | null {
  const fill = row.find(selector);
  return fill.exists() ? (fill.attributes('style') ?? null) : null;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('IndustryStatsView', () => {
  it('第一次加载：300 毫秒以后才转圈写"正在统计…"', async () => {
    vi.useFakeTimers();
    const wrapper = mountView({ kind: 'loading' });

    await vi.advanceTimersByTimeAsync(299);
    expect(wrapper.text()).toBe('');
    await vi.advanceTimersByTimeAsync(1);
    expect(wrapper.text()).toBe('正在统计…');
    expect(wrapper.find('.is-loading').exists()).toBe(true);
  });

  it('范围、概况四格：用地的块数和公顷、企业家数、建筑栋数和万平方米、建筑密度', () => {
    const wrapper = mountView(ready());

    expect(wrapper.get('p').text()).toBe('南京市 / 玄武区 · 2025');
    const tiles = wrapper.findAll('dl > div').map(tile => tile.findAll('dt, dd').map(item => item.text()));
    expect(tiles).toStrictEqual([
      ['产业用地', '16块', '40.0 公顷'],
      ['企业', '52家'],
      ['建筑', '61栋', '125.0 万平方米'],
      ['建筑密度', '45.0%']
    ]);
    expect(wrapper.get('[aria-busy]').attributes('aria-busy')).toBe('false');
  });

  it('行业按用地面积排，条按最长的；下面写块数和企业家数；只有企业的没有条，排在最后', () => {
    const wrapper = mountView(ready());
    const industries = section(wrapper, '行业');

    const rows = industries?.findAll('li') ?? [];
    expect(rows.map(row => row.get('[class*=name]').text())).toStrictEqual([
      '计算机、通信和其他电子设备制造业',
      '医药制造业',
      '只有企业的行业'
    ]);
    expect(rows.map(row => row.get('[class*=amount]').text())).toStrictEqual(['40.0 公顷', '10.0 公顷', '0.0 公顷']);
    expect(rows.map(row => styleOf(row, '[class*=bar] > span'))).toStrictEqual([
      'width: 100%;',
      'width: 25%;',
      null
    ]);
    expect(rows.map(row => row.get('[class*=meta]').text())).toStrictEqual([
      '12 块 · 企业 36 家',
      '4 块 · 企业 9 家',
      '0 块 · 企业 7 家'
    ]);
    expect(rows[0]?.attributes('title')).toBe('计算机、通信和其他电子设备制造业：40.0 公顷，12 块，企业 36 家');
    expect(industries?.find('button').exists()).toBe(false);
  });

  it('行业多于 10 个：先列前 10 个，"全部 N 个"展开、"收起"收回；换了区划的数据回到前 10 个', async () => {
    const many = Array.from({ length: 13 }, (_, index) => industry(`行业${index + 1}`, 30 - index, 1, 0));
    const wrapper = mountView(ready({ ...STATS, industries: many }));
    const rowsOf = () => section(wrapper, '行业')?.findAll('li') ?? [];
    const toggle = () => section(wrapper, '行业')?.get('button');

    expect(rowsOf()).toHaveLength(10);
    expect(rowsOf().at(-1)?.get('[class*=name]').text()).toBe('行业10');
    expect(toggle()?.text()).toBe('全部 13 个');
    expect(toggle()?.attributes('aria-expanded')).toBe('false');

    await toggle()?.trigger('click');
    expect(rowsOf()).toHaveLength(13);
    expect(toggle()?.text()).toBe('收起');
    expect(toggle()?.attributes('aria-expanded')).toBe('true');

    await toggle()?.trigger('click');
    expect(rowsOf()).toHaveLength(10);

    await toggle()?.trigger('click');
    await wrapper.setProps({ state: ready({ ...STATS, xzqdm: '320100', industries: many }) });
    expect(rowsOf()).toHaveLength(10);
  });

  it('建筑面积构成：一根条按比例分段，下面每类写比例和万平方米；为 0 的类不列，颜色取空间类型的字典', () => {
    const wrapper = mountView(ready());
    const composition = section(wrapper, '建筑面积构成');

    const stack = composition?.get('[role=img]');
    expect(stack?.attributes('aria-label')).toBe('建筑面积构成：工业空间 80.0%，研发设计空间 20.0%');
    const segments = stack?.findAll('span').map(segment => segment.attributes('style')) ?? [];
    expect(segments).toHaveLength(2);
    expect(segments[0]).toContain('flex-grow: 0.8;');
    expect(segments[0]).toContain(`background-color: ${cssColor(INDUSTRIAL?.color)}`);
    const legend = composition?.findAll('li').map(row => [
      row.get('[class*=name]').text(),
      row.get('[class*=amount]').text(),
      row.get('[class*=meta]').text()
    ]);
    expect(legend).toStrictEqual([
      ['工业空间', '80.0%', '100.0 万平方米'],
      ['研发设计空间', '20.0%', '25.0 万平方米']
    ]);
  });

  it('建筑密度：合计一行，有地块的每类一行；大于 100% 照写、条画满；没有占地面积的写"-"、不画', () => {
    const dense = { ...STATS.spaces[1], code: RESEARCH?.value ?? '', area: 50_000, footprint: 60_500 };
    const spaces = [STATS.spaces[0], dense, STATS.spaces[2]].filter(item => item !== undefined);
    const wrapper = mountView(ready({ ...STATS, spaces }));
    const rows = section(wrapper, '建筑密度')?.findAll('li') ?? [];

    expect(rows.map(row => [row.get('[class*=name]').text(), row.get('[class*=amount]').text()])).toStrictEqual([
      ['合计', '45.1%'],
      ['工业空间', '34.3%'],
      ['仓储空间', '-'],
      ['研发设计空间', '121.0%']
    ]);
    const fills = rows.map(row => styleOf(row, '[class*=meter] > span'));
    expect(fills[0]).toMatch(/^width: 45\.1\d*%;$/);
    expect(fills[2]).toBeNull();
    expect(fills[3]).toBe(`width: 100%; background-color: ${cssColor(RESEARCH?.color)};`);
  });

  it('没有企业、建筑数据：只有产业用地一格，行业不写企业，没有构成和密度', () => {
    const wrapper = mountView(ready({ ...STATS, enterprises: null, buildings: null }));

    expect(texts(wrapper, 'dl > div > dt')).toStrictEqual(['产业用地']);
    expect(texts(wrapper, 'section h3')).toStrictEqual(['行业']);
    expect(section(wrapper, '行业')?.findAll('[class*=meta]').map(meta => meta.text())).toStrictEqual([
      '12 块',
      '4 块',
      '0 块'
    ]);
  });

  it('没有产业用地：范围下面写"没有产业用地"，没有概况和区块', () => {
    const empty: IndustryStats = {
      ...STATS,
      xzqdm: '320000',
      parcels: { count: 0, area: 0 },
      enterprises: 0,
      buildings: { count: 0, floorArea: 0 },
      industries: [],
      spaces: []
    };
    const wrapper = mountView(ready(empty));

    expect(wrapper.get('p').text()).toBe('江苏省 · 2025');
    expect(wrapper.text()).toContain('没有产业用地');
    expect(wrapper.find('dl').exists()).toBe(false);
    expect(wrapper.find('section').exists()).toBe(false);
  });

  it('换区划时显示着上一个区划的（范围写它的）：标为忙，300 毫秒以后才出遮罩', async () => {
    vi.useFakeTimers();
    const wrapper = mountView(ready(STATS, true));

    expect(wrapper.get('p').text()).toBe('南京市 / 玄武区 · 2025');
    expect(wrapper.get('[aria-busy]').attributes('aria-busy')).toBe('true');
    await vi.advanceTimersByTimeAsync(299);
    expect(wrapper.find('.el-loading-mask').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(wrapper.find('.el-loading-mask').exists()).toBe(true);

    await wrapper.setProps({ state: ready({ ...STATS, xzqdm: '320100' }) });
    expect(wrapper.get('[aria-busy]').attributes('aria-busy')).toBe('false');
    expect(wrapper.get('p').text()).toBe('南京市 · 2025');
  });

  it('失败：红色提示"统计失败：原因"，点重试发出 retry；不显示别的区划的数', async () => {
    const wrapper = mountView({ kind: 'failed', error: new Error('系统异常') });

    const notice = wrapper.get('[data-notice=error]');
    expect(notice.text()).toBe('统计失败：系统异常重试');
    expect(wrapper.find('dl').exists()).toBe(false);
    await notice.get('button').trigger('click');
    expect(wrapper.emitted('retry')).toHaveLength(1);
  });
});
