// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { TransferNode } from './api';
import { descendantCodes, isTransferResource, pickerCodes, toPickerTree } from './transfer-tree';

// 按 2026-11-30、2026-12-08 实测的形状：「未分类」下资源 resource 为 null；目录 code 可能是 null；空目录也在里面
const TREE: TransferNode[] = [
  {
    code: 'unknown',
    name: '未分类',
    children: [{ code: 'spec_bhfw', name: 'BHFW', resource: null }]
  },
  {
    code: null,
    name: '基础库',
    children: [
      {
        code: 'tdzy',
        name: '土地资源',
        children: [
          {
            code: 'bgdc',
            name: '变更调查',
            children: [
              { code: 'bgdc_ccwjq', name: '拆除未尽区', resource: '变更调查' },
              { code: 'csxhjctb_dltbbha', name: '地类图斑变化面层', resource: '变更调查' }
            ]
          }
        ]
      },
      { code: 'hyzy', name: '海洋资源', children: [] }
    ]
  },
  { code: null, name: '公共库', children: [{ code: null, name: '气象', children: [] }] },
  { code: 'sqsx', name: '三区三线', children: [] }
];

describe('调入资源的树', () => {
  it('资源没有 children（含未分类 resource 为 null），目录有（空数组也是目录）', () => {
    expect(isTransferResource({ code: 'bgdc_ccwjq', name: '拆除未尽区', resource: '变更调查' })).toBe(true);
    expect(isTransferResource({ code: 'spec_bhfw', name: 'BHFW', resource: null })).toBe(true);
    expect(isTransferResource({ code: 'sqsx', name: '三区三线', children: [] })).toBe(false);
  });

  it('去掉下面没有资源的目录；资源的 key 是 code，目录的 key 按位置', () => {
    expect(toPickerTree(TREE)).toEqual([
      {
        key: 'dir.0',
        name: '未分类',
        resource: false,
        children: [{ key: 'spec_bhfw', name: 'BHFW', resource: true }]
      },
      {
        key: 'dir.1',
        name: '基础库',
        resource: false,
        children: [
          {
            key: 'dir.1.0',
            name: '土地资源',
            resource: false,
            children: [
              {
                key: 'dir.1.0.0',
                name: '变更调查',
                resource: false,
                children: [
                  { key: 'bgdc_ccwjq', name: '拆除未尽区', resource: true },
                  { key: 'csxhjctb_dltbbha', name: '地类图斑变化面层', resource: true }
                ]
              }
            ]
          }
        ]
      }
    ]);
    expect(toPickerTree([])).toEqual([]);
  });

  it('全部资源的 code；父级目录可递归收集其下属资源 code，并支持按条件过滤', () => {
    const picker = toPickerTree(TREE);
    expect([...pickerCodes(picker)]).toEqual(['spec_bhfw', 'bgdc_ccwjq', 'csxhjctb_dltbbha']);
    const unknown = picker[0];
    expect(unknown ? descendantCodes(unknown) : []).toEqual(['spec_bhfw']);
    const root = picker[1];
    expect(root ? descendantCodes(root) : []).toEqual(['bgdc_ccwjq', 'csxhjctb_dltbbha']);
    expect(root ? descendantCodes(root, item => item.name.includes('拆除')) : []).toEqual(['bgdc_ccwjq']);
    const leaf = root?.children?.[0]?.children?.[0]?.children?.[0];
    expect(leaf ? descendantCodes(leaf) : []).toEqual(['bgdc_ccwjq']);
  });
});
