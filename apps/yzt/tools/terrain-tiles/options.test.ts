// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { freshLines, shareText, terrainOptions } from './options.ts';

describe('terrainOptions', () => {
  it('合法的参数：头文件换成同名的 .hdr，级别和 floor 转成数', () => {
    expect(terrainOptions('D:/dem/JS_ALOS_DEM.gd', '5', '12', '-20')).toStrictEqual({
      headerPath: 'D:/dem/JS_ALOS_DEM.hdr',
      zooms: { min: 5, max: 12 },
      floor: -20
    });
  });

  it('级别不是整数、超出范围、最粗比最细大，floor 不是数，输入没有扩展名时返回原因', () => {
    const invalid = [
      terrainOptions('dem.gd', 'abc', '12', '-20'),
      terrainOptions('dem.gd', '5', '12.5', '-20'),
      terrainOptions('dem.gd', '-1', '12', '-20'),
      terrainOptions('dem.gd', '5', '30', '-20'),
      terrainOptions('dem.gd', '12', '5', '-20'),
      terrainOptions('dem.gd', '5', '12', 'x'),
      terrainOptions('dem.gd', '5', '12', ''),
      terrainOptions('D:/dem/JS_ALOS_DEM', '5', '12', '-20')
    ];

    expect(invalid.map(result => typeof result)).toStrictEqual(Array.from({ length: 8 }, () => 'string'));
  });
});

describe('freshLines', () => {
  it('只数这次读到、之前没数过的行：重叠的不算，跳过的行不算进来', () => {
    expect(freshLines(0, 10, -1)).toBe(10);
    expect(freshLines(5, 10, 9)).toBe(5);
    expect(freshLines(0, 10, 20)).toBe(0);
    expect(freshLines(30, 10, 9)).toBe(10);
  });
});

describe('shareText', () => {
  it('没有数过时为 -，不写 NaN%', () => {
    expect(shareText(1, 4)).toBe('25.000%');
    expect(shareText(0, 0)).toBe('-');
  });
});
