import type { ClassEntry } from './classification';
import type { ResourceStyle } from './style-registry';

// 测试用的专题登记：不依赖登记表里真实资源的数据。测试用 vi.mock 把它接到 resourceStyle、registeredFieldOf 上

/** 登记了专题的假资源 */
export const THEMED_CODE = 'test_themed';

// 基本专题：按 kind；两个专题都有兜底的"其他"（键 $other）
const KINDS: readonly ClassEntry[] = [
  { value: 'a', label: '甲类', color: '#D9433F' },
  { value: 'b', label: '乙类', color: '#16B3B3' }
];

const STAGES: readonly ClassEntry[] = [
  { value: '传统', label: '传统', color: '#2278BE' },
  { value: '新兴', label: '新兴', color: '#E07B39' },
  { value: '未来', label: '未来', color: '#7A4FC0' }
];

const TAGS: readonly ClassEntry[] = [
  { value: '甲', label: '甲', color: '#77A82E' },
  { value: '乙', label: '乙', color: '#C79212' }
];

/** 基本专题"类型"（kind），另外两个专题"阶段"（stage）、"标签"（tags，过滤里是多值字段） */
export const THEMED_STYLE: ResourceStyle = {
  color: { kind: 'values', property: 'kind', entries: KINDS, fallback: '#999999' },
  themes: {
    label: '类型',
    others: [
      {
        id: 'stage',
        label: '阶段',
        color: { kind: 'values', property: 'stage', entries: STAGES, fallback: '#777777' },
        summary: ['未来', '传统']
      },
      { id: 'tag', label: '标签', color: { kind: 'values', property: 'tags', entries: TAGS, fallback: '#555555' } }
    ]
  }
};

/** 只给基本专题起名的假资源 */
export const NAMED_CODE = 'test_named';

/** 基本专题叫"种类"（kind），没有别的专题 */
export const NAMED_STYLE: ResourceStyle = {
  color: { kind: 'values', property: 'kind', entries: KINDS, fallback: '#999999' },
  themes: { label: '种类', others: [] }
};

/** 测试登记的样式，按 code；不是测试的资源时为 undefined */
export function testThemedStyle(code: string): ResourceStyle | undefined {
  return code === THEMED_CODE ? THEMED_STYLE : code === NAMED_CODE ? NAMED_STYLE : undefined;
}

/** 登记的过滤字段：阶段和专题同属性（图例按它淡显），标签是多值字段 */
export const THEMED_FIELDS: readonly {
  readonly property: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly separator?: string;
}[] = [
  { property: 'stage', label: '阶段', values: ['传统', '新兴', '未来'] },
  { property: 'tags', label: '标签', values: ['甲', '乙'], separator: '/' }
];
