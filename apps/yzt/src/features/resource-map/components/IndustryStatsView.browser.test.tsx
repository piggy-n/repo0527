import 'element-plus/dist/index.css';
import { MxPanel } from '@mx/ui';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import { required } from '@/shared/testing/required';
import { INDUSTRY_SPACE_TYPES } from '../class-dictionaries';
import type { IndustryRow, IndustryStats, SpaceRow } from '../industry-stats';
import { IndustryStatsView } from './IndustryStatsView';

// 与页面一致的布局令牌，feature 测试不反向导入 app
const TOKENS = {
  '--space-xs': '4px',
  '--space-sm': '8px',
  '--space-md': '12px',
  '--space-lg': '16px',
  '--font-size-xs': '12px',
  '--font-size-base': '14px',
  '--font-size-lg': '16px',
  '--font-size-xl': '18px',
  '--font-weight-semibold': '600',
  '--line-height-base': '22px',
  '--line-height-compact': '18px',
  '--radius-xs': '2px',
  '--radius-sm': '4px',
  '--color-bg-container': '#ffffff'
};

const [INDUSTRIAL = '', STORAGE = '', RESEARCH = ''] = INDUSTRY_SPACE_TYPES.map(({ value }) => value);

const industry = (name: string, hectares: number, parcels: number, enterprises: number): IndustryRow => ({
  name,
  parcels,
  area: hectares * 10_000,
  enterprises
});

const space = (code: string, parcels: number, area: number, buildings: number, floorArea: number, footprint: number) =>
  ({ code, parcels, area, buildings, floorArea, footprint }) satisfies SpaceRow;

// 位数多的一份：五位数的公顷、六位数的栋数、很长的行业名称，看 264 宽放不放得下
const STATS: IndustryStats = {
  year: 2025,
  xzqdm: '320000',
  parcels: { count: 128_640, area: 524_173_000 },
  enterprises: 415_200,
  buildings: { count: 1_290_400, floorArea: 3_826_510_000 },
  industries: [
    industry('铁路、船舶、航空航天和其他运输设备制造业', 12_345.6, 16_800, 70_200),
    industry('计算机、通信和其他电子设备制造业', 8_124.5, 9_203, 51_100),
    ...Array.from({ length: 12 }, (_, index) => industry(`行业${index + 1}`, 900 - index * 50, 300, 120))
  ],
  spaces: [
    space(INDUSTRIAL, 115_000, 478_000_000, 1_160_000, 3_390_000_000, 182_000_000),
    space(STORAGE, 8_200, 29_000_000, 76_000, 165_000_000, 10_800_000),
    space(RESEARCH, 5_440, 17_173_000, 54_400, 271_510_000, 26_900_000)
  ]
};

// 外壳和页面的功能面板（MapPanelGroup）一样是浮层、浅灰标题栏、内部滚动
function setup(width: number) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.width = `${width}px`;
  const tokens = host.appendChild(document.createElement('style'));
  tokens.textContent = `:root { ${Object.entries(TOKENS).map(([key, value]) => `${key}: ${value};`).join(' ')} }`;
  const Page = defineComponent(() => () => (
    <MxPanel floating headerTone="muted" title="统计" style={{ height: '520px', flex: 'none', ...TOKENS }}>
      <IndustryStatsView state={{ kind: 'ready', stats: STATS, stale: false }} />
    </MxPanel>
  ));
  const wrapper = mount(Page, { attachTo: host });
  const panel = wrapper.get<HTMLElement>('[data-industry-stats]').element;
  return {
    panel,
    scroller: required(panel.parentElement, '滚动区'),
    [Symbol.dispose]() {
      wrapper.unmount();
      host.remove();
    }
  };
}

// 超出面板右边的元素
function beyond(panel: HTMLElement): string[] {
  const right = panel.getBoundingClientRect().right;
  return [...panel.querySelectorAll('*')]
    .filter(element => element.getBoundingClientRect().right > right + 0.5)
    .map(element => `${element.tagName}.${element.className}`);
}

describe('IndustryStatsView 的布局', () => {
  it.each([320, 294, 264])('%i 宽：没有横向溢出，概况的数不超出格子，长名称省略、数不换行', width => {
    using ctx = setup(width);

    expect(ctx.scroller.scrollWidth).toBeLessThanOrEqual(ctx.scroller.clientWidth);
    expect(beyond(ctx.panel)).toStrictEqual([]);
    for (const tile of ctx.panel.querySelectorAll<HTMLElement>('dl > div')) {
      const box = tile.getBoundingClientRect();
      for (const child of tile.querySelectorAll('span')) {
        expect(child.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 0.5);
      }
    }
    const longest = required(ctx.panel.querySelector<HTMLElement>('ul li [class*=name]'), '第一个行业的名称');
    expect(longest.scrollWidth).toBeGreaterThan(longest.clientWidth);
    for (const amount of ctx.panel.querySelectorAll<HTMLElement>('[class*=amount]')) {
      expect(amount.getBoundingClientRect().height).toBeLessThanOrEqual(22.5);
    }
  });

  it('构成的段按比例分、段之间有空隙；行业的条按最长的', () => {
    using ctx = setup(320);

    const stack = required(ctx.panel.querySelector<HTMLElement>('[role=img]'), '构成的条');
    const segments = [...stack.children].map(segment => segment.getBoundingClientRect());
    const total = stack.getBoundingClientRect().width - 2 * (segments.length - 1);
    const floorArea = STATS.spaces.reduce((sum, { floorArea: value }) => sum + value, 0);
    STATS.spaces.forEach(({ floorArea: value }, index) => {
      expect(segments[index]?.width).toBeCloseTo((value / floorArea) * total, 0);
    });
    expect((segments[1]?.left ?? 0) - (segments[0]?.right ?? 0)).toBeCloseTo(2, 1);

    const bars = [...ctx.panel.querySelectorAll<HTMLElement>('[class*=bar] > span')].map(
      bar => bar.getBoundingClientRect().width
    );
    const track = required(ctx.panel.querySelector('[class*=bar]'), '行业的条').getBoundingClientRect().width;
    expect(bars[0]).toBeCloseTo(track, 0);
    expect(bars[1]).toBeCloseTo((8_124.5 / 12_345.6) * track, 0);
  });
});
