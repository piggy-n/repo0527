import { type ClassEntry, legacyItem } from './classification';
import { LANDUSE_CLASSES, LANDUSE_LEGACY_NAME_COLORS, URBAN_VILLAGE_CODE_NAMES } from './landuse';
import { paletteColor } from './palette';

// 分类字典（ADR 0123）：取值、名称和颜色，同一取值在点层、面层同色，改颜色只改这里；哪个资源用哪个字典在 style-registry.ts。
// 取值来自 2026-11-02 的探查（docs/archive/migration.md）。地图样式里的颜色是数据，不走 CSS 令牌

// 按顺序从配色板取色：一个字典不超过 10 项时颜色不重复
function fromPalette(...pairs: readonly (readonly [value: string, label: string])[]): readonly ClassEntry[] {
  return pairs.map(([value, label], index) => ({ value, label, color: paletteColor(index) }));
}

// 取值本身就是名称
function named(...values: readonly string[]): readonly ClassEntry[] {
  return fromPalette(...values.map(value => [value, value] as const));
}

/** 字典里的部分取值：只列资源实际有的，图例不出现没有数据的类别 */
export function pickEntries(entries: readonly ClassEntry[], ...values: readonly string[]): readonly ClassEntry[] {
  return values.map(value => {
    const entry = entries.find(item => item.value === value);
    if (!entry) {
      throw new Error(`字典里没有取值 ${value}`);
    }
    return entry;
  });
}

// 城市国土空间监测的类型代码（cc → ccn），按资源分组：组内颜色不重复，组之间可以重复

export const SCHOOL_TYPES = fromPalette(
  ['08H211', '高等院校'],
  ['08H212', '中等职业学校'],
  ['08H213', '中小学'],
  ['08H214', '幼托机构'],
  ['08H215', '特殊教育学校'],
  ['08H216', '专门学校（工读学校）']
);

export const MEDICAL_TYPES = fromPalette(['08H221', '医院'], ['08H221A', '方舱医院'], ['08H222', '社区卫生服务设施']);

export const WELFARE_TYPES = fromPalette(
  ['08H223', '养老设施'],
  ['08H226', '儿童社会福利设施'],
  ['08H227', '残疾人福利设施']
);

export const UTILITY_TYPES = fromPalette(
  ['080901', '消防站'],
  ['080902', '自来水厂'],
  ['080903', '污水处理厂'],
  ['080904', '垃圾集中处理设施'],
  ['080905', '邮政局（所）'],
  ['080906', '供热厂']
);

export const PARK_TYPES = fromPalette(['081001', '公园'], ['081002', '绿地'], ['0810A', '广场']);

export const TRANSPORT_STATION_TYPES = fromPalette(
  ['100501', '公共停车场（地上）'],
  ['100502', '公共停车楼（地上）'],
  ['100503', '对外交通场站'],
  ['100504', '公共交通场站'],
  ['100701', '机场']
);

export const TRANSPORT_LAND_TYPES = fromPalette(['100201', '轨道交通站点（地铁站）'], ['100301', '高速公路服务区']);

export const COMMERCE_TYPES = fromPalette(['05H101', '零售商业场所'], ['05H102', '旅馆'], ['05H103', '商务办公场所']);

export const HOUSING_TYPES = fromPalette(['070101', '商品住房（地上）'], ['070102', '保障性住房（地上）']);

// 产业面、产业点共用（2026-11-17 探查 192.168.15.111，只有 2026 年有数据）。颜色按《产业空间与单体建筑配色》（用户 2026-12-06）
export const INDUSTRY_SPACE_TYPES: readonly ClassEntry[] = [
  { value: '060101', label: '工业空间', color: '#FFAA00' },
  { value: '050801', label: '仓储空间', color: '#A85C22' },
  { value: '08H228', label: '研发设计空间', color: '#45C8C5' }
];

// 产业阶段（stage），产业面、产业点的专题"产业阶段"共用；取值同过滤登记（180 实测 2026 年：面 传统 600 / 战略性新兴 330 /
// 未来 5，点 传统 129 / 战略性新兴 113 / 未来 3）。颜色按《产业空间与单体建筑配色》（灰蓝、蓝、紫），
// 和空间类型的橙、棕、青分得开，两个专题来回切换时不会把同色看成同一类
export const INDUSTRY_STAGES: readonly ClassEntry[] = [
  { value: '传统产业', label: '传统产业', color: '#6B7A8F' },
  { value: '战略性新兴产业', label: '战略性新兴产业', color: '#2B7FD4' },
  { value: '未来产业', label: '未来产业', color: '#7A4FD0' }
];

// 企业点的行业（无锡 hylb、宿迁 lx）：国民经济行业大类，写法同 filter-fields.ts 的 INDUSTRY_KINDS，按大类代码排（代码写在行尾）。
// 色相按门类分，制造业再按几组分、组内深浅不同；避开灰色（异常置灰）、叠加的红 #D6004A 和选中的红 #F5222D。
// 33 个按 Demo 时用户 2026-12-01 定的推荐，2026-12-15 按 15.111 的真实取值补了皮革、其他制造业、金属制品修理、航空运输、多式联运
const industry = (name: string, color: string): ClassEntry => ({ value: name, label: name, color });

export const ENTERPRISE_INDUSTRIES: readonly ClassEntry[] = [
  // 食品、饮料：黄
  industry('农副食品加工业', '#DDB000'), // 13
  industry('食品制造业', '#F8D865'), // 14
  industry('酒、饮料和精制茶制造业', '#9E8200'), // 15
  // 纺织、服装、皮革：橙
  industry('纺织业', '#F28E2B'), // 17
  industry('纺织服装、服饰业', '#FFC58F'), // 18
  industry('皮革、毛皮、羽毛及其制品和制鞋业', '#E8A33D'), // 19
  // 木材、家具、造纸、印刷：棕；文教用品：深橙
  industry('木材加工和木、竹、藤、棕、草制品业', '#8C5A2E'), // 20
  industry('家具制造业', '#B9875A'), // 21
  industry('造纸和纸制品业', '#DDC29C'), // 22
  industry('印刷和记录媒介复制业', '#5B3A1E'), // 23
  industry('文教、工美、体育和娱乐用品制造业', '#C4621C'), // 24
  // 化工、医药、化纤、橡塑：紫
  industry('化学原料和化学制品制造业', '#7A3BA6'), // 26
  industry('医药制造业', '#A86BD0'), // 27
  industry('化学纤维制造业', '#4B2470'), // 28
  industry('橡胶和塑料制品业', '#D2B0EC'), // 29
  // 非金属矿物、金属：青绿
  industry('非金属矿物制品业', '#3BB39C'), // 30
  industry('黑色金属冶炼和压延加工业', '#165049'), // 31
  industry('有色金属冶炼和压延加工业', '#8FD6C8'), // 32
  industry('金属制品业', '#23806F'), // 33
  // 设备：蓝
  industry('通用设备制造业', '#1C4FA8'), // 34
  industry('专用设备制造业', '#6FA3EA'), // 35
  industry('汽车制造业', '#0B2A66'), // 36
  industry('铁路、船舶、航空航天和其他运输设备制造业', '#AFCBF5'), // 37
  industry('电气机械和器材制造业', '#3A78D8'), // 38
  // 电子、仪器：天蓝
  industry('计算机、通信和其他电子设备制造业', '#0FA3D1'), // 39
  industry('仪器仪表制造业', '#7FD6F2'), // 40
  // 其他制造业：赭
  industry('其他制造业', '#A0522D'), // 41
  // 废弃资源、设备修理：绿
  industry('废弃资源综合利用业', '#2F8F3F'), // 42
  industry('金属制品、机械和设备修理业', '#6BBF59'), // 43
  // 交通运输、仓储（门类 G）：橄榄绿
  industry('道路运输业', '#5E7020'), // 54
  industry('航空运输业', '#C8D77A'), // 56
  industry('多式联运和运输代理业', '#7F9A2A'), // 58
  industry('装卸搬运和仓储业', '#A2B536'), // 59
  // 软件和信息技术服务（门类 I）：蓝紫
  industry('软件和信息技术服务业', '#6A5ACD'), // 65
  // 科学研究和技术服务（门类 M）：粉
  industry('研究和试验发展', '#D068BE'), // 73
  industry('专业技术服务业', '#F0ACDD'), // 74
  industry('科技推广和应用服务业', '#9C3A8A'), // 75
  // 修理（门类 O）：浅绿
  industry('机动车、电子产品和日用产品修理业', '#9AD48A') // 81
];

// 企业点的行业对不上字典时的颜色（宿迁的 lx 写法乱，约一半对不上）：浅米色，和异常置灰的 #9AA0A6 分得开
export const ENTERPRISE_INDUSTRY_FALLBACK = '#E6DCC8';

// 企业点的登记状态（djzt，两市统一，docs/modules/industry-enterprise-fields.md）：存续算正常，其余四项算异常；
// 过滤的分组、详情的警示条、地图的置灰都用这一组
export const ENTERPRISE_NORMAL = '存续';
export const ENTERPRISE_ABNORMAL: readonly string[] = ['经营异常', '迁出', '注销', '吊销'];

// 水域类别（ccn）：蓝色系，水域线层只有河流、水渠
export const WATER_TYPES: readonly ClassEntry[] = [
  { value: '河流', label: '河流', color: '#1E88E5' },
  { value: '水渠', label: '水渠', color: '#4FC3F7' },
  { value: '湖泊', label: '湖泊', color: '#3949AB' },
  { value: '水库', label: '水库', color: '#00897B' },
  { value: '坑塘', label: '坑塘', color: '#80CBC4' },
  { value: '海面', label: '海面', color: '#0D47A1' }
];

// 各资源自己的枚举（type），按等级或业务顺序排

export const RURAL_ROAD_TYPES: readonly ClassEntry[] = [
  { value: '农村硬化道路', label: '农村硬化道路', color: '#E67E22' },
  { value: '机耕路', label: '机耕路', color: '#C49A6C' },
  { value: '乡村路', label: '乡村路', color: '#8D6E63' }
];

export const CITY_ROAD_TYPES = named('快速路', '主干路', '次干路', '支路', '地铁', '地面轨道');

export const HIGHWAY_TYPES = named('国道', '省道', '县道', '乡道', '村道', '专用公路', '其他公路', '连接道');

export const RAMP_TYPES = named('立体', '平面');

export const HIGHWAY_EXIT_TYPES = named('入口', '出口');

export const RAILWAY_TYPES = named('高速', '普通');

export const RAIL_STATION_TYPES = named('地铁站', '轻轨站', '有轨电车站');

export const URBAN_RENEWAL_TYPES = named(
  '老旧小区改造',
  '老旧厂区改造',
  '老旧街区改造',
  '城中村改造',
  '棚户区改造',
  '三旧改造'
);

export const SHELTER_TYPES = named('户外', '室内');

// 城镇村属性（czclx）：名称来自旧项目的对照；201A、202A 对照里没有，按 203A 的先例用基础编码的名称
export const URBAN_VILLAGE_TYPES = fromPalette(
  ...['201', '201A', '202', '202A', '203', '203A', '204', '205'].map(code => {
    const name = URBAN_VILLAGE_CODE_NAMES[code] ?? URBAN_VILLAGE_CODE_NAMES[code.replace('A', '')];
    return [code, name ? `${code} ${name}` : code] as const;
  })
);

// 三区三线

export const DEVELOPMENT_ZONE_TYPES = fromPalette(
  ['410', '城镇集中建设区'],
  ['420', '城镇弹性发展区'],
  ['430', '特别用途区']
);

export const RED_LINE_TYPES = named('水源涵养', '生物多样性维护', '水土保持', '其他生态系统服务功能重要性');
// 林草湿荒（ADR 0124）：只列探查到的取值，名称来自后端提供的代码表（全表在 docs/archive/migration.md）

// 林种（lin_zhong）：色相按大类，防护林绿、特种用途林青蓝、用材林橙、经济林紫；约四分之一的图斑没有林种，归入"其他"
export const FOREST_TYPES: readonly ClassEntry[] = [
  { value: '111', label: '水源涵养林', color: '#1B5E20' },
  { value: '112', label: '水土保持林', color: '#2E7D32' },
  { value: '113', label: '防风固沙林', color: '#558B2F' },
  { value: '114', label: '农田牧场防护林', color: '#7CB342' },
  { value: '115', label: '护岸林', color: '#43A047' },
  { value: '116', label: '护路林', color: '#81C784' },
  { value: '117', label: '其他防护林', color: '#AED581' },
  { value: '122', label: '实验林', color: '#00695C' },
  { value: '123', label: '母树林', color: '#00897B' },
  { value: '124', label: '环境保护林', color: '#26A69A' },
  { value: '125', label: '风景林', color: '#00ACC1' },
  { value: '126', label: '名胜古迹和革命纪念林', color: '#0277BD' },
  { value: '127', label: '自然保护林', color: '#4FC3F7' },
  { value: '231', label: '短轮伐期用材林', color: '#EF6C00' },
  { value: '232', label: '速生丰产用材林', color: '#FFA726' },
  { value: '233', label: '一般用材林', color: '#FFD54F' },
  { value: '251', label: '果树林', color: '#8E24AA' },
  { value: '255', label: '其他经济林', color: '#CE93D8' }
];

// 土壤类型（tu_rang_lx）：色相按土纲；120、122 不在代码表里（待业务确认，docs/archive/migration.md），先显示编码
export const SOIL_TYPES: readonly ClassEntry[] = [
  { value: '104', label: '黄壤', color: '#FDD835' },
  { value: '111', label: '黄棕壤', color: '#C49A6C' },
  { value: '112', label: '黄褐土', color: '#8D6E63' },
  { value: '113', label: '棕壤', color: '#6D4C41' },
  { value: '120', label: '120', color: '#FFB74D' },
  { value: '122', label: '122', color: '#FB8C00' },
  { value: '123', label: '灰褐土', color: '#E65100' },
  { value: '152', label: '灰棕漠土', color: '#9E9D24' },
  { value: '163', label: '新积土', color: '#66BB6A' },
  { value: '171', label: '石质土', color: '#546E7A' },
  { value: '182', label: '潮土', color: '#4FC3F7' },
  { value: '184', label: '林灌草甸土', color: '#0288D1' },
  { value: '211', label: '水稻土', color: '#7E57C2' }
];

// 草地分布图斑的全部地类（dlbm，2026-11-02 枚举）：编码 1208 不在表 A.2，按名称匹配历史地类"后备耕地"
export const GRASSLAND_LANDUSE: readonly string[] = [
  '0101', '0102', '0103', '0201', '0201K', '0202', '0202K', '0204', '0204K', '0301', '0301K', '0302', '0304', '0305',
  '0307', '0307K', '0402', '0404', '0508', '05H1', '0601', '0602', '0603', '0701', '0702', '0809', '0810', '0810A',
  '08H1', '08H2', '08H2A', '09', '1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008', '1009', '1101',
  '1102', '1103', '1104', '1104A', '1104K', '1105', '1106', '1107', '1107A', '1109', '1201', '1202', '1203', '1204',
  '1206', '1207',
  legacyItem('后备耕地')
];

// 湿地分布图斑的全部地类（dlbm，2026-11-02 枚举）
export const WETLAND_LANDUSE: readonly string[] = [
  '0101', '0102', '0103', '0201', '0202', '0202K', '0204', '0204K', '0301', '0302', '0304', '0305', '0306', '0307',
  '0402', '0404', '0508', '05H1', '0601', '0602', '0603', '0701', '0702', '0809', '0810', '08H1', '08H2', '09', '1001',
  '1003', '1005', '1006', '1008', '1101', '1102', '1103', '1104', '1104A', '1104K', '1105', '1106', '1107', '1108',
  '1109', '1202', '1204', '1207',
  legacyItem('后备耕地')
];

// 耕地补划目标、永久基本农田（三区三线）只有耕地的三个地类
export const CULTIVATED_LANDUSE: readonly string[] = ['0101', '0102', '0103'];

// 其余资源。有的名称没有现成的对照，按命名规律写的，用户已确认（docs/archive/migration.md）

// 界线类型（jxlx）：按国土调查数据库标准的界线类型
export const BOUNDARY_TYPES = fromPalette(
  ['630200', '省级界线'],
  ['640200', '市级界线'],
  ['650200', '县级界线'],
  ['660200', '乡级界线'],
  ['670500', '村级界线'],
  ['250202', '岛屿岸线']
);

// 河流等级（hldj）：1 级最大，颜色由深到浅，大多数河流是 8、9 级，不能太浅
export const RIVER_LEVELS: readonly ClassEntry[] = [
  '#0B2A6B',
  '#0D3C8C',
  '#0D47A1',
  '#1565C0',
  '#1976D2',
  '#1E88E5',
  '#42A5F5',
  '#64B5F6',
  '#90CAF9'
].map((color, index) => ({ value: String(index + 1), label: `${index + 1} 级`, color }));

// 水库等别（skdb）：D、Z、X 是大、中、小型；N/A 约占 37%，归入"其他"
export const RESERVOIR_GRADES: readonly ClassEntry[] = [
  { value: 'D02', label: '大（2）型', color: '#004D40' },
  { value: 'Z01', label: '中型', color: '#00897B' },
  { value: 'X01', label: '小（1）型', color: '#4DB6AC' },
  { value: 'X02', label: '小（2）型', color: '#B2DFDB' }
];

// 流域（lymc）：湖泊、坑塘
export const BASIN_TYPES: readonly ClassEntry[] = [
  { value: '淮河流域', label: '淮河流域', color: '#1E88E5' },
  { value: '长江流域', label: '长江流域', color: '#00897B' }
];

// 批准未建设土地的业务类型（ywlx）：按拼音缩写
export const UNBUILT_LAND_TYPES = fromPalette(
  ['GWYFPC', '国务院分批次'],
  ['GWYDDXZ', '国务院单独选址'],
  ['SZFFPC', '省政府分批次'],
  ['SZFDDXZ', '省政府单独选址'],
  ['ZJGGJX', '增减挂钩建新']
);

// 耕地等别（lyd，利用等）：等别数字小的质量高，颜色由深到浅
export const FARMLAND_GRADES: readonly ClassEntry[] = [
  { value: '3', label: '3 等', color: '#1B5E20' },
  { value: '4', label: '4 等', color: '#43A047' },
  { value: '5', label: '5 等', color: '#9CCC65' },
  { value: '6', label: '6 等', color: '#DCE775' }
];

// 文艺场馆、殡葬设施（type）：复合值（如"博物馆/展览馆"，约 2%）和"其他"都归入"其他"，不单独成类
export const CULTURE_VENUE_TYPES = named(
  '公共图书馆',
  '博物馆',
  '展览馆',
  '公共美术馆',
  '纪念馆',
  '档案馆',
  '科技馆',
  '非物质文化遗产馆',
  '综合'
);

export const FUNERAL_TYPES = named('公墓', '陵园', '骨灰堂（骨灰存放处）', '殡仪馆（殡仪服务站）');

// 永久基本农田图斑（dlmc）：编码混着二调和三调，只能按名称；颜色取地类表，村庄、有林地是表外的旧名称，取对应的地类
export function landuseColor(name: string): string {
  const color = LANDUSE_CLASSES.find(item => item.name === name)?.color ?? LANDUSE_LEGACY_NAME_COLORS[name];
  if (!color) {
    throw new Error(`地类表里没有 ${name}`);
  }
  return color;
}

export const PERMANENT_FARMLAND_TYPES: readonly ClassEntry[] = [
  { value: '水田', label: '水田', color: landuseColor('水田') },
  { value: '水浇地', label: '水浇地', color: landuseColor('水浇地') },
  { value: '旱地', label: '旱地', color: landuseColor('旱地') },
  { value: '果园', label: '果园', color: landuseColor('果园') },
  { value: '茶园', label: '茶园', color: landuseColor('茶园') },
  { value: '其他园地', label: '其他园地', color: landuseColor('其他园地') },
  { value: '有林地', label: '有林地', color: landuseColor('乔木林地') },
  { value: '坑塘水面', label: '坑塘水面', color: landuseColor('坑塘水面') },
  { value: '采矿用地', label: '采矿用地', color: landuseColor('采矿用地') },
  { value: '村庄', label: '村庄', color: landuseColor('村庄用地') }
];
