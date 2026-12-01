// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeEnterprises } from '../../src/app/demo/enterprise-data.ts';
import { INDUSTRY_COUNT, STATUSES } from './generate.ts';

// 入库的 enterprises.json（cli.ts 生成）：格式和比例照第二批设计的 3.2、3.3

const raw: unknown = JSON.parse(readFileSync(new URL('../../src/app/demo/enterprises.json', import.meta.url), 'utf8'));
const enterprises = decodeEnterprises(raw, new Date(2026, 11, 1));
const share = (test: (properties: Readonly<Record<string, string | number>>) => boolean) =>
  enterprises.filter(({ properties }) => test(properties)).length / enterprises.length;
const abnormal = ({ djzt }: Readonly<Record<string, string | number>>) =>
  typeof djzt === 'string' && djzt.startsWith('异常：');

describe('入库的 enterprises.json', () => {
  it('3500 家，guid、名称、信用代码都不重复，33 个行业', () => {
    expect(enterprises).toHaveLength(3500);
    for (const field of ['guid', 'qymc', 'uscc']) {
      expect(new Set(enterprises.map(({ properties }) => properties[field])).size).toBe(3500);
    }
    expect(new Set(enterprises.map(({ properties }) => properties.hylb)).size).toBe(INDUSTRY_COUNT);
  });

  it('比例照设计：异常约 6%，登记状态是原文；标签约 8% 且只给正常经营的；成立日期约一半有', () => {
    const [normal] = STATUSES;

    expect(share(abnormal)).toBeGreaterThan(0.04);
    expect(share(abnormal)).toBeLessThan(0.08);
    expect(share(({ djzt }) => djzt !== undefined && !STATUSES.includes(String(djzt)))).toBe(0);
    expect(share(({ yzqybq }) => yzqybq !== undefined)).toBeGreaterThan(0.06);
    expect(share(({ yzqybq }) => yzqybq !== undefined)).toBeLessThan(0.1);
    expect(share(({ yzqybq, djzt }) => yzqybq !== undefined && djzt !== normal)).toBe(0);
    expect(share(({ clrq }) => clrq !== undefined)).toBeGreaterThan(0.5);
    expect(share(({ clrq }) => clrq !== undefined)).toBeLessThan(0.6);
  });
});
