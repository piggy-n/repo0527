import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import type { LegendSwatch } from '../legend';
import { shapeSvgPath } from '../point-shapes';
import { withAlpha } from '../symbols';
import { fittedDash, LegendSummaryIcon, LegendSwatchIcon, type SwatchSize } from './LegendSwatchIcon';

const draw = (swatch: LegendSwatch, size?: SwatchSize) =>
  mount(LegendSwatchIcon, { props: { swatch, ...(size ? { size } : {}) } });

const summary = (swatches: readonly LegendSwatch[], size?: SwatchSize) =>
  mount(LegendSummaryIcon, { props: { swatches, ...(size ? { size } : {}) } });

const fill = (color: string): LegendSwatch => ({
  geometry: 'fill',
  fill: color,
  outline: color,
  outlineWidth: 1,
  outlineDash: null
});
const line = (color: string, dash: readonly number[] | null = null): Extract<LegendSwatch, { geometry: 'line' }> => ({
  geometry: 'line',
  color,
  width: 1.8,
  dash
});
const point = (color: string, shape: Extract<LegendSwatch, { geometry: 'circle' }>['shape'] = 'circle') =>
  ({ geometry: 'circle', shape, fill: color, stroke: '#fff', radius: 4, strokeWidth: 1 }) as const;

// 画出的色块、线段、点的颜色（data-piece），按画的先后
const colorsOf = (wrapper: ReturnType<typeof mount>) =>
  wrapper
    .findAll('[data-piece]')
    .map(piece => (piece.element.tagName === 'polyline' ? piece.attributes('stroke') : piece.attributes('fill')));

// 折线一段的长度：polyline 的两个端点
function lengthOf(points: string | undefined): number {
  const [from = [0, 0], to = [0, 0]] = (points ?? '').split(' ').map(pair => pair.split(',').map(Number));
  return Math.hypot((to[0] ?? 0) - (from[0] ?? 0), (to[1] ?? 0) - (from[1] ?? 0));
}

// 画出的圆点的半径：圆的路径从最左边的点开始
function radiusOf(swatch: LegendSwatch, size: SwatchSize) {
  const d = draw(swatch, size).findAll('path').at(-1)?.attributes('d') ?? '';
  const [, x] = /^M([\d.]+) /.exec(d) ?? [];
  const width = size === 'small' ? 20 : 28;
  return width / 2 - Number(x);
}

describe('LegendSwatchIcon：一个符号（ADR 0159）', () => {
  it('按目标尺寸画，不整体缩放：摘要 28 × 20、子图例 22 × 16、行首 20 × 14', () => {
    const sizes = (['summary', 'item', 'small'] as const).map(size => {
      const svg = draw(fill('#f00'), size).get('svg');
      return [svg.attributes('width'), svg.attributes('height'), svg.attributes('viewBox')];
    });

    expect(sizes).toStrictEqual([
      ['28', '20', '0 0 28 20'],
      ['22', '16', '0 0 22 16'],
      ['20', '14', '0 0 20 14']
    ]);
  });

  it('面：填充、实线的描边；描边往里收半个线宽；描边为 0 时不画；描边宽度按预览框限制', () => {
    const swatch: LegendSwatch = {
      geometry: 'fill',
      fill: 'rgba(0, 255, 0, 0.35)',
      outline: 'rgba(0, 0, 255, 1)',
      outlineWidth: 2,
      outlineDash: null
    };
    const rects = draw(swatch).findAll('rect');

    expect(rects.map(rect => rect.attributes('fill'))).toStrictEqual(['rgba(0, 255, 0, 0.35)', 'none']);
    expect(rects[1]?.attributes()).toMatchObject({
      x: '1',
      y: '1',
      width: '26',
      height: '18',
      stroke: 'rgba(0, 0, 255, 1)',
      'stroke-width': '2'
    });
    expect(rects[1]?.attributes('stroke-dasharray')).toBeUndefined();
    expect(draw({ ...swatch, outlineWidth: 0 }).findAll('rect')).toHaveLength(1);
    // 20 × 14 里描边最多 2.8
    expect(draw({ ...swatch, outlineWidth: 4 }, 'small').findAll('rect')[1]?.attributes('stroke-width')).toBe('2.8');
  });

  it('有线型的描边四条边分开画：每条边两端是实的、对边一样，四个角对称；上下两条伸出半个线宽盖住拐角', () => {
    const swatch: LegendSwatch = {
      geometry: 'fill',
      fill: 'rgba(0, 0, 0, 0)',
      outline: 'rgba(0, 0, 255, 0.5)',
      outlineWidth: 2,
      outlineDash: [3, 2]
    };
    const wrapper = draw(swatch);
    const sides = wrapper.findAll('[data-side]');

    // 28 × 20 的框收进 1：上下两条 0～28 长 28，左右两条 2～18 长 16
    expect(sides.map(side => side.attributes('points'))).toStrictEqual([
      '0,1 28,1',
      '27,2 27,18',
      '28,19 0,19',
      '1,18 1,2'
    ]);
    // 线型 3 2 按边长缩放，整数个周期再加一段实的：28 = 3 × (4.67 + 3.11) + 4.67，16 = 1 × (6 + 4) + 6
    expect(sides.map(side => side.attributes('stroke-dasharray'))).toStrictEqual([
      '4.67 3.11',
      '6 4',
      '4.67 3.11',
      '6 4'
    ]);
    expect(new Set(sides.map(side => side.attributes('stroke')))).toStrictEqual(new Set([withAlpha('rgba(0, 0, 255, 0.5)', 1)]));
    // 半透明的整组设透明度，拐角不叠深
    expect(wrapper.get('[data-side]').element.parentElement?.getAttribute('opacity')).toBe('0.5');
    expect(wrapper.findAll('rect')).toHaveLength(1);
  });

  it('叠加项的面：描边下面衬一条宽 2 像素的白线，两条同一条中线；中间是带描边的徽标，预览里不写字', () => {
    const swatch: LegendSwatch = {
      geometry: 'fill',
      fill: 'rgba(0, 0, 0, 0)',
      outline: '#D6004A',
      outlineWidth: 2,
      outlineDash: [3, 2],
      casing: '#FFFFFF',
      badge: { shape: 'circle', fill: '#D6004A', stroke: '#FFFFFF', strokeWidth: 1 }
    };
    const wrapper = draw(swatch, 'item');
    const [, casing] = wrapper.findAll('rect');

    expect(casing?.attributes()).toMatchObject({
      x: '2',
      y: '2',
      width: '18',
      height: '12',
      stroke: '#FFFFFF',
      'stroke-width': '4'
    });
    // 描边和衬底同一条中线（框的边在 2 和 20、14 上）
    const [top] = wrapper.findAll('[data-side]');
    expect(top?.attributes()).toMatchObject({ points: '1,2 21,2', stroke: '#D6004A', 'stroke-width': '2' });
    const badge = wrapper.get('[data-badge="circle"]');
    // 22 × 16 里徽标的半径 4，四周露出虚线框：白色描边一圈，再画红底
    expect(badge.findAll('path').map(path => path.attributes('fill'))).toStrictEqual(['#FFFFFF', '#D6004A']);
    expect(badge.findAll('path')[1]?.attributes('d')).toBe(shapeSvgPath('circle', 11, 8, 4));
    expect(badge.find('text').exists()).toBe(false);

    // 没有衬底、徽标时同普通的面
    const plain = draw({ ...swatch, casing: undefined, badge: undefined }, 'item');
    expect(plain.findAll('rect')).toHaveLength(1);
    expect(plain.findAll('[data-side]')).toHaveLength(4);
    expect(plain.find('[data-badge]').exists()).toBe(false);
  });

  it('有花纹的面：花纹铺在填充上面', () => {
    const wrapper = draw({
      geometry: 'fill',
      fill: '#fff',
      outline: '#000',
      outlineWidth: 1,
      outlineDash: null,
      pattern: { name: 'dot', color: '#000' }
    });
    const id = wrapper.get('pattern').attributes('id');

    expect(wrapper.findAll('rect').map(rect => rect.attributes('fill'))).toStrictEqual(['#fff', `url(#${id})`, 'none']);
    expect(wrapper.get('pattern image').attributes('href')).toMatch(/^data:image\/svg\+xml,/);
  });

  it('实线是一条三段的折线：一个 polyline，圆线帽、圆拐角；线宽按预览框限制（20 × 14 里 1.2～2.4）', () => {
    const segments = draw(line('#f00'), 'small').findAll('polyline');

    expect(segments).toHaveLength(1);
    expect(segments[0]?.attributes('points')?.split(' ')).toHaveLength(4);
    expect(segments[0]?.attributes()).toMatchObject({ 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    expect(segments[0]?.attributes()).not.toHaveProperty('stroke-dasharray');
    expect(draw({ ...line('#f00'), width: 6 }, 'small').get('polyline').attributes('stroke-width')).toBe('2.4');
    expect(draw({ ...line('#f00'), width: 0.5 }, 'small').get('polyline').attributes('stroke-width')).toBe('1.2');
  });

  it('虚线、点线：每段的线型缩放到两端都是实的，拐角不断开；平线帽，两端补圆头', () => {
    const dashed = draw(line('#f00', [3, 2]), 'small');
    const [first] = dashed.findAll('polyline');

    expect(first?.attributes('stroke-linecap')).toBe('butt');
    expect(first?.attributes('stroke-dasharray')).toMatch(/^[\d.]+ [\d.]+$/);
    // 每段两个圆头
    expect(dashed.findAll('circle')).toHaveLength(6);
  });

  it.each(['summary', 'item', 'small'] as const)(
    '%s：虚线、点线、点划线每段的线型都缩放到这一段的长度，两端是实的，单位不超过线宽',
    size => {
      for (const dash of [
        [3, 2],
        [1, 2],
        [4, 2, 1, 2]
      ]) {
        const segments = draw(line('#f00', dash), size).findAll('polyline');
        expect(segments).toHaveLength(3);
        for (const segment of segments) {
          const [first = 0, ...rest] = (segment.attributes('stroke-dasharray') ?? '').split(' ').map(Number);
          const unit = first / (dash[0] ?? 1);
          const period = dash.reduce((sum, value) => sum + value, 0) * unit;
          // 长度 = 整数个周期 + 第一段（四舍五入到两位小数，误差按周期数放大）
          const periods = (lengthOf(segment.attributes('points')) - first) / period;
          expect(Math.abs(periods - Math.round(periods))).toBeLessThan(0.05);
          expect(Math.round(periods)).toBeGreaterThanOrEqual(1);
          expect(unit).toBeLessThanOrEqual(Number(segment.attributes('stroke-width')));
          expect(rest).toHaveLength(dash.length - 1);
        }
      }
    }
  );

  it('半透明的线：整组设透明度，线段、圆头用不透明的颜色，重叠的地方不会更深', () => {
    const solid = draw(line('rgba(255, 0, 0, 0.5)'));
    expect(solid.get('g').attributes('opacity')).toBe('0.5');
    expect(solid.get('polyline').attributes('stroke')).toBe('rgba(255,0,0,1)');

    const dashed = draw(line('rgba(255, 0, 0, 0.5)', [3, 2]));
    expect(dashed.findAll('g')).toHaveLength(1);
    expect(dashed.get('g').attributes('opacity')).toBe('0.5');
    const colors = dashed.findAll('polyline, circle').map(item => item.attributes('stroke') ?? item.attributes('fill'));
    expect(new Set(colors)).toStrictEqual(new Set(['rgba(255,0,0,1)']));
    // 不透明的线不设
    expect(draw(line('#f00')).get('g').attributes()).not.toHaveProperty('opacity');
  });

  it('点：按形状画，描边在形状外面，最外面一圈浅灰；没有描边时只有填充和浅灰的一圈', () => {
    const paths = draw(point('#f00', 'star')).findAll('path');

    expect(paths.map(path => path.attributes('d'))).toStrictEqual(Array(3).fill(shapeSvgPath('star', 14, 10, 4)));
    expect(paths.map(path => path.attributes('fill'))).toStrictEqual([undefined, '#fff', '#f00']);
    expect(paths[1]?.attributes('stroke-width')).toBe('2');
    const bare = draw({ ...point('#f00'), strokeWidth: 0 }).findAll('path');
    expect(bare.map(path => path.attributes('fill'))).toStrictEqual([undefined, '#f00']);
  });

  it('点的半径按预览框换算，不小于 2.5，形状连同描边放得进预览框', () => {
    expect(radiusOf(point('#f00'), 'summary')).toBe(4);
    expect(radiusOf(point('#f00'), 'small')).toBeCloseTo(2.8, 6);
    expect(radiusOf({ ...point('#f00'), radius: 1 }, 'small')).toBe(2.5);
    // 20 × 14 里描边 1 时，1.2 倍半径加描边不超过 7 − 0.75
    expect(radiusOf({ ...point('#f00'), radius: 9 }, 'small')).toBeCloseTo((7 - 1 - 0.75) / 1.2, 1);
  });
});

describe('LegendSummaryIcon：按属性配色的摘要（ADR 0159）', () => {
  it('面拼成色块：4 类 2 × 2，块之间白线，外面一圈中性的框；按代表取值的颜色', () => {
    const wrapper = summary(['#a00', '#0a0', '#00a', '#aa0'].map(fill), 'small');

    expect(wrapper.get('svg').attributes('data-summary')).toBe('fill');
    expect(colorsOf(wrapper)).toStrictEqual(['#a00', '#0a0', '#00a', '#aa0']);
    expect(wrapper.findAll('rect')).toHaveLength(2);
    expect(summary(['#a00', '#0a0', '#00a'].map(fill)).findAll('[data-piece]')).toHaveLength(3);
  });

  it('无填充的类别用描边色画那一块（同改版前的规则），不留空白', () => {
    const none: LegendSwatch = {
      geometry: 'fill',
      fill: 'rgba(0, 0, 0, 0)',
      outline: '#0a0',
      outlineWidth: 1,
      outlineDash: null
    };

    expect(colorsOf(summary([fill('#a00'), none]))).toStrictEqual(['#a00', '#0a0']);
  });

  it('线是三段折线，各段依次用代表取值的线；两类时第三段回到第一类；半透明的段各自成组', () => {
    expect(colorsOf(summary([line('#a00'), line('#0a0'), line('#00a')]))).toStrictEqual(['#a00', '#0a0', '#00a']);
    expect(colorsOf(summary([line('#a00'), line('#0a0')]))).toStrictEqual(['#a00', '#0a0', '#a00']);
    const translucent = summary([line('rgba(255, 0, 0, 0.5)'), line('#0a0')]);
    expect(translucent.findAll('g').map(group => group.attributes('opacity'))).toStrictEqual(['0.5', undefined, '0.5']);
  });

  it('点排成三角，各用自己的形状；两类时斜对角', () => {
    const wrapper = summary([point('#a00', 'star'), point('#0a0', 'pin'), point('#00a')], 'small');

    expect(colorsOf(wrapper)).toStrictEqual(['#a00', '#0a0', '#00a']);
    expect(wrapper.findAll('[data-piece]').map(piece => piece.attributes('d'))).toStrictEqual([
      shapeSvgPath('star', 10, 4.62, 2.6),
      shapeSvgPath('pin', 4.8, 9.52, 2.6),
      shapeSvgPath('circle', 15.2, 9.52, 2.6)
    ]);
    expect(summary([point('#a00'), point('#0a0')]).findAll('[data-piece]')).toHaveLength(2);
  });
});

describe('fittedDash', () => {
  it('两端都落在实的部分：长度是整数个周期加第一段；单位不超过线宽；实线没有', () => {
    // 7.6 像素的一段虚线：一个周期（3 + 2）加第一段（3），单位 0.95
    expect(fittedDash([3, 2], 2.4, 7.6)).toBe('2.85 1.9');
    // 20 像素的点线、线宽 1：单位不超过 1，要 7 个周期加第一段，单位 20 / 22
    expect(fittedDash([1, 2], 1, 20)).toBe('0.91 1.82');
    expect(fittedDash(null, 2, 10)).toBeUndefined();
  });

  it('线宽或周期不是正数时没有线型，不一直缩小单位', () => {
    expect(fittedDash([3, 2], 0, 10)).toBeUndefined();
    expect(fittedDash([3, 2], -1, 10)).toBeUndefined();
    expect(fittedDash([0, 0], 2, 10)).toBeUndefined();
  });
});
