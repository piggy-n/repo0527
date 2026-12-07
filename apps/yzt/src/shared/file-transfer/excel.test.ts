// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { validateExcelFile } from './excel';

describe('Excel 文件校验', () => {
  it('只看扩展名（不分大小写）和是否为空，大小交给后端', () => {
    expect(validateExcelFile({ name: '属性.XLSX', size: 10 })).toBe('');
    expect(validateExcelFile({ name: '属性.xls', size: 500_000_000 })).toBe('');
    expect(validateExcelFile({ name: '属性.xlsx.exe', size: 10 })).toContain('.xlsx');
    expect(validateExcelFile({ name: '空.xlsx', size: 0 })).toContain('为空');
  });
});
