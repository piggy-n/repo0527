// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { capitalText, decodeEnterprises, type EnterpriseFile, fullYearsSince } from './enterprise-data';

const GUID_A = 'a'.repeat(32);
const GUID_B = 'b'.repeat(32);
const PARCEL = 'c'.repeat(32);

const FILE: EnterpriseFile = {
  asOf: '2026-12-01',
  seed: 1,
  industries: ['通用设备制造业', '汽车制造业'],
  statuses: ['正常经营（开业/存续）', '异常：已注销'],
  tags: ['专精特新', '高新技术企业', '上市公司', '独角兽'],
  currencies: [
    { name: '元', rate: 1 },
    { name: '美元', rate: 7.1 }
  ],
  parcels: [PARCEL],
  columns: {
    guid: [GUID_A, GUID_B],
    lon: [120.3, 118.3],
    lat: [31.5, 33.9],
    name: ['无锡华科机械有限公司', '宿迁恒信汽车部件有限公司'],
    uscc: ['91320214MA1234567X', '91321302MA7654321Y'],
    industry: [0, 1],
    status: [0, -1],
    tag: [0b0011, 0],
    employees: [34, null],
    capital: [2000, 1234.5],
    currency: [0, 1],
    founded: ['2018-12-02', ''],
    parcel: [0, -1]
  }
};

const TODAY = new Date(2026, 11, 1);

describe('decodeEnterprises', () => {
  it('换成要素的属性：原文照字段表的写法，数值字段另给，没有值的字段不写', () => {
    const [first, second] = decodeEnterprises(FILE, TODAY);

    expect(first).toStrictEqual({
      guid: GUID_A,
      lngLat: [120.3, 31.5],
      parcel: PARCEL,
      properties: {
        guid: GUID_A,
        qymc: '无锡华科机械有限公司',
        uscc: '91320214MA1234567X',
        hylb: '通用设备制造业',
        djzt: '正常经营（开业/存续）',
        yzqybq: '专精特新/高新技术企业',
        cbrs: '34人',
        cbrs_num: 34,
        zczb: '2,000万(元)',
        zczb_num: 2000,
        clrq: '2018-12-02',
        clnx: 7
      }
    });
    expect(second).toStrictEqual({
      guid: GUID_B,
      lngLat: [118.3, 33.9],
      parcel: null,
      properties: {
        guid: GUID_B,
        qymc: '宿迁恒信汽车部件有限公司',
        uscc: '91321302MA7654321Y',
        hylb: '汽车制造业',
        zczb: '1,234.5万(美元)',
        zczb_num: 8764.95
      }
    });
  });

  it('各列长度不一样、序号超出取值表时报错', () => {
    expect(() => decodeEnterprises({ ...FILE, columns: { ...FILE.columns, lon: [120.3] } }, TODAY)).toThrow(
      '各列的长度不一样'
    );
    expect(() => decodeEnterprises({ ...FILE, columns: { ...FILE.columns, industry: [0, 5] } }, TODAY)).toThrow(
      '行业的序号 5 超出范围'
    );
  });
});

describe('fullYearsSince', () => {
  it('满了几个整年：到当天算满', () => {
    expect(fullYearsSince('2018-12-01', TODAY)).toBe(8);
    expect(fullYearsSince('2018-12-02', TODAY)).toBe(7);
    expect(fullYearsSince('2018-11-30', TODAY)).toBe(8);
    expect(fullYearsSince('2026-03-31', TODAY)).toBe(0);
  });
});

describe('capitalText', () => {
  it('千分位、最多四位小数，单位和币种写在后面', () => {
    expect(capitalText(2000, '元')).toBe('2,000万(元)');
    expect(capitalText(68.25, '元')).toBe('68.25万(元)');
    expect(capitalText(12_000, '港元')).toBe('12,000万(港元)');
  });
});
