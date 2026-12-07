// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { arrange, moveAt, moveTarget } from './resource-order';

describe('资源的顺序', () => {
  const codes = ['a', 'b', 'c'];

  it('上移、下移、置顶、置底到的位置；到头了、不在列表里时为 null', () => {
    expect(moveTarget(codes, 'b', 'move-up')).toBe(0);
    expect(moveTarget(codes, 'b', 'move-down')).toBe(2);
    expect(moveTarget(codes, 'c', 'move-top')).toBe(0);
    expect(moveTarget(codes, 'a', 'move-bottom')).toBe(2);
    expect(moveTarget(codes, 'a', 'move-up')).toBeNull();
    expect(moveTarget(codes, 'a', 'move-top')).toBeNull();
    expect(moveTarget(codes, 'c', 'move-down')).toBeNull();
    expect(moveTarget(codes, 'x', 'move-down')).toBeNull();
  });

  it('移动返回新数组，不改原来的', () => {
    expect(moveAt(codes, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveAt(codes, 2, 0)).toEqual(['c', 'a', 'b']);
    expect(codes).toEqual(['a', 'b', 'c']);
  });

  it('按本地的顺序排列：新来的排在后面，已经不在的去掉', () => {
    const items = [{ code: 'a' }, { code: 'b' }, { code: 'd' }];
    expect(arrange(items, ['b', 'c', 'a']).map(item => item.code)).toEqual(['b', 'a', 'd']);
  });
});
