import type { Page } from 'playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import { CURRENT_MAP_URL, expect, test as base } from './fixtures.ts';

// 测试登录令牌的编码，不包含真实凭据
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

interface Directory {
  id: string;
  name: string;
  icon?: string;
  code?: string;
  children?: Directory[] | null;
}

interface Backend {
  role: 'admin' | 'user';
  failWrite: boolean;
  failTree: boolean;
  failYears: boolean;
  failPage: boolean;
  failDetail: boolean;
  emptyAttributes: boolean;
  holdDetail?: Promise<void>;
  holdStatus: Map<string, Promise<void>>;
  statuses: { id: string; status: string | null }[];
  holdPage?: Promise<void>;
  holdDirectoryWrite?: Promise<void>;
  holdImport?: Promise<void>;
  detailYear: number | null;
  imported: boolean;
  imports: { fields: { key: string; name: string | null; value: string | number[] }[]; query: string; contentType: string; token: string | undefined }[];
  // 字典导入：query 里的分类 ID 和收到的表单
  dictImports: { categoryId: string | null; fields: { key: string; name: string | null; value: string | number[] }[] }[];
  holdDictImport?: Promise<void>;
  writes: string[];
  reads: string[];
  pages: { resource: string; pageNum: number; pageSize: number; layerName?: string; year?: string }[];
  // 只查一条的是资源条数（目录行尾按它显示操作），按目录 ID 记在这里，不算列表请求
  counts: string[];
  // 没有资源的节点 ID：列表为空，可以新增下级、删除
  empty: Set<string>;
  // 调入资源：可选树按哪个目标读的，调入时收到的表单
  transferTrees: (string | null)[];
  transfers: { contentType: string | undefined; id: string | null; codes: string | null }[];
  holdTransfer?: Promise<void>;
  // 单字段改名（查询配置改字段名称）：收到的 contentType、attrId 和 name；成功后读取按 attrId 给名称
  fieldNames: { contentType: string | undefined; attrId: string | null; name: string | null }[];
  holdFieldName?: Promise<void>;
  renamed: Map<string, string | null>;
  // 查询配置：字段启停、重要字段和关联字典收到的请求
  fieldStatuses: { contentType: string | undefined; attrId: string | null; status: string | null }[];
  fieldImportants: { contentType: string | undefined; attrId: string | null; status: string | null }[];
  fieldBinds: { attrId: string | null; dict: string | null }[];
  failDictionaryTree: boolean;
  // 目录设置里的资源：排序（目录 ID 和收到的正文）、改名（编码和名称）
  resourceSorts: { menuId: string; body: { code: string; sort: number }[] }[];
  resourceRenames: { code: string | null; name: string | null }[];
}

interface DictNode {
  id: string;
  name: string;
  parentId: string | null;
  children: DictNode[];
}

interface DictItemRecord {
  id: string;
  categoryId: string;
  mc: string;
  dm: string;
  xh: number;
  bz: string;
  pdm: string | null;
}

// 产物测试只使用本地接口样本，不导入源码，也不读写真实业务数据
const test = base.extend<{ resourceBackend: Backend }>({
  resourceBackend: [async ({ context }, use) => {
    const backend: Backend = { role: 'admin', failWrite: false, failTree: false, failYears: false,
      failPage: false, failDetail: false, emptyAttributes: false, holdStatus: new Map(), statuses: [],
      writes: [], reads: [], pages: [], counts: [], imports: [], dictImports: [], detailYear: 2025, imported: false,
      empty: new Set(['three', 'topic-1-0']), transferTrees: [], transfers: [], fieldNames: [], renamed: new Map(),
      fieldStatuses: [], fieldImportants: [], fieldBinds: [], failDictionaryTree: false, resourceSorts: [], resourceRenames: [] };
    const enabled = new Map<string, string>();
    const fieldEnabled = new Map<string, string>();
    const fieldImportant = new Map<string, string>();
    const fieldDicts = new Map<string, string>();
    const dictCategories: DictNode[] = [];
    const dictItems: DictItemRecord[] = [];
    let dictSeq = 0;
    const findDictName = (id: string): string | null => {
      for (const category of dictCategories) {
        const found = category.children.find(child => child.id === id);
        if (found) {
          return found.name;
        }
      }
      return null;
    };
    // 主题库 → 耕地保护区 → 永久基本农田、耕地后备资源 是第三级
    const groups: Directory[] = [
      { id: 'base', name: '基础库', children: ['土地资源', '地质/矿产资源', '海洋资源', '水资源', '森林资源',
        '草原资源', '湿地资源', '荒漠', '国家公园'].map((name, index) => ({ id: `base-${index}`, name,
        code: name === '国家公园' ? 'gjgyzy' : name === '湿地资源' ? 'sdzy' : undefined,
        icon: (name === '国家公园' ? '湿地资源' : name.replace('/', '_')) + '@1x.png' })) },
      { id: 'public', name: '公共库', children: ['气象', '水利', '生态'].map((name, index) => ({ id: `public-${index}`, name })) },
      { id: 'topic', name: '主题库', children: [
        { id: 'topic-0', name: '生态保护区' },
        { id: 'topic-1', name: '耕地保护区', children: [
          { id: 'topic-1-0', name: '永久基本农田' }, { id: 'topic-1-1', name: '耕地后备资源' }
        ] },
        { id: 'topic-2', name: '联合审批' }
      ] },
      { id: 'three', name: '三区三线', children: null }
    ];
    const find = (nodes: Directory[], id: string | null | undefined): Directory | undefined => {
      for (const node of nodes) {
        if (node.id === id) {
          return node;
        }
        const found = find(node.children ?? [], id);
        if (found) {
          return found;
        }
      }
      return undefined;
    };
    // 调入资源的可选树（形状同 2026-11-30 实测）：目标已去掉；水资源下的资源调走后就不在了，没有资源的目录也在
    const transferable = new Map([['szy_hl', '河流'], ['szy_hp', '湖泊'], ['szy_sk', '水库']]);
    const transferTree = () => [
      { code: null, name: '基础库', children: [
        { code: 'szy', name: '水资源', children: [...transferable].map(([code, name]) => ({
          code, name, resource: '水资源', geoType: null, yearList: [null] })) },
        { code: 'hyzy', name: '海洋资源', children: [] }
      ] },
      { code: null, name: '公共库', children: [{ code: null, name: '气象', children: [] }] }
    ];
    // 在原数组里删掉这些节点（任意层级）
    const removeIds = (nodes: Directory[], ids: string[]) => {
      for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const node = nodes[index];
        if (ids.includes(node.id)) {
          nodes.splice(index, 1);
        } else {
          removeIds(node.children ?? [], ids);
        }
      }
    };
    // 放到上级下面最后；没有上级（null）时放在顶层
    const append = (parentId: string | null | undefined, children: Directory[]) => {
      const parent = find(groups, parentId);
      if (parent) {
        parent.children = [...(parent.children ?? []), ...children];
      } else {
        groups.push(...children);
      }
    };
    // 调入资源节点下的资源名称（按目录 ID），列表里排在前面
    const transferred = new Map<string, string[]>();
    // 目录设置里的资源（按目录 ID）：没有资源的节点是空的，其余 4 项；调进来的排在前面
    const layerLists = new Map<string, { code: string; name: string }[]>();
    const layersOf = (id: string) => {
      const moved = (transferred.get(id) ?? []).map(name => ({ code: `moved_${name}`, name }));
      const known = layerLists.get(id) ?? (backend.empty.has(id) ? [] : ['地类图斑', '村级调查区', '城镇村等用地', '拆除未尽区']
        .map((name, index) => ({ code: `${id}_layer_${index}`, name })));
      const list = [...moved.filter(item => !known.some(entry => entry.code === item.code)), ...known];
      layerLists.set(id, list);
      return list;
    };
    await context.route('**/backend/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const endpoint = url.pathname.slice('/backend'.length);
      let data: unknown;
      let fail = false;
      if (endpoint.startsWith('/resource-center/') || endpoint === '/resource-management/layer/page' ||
        endpoint === '/resource-management/layer/struct' || endpoint === '/resource-management/layer/config') {
        backend.reads.push(endpoint);
      }
      if (endpoint === '/user/login') {
        const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'resource-test', exp: Math.floor(Date.now() / 1000) + 3600 })}.signature`;
        data = { token, loginName: 'resource-test', realName: '资源测试', roleCode: backend.role };
      } else if (endpoint === '/resource-center/tree') {
        data = groups;
        fail = backend.failTree;
      } else if (endpoint === '/resource-center/year/list') {
        data = ['2025', '2024', '2022'].map(year => ({ label: year, value: year }));
        fail = backend.failYears;
      } else if (endpoint === '/resource-management/layer/page') {
        const params = request.postDataJSON() as Backend['pages'][number];
        if (params.pageSize === 1) {
          backend.counts.push(params.resource);
        } else {
          backend.pages.push(params);
        }
        await backend.holdPage;
        fail = backend.failPage;
        const directoryName = find(groups, params.resource)?.name ?? params.resource;
        const moved = (transferred.get(params.resource) ?? []).map((name, index) => ({
          id: `moved-${index}`, layer_name: name, year: 2025, dataset_name: '水资源数据集', resource_name: directoryName,
          layer_code: `MOVED_${index}`, dataset_code: 'SZY', slice: false, enable: 'true'
        }));
        const rows = [...moved, ...Array.from({ length: backend.empty.has(params.resource) ? 0 : 23 }, (_, index) => ({
          id: `row-${index}`, layer_name: index === 0 ? '资源名称很长时应省略并且保留完整的悬浮提示文本' : `${directoryName}记录${index}`,
          year: index === 0 ? backend.detailYear : (index % 2 === 0 ? 2025 : 2024),
          dataset_name: '年度调查数据集', resource_name: directoryName,
          layer_code: `LAYER_${index}`, dataset_code: 'DATASET', slice: index % 2 === 0,
          enable: enabled.get(`row-${index}`) ?? (index % 3 === 0 ? 'false' : 'true')
        }))].filter(row => (!params.layerName || row.layer_name.includes(params.layerName)) &&
          (!params.year || String(row.year) === params.year));
        const pages = Math.ceil(rows.length / params.pageSize);
        const pageNum = Math.min(params.pageNum, Math.max(pages, 1));
        data = { list: rows.slice((pageNum - 1) * params.pageSize, pageNum * params.pageSize),
          total: rows.length, pages, pageNum, pageSize: params.pageSize };
      } else if (endpoint === '/resource-management/layer/status' && request.method() === 'POST') {
        const id = url.searchParams.get('id')!;
        const status = url.searchParams.get('status');
        backend.statuses.push({ id, status });
        await backend.holdStatus.get(id);
        fail = backend.failWrite;
        if (!fail && status !== null) { enabled.set(id, status); }
        data = null;
      } else if (endpoint === '/resource-management/layer/struct') {
        await backend.holdDetail;
        fail = backend.failDetail;
        const id = url.searchParams.get('id')!;
        data = { id, resourceName: '土地资源', datasetName: '年度调查数据集',
          datasetCode: 'DATASET', datasets: 'CCWJQ, CJDCQ, CJDCQJX, CZCDYD, CZKFBJ, DLTB, FJMSQ, GDDB, GFBQ',
          year: backend.detailYear, submit_unit: '江苏省基础地理信息中心', layerName: 'DLTB', layerCode: 'LAYER',
          elementType: '其他', layerRecord: 29307, coordinate: 'Geodetic Coordinate System 2000 (EPSG:4490)',
          attributes: backend.emptyAttributes ? [] : Array.from({ length: 33 }, (_, index) => ({
            attrId: index === 0 ? null : `attribute-${index}`, name: backend.renamed.has(`${id}-attr-${index}`)
              ? backend.renamed.get(`${id}-attr-${index}`) ?? null
              : index === 0 ? (backend.imported ? '导入后的字段' : null) : `属性名称${index}`,
            code: `FIELD_${index}`, fieldType: index === 0 ? 'Long' : 'String', fieldLength: '100', year: 2025,
            remark: index === 0 ? '必须保留的备注' : null
          })) };
      } else if (endpoint === '/resource-management/layer/create-attribute-by-excel' && request.method() === 'POST') {
        const contentType = request.headers()['content-type'];
        const incoming = new Request(request.url(), {
          method: 'POST', headers: { 'Content-Type': contentType }, body: request.postDataBuffer()!
        });
        // oxlint-disable-next-line typescript/no-deprecated -- 仅解析固定测试样本，不为测试引入 multipart 服务端依赖
        const form = await incoming.formData();
        const fields = await Promise.all(Array.from(form, async ([key, value]) => ({ key,
          name: typeof value === 'string' ? null : value.name,
          value: typeof value === 'string' ? value : [...new Uint8Array(await value.arrayBuffer())]
        })));
        backend.imports.push({ fields, query: url.search, contentType, token: request.headers().token });
        await backend.holdImport;
        fail = backend.failWrite;
        backend.imported = !fail;
        data = null;
      } else if (endpoint === '/resource-management/layer/edit/field' && request.method() === 'POST') {
        const contentType = request.headers()['content-type'];
        const incoming = new Request(request.url(), {
          method: 'POST', headers: { 'Content-Type': contentType }, body: request.postDataBuffer()!
        });
        // oxlint-disable-next-line typescript/no-deprecated -- 仅解析固定测试样本，不为测试引入 multipart 服务端依赖
        const form = await incoming.formData();
        const attrId = typeof form.get('attrId') === 'string' ? (form.get('attrId') as string) : null;
        const name = typeof form.get('name') === 'string' ? (form.get('name') as string) : null;
        backend.fieldNames.push({ contentType, attrId, name });
        await backend.holdFieldName;
        fail = backend.failWrite;
        if (!fail && attrId) {
          backend.renamed.set(attrId, name || null);
        }
        data = null;
      } else if (endpoint === '/resource-management/select/tree') {
        backend.transferTrees.push(url.searchParams.get('id'));
        data = transferTree();
      } else if (endpoint === '/resource-management/select/resource' && request.method() === 'POST') {
        // 后端按请求参数读取，前端用表单正文
        const form = new URLSearchParams(request.postData() ?? '');
        const id = form.get('id');
        const codes = form.get('codes');
        backend.transfers.push({ contentType: request.headers()['content-type'], id, codes });
        await backend.holdTransfer;
        fail = backend.failWrite;
        const target = find(groups, id);
        if (!fail && target) {
          const names = (codes ?? '').split(',').map(code => transferable.get(code) ?? code);
          (codes ?? '').split(',').forEach(code => transferable.delete(code));
          transferred.set(target.id, [...(transferred.get(target.id) ?? []), ...names]);
        }
        data = {};
      } else if (endpoint === '/resource-management/resource/tree') {
        data = layersOf(url.searchParams.get('id') ?? '');
      } else if (endpoint.startsWith('/resource-management/resource/sort/') && request.method() === 'PUT') {
        const menuId = decodeURIComponent(endpoint.slice('/resource-management/resource/sort/'.length));
        const body = request.postDataJSON() as Backend['resourceSorts'][number]['body'];
        backend.resourceSorts.push({ menuId, body });
        fail = backend.failWrite;
        if (!fail) {
          const list = layersOf(menuId);
          layerLists.set(menuId, body.flatMap(item => list.find(entry => entry.code === item.code) ?? []));
        }
        data = null;
      } else if (endpoint === '/resource-management/resource/name/update' && request.method() === 'POST') {
        const code = url.searchParams.get('code');
        const name = url.searchParams.get('name');
        backend.resourceRenames.push({ code, name });
        fail = backend.failWrite;
        if (!fail) {
          for (const list of layerLists.values()) {
            const item = list.find(entry => entry.code === code);
            if (item && name) {
              item.name = name;
            }
          }
        }
        data = null;
      } else if (endpoint === '/resource-management/layer/config') {
        await backend.holdDetail;
        fail = backend.failDetail;
        const id = url.searchParams.get('id') ?? '';
        data = backend.emptyAttributes ? [] : Array.from({ length: 33 }, (_, index) => {
          const attrId = `${id}-attr-${index}`;
          const dict = fieldDicts.get(attrId) ?? null;
          const baseControl = index === 2 ? 'DATE' : index === 3 ? 'AREA' : 'INPUT';
          return {
            attrId,
            name: backend.renamed.has(attrId)
              ? backend.renamed.get(attrId) ?? null
              : index === 0 ? (backend.imported ? '导入后的字段' : null) : `属性名称${index}`,
            code: `FIELD_${index}`,
            fieldType: index === 0 ? 'Long' : index === 2 ? 'Date' : 'String',
            fieldLength: '100',
            fieldPlaces: null,
            rangeValue: null,
            condition: null,
            remark: index === 0 ? '必须保留的备注' : null,
            property: null,
            year: backend.detailYear,
            enable: fieldEnabled.get(attrId) ?? 'true',
            enableImportant: fieldImportant.get(attrId) ?? (index === 1 ? 'true' : null),
            dict,
            control: dict ? 'SELECT' : baseControl,
            dictName: dict ? findDictName(dict) : null
          };
        });
      } else if (endpoint === '/resource-management/layer/config/update-status' && request.method() === 'POST') {
        const form = new URLSearchParams(request.postData() ?? '');
        const attrId = form.get('attrId');
        const status = form.get('status');
        backend.fieldStatuses.push({ contentType: request.headers()['content-type'], attrId, status });
        fail = backend.failWrite;
        if (!fail && attrId && status) {
          fieldEnabled.set(attrId, status);
        }
        data = null;
      } else if (endpoint === '/resource-management/layer/config/important-status' && request.method() === 'POST') {
        // multipart 的正文只按名字取两个文本字段
        const body = request.postData() ?? '';
        const part = (name: string) => new RegExp(`name="${name}"\r\n\r\n([^\r]*)`).exec(body)?.[1] ?? null;
        const attrId = part('attrId');
        const status = part('status');
        backend.fieldImportants.push({ contentType: request.headers()['content-type'], attrId, status });
        fail = backend.failWrite;
        if (!fail && attrId && status) {
          fieldImportant.set(attrId, status);
        }
        data = null;
      } else if (endpoint === '/resource-management/layer/config/bind-dict' && request.method() === 'POST') {
        const attrId = url.searchParams.get('attrId');
        const dict = url.searchParams.get('dict');
        backend.fieldBinds.push({ attrId, dict });
        fail = backend.failWrite;
        if (!fail && attrId) {
          if (dict?.trim()) {
            fieldDicts.set(attrId, dict);
          } else {
            fieldDicts.delete(attrId);
          }
        }
        data = null;
      } else if (endpoint === '/zd-category/tree') {
        fail = backend.failDictionaryTree;
        const keyword = url.searchParams.get('keyword')?.trim() ?? '';
        if (!keyword) {
          data = dictCategories;
        } else {
          data = dictCategories
            .map(category => {
              if (category.name.includes(keyword)) {
                return category;
              }
              const children = category.children.filter(child => child.name.includes(keyword));
              return children.length > 0 ? { ...category, children } : null;
            })
            .filter((entry): entry is DictNode => entry !== null);
        }
      } else if (endpoint === '/zd-category/add' && request.method() === 'POST') {
        const body = request.postDataJSON() as { name: string; parentId: string | null };
        fail = backend.failWrite;
        if (!fail) {
          dictSeq += 1;
          if (body.parentId === null) {
            dictCategories.push({ id: `cat-${dictSeq}`, name: body.name, parentId: null, children: [] });
          } else {
            const parent = dictCategories.find(entry => entry.id === body.parentId);
            parent?.children.push({ id: `dict-${dictSeq}`, name: body.name, parentId: body.parentId, children: [] });
          }
        }
        data = null;
      } else if (endpoint === '/zd-category/edit' && request.method() === 'POST') {
        const body = request.postDataJSON() as { id: string; name: string; parentId: string | null };
        fail = backend.failWrite;
        if (!fail) {
          const category = dictCategories.find(entry => entry.id === body.id);
          if (category) {
            category.name = body.name;
          } else {
            for (const entry of dictCategories) {
              const found = entry.children.find(child => child.id === body.id);
              if (found) {
                found.name = body.name;
                break;
              }
            }
          }
        }
        data = null;
      } else if (endpoint === '/zd-category/delete' && request.method() === 'POST') {
        const id = url.searchParams.get('id') ?? '';
        fail = backend.failWrite;
        if (!fail) {
          const categoryIndex = dictCategories.findIndex(entry => entry.id === id);
          if (categoryIndex >= 0) {
            const removed = dictCategories.splice(categoryIndex, 1)[0];
            const removedIds = new Set(removed.children.map(child => child.id));
            for (let index = dictItems.length - 1; index >= 0; index -= 1) {
              if (removedIds.has(dictItems[index].categoryId)) {
                dictItems.splice(index, 1);
              }
            }
          } else {
            for (const entry of dictCategories) {
              const childIndex = entry.children.findIndex(child => child.id === id);
              if (childIndex >= 0) {
                entry.children.splice(childIndex, 1);
                break;
              }
            }
            for (let index = dictItems.length - 1; index >= 0; index -= 1) {
              if (dictItems[index].categoryId === id) {
                dictItems.splice(index, 1);
              }
            }
          }
        }
        data = null;
      } else if (endpoint === '/type/item/import' && request.method() === 'POST') {
        const incoming = new Request(request.url(), {
          method: 'POST', headers: { 'Content-Type': request.headers()['content-type'] }, body: request.postDataBuffer()!
        });
        // oxlint-disable-next-line typescript/no-deprecated -- 仅解析固定测试样本，不为测试引入 multipart 服务端依赖
        const form = await incoming.formData();
        const fields = await Promise.all(Array.from(form, async ([key, value]) => ({ key,
          name: typeof value === 'string' ? null : value.name,
          value: typeof value === 'string' ? value : [...new Uint8Array(await value.arrayBuffer())]
        })));
        const categoryId = url.searchParams.get('categoryId');
        backend.dictImports.push({ categoryId, fields });
        await backend.holdDictImport;
        fail = backend.failWrite;
        if (!fail) {
          // 模拟后端：在分类下建一个导入的字典
          dictSeq += 1;
          const parent = dictCategories.find(entry => entry.id === categoryId);
          parent?.children.push({ id: `dict-${dictSeq}`, name: '导入字典', parentId: categoryId, children: [] });
        }
        data = null;
      } else if (endpoint === '/type/item/list') {
        const categoryId = url.searchParams.get('categoryId') ?? '';
        data = dictItems.filter(item => item.categoryId === categoryId);
      } else if (endpoint === '/type/item/add' && request.method() === 'POST') {
        const body = request.postDataJSON() as Omit<DictItemRecord, 'id'>;
        fail = backend.failWrite;
        if (!fail) {
          dictSeq += 1;
          dictItems.push({ id: `item-${dictSeq}`, ...body });
        }
        data = null;
      } else if (endpoint === '/type/item/edit' && request.method() === 'POST') {
        const body = request.postDataJSON() as DictItemRecord;
        fail = backend.failWrite;
        if (!fail) {
          const item = dictItems.find(entry => entry.id === body.id);
          if (item) {
            Object.assign(item, body);
          }
        }
        data = null;
      } else if (endpoint === '/type/item/delete' && request.method() === 'POST') {
        const id = url.searchParams.get('id') ?? '';
        fail = backend.failWrite;
        if (!fail) {
          const index = dictItems.findIndex(entry => entry.id === id);
          if (index >= 0) {
            dictItems.splice(index, 1);
          }
        }
        data = null;
      } else if (endpoint.startsWith('/resource-management/menu/')) {
        backend.writes.push(endpoint);
        await backend.holdDirectoryWrite;
        fail = backend.failWrite;
        if (!fail) {
          if (endpoint.endsWith('/delete')) {
            removeIds(groups, [url.searchParams.get('id') ?? '']);
          } else {
            const body = request.postDataJSON() as { id?: string; name: string; parentId?: string | null };
            if (endpoint.endsWith('/add')) {
              append(body.parentId, [{ id: `new-${backend.writes.length}`, name: body.name }]);
            } else {
              const node = find(groups, body.id);
              if (node) {
                node.name = body.name;
              }
            }
          }
        }
        data = null;
      } else {
        await route.fallback();
        return;
      }
      await route.fulfill({ json: fail ? { code: 500, msg: '模拟接口失败' } : { code: 200, data } });
    });
    await use(backend);
  }, { auto: true }]
});

/** 登录经过真实表单和管理员守卫，只替换后端响应 */
async function enter(page: Page) {
  await page.goto('/login');
  await page.getByPlaceholder('请输入账号').fill('resource-test');
  await page.getByPlaceholder('请输入密码').fill('resource-password');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page).toHaveURL(CURRENT_MAP_URL);
  await page.goto('/resource-management');
}

/** 截图等待真实过渡完成，避免把抽屉和弹窗动画中间帧当成最终布局 */
async function settleAnimations(page: Page) {
  await page.evaluate('Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getTiming().iterations)).map(a => a.finished.catch(() => {})))');
}

/**
 * 等一个资源节点的资源条数（只查一条的列表请求）返回、行尾按它渲染完；在触发请求之前调用，返回等待的函数。
 * 读的期间删除、新增下级也不显示，断言它们不在之前要先等，否则条数读到以前就通过了
 */
function countLoaded(page: Page, id: string) {
  const response = page.waitForResponse(item => {
    if (!item.url().endsWith('/backend/resource-management/layer/page')) {
      return false;
    }
    const body = item.request().postDataJSON() as { resource?: string; pageSize?: number } | null;
    return body?.resource === id && body.pageSize === 1;
  });
  return async () => {
    await response;
    // 响应到了以后查询更新和渲染还要一两帧
    await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  };
}

/** 树里名称是这个的一行（.el-tree-node__content） */
const treeRow = (page: Page, name: string) =>
  page.locator('.el-tree-node__content').filter({ has: page.locator('[title]').getByText(name, { exact: true }) });

const settingsDialog = (page: Page) => page.getByRole('dialog', { name: '目录设置', exact: true });

/** 目录设置卡片上的按钮（调入资源、新增下级、删除） */
const settingsButton = (page: Page, name: string) => settingsDialog(page).getByRole('button', { name, exact: true });

/** 悬停这一行、点行尾的设置，等目录设置打开 */
async function openSettings(page: Page, name: string) {
  const row = treeRow(page, name).first();
  await row.hover();
  await row.getByRole('button', { name: `设置${name}`, exact: true }).click();
  await expect(settingsDialog(page).locator('[class*="_nameText_"]')).toHaveText(name);
}

async function closeSettings(page: Page) {
  await settingsDialog(page).locator('.el-dialog__headerbtn').click();
  await expect(settingsDialog(page)).not.toBeVisible();
}

test('目录整行悬浮时出现设置、移出后隐藏且不占宽；键盘能进入设置；非顶层的资源节点才显示统一图标', async ({ page }, testInfo) => {
  await enter(page);
  const row = treeRow(page, '三区三线');
  const actions = row.locator('[class*="_actions_"]');
  const label = row.locator('[class*="_name_"]');
  await row.scrollIntoViewIfNeeded();
  await page.mouse.move(700, 130);
  await expect(actions).toBeHidden();
  const before = await label.boundingBox();
  // 操作出现时占宽，名称变窄；隐藏后让出来
  await row.hover({ position: { x: 2, y: 18 } });
  await expect(actions).toBeVisible();
  expect((await label.boundingBox())?.width).toBeLessThan(before?.width ?? 0);
  await page.mouse.move(700, 130);
  for (let index = 0; index < 3; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- 连续移入移出检验整行而非仅文字的悬浮区域
    await row.hover({ position: { x: 2, y: 18 } });
    // oxlint-disable-next-line no-await-in-loop -- 必须在移出前检查显示状态
    await expect(actions).toBeVisible();
    // oxlint-disable-next-line no-await-in-loop -- 保留真实鼠标序列
    await page.mouse.move(700, 130);
    // oxlint-disable-next-line no-await-in-loop -- 必须在下一轮移入前检查隐藏状态
    await expect(actions).toBeHidden();
  }
  expect(await label.boundingBox()).toEqual(before);
  await row.hover();
  // 行尾只有一个设置；单独截一行看图标
  await expect(row.getByRole('button')).toHaveCount(1);
  await row.screenshot({ path: testInfo.outputPath('directory-row-empty.png') });
  await row.getByRole('button', { name: '设置三区三线', exact: true }).click();
  await expect(settingsDialog(page)).toBeVisible();
  await closeSettings(page);
  // 鼠标关闭弹窗后焦点回到按钮，移开鼠标操作照样隐藏
  await page.mouse.move(700, 130);
  await expect(actions).toBeHidden();
  // 键盘：从头部按钮 Tab 到搜索框、再 Tab 进树，焦点在第一个节点上时它的设置出现，再 Tab 进入；回车打开，Esc 关闭
  await page.getByRole('button', { name: '新增目录', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: '搜索目录', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(treeRow(page, '基础库').locator('[class*="_actions_"]')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '设置基础库', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(settingsDialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settingsDialog(page)).not.toBeVisible();
  // 节点名称前都没有图标（用户 2026-12-07）
  await expect(page.locator('.el-tree [class*="_row_"] > svg')).toHaveCount(0);
  const dataRow = page.locator('.el-table__row').first();
  const height = (await dataRow.boundingBox())!.height;
  expect(height).toBeGreaterThanOrEqual(48);
  expect(height).toBeLessThanOrEqual(50);
  await expect(dataRow.locator('td').first()).toHaveCSS('padding', '12px 0px');
  await expect(dataRow.locator('.cell').first()).toHaveCSS('padding', '0px 12px');
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('directory-keyboard-and-table.png') });
});

test.describe('触屏目录操作', () => {
  test.use({ hasTouch: true });
  test('字典行在触屏上重命名、删除一直显示', async ({ page }) => {
    await enter(page);
    await page.goto('/system-management/dictionary');
    await page.getByRole('button', { name: '新增分类', exact: true }).tap();
    const categoryDialog = page.getByRole('dialog', { name: '新增分类', exact: true });
    await categoryDialog.getByRole('textbox').fill('国土调查');
    await categoryDialog.getByRole('button', { name: '保存', exact: true }).tap();
    await page.getByRole('button', { name: '在国土调查新增字典', exact: true }).tap();
    const dictionaryDialog = page.getByRole('dialog', { name: '新增字典', exact: true });
    await dictionaryDialog.getByRole('textbox').fill('地类编码');
    await dictionaryDialog.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(dictionaryDialog).toBeHidden();
    await page.evaluate('document.activeElement?.blur()');
    const row = page.locator('.el-tree-node__content').filter({ has: page.locator('[title="地类编码"]') });
    await expect(row.locator('[class*="_actions_"]')).toBeVisible();
    await expect(row.getByRole('button', { name: '删除地类编码', exact: true })).toBeVisible();
  });

  test('无需悬浮即可打开和关闭目录设置', async ({ page }) => {
    await enter(page);
    const open = page.getByRole('button', { name: '设置土地资源', exact: true });
    await expect(open).toBeVisible();
    await open.tap();
    await expect(settingsDialog(page)).toBeVisible();
    await settingsDialog(page).locator('.el-dialog__headerbtn').tap();
    await expect(settingsDialog(page)).not.toBeVisible();
    await expect(open).toBeVisible();
  });
});

test('目录维护：设置里新增下级、改名、删除，和设置弹窗互斥；列表联动、失败保留草稿和重试；正式页面没有刷新按钮', async ({ page, resourceBackend }, testInfo) => {
  const landCounted = countLoaded(page, 'base-0');
  await enter(page);
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toHaveCount(0);
  // 目录节点：调入资源、删除置灰，新增下级可用，没有资源列表
  await openSettings(page, '基础库');
  await expect(settingsButton(page, '调入资源')).toBeDisabled();
  await expect(settingsButton(page, '删除')).toBeDisabled();
  await expect(settingsDialog(page).getByText('顶层目录', { exact: true })).toBeVisible();
  await expect(settingsDialog(page).getByRole('list', { name: '资源' })).toHaveCount(0);
  await expect(settingsDialog(page).locator('[class*="_card_"]')).toHaveCSS('background-color', 'rgb(245, 247, 251)');
  // 新增下级：先关设置再开新增弹窗，不叠两层；同一父级下不允许重名（基础库下已有「水资源」），取消后回到设置
  await settingsButton(page, '新增下级').click();
  const add = page.getByRole('dialog', { name: '新增下级目录', exact: true });
  await expect(add).toBeVisible();
  await expect(settingsDialog(page)).not.toBeVisible();
  await add.getByPlaceholder('请输入目录名称').fill('水资源');
  await add.getByRole('button', { name: '保存', exact: true }).click();
  await expect(add.getByText('名称已存在', { exact: true })).toBeVisible();
  await add.getByRole('button', { name: '取消', exact: true }).click();
  await expect(add).not.toBeVisible();
  await expect(settingsDialog(page)).toBeVisible();
  await closeSettings(page);

  // 顶层的三区三线：新增下级，失败保留草稿，成功后选中新节点并回到设置
  await openSettings(page, '三区三线');
  await settingsButton(page, '新增下级').click();
  await expect(add.getByText('三区三线', { exact: true })).toBeVisible();
  await expect(add.locator('.el-dialog__header')).toHaveCSS('background-color', 'rgb(241, 244, 248)');
  await expect(add.locator('.el-dialog__header')).toHaveCSS('min-height', '48px');
  await expect(add.getByRole('heading', { name: '新增下级目录' })).toHaveCSS('font-size', '16px');
  await add.getByRole('button', { name: '保存', exact: true }).click();
  await expect(add.getByText('请输入目录名称', { exact: true })).toBeVisible();
  await add.getByPlaceholder('请输入目录名称').fill(' 新目录 ');
  resourceBackend.failWrite = true;
  await add.getByRole('button', { name: '保存', exact: true }).click();
  await expect(add.getByText('模拟接口失败')).toBeVisible();
  await expect(add.getByPlaceholder('请输入目录名称')).toHaveValue(' 新目录 ');
  resourceBackend.failWrite = false;
  await add.getByRole('button', { name: '保存', exact: true }).click();
  await expect(add).not.toBeVisible();
  // 新增后选中新节点；三区三线有了下级，成了目录节点，回到的设置里调入资源、删除置灰
  await expect(page.locator('.el-tree-node.is-current > .el-tree-node__content')).toHaveText('新目录');
  await expect(page.locator('h2').filter({ hasText: '新目录' })).toBeVisible();
  await expect(settingsDialog(page)).toBeVisible();
  await expect(settingsButton(page, '调入资源')).toBeDisabled();
  await expect(settingsButton(page, '删除')).toBeDisabled();
  // 允许父子重名：在「三区三线」下新增同名子目录「三区三线」，并准确选中新节点
  await settingsButton(page, '新增下级').click();
  await add.getByPlaceholder('请输入目录名称').fill('三区三线');
  await add.getByRole('button', { name: '保存', exact: true }).click();
  await expect(add).not.toBeVisible();
  await expect(page.locator('.el-tree-node.is-current > .el-tree-node__content')).toHaveText('三区三线');
  await closeSettings(page);

  // 设置里就地改名：回车提交；按目录 ID 查询，重命名当前目录不清空筛选草稿
  await treeRow(page, '土地资源').click();
  await expect(page.locator('h2').filter({ hasText: '土地资源' })).toBeVisible();
  await page.getByPlaceholder('请输入资源名称').fill('旧草稿');
  await openSettings(page, '土地资源');
  await expect(settingsDialog(page).getByText('基础库', { exact: true })).toBeVisible();
  await settingsDialog(page).getByRole('button', { name: '编辑土地资源的名称', exact: true }).click();
  const nameInput = settingsDialog(page).getByRole('textbox', { name: '目录名称', exact: true });
  await expect(nameInput).toBeFocused();
  await nameInput.fill('土地调查');
  await nameInput.press('Enter');
  await expect(settingsDialog(page).locator('[class*="_nameText_"]')).toHaveText('土地调查');
  await expect(page.locator('h2').filter({ hasText: '土地调查' })).toBeVisible();
  await expect(page.getByPlaceholder('请输入资源名称')).toHaveValue('旧草稿');
  // 有资源的资源节点：删除置灰，调入资源、新增下级可用；悬停置灰的按钮看到原因
  await landCounted();
  await expect(settingsButton(page, '调入资源')).toBeEnabled();
  await expect(settingsButton(page, '新增下级')).toBeEnabled();
  await expect(settingsButton(page, '删除')).toBeDisabled();
  await settingsButton(page, '删除').locator('xpath=..').hover();
  await expect(page.getByRole('tooltip').filter({ hasText: '目录下有资源' })).toBeVisible();
  await settleAnimations(page);
  await settingsDialog(page).locator('.el-dialog').screenshot({ path: testInfo.outputPath('directory-settings-filled.png') });
  await closeSettings(page);
  expect(resourceBackend.writes).toHaveLength(4);

  // 别处把资源调走以后（这里改本地接口），重新进入页面读到新的条数，删除能用
  resourceBackend.empty.add('base-0');
  const emptiedCounted = countLoaded(page, 'base-0');
  await page.reload();
  await expect(page.locator('h2').filter({ hasText: '土地调查' })).toBeVisible();
  await openSettings(page, '土地调查');
  await emptiedCounted();
  // 删除：先关设置再确认，取消后回到设置
  await settingsButton(page, '删除').click();
  const remove = page.getByRole('dialog', { name: '删除目录', exact: true });
  await expect(remove).toBeVisible();
  await expect(settingsDialog(page)).not.toBeVisible();
  await remove.getByRole('button', { name: '取消', exact: true }).click();
  await expect(remove).not.toBeVisible();
  await expect(settingsDialog(page)).toBeVisible();
  expect(resourceBackend.writes).toHaveLength(4);
  // 删除失败：提示原因，回到设置
  await settingsButton(page, '删除').click();
  resourceBackend.failWrite = true;
  await remove.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByText('模拟接口失败', { exact: true })).toBeVisible();
  await expect(settingsDialog(page)).toBeVisible();
  resourceBackend.failWrite = false;
  // 删除成功：不再回到设置，选中下一个资源节点
  await settingsButton(page, '删除').click();
  await remove.getByRole('button', { name: '删除', exact: true }).click();
  await expect(remove).not.toBeVisible();
  await expect(page.locator('h2').filter({ hasText: '地质/矿产资源' })).toBeVisible();
  await expect(settingsDialog(page)).not.toBeVisible();
});

test('目录设置里的资源：按住手柄拖、上移下移置顶置底即时保存，就地改名', async ({ page, resourceBackend }, testInfo) => {
  await enter(page);
  await openSettings(page, '水资源');
  const list = settingsDialog(page).getByRole('list', { name: '资源', exact: true });
  const names = () => list.locator('[data-code] [class*="_name_"] [title]').allTextContents();
  await expect(list.locator('[data-code]')).toHaveCount(4);
  const toolbar = settingsDialog(page).getByRole('toolbar', { name: '资源排序', exact: true });
  // 没选中时四个都不能点
  await expect(toolbar.getByRole('button', { name: '资源上移', exact: true })).toHaveAttribute('aria-disabled', 'true');
  // 选中第一行：上移、置顶不能点，下移把它挪到第二，停一会儿后整份提交
  await list.locator('[data-code]').first().click();
  await expect(toolbar.getByRole('button', { name: '资源置顶', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await toolbar.getByRole('button', { name: '资源下移', exact: true }).click();
  await toolbar.getByRole('button', { name: '资源置底', exact: true }).click();
  expect(await names()).toEqual(['村级调查区', '城镇村等用地', '拆除未尽区', '地类图斑']);
  await expect.poll(() => resourceBackend.resourceSorts.length).toBe(1);
  expect(resourceBackend.resourceSorts[0]).toEqual({
    menuId: 'base-3',
    body: ['base-3_layer_1', 'base-3_layer_2', 'base-3_layer_3', 'base-3_layer_0'].map((code, index) => ({ code, sort: index + 1 }))
  });
  // 手柄上的方向键同上移下移
  await list.locator('[data-code="base-3_layer_0"] [data-handle]').focus();
  await page.keyboard.press('ArrowUp');
  expect(await names()).toEqual(['村级调查区', '城镇村等用地', '地类图斑', '拆除未尽区']);
  await expect.poll(() => resourceBackend.resourceSorts.length).toBe(2);
  // 按住手柄拖到最前
  // SortableJS 走原生拖放，开始拖动放在下一轮任务里：先挪一点等它开始，再移到目标
  const from = await list.locator('[data-code="base-3_layer_3"] [data-handle]').boundingBox();
  const to = await list.locator('[data-code]').first().boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2 - 4);
  await page.waitForTimeout(100);
  await page.mouse.move(to!.x + 40, to!.y + 4, { steps: 10 });
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect.poll(names).toEqual(['拆除未尽区', '村级调查区', '城镇村等用地', '地类图斑']);
  await expect.poll(() => resourceBackend.resourceSorts.length).toBe(3);
  // 失败时回到后端的顺序
  resourceBackend.failWrite = true;
  await list.locator('[data-code="base-3_layer_0"]').click();
  await toolbar.getByRole('button', { name: '资源置顶', exact: true }).click();
  await expect(page.getByText('排序保存失败：模拟接口失败', { exact: true })).toBeVisible();
  await expect.poll(names).toEqual(['拆除未尽区', '村级调查区', '城镇村等用地', '地类图斑']);
  resourceBackend.failWrite = false;

  // 就地改名：回车提交编码和名称，Esc 放弃
  await list.locator('[data-code="base-3_layer_1"]').hover();
  await list.getByRole('button', { name: '编辑村级调查区的名称', exact: true }).click();
  const input = list.getByRole('textbox', { name: 'base-3_layer_1的资源名称', exact: true });
  await input.fill('村级调查范围');
  await input.press('Enter');
  await expect(list.getByText('村级调查范围', { exact: true })).toBeVisible();
  await expect.poll(() => resourceBackend.resourceRenames).toEqual([{ code: 'base-3_layer_1', name: '村级调查范围' }]);
  await list.getByRole('button', { name: '编辑地类图斑的名称', exact: true }).click();
  await list.getByRole('textbox', { name: 'base-3_layer_0的资源名称', exact: true }).press('Escape');
  await expect(list.getByText('地类图斑', { exact: true })).toBeVisible();
  expect(resourceBackend.resourceRenames).toHaveLength(1);
  await settleAnimations(page);
  await settingsDialog(page).locator('.el-dialog').screenshot({ path: testInfo.outputPath('directory-settings-resources.png') });

  // 窄屏：卡片的按钮换到名称下一行，弹窗整个在窗口里
  for (const [width, height] of [[390, 844], [1440, 600]]) {
    // oxlint-disable-next-line no-await-in-loop -- 同一弹窗逐个改变尺寸检查
    await page.setViewportSize({ width, height });
    // oxlint-disable-next-line no-await-in-loop -- 等布局稳定再量
    await settleAnimations(page);
    // oxlint-disable-next-line no-await-in-loop -- 逐个尺寸量弹窗
    const box = await settingsDialog(page).locator('.el-dialog').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height);
    // oxlint-disable-next-line no-await-in-loop -- 逐个尺寸截图
    await page.screenshot({ path: testInfo.outputPath(`directory-settings-${width}-${height}.png`) });
  }
});

async function expandTopic(page: Page) {
  await treeRow(page, '主题库').click();
  await treeRow(page, '耕地保护区').click();
}

test('多级目录：第三级能选中、名称跟着高亮；收起选中所在的目录不弹开；目录树没有复选框', async ({ page, resourceBackend }) => {
  await enter(page);
  const current = page.locator('.el-tree-node.is-current > .el-tree-node__content');
  const label = (name: string) => treeRow(page, name).locator('[class*="_name_"]');
  // 先选二级再选三级：文字、底色跟着新节点高亮，上一个节点恢复，右侧换成新节点的资源
  await treeRow(page, '海洋资源').click();
  await expect(page.locator('h2').filter({ hasText: '海洋资源' })).toBeVisible();
  // 默认只展开选中节点所在的路径，别的目录逐级点开
  await expect(treeRow(page, '耕地保护区')).toBeHidden();
  await expandTopic(page);
  await treeRow(page, '耕地后备资源').click();
  await expect(current).toHaveText('耕地后备资源');
  await expect(page.locator('h2').filter({ hasText: '耕地后备资源' })).toBeVisible();
  await expect(page.getByText('主题库 / 耕地保护区', { exact: true })).toBeVisible();
  await expect(label('耕地后备资源')).toHaveCSS('color', 'rgb(89, 126, 247)');
  await expect(label('海洋资源')).not.toHaveCSS('color', 'rgb(89, 126, 247)');
  expect(resourceBackend.pages.at(-1)?.resource).toBe('topic-1-1');
  // 点目录节点只收起，选中不变，也不会因为恢复高亮又展开
  await treeRow(page, '耕地保护区').click();
  await expect(treeRow(page, '耕地保护区').locator('xpath=..')).not.toHaveClass(/is-expanded/);
  await expect(page.locator('h2').filter({ hasText: '耕地后备资源' })).toBeVisible();
  await treeRow(page, '耕地保护区').click();
  await expect(current).toHaveText('耕地后备资源');

  // 后端只支持调整资源的归属目录：目录树不勾选，调入资源在目录设置里
  await expect(page.locator('.el-tree .el-checkbox')).toHaveCount(0);
});

test('调入资源：目录设置里打开（先关设置），父级目录支持全选与半选联动，仅提交资源 code；失败保留，成功后选中目标、回到设置', async ({ page, resourceBackend }, testInfo) => {
  const filledCounted = countLoaded(page, 'topic-1-1');
  await enter(page);
  await expect(page.locator('h2').filter({ hasText: '土地资源' })).toBeVisible();
  await expandTopic(page);
  // 有下级的目录节点不列资源，调入资源置灰
  await openSettings(page, '耕地保护区');
  await expect(settingsButton(page, '调入资源')).toBeDisabled();
  await settleAnimations(page);
  await settingsDialog(page).locator('.el-dialog').screenshot({ path: testInfo.outputPath('directory-settings-directory.png') });
  await closeSettings(page);
  // 有资源的资源节点：删除置灰，调入资源照常
  await openSettings(page, '耕地后备资源');
  await filledCounted();
  await expect(settingsButton(page, '删除')).toBeDisabled();
  await settingsButton(page, '调入资源').click();
  const dialog = page.getByRole('dialog', { name: '调入资源', exact: true });
  await expect(dialog).toBeVisible();
  await expect(settingsDialog(page)).not.toBeVisible();
  await expect(dialog.getByText('主题库 / 耕地保护区 / 耕地后备资源', { exact: true })).toBeVisible();
  expect(resourceBackend.transferTrees).toEqual(['topic-1-1']);
  const pick = (name: string) =>
    dialog.locator('.el-tree-node__content').filter({ has: page.locator('[title]').getByText(name, { exact: true }) });
  // 含资源的父级目录与资源都显示复选框，没有资源的目录不列；资源整行可点
  await expect(pick('基础库').locator('.el-checkbox')).toBeVisible();
  await expect(pick('水资源').locator('.el-checkbox')).toBeVisible();
  await expect(pick('河流').locator('.el-checkbox')).toBeVisible();
  await expect(dialog.getByText('海洋资源', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText('气象', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '确定', exact: true })).toBeDisabled();
  // 点父级复选框快捷全选其下全部 3 项资源
  await pick('水资源').locator('.el-checkbox').click();
  await expect(dialog.getByText('已选 3 项', { exact: true })).toBeVisible();
  await expect(pick('水资源').locator('xpath=..')).toHaveClass(/is-checked/);
  await expect(pick('基础库').locator('xpath=..')).toHaveClass(/is-checked/);
  // 取消其中一项，父级自动进入半选态
  await pick('湖泊').click();
  await expect(dialog.getByText('已选 2 项', { exact: true })).toBeVisible();
  await expect(pick('水资源').locator('.el-checkbox__input')).toHaveClass(/is-indeterminate/);
  await expect(pick('基础库').locator('.el-checkbox__input')).toHaveClass(/is-indeterminate/);
  // 键盘在父级按空格全选、再按取消全选，再点选「河流」「水库」验证仅提交资源 code
  await pick('水资源').locator('xpath=..').focus();
  await page.keyboard.press('Space');
  await expect(dialog.getByText('已选 3 项', { exact: true })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(dialog.getByText('已选 0 项', { exact: true })).toBeVisible();
  await pick('河流').click();
  await pick('水库').click();
  await expect(dialog.getByText('已选 2 项', { exact: true })).toBeVisible();
  await expect(pick('水资源').locator('.el-checkbox__input')).toHaveClass(/is-indeterminate/);
  // 筛选不影响已勾的
  await dialog.getByPlaceholder('资源名称').fill('湖');
  await expect(pick('河流')).toBeHidden();
  await expect(pick('湖泊')).toBeVisible();
  await dialog.getByPlaceholder('资源名称').fill('');
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('resource-transfer-dialog.png') });

  // 失败时弹窗和勾选都留着
  resourceBackend.failWrite = true;
  await dialog.getByRole('button', { name: '确定', exact: true }).click();
  await expect(dialog.getByText('模拟接口失败', { exact: true })).toBeVisible();
  await expect(dialog.getByText('已选 2 项', { exact: true })).toBeVisible();
  resourceBackend.failWrite = false;
  // 提交中不能关闭、不能改勾选
  let release: (() => void) | undefined;
  resourceBackend.holdTransfer = new Promise<void>(resolve => { release = resolve; });
  await dialog.getByRole('button', { name: '确定', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
  await expect(dialog.locator('.el-tree')).toHaveClass(/tree-checkbox-locked/);
  release?.();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('已调入 2 项资源', { exact: true })).toBeVisible();
  expect(resourceBackend.transfers.at(-1)).toMatchObject({ id: 'topic-1-1', codes: 'szy_hl,szy_sk' });
  expect(resourceBackend.transfers.at(-1)?.contentType).toMatch(/^application\/x-www-form-urlencoded/);
  // 选中调到的节点，列表里是调进来的资源
  await expect(page.locator('h2').filter({ hasText: '耕地后备资源' })).toBeVisible();
  await expect(page.locator('.el-table__row').filter({ hasText: '河流' })).toHaveCount(1);
  await expect(page.locator('.el-table__row').filter({ hasText: '水库' })).toHaveCount(1);
  // 回到设置，资源列表里有调进来的
  await expect(settingsDialog(page)).toBeVisible();
  await expect(settingsDialog(page).getByRole('list', { name: '资源', exact: true }).getByText('河流', { exact: true })).toBeVisible();
  // 再打开时重新读取，已调走的不在了
  await settingsButton(page, '调入资源').click();
  await expect(pick('湖泊')).toBeVisible();
  await expect(pick('河流')).toHaveCount(0);
  expect(resourceBackend.transferTrees).toEqual(['topic-1-1', 'topic-1-1']);
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('resource-transfer-after.png') });
});

test('图层启停按行等待、并发与失败重试；查看只保留文字', async ({ page, resourceBackend }, testInfo) => {
  await enter(page);
  const rows = page.locator('.el-table__row');
  await expect(rows).toHaveCount(20);
  await expect(page.getByRole('button', { name: '查看', exact: true }).first().locator('svg')).toHaveCount(0);
  const first = rows.nth(0).getByRole('switch');
  const second = rows.nth(1).getByRole('switch');
  await expect(first).not.toBeChecked();
  await expect(second).toBeChecked();
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  resourceBackend.holdStatus.set('row-0', new Promise<void>(resolve => { releaseFirst = resolve; }));
  resourceBackend.holdStatus.set('row-1', new Promise<void>(resolve => { releaseSecond = resolve; }));
  await rows.nth(0).locator('.el-switch').click();
  await expect(first).toBeDisabled();
  await expect(first).not.toBeChecked();
  await rows.nth(1).locator('.el-switch').click();
  await expect(second).toBeDisabled();
  await expect(second).toBeChecked();
  await expect.poll(() => resourceBackend.statuses).toEqual([
    { id: 'row-0', status: 'true' }, { id: 'row-1', status: 'false' }
  ]);
  releaseSecond();
  await expect(second).toBeEnabled();
  await expect(second).not.toBeChecked();
  await expect(first).toBeDisabled();
  await expect(first).not.toBeChecked();
  releaseFirst();
  await expect(first).toBeEnabled();
  await expect(first).toBeChecked();
  resourceBackend.failWrite = true;
  await rows.nth(0).locator('.el-switch').click();
  await expect(page.locator('.el-message').filter({ hasText: '模拟接口失败' })).toBeVisible();
  await expect(first).toBeEnabled();
  await expect(first).toBeChecked();
  resourceBackend.failWrite = false;
  await rows.nth(0).locator('.el-switch').click();
  await expect(first).not.toBeChecked();
  await expect(first).toBeEnabled();
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('resource-status.png') });
});

test('启停成功但列表刷新失败时保留旧状态并禁止重复写，读取重试恢复真实状态', async ({ page, resourceBackend }) => {
  await enter(page);
  const first = page.locator('.el-table__row').first().getByRole('switch');
  await expect(first).not.toBeChecked();
  resourceBackend.failPage = true;
  await page.locator('.el-table__row').first().locator('.el-switch').click();
  await expect(page.getByText('刷新失败，以下为上次结果。', { exact: false })).toBeVisible();
  await expect(first).not.toBeChecked();
  await expect(first).toBeDisabled();
  resourceBackend.failPage = false;
  await page.getByRole('button', { name: '重试列表', exact: true }).click();
  await expect(first).toBeChecked();
  await expect(first).toBeEnabled();
  expect(resourceBackend.statuses).toEqual([{ id: 'row-0', status: 'true' }]);
});

test('筛选、分页、空结果与页面错误区重试', async ({ page, resourceBackend }) => {
  resourceBackend.failTree = true;
  resourceBackend.failYears = true;
  await enter(page);
  await expect(page.getByText('目录加载失败', { exact: false })).toBeVisible();
  resourceBackend.failTree = false;
  resourceBackend.failPage = true;
  await page.getByRole('button', { name: '重试目录', exact: true }).click();
  await expect(page.getByText('资源列表加载失败', { exact: false })).toBeVisible();
  resourceBackend.failPage = false;
  await page.getByRole('button', { name: '重试列表', exact: true }).click();
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  resourceBackend.failYears = false;
  await page.getByRole('button', { name: '重试年份', exact: true }).click();
  await expect(page.getByRole('button', { name: '重试年份', exact: true })).toHaveCount(0);
  await page.locator('.el-pager').getByText('2', { exact: true }).click();
  await expect(page.locator('.el-table__row').first()).toContainText('土地资源记录20');
  await page.locator('.el-pagination__sizes .el-select__wrapper').click();
  await page.getByRole('option', { name: '10条/页', exact: true }).click();
  await expect(page.locator('.el-pager .is-active')).toHaveText('1');
  await expect(page.locator('.el-table__row')).toHaveCount(10);
  await page.locator('.el-pagination__sizes .el-select__wrapper').click();
  await page.getByRole('option', { name: '20条/页', exact: true }).click();
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  await page.getByPlaceholder('请输入资源名称').fill('记录');
  await page.locator('.el-form-item').filter({ hasText: '年份' }).locator('.el-select__wrapper').click();
  await page.getByRole('option', { name: '2024', exact: true }).click();
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.locator('.el-table__row').first()).toContainText('土地资源记录1');
  await expect.poll(() => resourceBackend.pages.at(-1)).toMatchObject({ layerName: '记录', year: '2024', pageNum: 1 });
  await page.getByPlaceholder('请输入资源名称').fill('不存在的名称');
  await page.getByPlaceholder('请输入资源名称').press('Enter');
  await expect(page.getByText('暂无资源，可调整筛选条件后查询')).toBeVisible();
  await page.getByRole('button', { name: '重置', exact: true }).click();
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  resourceBackend.failPage = true;
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.getByText('刷新失败，以下为上次结果。', { exact: false })).toBeVisible();
  await expect(page.locator('.el-table__row')).toHaveCount(20);
});

test('多尺寸布局、长名称、目录抽屉及窄屏弹窗', async ({ page }, testInfo) => {
  await enter(page);
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  await page.evaluate('document.fonts.ready');
  const checkSize = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.locator('html').evaluate(
      (element: { scrollWidth: number }, viewportWidth) => element.scrollWidth <= viewportWidth, width
    )).toBe(true);
    await expect(page.locator('.el-pagination')).toBeVisible();
    const pager = await page.locator('.el-pagination').boundingBox();
    expect(pager!.x).toBeGreaterThanOrEqual(0);
    expect(pager!.x + pager!.width).toBeLessThanOrEqual(width);
    expect(pager!.y + pager!.height).toBeLessThanOrEqual(height);
    // 翻页按钮必须和页码同行，不能在窄屏换行到条数选择旁
    const previous = await page.getByRole('button', { name: '上一页', exact: true }).boundingBox();
    const next = await page.getByRole('button', { name: '下一页', exact: true }).boundingBox();
    expect(previous!.y).toBe(next!.y);
    expect((await page.locator('.el-pager').boundingBox())!.y).toBe(previous!.y);
    if (width < 1200) {
      await page.getByRole('button', { name: '资源目录', exact: true }).click();
      await expect(page.getByRole('button', { name: '关闭资源目录', exact: true })).toBeVisible();
      await page.locator('.el-drawer').getByText('水资源', { exact: true }).click();
      await expect(page.locator('.el-drawer')).not.toBeVisible();
    }
    await settleAnimations(page);
    await page.screenshot({ path: testInfo.outputPath(`resource-${width}-${height}.png`) });
  };
  for (const [width, height] of [[1440, 900], [1200, 800], [1199, 800], [760, 640], [390, 844], [1440, 600]]) {
    // oxlint-disable-next-line no-await-in-loop -- 同一页面逐个改变尺寸，等待布局和抽屉稳定后再检查下一尺寸
    await checkSize(width, height);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '资源目录', exact: true }).click();
  await openSettings(page, '基础库');
  await settingsButton(page, '新增下级').click();
  const dialog = page.getByRole('dialog', { name: '新增下级目录', exact: true });
  await expect(dialog).toBeVisible();
  const box = await dialog.locator('.el-dialog').boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await dialog.getByPlaceholder('请输入目录名称').fill('窄屏目录');
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('resource-dialog-390.png') });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await closeSettings(page);

  // 调入资源弹窗（目录设置里打开）：窄屏、矮屏都整个在窗口里；390 宽时目录还开在抽屉里
  const transfer = page.getByRole('dialog', { name: '调入资源', exact: true });
  const checkTransfer = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await openSettings(page, '水资源');
    await settingsButton(page, '调入资源').click();
    await expect(transfer.getByText('河流', { exact: true })).toBeVisible();
    await settleAnimations(page);
    const panel = await transfer.locator('.el-dialog').boundingBox();
    expect(panel!.x).toBeGreaterThanOrEqual(0);
    expect(panel!.y).toBeGreaterThanOrEqual(0);
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(width);
    expect(panel!.y + panel!.height).toBeLessThanOrEqual(height);
    await page.screenshot({ path: testInfo.outputPath(`resource-transfer-${width}-${height}.png`) });
    await transfer.getByRole('button', { name: '取消', exact: true }).click();
    await expect(transfer).not.toBeVisible();
    await closeSettings(page);
  };
  for (const [width, height] of [[390, 844], [1440, 600]]) {
    // oxlint-disable-next-line no-await-in-loop -- 同一页面逐个改变尺寸，关掉上一个弹窗再检查下一尺寸
    await checkTransfer(width, height);
  }
});

test('普通用户不能进入管理员页面，不发目录或列表请求', async ({ page, resourceBackend }) => {
  resourceBackend.role = 'user';
  await enter(page);
  await expect(page).toHaveURL(CURRENT_MAP_URL);
  await expect(page.getByPlaceholder('请输入资源名称')).toHaveCount(0);
  expect(resourceBackend.pages).toEqual([]);
  expect(resourceBackend.reads).toEqual([]);
});

test('首次加载用骨架，查询期间保留行并显示遮罩，切页卸载关闭目录弹窗', async ({ page, resourceBackend }) => {
  let release: (() => void) | undefined;
  resourceBackend.holdPage = new Promise<void>(resolve => { release = resolve; });
  await enter(page);
  await expect(page.locator('.table-skeleton')).toBeVisible();
  await expect(page.getByText('暂无资源，可调整筛选条件后查询')).toHaveCount(0);
  release?.();
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  resourceBackend.holdPage = new Promise<void>(resolve => { release = resolve; });
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.locator('.el-loading-mask')).toBeVisible();
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  release?.();
  await expect(page.locator('.el-loading-mask')).not.toBeVisible();
  await openSettings(page, '三区三线');
  await settingsButton(page, '删除').click();
  await expect(page.getByRole('dialog', { name: '删除目录', exact: true })).toBeVisible();
  await page.goto('/file-management');
  await expect(page.getByRole('dialog', { name: '删除目录', exact: true })).toHaveCount(0);
  expect(resourceBackend.writes).toEqual([]);
});

test('查看只读：头部只有返回，没有编辑、导入和输入框；返回保留分页筛选', async ({ page, resourceBackend }) => {
  await enter(page);
  await page.getByPlaceholder('请输入资源名称').fill('记录');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.locator('.el-pager').getByText('2', { exact: true }).click();
  await expect(page.locator('.el-table__row').first()).toContainText('土地资源记录21');
  await page.getByRole('button', { name: '查看', exact: true }).first().click();
  const detail = page.locator('[data-resource-detail]');
  await expect(detail.getByText('数据集元数据', { exact: true })).toBeVisible();
  await expect(detail.locator('header').getByRole('button')).toHaveText(['返回']);
  await expect(detail.locator('header')).toContainText('土地资源记录212024 · 查看');
  await expect(detail.getByRole('button', { name: '导入', exact: true })).toHaveCount(0);
  await expect(detail.locator('input')).toHaveCount(0);
  await expect(detail.locator('footer')).toHaveCount(0);
  await expect(detail.locator('.el-table__row').nth(1)).toContainText('属性名称1');
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page.getByPlaceholder('请输入资源名称')).toHaveValue('记录');
  await expect(page.locator('.el-pager .is-active')).toHaveText('2');
  await expect(page.locator('.el-table__row').first()).toContainText('土地资源记录21');
  // 查看不发任何写请求：目录、导入、启停都没有，读取只有列表和这个详情
  expect(resourceBackend.writes).toEqual([]);
  expect(resourceBackend.imports).toEqual([]);
  expect(resourceBackend.statuses).toEqual([]);
});

test('查询配置每行即时生效：头部只有返回；控件只读展示；开关直连后端、切目录不确认；关联字典取消不变', async ({
  page,
  resourceBackend
}) => {
  await enter(page);
  await page.getByRole('button', { name: '查询配置', exact: true }).first().click();
  const panel = page.locator('[data-query-config]');
  const header = panel.locator('header');
  await expect(panel.locator('.el-table__row')).toHaveCount(33);
  await expect(header.getByRole('button')).toHaveText(['返回']);
  await expect(panel.locator('footer')).toHaveCount(0);
  // 控件类型列为只读文本，不提供下拉框
  await expect(panel.locator('.el-select')).toHaveCount(0);
  await expect(panel.locator('.el-table__row').nth(0).locator('td').nth(3)).toHaveText('输入框');
  await expect(panel.locator('.el-table__row').nth(2).locator('td').nth(3)).toHaveText('日期型');
  await expect(panel.locator('.el-table__row').nth(3).locator('td').nth(3)).toHaveText('面积型');
  const firstRow = panel.locator('.el-table__row').first();
  const firstSwitch = firstRow.getByRole('switch', { name: 'FIELD_0启用', exact: true });
  const firstImportant = firstRow.getByRole('switch', { name: 'FIELD_0重要字段', exact: true });
  await expect(firstRow.locator('td').nth(1)).toHaveCSS('transition-property', 'none');
  await expect(firstSwitch).toBeChecked();
  const configReadsBefore = resourceBackend.reads.filter(path => path === '/resource-management/layer/config').length;
  await firstRow.locator('.el-switch').first().hover();
  await firstRow.locator('.el-switch').first().click();
  await expect(firstSwitch).not.toBeChecked();
  await expect(firstImportant).not.toBeChecked();
  await expect(firstRow.locator('td').nth(1)).toHaveText('FIELD_0');
  expect(resourceBackend.reads.filter(path => path === '/resource-management/layer/config')).toHaveLength(
    configReadsBefore
  );
  await page.mouse.move(10, 10);
  await expect(firstRow.locator('td').nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(resourceBackend.fieldStatuses.at(-1)).toMatchObject({ attrId: 'row-0-attr-0', status: 'false' });
  expect(resourceBackend.fieldStatuses.at(-1)?.contentType).toMatch(/^application\/x-www-form-urlencoded/);
  // 重要字段：第二个开关，表头里有"重要字段"，没有"操作"列
  await expect(panel.locator('.el-table__header th')).toHaveText([
    '字段名称',
    '字段代码',
    '字段类型',
    '控件类型',
    '启用状态',
    '重要字段',
    '关联字典'
  ]);
  await expect(panel.locator('.el-table__row').nth(1).getByRole('switch', { name: '属性名称1重要字段', exact: true })).toBeChecked();
  await firstRow.locator('.el-switch').nth(1).click();
  await expect(firstImportant).toBeChecked();
  await expect(firstSwitch).not.toBeChecked();
  expect(resourceBackend.fieldImportants.at(-1)).toMatchObject({ attrId: 'row-0-attr-0', status: 'true' });
  expect(resourceBackend.fieldImportants.at(-1)?.contentType).toMatch(/^multipart\/form-data; boundary=/);
  await expect(panel.getByRole('button', { name: '配置字典项', exact: true })).toHaveCount(0);
  // 没有草稿：切目录直接走，回来再打开仍是改过的
  await page.locator('.el-tree').getByText('水资源', { exact: true }).click();
  await expect(page.locator('h2').filter({ hasText: '水资源' })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await page.locator('.el-tree').getByText('土地资源', { exact: true }).click();
  await page.getByRole('button', { name: '查询配置', exact: true }).first().click();
  await expect(firstSwitch).not.toBeChecked();
  // 打开关联字典弹窗后取消，控件与关联状态不变，不发绑定请求
  const second = panel.locator('.el-table__row').nth(1);
  await second.getByRole('button', { name: '属性名称1关联字典', exact: true }).click();
  const pick = page.getByRole('dialog', { name: '属性名称1关联字典', exact: true });
  await expect(pick).toBeVisible();
  await expect(pick.getByRole('button', { name: '解除关联', exact: true })).toHaveCount(0);
  await expect(pick.getByRole('button', { name: '确定关联', exact: true })).toBeDisabled();
  await pick.getByRole('button', { name: '取消', exact: true }).click();
  await expect(pick).toBeHidden();
  await expect(second.locator('td').nth(3)).toHaveText('输入框');
  await expect(second.locator('.el-tag')).toHaveText('未关联');
  expect(resourceBackend.fieldBinds).toEqual([]);
});

test('字段名称行内改：回车整表提交（只换名称、别的字段带回），保存中转圈、导入不能点；失败提示并恢复；Esc 不提交', async ({ page, resourceBackend }, testInfo) => {
  await enter(page);
  await page.getByRole('button', { name: '查询配置', exact: true }).first().click();
  const panel = page.locator('[data-query-config]');
  await expect(panel.locator('.el-table__row')).toHaveCount(33);
  const row = panel.locator('.el-table__row').nth(1);
  // 编辑按钮平时藏着（透明度在按钮外面包的那层上），悬停这一行才出现
  const edit = row.getByRole('button', { name: '编辑属性名称1的名称', exact: true });
  const wrapper = edit.locator('xpath=../..');
  await page.mouse.move(0, 0);
  await expect(wrapper).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(wrapper).toHaveCSS('opacity', '1');
  await settleAnimations(page);
  await row.screenshot({ path: testInfo.outputPath('query-config-name-hover.png') });

  let release!: () => void;
  resourceBackend.holdFieldName = new Promise<void>(resolve => { release = resolve; });
  await edit.click();
  const input = row.getByRole('textbox', { name: 'FIELD_1的字段名称', exact: true });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('属性名称1');
  await settleAnimations(page);
  await row.screenshot({ path: testInfo.outputPath('query-config-name-editing.png') });
  await input.fill(' 字段一 ');
  try {
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(row.locator('td').first()).toHaveText('字段一');
    const saving = row.getByRole('button', { name: '正在保存字段一的名称', exact: true });
    await expect(saving).toBeFocused();
    await expect(saving).toHaveAttribute('aria-disabled', 'true');
    await expect(panel.getByRole('button', { name: '导入', exact: true })).toBeDisabled();
    await expect.poll(() => resourceBackend.fieldNames.length).toBe(1);
    await settleAnimations(page);
    await row.screenshot({ path: testInfo.outputPath('query-config-name-saving.png') });
  } finally { release(); }
  await expect(row.getByRole('button', { name: '编辑字段一的名称', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '导入', exact: true })).toBeEnabled();
  expect(resourceBackend.fieldNames[0]).toMatchObject({ attrId: 'row-0-attr-1', name: '字段一' });
  expect(resourceBackend.fieldNames[0].contentType).toContain('multipart/form-data');
  // 单字段接口原地更新缓存，不请求 /layer/struct 也不重拉整表配置
  expect(resourceBackend.reads.filter(path => path === '/resource-management/layer/config')).toHaveLength(1);
  expect(resourceBackend.reads.filter(path => path === '/resource-management/layer/struct')).toHaveLength(0);
  await expect(row.locator('td').first()).toHaveText('字段一');

  // 失败：提示原因，名称回到原来的
  resourceBackend.failWrite = true;
  const third = panel.locator('.el-table__row').nth(2);
  await third.hover();
  await third.getByRole('button', { name: '编辑属性名称2的名称', exact: true }).click();
  await third.getByRole('textbox').fill('改不了');
  await third.getByRole('textbox').press('Enter');
  await expect(page.locator('.el-message').filter({ hasText: '「属性名称2」的名称保存失败：模拟接口失败' })).toBeVisible();
  await expect(third.locator('td').first()).toHaveText('属性名称2');
  resourceBackend.failWrite = false;

  // Esc 不提交
  await third.hover();
  await third.getByRole('button', { name: '编辑属性名称2的名称', exact: true }).click();
  await third.getByRole('textbox').fill('不要了');
  await third.getByRole('textbox').press('Escape');
  await expect(third.locator('td').first()).toHaveText('属性名称2');
  await expect(third.getByRole('button', { name: '编辑属性名称2的名称', exact: true })).toBeFocused();
  expect(resourceBackend.fieldNames).toHaveLength(2);
});

test('详情加载、错误重试和空属性结构；查询配置加载中不显示导入', async ({ page, resourceBackend }) => {
  await enter(page);
  let release!: () => void;
  resourceBackend.holdDetail = new Promise<void>(resolve => { release = resolve; });
  await page.getByRole('button', { name: '查看', exact: true }).first().click();
  await expect(page.locator('.el-skeleton')).toBeVisible();
  resourceBackend.failDetail = true;
  release();
  await expect(page.getByText('资源详情加载失败', { exact: false })).toBeVisible();
  resourceBackend.failDetail = false;
  resourceBackend.emptyAttributes = true;
  await page.getByRole('button', { name: '重试详情', exact: true }).click();
  await expect(page.getByText('暂无属性结构', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '返回', exact: true }).click();
  resourceBackend.emptyAttributes = false;
  resourceBackend.holdDetail = new Promise<void>(resolve => { release = resolve; });
  await page.getByRole('button', { name: '查询配置', exact: true }).nth(1).click();
  const panel = page.locator('[data-query-config]');
  await expect(panel.locator('.el-skeleton')).toBeVisible();
  await expect(panel.locator('header').getByRole('button')).toHaveText(['返回']);
  await expect(panel.getByRole('button', { name: '导入', exact: true })).toHaveCount(0);
  release();
  await expect(panel.locator('.el-table__row')).toHaveCount(33);
  await expect(panel.getByRole('button', { name: '导入', exact: true })).toBeEnabled();
});

test('Excel 在查询配置里直接选择上传：校验、原生 multipart、鉴权、互斥和成功刷新', async ({ page, resourceBackend }, testInfo) => {
  await enter(page);
  // 先读一次详情进缓存，验证导入针对当前图层会刷新当前详情而不重拉列表
  await page.getByRole('button', { name: '查看', exact: true }).first().click();
  await expect(page.locator('[data-resource-detail] .el-table__row')).toHaveCount(33);
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await page.getByRole('button', { name: '查询配置', exact: true }).first().click();
  const panel = page.locator('[data-query-config]');
  const upload = panel.getByRole('button', { name: '导入', exact: true });
  const input = panel.locator('input[type="file"]');
  await expect(upload).toBeVisible();
  await expect(panel.getByText('（支持 .xlsx、.xls）', { exact: true })).toBeVisible();
  await input.setInputFiles({ name: '错误.txt', mimeType: 'text/plain', buffer: Buffer.from('错误格式') });
  await expect(page.getByRole('alert')).toContainText('请选择 .xlsx 或 .xls 文件');
  await input.setInputFiles({ name: '空.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.alloc(0) });
  await expect(page.getByRole('alert')).toContainText('文件为空');
  expect(resourceBackend.imports).toHaveLength(0);
  let release!: () => void;
  resourceBackend.holdImport = new Promise<void>(resolve => { release = resolve; });
  const chosen = page.waitForEvent('filechooser');
  await upload.click();
  const chooser = await chosen;
  expect(chooser.isMultiple()).toBe(false);
  expect(await page.getByRole('dialog').count()).toBe(0);
  const bytes = [80, 75, 0, 255, 128, 9];
  await chooser.setFiles({ name: '属性规范.XLSX', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  try {
    await expect.poll(() => resourceBackend.imports.length).toBe(1);
    expect(resourceBackend.imports[0]).toMatchObject({ query: '', fields: [
      { key: 'file', name: '属性规范.XLSX', value: bytes },
      { key: 'year', name: null, value: '2025' },
      { key: 'layerId', name: null, value: 'row-0' }
    ] });
    expect(resourceBackend.imports[0].contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(resourceBackend.imports[0].token).toBeTruthy();
    await expect(upload).toBeDisabled();
    // 导入中行里都不能动
    await expect(panel.getByRole('button', { name: '编辑属性名称1的名称', exact: true })).toBeDisabled();
    await expect(panel.locator('.el-table__row').first().getByRole('switch', { name: /启用$/ })).toBeDisabled();
    await expect(panel.locator('.el-table__row').first().getByRole('switch', { name: /重要字段$/ })).toBeDisabled();
    await expect(panel.getByRole('button', { name: '属性名称1关联字典', exact: true })).toBeDisabled();
    await expect(panel.getByRole('button', { name: '返回', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '设置土地资源', exact: true, includeHidden: true })).toBeDisabled();
    await page.getByRole('link', { name: '文件管理', exact: true }).click();
    await expect(page).toHaveURL(/\/resource-management$/);
    await expect(page.getByRole('status')).not.toContainText('导入成功');
    await settleAnimations(page);
    await page.screenshot({ path: testInfo.outputPath('excel-pending.png') });
  } finally { release(); }
  await expect(page.getByRole('status')).toHaveText('导入成功');
  await expect(panel.getByText('导入后的字段', { exact: true })).toBeVisible();
  expect(resourceBackend.reads.filter(path => path === '/resource-management/layer/config')).toHaveLength(2);
  // 改名保存中不能导入
  let releaseFieldName!: () => void;
  resourceBackend.holdFieldName = new Promise<void>(resolve => { releaseFieldName = resolve; });
  const second = panel.locator('.el-table__row').nth(1);
  await second.hover();
  await second.getByRole('button', { name: '编辑属性名称1的名称', exact: true }).click();
  await second.getByRole('textbox').fill('字段一');
  await second.getByRole('textbox').press('Enter');
  try {
    await expect(upload).toBeDisabled();
  } finally { releaseFieldName(); }
  await expect(upload).toBeEnabled();
  await panel.getByRole('button', { name: '返回', exact: true }).click();
  // 仅针对当前图层导入：列表缓存保持不重拉，重新打开该图层详情会拉取最新属性
  await expect(page.locator('.el-table__row')).toHaveCount(20);
  expect(resourceBackend.pages).toHaveLength(1);
  await page.getByRole('button', { name: '查看', exact: true }).first().click();
  await expect(page.locator('[data-resource-detail]').getByText('导入后的字段', { exact: true })).toBeVisible();
  expect(resourceBackend.reads.filter(path => path === '/resource-management/layer/struct')).toHaveLength(2);
});

test('Excel 原生发送到 100% 后仍等待服务端，处理状态覆盖六尺寸', async ({ page }, testInfo) => {
  let response: ServerResponse | undefined;
  // 此用例让 XHR 实际发送到临时本机接口，避免 route.fulfill 抑制上传进度事件
  const receiver = createServer((request, reply) => {
    request.on('end', () => {
      reply.setHeader('Access-Control-Allow-Origin', '*');
      reply.setHeader('Content-Type', 'application/json');
      response = reply;
    });
    request.resume();
  });
  await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', resolve));
  const address = receiver.address();
  if (!address || typeof address === 'string') { throw new Error('测试接口未绑定端口'); }
  const localUrl = `http://127.0.0.1:${address.port}/import`;
  await page.route('**/backend/resource-management/layer/create-attribute-by-excel', route =>
    route.continue({ url: localUrl }));
  try {
    await enter(page);
    await page.getByRole('button', { name: '查询配置', exact: true }).first().click();
    await page.locator('[data-query-config] input[type="file"]').setInputFiles({
      name: '进度测试.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.alloc(64 * 1024, 1)
    });
    await expect(page.getByRole('status')).toHaveText('文件已发送，正在处理…');
    expect(response).toBeDefined();
    for (const [width, height] of [[1440, 900], [1200, 800], [1199, 800], [760, 640], [390, 844], [1440, 600]]) {
      // oxlint-disable-next-line no-await-in-loop -- 同一未完成上传逐个检查断点，不能并发改变尺寸
      await page.setViewportSize({ width, height });
      // oxlint-disable-next-line no-await-in-loop -- 等待同一尺寸的真实布局
      await settleAnimations(page);
      // oxlint-disable-next-line no-await-in-loop -- 每个尺寸独立记录实际布局
      const layout = await page.locator('[data-query-config]').evaluate((element: {
        clientHeight: number; scrollHeight: number; ownerDocument: { documentElement: { scrollWidth: number } };
      }) => ({ client: element.clientHeight, scroll: element.scrollHeight,
        documentWidth: element.ownerDocument.documentElement.scrollWidth }));
      expect(layout.scroll).toBe(layout.client);
      expect(layout.documentWidth).toBeLessThanOrEqual(width);
      // oxlint-disable-next-line no-await-in-loop -- 按尺寸保存生产产物状态证据
      await page.screenshot({ path: testInfo.outputPath(`excel-processing-${width}-${height}.png`) });
    }
    response!.end(JSON.stringify({ code: 200 }));
    await expect(page.getByRole('status')).toHaveText('导入成功');
  } finally {
    response?.end(JSON.stringify({ code: 200 }));
    receiver.closeAllConnections();
    await new Promise<void>(resolve => receiver.close(() => resolve()));
  }
});

test('Excel 失败后可重选同一文件，缺年份不补造参数，成功后读取失败可独立重试', async ({ page, resourceBackend }) => {
  resourceBackend.detailYear = null;
  resourceBackend.failWrite = true;
  await enter(page);
  await page.getByRole('button', { name: '查询配置', exact: true }).first().click();
  const panel = page.locator('[data-query-config]');
  const input = panel.locator('input[type="file"]');
  const file = { name: '规范.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('固定样本') };
  await input.setInputFiles(file);
  await expect(page.getByRole('alert')).toContainText('模拟接口失败');
  expect(resourceBackend.imports[0].fields).toEqual([
    { key: 'file', name: '规范.xls', value: [...Buffer.from('固定样本')] },
    { key: 'layerId', name: null, value: 'row-0' }
  ]);
  resourceBackend.failWrite = false;
  resourceBackend.failDetail = true;
  await input.setInputFiles(file);
  await expect(page.getByRole('status')).toHaveText('导入成功');
  await expect(panel.getByRole('button', { name: '重试字段', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '导入', exact: true })).toBeDisabled();
  resourceBackend.failDetail = false;
  await panel.getByRole('button', { name: '重试字段', exact: true }).click();
  await expect(panel.getByText('导入后的字段', { exact: true })).toBeVisible();
  expect(resourceBackend.imports).toHaveLength(2);
});

test('查看多尺寸布局：长标题、元数据收起、只有属性表滚动、头部固定', async ({ page }, testInfo) => {
  await enter(page);
  await page.getByRole('button', { name: '查看', exact: true }).first().click();
  await expect(page.locator('[data-resource-detail] .el-table__row')).toHaveCount(33);
  await page.getByRole('button', { name: /^数据集图层列表：/ }).click();
  await expect(page.locator('.el-popover').filter({ visible: true })).toContainText('CCWJQ, CJDCQ, CJDCQJX, CZCDYD, CZKFBJ, DLTB, FJMSQ, GDDB, GFBQ');
  await page.getByText('数据分类', { exact: true }).click();
  await expect(page.locator('.el-popover').filter({ visible: true })).toHaveCount(0);
  const checkSize = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.locator('html').evaluate(
      (element: { scrollWidth: number }, viewportWidth) => element.scrollWidth <= viewportWidth, width
    )).toBe(true);
    const detail = page.locator('[data-resource-detail]');
    const body = detail.locator(':scope > header + div');
    await expect(body).toHaveCSS('overflow', 'hidden');
    await expect(page.getByText('数据分类', { exact: true })).toBeInViewport();
    const back = await detail.locator('header').getByRole('button', { name: '返回', exact: true }).boundingBox();
    expect(back!.height).toBe(32);
    if (width <= 760 || height <= 700) {
      await page.getByRole('button', { name: '展开数据集元数据', exact: true }).click();
      await expect(page.getByRole('button', { name: '数据集名称：年度调查数据集', exact: true })).toBeInViewport();
      await page.getByRole('button', { name: '展开空间要素图层元数据', exact: true }).click();
      await expect(page.getByRole('button', { name: '展开数据集元数据', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '收起空间要素图层元数据', exact: true }).click();
    }
    await settleAnimations(page);
    await page.screenshot({ path: testInfo.outputPath(`metadata-${width}-${height}.png`) });
    await page.getByText('属性名称32', { exact: true }).scrollIntoViewIfNeeded();
    await expect.poll(() => detail.locator('.el-table__body-wrapper .el-scrollbar__wrap').evaluate(
      (element: { scrollTop: number }) => element.scrollTop
    )).toBeGreaterThan(0);
    expect(await body.evaluate((element: { scrollTop: number }) => element.scrollTop)).toBe(0);
    await expect(page.getByText('数据分类', { exact: true })).toBeInViewport();
    await expect(detail.locator('header').getByRole('button', { name: '返回', exact: true })).toBeInViewport();
    await settleAnimations(page);
    await page.screenshot({ path: testInfo.outputPath(`detail-${width}-${height}.png`) });
  };
  for (const [width, height] of [[1440, 900], [1200, 800], [1199, 800], [760, 640], [390, 844], [1440, 600]]) {
    // oxlint-disable-next-line no-await-in-loop -- 复用同一详情逐个验证尺寸，保存独立截图
    await checkSize(width, height);
  }
});

test('查询配置多尺寸布局：头部只有返回，导入紧跟标题，只有表格滚动，行内改名的输入框不撑高行', async ({ page }, testInfo) => {
  await enter(page);
  await page.getByRole('button', { name: '查询配置', exact: true }).first().click();
  const panel = page.locator('[data-query-config]');
  const header = panel.locator('header');
  await expect(panel.locator('.el-table__row')).toHaveCount(33);
  const checkSize = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.locator('html').evaluate(
      (element: { scrollWidth: number }, viewportWidth) => element.scrollWidth <= viewportWidth, width
    )).toBe(true);
    await expect(header.getByRole('button')).toHaveText(['返回']);
    const back = await header.getByRole('button', { name: '返回', exact: true }).boundingBox();
    expect(back!.height).toBe(32);
    const upload = await panel.getByRole('button', { name: '导入', exact: true }).boundingBox();
    const hint = await panel.getByText('（支持 .xlsx、.xls）', { exact: true }).boundingBox();
    expect(hint!.x).toBeGreaterThan(upload!.x + upload!.width);
    expect(Math.abs(hint!.y + hint!.height / 2 - upload!.y - upload!.height / 2)).toBeLessThanOrEqual(1);
    expect(hint!.x + hint!.width).toBeLessThanOrEqual(width);
    // 只有表格滚动，头部和导入留在原处
    await panel.getByText('属性名称32', { exact: true }).scrollIntoViewIfNeeded();
    await expect.poll(() => panel.locator('.el-table__body-wrapper .el-scrollbar__wrap').evaluate(
      (element: { scrollTop: number }) => element.scrollTop
    )).toBeGreaterThan(0);
    await expect(header.getByRole('button', { name: '返回', exact: true })).toBeInViewport();
    await expect(panel.getByRole('button', { name: '导入', exact: true })).toBeInViewport();
    await page.mouse.move(0, 0);
    await settleAnimations(page);
    await page.screenshot({ path: testInfo.outputPath(`query-config-${width}-${height}.png`) });
    // 行内改名：输入框放在 48 的行里不撑高；改名时名称在输入框里，不能按文字找这一行
    const row = panel.locator('.el-table__row').nth(32);
    const before = await row.boundingBox();
    await row.hover();
    await row.getByRole('button', { name: '编辑属性名称32的名称', exact: true }).click();
    const input = row.getByRole('textbox', { name: 'FIELD_32的字段名称', exact: true });
    await expect(input).toBeFocused();
    expect((await row.boundingBox())!.height).toBe(before!.height);
    await settleAnimations(page);
    await page.screenshot({ path: testInfo.outputPath(`query-config-rename-${width}-${height}.png`) });
    await input.press('Escape');
    await expect(input).toHaveCount(0);
  };
  for (const [width, height] of [[1440, 900], [1200, 800], [1199, 800], [760, 640], [390, 844], [1440, 600]]) {
    // oxlint-disable-next-line no-await-in-loop -- 复用同一查询配置逐个验证尺寸，保存独立截图
    await checkSize(width, height);
  }
});

test('字典项管理与查询配置：新增字典和三级字典项，关联与解除关联字典', async ({
  page,
  resourceBackend
}, testInfo) => {
  resourceBackend.failDictionaryTree = true;
  await enter(page);
  await page.goto('/system-management/dictionary');
  await expect(page.getByRole('link', { name: '字典项管理', exact: true })).toHaveAttribute('aria-current', 'page');
  // 分类加载失败时错误提示放在面板顶部（不居中、不横向溢出），重试成功后恢复
  const alert = page.locator('.el-alert').filter({ hasText: '字典分类加载失败' });
  await expect(alert).toBeVisible();
  const panelHeader = page.getByRole('heading', { name: '字典项管理', exact: true }).locator('xpath=ancestor::header');
  const headerBox = await panelHeader.boundingBox();
  const alertBox = await alert.boundingBox();
  expect(alertBox!.y).toBeLessThan(headerBox!.y + headerBox!.height + 40);
  expect(alertBox!.x + alertBox!.width).toBeLessThanOrEqual(headerBox!.x + headerBox!.width);
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('dictionary-load-error.png') });
  resourceBackend.failDictionaryTree = false;
  await alert.getByRole('button', { name: '重试', exact: true }).click();
  await expect(alert).toHaveCount(0);
  await page.getByRole('button', { name: '新增分类', exact: true }).click();
  const categoryDialog = page.getByRole('dialog', { name: '新增分类', exact: true });
  await categoryDialog.getByRole('textbox').fill('国土调查');
  await categoryDialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(categoryDialog).toBeHidden();
  const addDictionary = page.getByRole('button', { name: '在国土调查新增字典', exact: true });
  await addDictionary.locator('xpath=ancestor::div[contains(@class, "el-tree-node__content")]').hover();
  await addDictionary.click();
  const dictionaryDialog = page.getByRole('dialog', { name: '新增字典', exact: true });
  await dictionaryDialog.getByRole('textbox').fill('地类编码');
  await dictionaryDialog.getByRole('textbox').press('Enter');
  await expect(page).toHaveURL(/\/system-management\/dictionary\?dict=/);
  await expect(page.getByRole('heading', { name: '地类编码', exact: true })).toBeVisible();
  const addItem = async (name: string, code: string) => {
    await page.getByRole('button', { name: '新增字典项', exact: true }).click();
    const itemDialog = page.getByRole('dialog', { name: '新增字典项', exact: true });
    await itemDialog.getByLabel('名称', { exact: true }).fill(name);
    await itemDialog.getByLabel('代码', { exact: true }).fill(code);
    await itemDialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(itemDialog).toBeHidden();
  };
  // 名称是这个的字典项行（名称列里只有名称）
  const itemRow = (name: string) =>
    page.locator('.el-table__row').filter({ has: page.getByText(name, { exact: true }) });
  // shot：填好以后、保存之前截图的文件名
  const addChild = async (parent: string, name: string, code: string, shot?: string) => {
    await itemRow(parent).getByRole('button', { name: '添加子项', exact: true }).click();
    const itemDialog = page.getByRole('dialog', { name: '添加子项', exact: true });
    await itemDialog.getByLabel('名称', { exact: true }).fill(name);
    await itemDialog.getByLabel('代码', { exact: true }).fill(code);
    if (shot) {
      // 第一行是上级的路径
      await expect(itemDialog.locator('.el-form-item').first()).toHaveText(/^上级\s*耕地 \/ 水浇地$/);
      await settleAnimations(page);
      await page.screenshot({ path: testInfo.outputPath(shot) });
    }
    await itemDialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(itemDialog).toBeHidden();
  };
  // 设计稿的结构：耕地[水田、水浇地[渠灌地]、旱地]、林地[乔木林地]、草地
  await addItem('耕地', '01');
  await addItem('林地', '03');
  await addItem('草地', '04');
  await addChild('耕地', '水田', '0101');
  await addChild('耕地', '水浇地', '0102');
  await addChild('水浇地', '渠灌地', '010201', 'dictionary-add-child.png');
  await addChild('耕地', '旱地', '0103');
  await addChild('林地', '乔木林地', '0301');
  await expect(page.locator('.el-table__row')).toHaveCount(8);
  // 层级列是标签，展开箭头在名称列；三级的"添加子项"置灰，有子项的行"删除"置灰
  await expect(itemRow('渠灌地').locator('td').first()).toHaveText('三级');
  await expect(itemRow('耕地').locator('td').nth(1).locator('.el-table__expand-icon')).toBeVisible();
  await expect(itemRow('渠灌地').getByRole('button', { name: '添加子项', exact: true })).toBeDisabled();
  await expect(itemRow('水浇地').getByRole('button', { name: '添加子项', exact: true })).toBeEnabled();
  await expect(itemRow('耕地').getByRole('button', { name: '删除', exact: true })).toBeDisabled();
  await expect(itemRow('草地').getByRole('button', { name: '删除', exact: true })).toBeEnabled();
  // 操作列的三个按钮在同一行，不折行
  const actionTops = await Promise.all(
    ['修改', '添加子项', '删除'].map(async name =>
      Math.round((await itemRow('耕地').getByRole('button', { name, exact: true }).boundingBox())?.y ?? -1))
  );
  expect(new Set(actionTops).size).toBe(1);
  // 行高和普通表格一样（同资源列表的 48～50）：层级标签、缩进和箭头不撑高
  const itemHeight = (await itemRow('渠灌地').boundingBox())?.height ?? 0;
  expect(itemHeight).toBeGreaterThanOrEqual(48);
  expect(itemHeight).toBeLessThanOrEqual(50);
  // 收起林地，和设计稿一样展开、收起都有
  await itemRow('林地').locator('.el-table__expand-icon').click();
  await expect(itemRow('乔木林地')).toBeHidden();
  // 一张面板：标题栏写字典项管理，字典名在右栏
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['系统管理', '字典项管理']);
  await expect(page.getByText('国土调查 · 8 项', { exact: true })).toBeVisible();
  // 字典行悬停出现重命名、删除，移出后隐藏
  const dictionaryRow = page.locator('.el-tree-node__content').filter({ has: page.locator('[title="地类编码"]') });
  const rowActions = dictionaryRow.locator('[class*="_actions_"]');
  await page.mouse.move(900, 600);
  await expect(rowActions).toBeHidden();
  await dictionaryRow.hover();
  await expect(rowActions).toBeVisible();
  await expect(dictionaryRow.getByRole('button', { name: '删除地类编码', exact: true })).toBeVisible();
  await page.mouse.move(900, 600);
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('dictionary.png') });
  // 搜索
  await page.getByRole('textbox', { name: '搜索字典', exact: true }).fill('不存在');
  await expect(page.getByText('无匹配字典', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '搜索字典', exact: true }).fill('');
  await expect(dictionaryRow).toBeVisible();
  // 窄到放不下两栏：选了字典只显示字典项，"返回"回到导航
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1000, height: 800 });
  // 导航一直挂着，单栏选了字典时只藏起来
  await expect(page.locator('.el-tree')).toBeHidden();
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('dictionary-single-items.png') });
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page).toHaveURL(/\/system-management\/dictionary$/);
  await expect(dictionaryRow).toBeVisible();
  await expect(dictionaryRow.locator('xpath=..')).toBeFocused();
  await expect(page.locator('.el-table')).toHaveCount(0);
  await dictionaryRow.click();
  await expect(page.locator('.el-table__row')).toHaveCount(8);
  if (viewport) {
    await page.setViewportSize(viewport);
  }
  // 变回两栏：导航和字典项都在
  await expect(page.locator('.el-tree')).toBeVisible();
  await expect(page.getByRole('heading', { name: '地类编码', exact: true })).toBeVisible();


  await page.getByRole('link', { name: '资源管理', exact: true }).click();
  // 选中第三级目录、筛选、调整分页并翻到第 2 页后再进查询配置，验证从字典项管理返回时上下文完整保留
  await expandTopic(page);
  await treeRow(page, '耕地后备资源').click();
  await expect(page.locator('h2').filter({ hasText: '耕地后备资源' })).toBeVisible();
  await page.getByPlaceholder('请输入资源名称').fill('记录');
  await page.locator('.el-form-item').filter({ hasText: '年份' }).locator('.el-select__wrapper').click();
  await page.getByRole('option', { name: '2024', exact: true }).click();
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.locator('.el-pagination__sizes .el-select__wrapper').click();
  await page.getByRole('option', { name: '10条/页', exact: true }).click();
  await page.locator('.el-pager').getByText('2', { exact: true }).click();
  const row = page.locator('.el-table__row').first();
  await expect(row).toContainText('耕地后备资源记录21');
  await expect(row.getByRole('button', { name: '数据下载', exact: true })).toBeVisible();
  await row.getByRole('button', { name: '查询配置', exact: true }).click();
  const panel = page.locator('[data-query-config]');
  await expect(panel.locator('.el-table__row')).toHaveCount(33);
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('query-config.png') });

  // 点关联按钮打开弹窗，选中字典后确定关联；后端同步把控件切为选择框并返回字典名称
  const targetRow = panel.locator('.el-table__row').nth(1);
  await targetRow.getByRole('button', { name: '属性名称1关联字典', exact: true }).click();
  const pick = page.getByRole('dialog', { name: '属性名称1关联字典', exact: true });
  await expect(pick.getByRole('button', { name: '解除关联', exact: true })).toHaveCount(0);
  await pick.getByText('地类编码', { exact: true }).click();
  // 预览按级缩进、全部展开
  await expect(pick.locator('.el-table__row:visible')).toHaveCount(8);
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('dictionary-pick.png') });
  await pick.getByRole('button', { name: '确定关联', exact: true }).click();
  await expect(pick).toBeHidden();
  expect(resourceBackend.fieldBinds.at(-1)).toMatchObject({ attrId: 'row-21-attr-1', dict: 'dict-2' });
  await expect(targetRow.locator('td').nth(3)).toHaveText('选择框');
  await expect(targetRow).toContainText('地类编码');
  await settleAnimations(page);
  await page.screenshot({ path: testInfo.outputPath('query-config-linked.png') });

  // 已关联字段（含选择框）均可点击解除关联，后端自动恢复原控件类型
  await targetRow.getByRole('button', { name: '属性名称1关联字典', exact: true }).click();
  await expect(pick.getByRole('button', { name: '解除关联', exact: true })).toBeVisible();
  await pick.getByRole('button', { name: '解除关联', exact: true }).click();
  await expect(pick).toBeHidden();
  expect(resourceBackend.fieldBinds.at(-1)).toEqual({ attrId: 'row-21-attr-1', dict: '' });
  await expect(targetRow.locator('td').nth(3)).toHaveText('输入框');
  await expect(targetRow.locator('.el-tag')).toHaveText('未关联');

});

test('字典项管理：分类行尾的导入直接选 Excel 上传（原生 multipart、带分类 ID），导入中转圈，成功后树里出现导入的字典', async ({
  page,
  resourceBackend
}, testInfo) => {
  await enter(page);
  await page.goto('/system-management/dictionary');
  await page.getByRole('button', { name: '新增分类', exact: true }).click();
  const categoryDialog = page.getByRole('dialog', { name: '新增分类', exact: true });
  await categoryDialog.getByRole('textbox').first().fill('test1');
  await categoryDialog.getByRole('button', { name: '保存', exact: true }).click();
  const row = page.locator('.el-tree-node__content', { hasText: 'test1' });
  await row.hover();
  const importButton = page.getByRole('button', { name: '导入到test1', exact: true });
  await expect(importButton).toBeVisible();
  await importButton.hover();
  await expect(page.getByRole('tooltip').filter({ hasText: '导入' })).toBeVisible();
  await row.screenshot({ path: testInfo.outputPath('dictionary-category-import.png') });

  let release: (() => void) | undefined;
  resourceBackend.holdDictImport = new Promise(resolve => {
    release = resolve;
  });
  const chosen = page.waitForEvent('filechooser');
  await importButton.click();
  const chooser = await chosen;
  expect(chooser.isMultiple()).toBe(false);
  const bytes = [80, 75, 3, 4, 9];
  await chooser.setFiles({ name: '字典.XLSX', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await expect.poll(() => resourceBackend.dictImports.length).toBe(1);
  const [received] = resourceBackend.dictImports;
  expect(received?.categoryId).toMatch(/^cat-/);
  expect(received?.fields).toEqual([{ key: 'file', name: '字典.XLSX', value: bytes }]);
  await expect(importButton).toHaveAttribute('aria-disabled', 'true');
  // 鼠标离开这一行，行尾操作不收起，转圈仍看得到；空分类导入中不能删
  await page.mouse.move(0, 0);
  const actionsWidth = async () => (await importButton.locator('xpath=../..').boundingBox())?.width ?? 0;
  expect(await actionsWidth()).toBeGreaterThan(20);
  await expect(page.getByRole('button', { name: '删除test1', exact: true })).toBeDisabled();
  await row.screenshot({ path: testInfo.outputPath('dictionary-category-importing.png') });
  release?.();
  await expect(page.locator('.el-message').filter({ hasText: '导入成功' })).toBeVisible();
  await expect(page.locator('.el-tree-node__content', { hasText: '导入字典' })).toBeVisible();
  await expect(importButton).not.toHaveAttribute('aria-disabled', 'true');
  // 导入完成、鼠标不在行上：行尾操作收起
  await expect.poll(actionsWidth).toBeLessThan(1);
});
