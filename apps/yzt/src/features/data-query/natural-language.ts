// 智能问数：独立的演示功能，仍是旧页面的模拟解析（示例和规则原样来自旧页面的两个专题），识别出的规则直接查询，
// 不和条件查询共用对象和条件（docs/modules/data-query.md）

/** 一条模拟解析规则：示例原样命中，或者包含全部关键词 */
export interface NaturalRule {
  readonly examples: readonly string[];
  readonly keywords: readonly string[];
  /** 资源代码和年份 */
  readonly code: string;
  readonly year: number;
  readonly region: string;
  /** 一个多选条件 */
  readonly condition?: { readonly field: string; readonly label: string; readonly values: readonly string[] };
}

/** "换一组"依次轮换；第一条是默认的输入 */
export const NATURAL_EXAMPLES: readonly string[] = [
  '查询江苏省学校面层数据',
  '查询南京市学校点层中类型为小学、高级中学的数据',
  '南京市城镇村等用地类型为201、201A的数据',
  '查询江苏省学校面层中类型为普通高等学校本科院校、小学、高级中学、托儿所的数据',
  '查询江苏省城镇村等用地类型为202、202A的数据',
  '查询江苏省学校点层中类型为普通高等学校本科院校、小学的数据',
  '查询江苏省学校面层中类型为幼儿园、托儿所的数据',
  '查询江苏省城镇村等用地类型为201、201A、202的数据'
];

const SCHOOL_TYPE = (values: readonly string[]) => ({ field: 'TYPE', label: '类型', values });
const TOWN_TYPE = (values: readonly string[]) => ({ field: 'CZCLX', label: '城镇村等用地类型', values });

export const NATURAL_RULES: readonly NaturalRule[] = [
  {
    examples: ['查询江苏省学校面层数据'],
    keywords: ['学校面层', '数据'],
    code: 'csxhjctb_xxa',
    year: 2022,
    region: '320000'
  },
  {
    examples: ['查询江苏省学校面层中类型为普通高等学校本科院校、小学、高级中学、托儿所的数据'],
    keywords: ['学校面层', '普通高等学校本科院校', '小学', '高级中学', '托儿所'],
    code: 'csxhjctb_xxa',
    year: 2022,
    region: '320000',
    condition: SCHOOL_TYPE(['普通高等学校本科院校', '小学', '高级中学', '托儿所'])
  },
  {
    examples: ['查询南京市学校点层中类型为小学、高级中学的数据'],
    keywords: ['南京市', '学校点层', '小学', '高级中学'],
    code: 'csxhjctb_xxp',
    year: 2022,
    region: '320100',
    condition: SCHOOL_TYPE(['小学', '高级中学'])
  },
  {
    examples: ['查询江苏省学校点层中类型为普通高等学校本科院校、小学的数据'],
    keywords: ['学校点层', '普通高等学校本科院校', '小学'],
    code: 'csxhjctb_xxp',
    year: 2022,
    region: '320000',
    condition: SCHOOL_TYPE(['普通高等学校本科院校', '小学'])
  },
  {
    examples: ['查询江苏省学校面层中类型为幼儿园、托儿所的数据'],
    keywords: ['学校面层', '幼儿园', '托儿所'],
    code: 'csxhjctb_xxa',
    year: 2022,
    region: '320000',
    condition: SCHOOL_TYPE(['幼儿园', '托儿所'])
  },
  {
    examples: ['查询江苏省城镇村等用地类型为201、201A、202的数据'],
    keywords: ['城镇村等用地', '201', '201A', '202'],
    code: 'bgdc_czcdyd',
    year: 2025,
    region: '320000',
    condition: TOWN_TYPE(['201', '201A', '202'])
  },
  {
    examples: ['江苏省南京市城镇村等用地类型为201、201A的城镇村等用地', '南京市城镇村等用地类型为201、201A的数据'],
    keywords: ['城镇村等用地', '201', '201A'],
    code: 'bgdc_czcdyd',
    year: 2025,
    region: '320100',
    condition: TOWN_TYPE(['201', '201A'])
  },
  {
    examples: ['查询江苏省城镇村等用地类型为202、202A的数据'],
    keywords: ['城镇村等用地', '202', '202A'],
    code: 'bgdc_czcdyd',
    year: 2025,
    region: '320000',
    condition: TOWN_TYPE(['202', '202A'])
  }
];

const normalizeText = (text: string) => text.replace(/\s+/g, '');

/** 模拟解析：先找示例原样相同的规则，再找包含全部关键词的；都没有时为 undefined */
export function matchNaturalRule(text: string, rules: readonly NaturalRule[] = NATURAL_RULES): NaturalRule | undefined {
  const input = normalizeText(text);
  return (
    rules.find(rule => rule.examples.some(example => normalizeText(example) === input)) ??
    rules.find(rule => rule.keywords.every(keyword => input.includes(normalizeText(keyword))))
  );
}
