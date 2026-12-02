import type { MultiPolygon, Polygon, Position } from 'geojson';
import { z } from 'zod';

// 演示的单体建筑（docs/demo/industry-space.md）：buildings.json 由 tools/demo-buildings 生成，产业面和楼各一张按列存的表；
// 这里校验格式，换成楼的几何和要素的属性（字段照第三批设计的第 2 节）

/** 坐标按 1e-6 度存成整数 */
export const COORDINATE_SCALE = 1_000_000;

const guidSchema = z.string().regex(/^[0-9a-f]{32}$/);

// 一个环：第一个点是整数坐标，后面每个点存和前一个点的差，不重复首点
const ringSchema = z
  .array(z.number().int())
  .refine(values => values.length >= 6 && values.length % 2 === 0, '环至少要有三个点');

/** 一栋楼的几何：几个面，每个面是外环加洞 */
const shapeSchema = z.array(z.array(ringSchema).min(1)).min(1);

/** 面积、高度：没有值是 null */
const amountSchema = z.number().positive().nullable();

const parcelsSchema = z.object({
  guid: z.array(guidSchema),
  /** 空间类型的代码 */
  cc: z.array(z.string()),
  /** 产业类型，几项用"/"连 */
  type: z.array(z.string()),
  /** 占地面积（平方米），0 是没有 */
  farea: z.array(z.number()),
  /** 地块的不可达极点所在区县的 6 位区划代码，不在任何区县里是 null */
  county: z.array(
    z
      .string()
      .regex(/^\d{6}$/)
      .nullable()
  )
});

const buildingsSchema = z.object({
  guid: z.array(guidSchema),
  /** 所在产业面在 parcels 里的序号 */
  parcel: z.array(z.number().int().nonnegative()),
  /** 地上层数 */
  dscs: z.array(z.number().int().positive().nullable()),
  height: z.array(amountSchema),
  gbarea: z.array(amountSchema),
  farea: z.array(amountSchema),
  shape: z.array(shapeSchema)
});

const sameLength = (table: Readonly<Record<string, readonly unknown[]>>) =>
  new Set(Object.values(table).map(column => column.length)).size <= 1;

export const buildingFileSchema = z
  .object({
    /** 取数的两个资源 */
    source: z.object({ parcels: z.string().min(1), buildings: z.string().min(1) }),
    parcels: parcelsSchema,
    buildings: buildingsSchema
  })
  .superRefine((file, context) => {
    if (!sameLength(file.parcels) || !sameLength(file.buildings)) {
      context.addIssue({ code: 'custom', message: '各列的长度不一样' });
    }
  });

export type BuildingFile = z.infer<typeof buildingFileSchema>;
export type BuildingShape = BuildingFile['buildings']['shape'][number];

/** 一块产业面：统计用的属性 */
export interface DemoParcel {
  readonly guid: string;
  readonly cc: string;
  readonly type: string;
  readonly farea: number;
  readonly county: string | null;
}

/** 一栋楼：几何和要素的属性 */
export interface DemoBuilding {
  readonly guid: string;
  /** 所在产业面的 guid */
  readonly parcel: string;
  readonly geometry: Polygon | MultiPolygon;
  readonly properties: Readonly<Record<string, string | number>>;
}

export interface DemoBuildings {
  readonly parcels: readonly DemoParcel[];
  readonly buildings: readonly DemoBuilding[];
}

function decodeRing(values: readonly number[]): Position[] {
  const ring: Position[] = [];
  let [x, y] = [0, 0];
  for (let index = 0; index < values.length; index += 2) {
    x += values[index] ?? 0;
    y += values[index + 1] ?? 0;
    ring.push([x / COORDINATE_SCALE, y / COORDINATE_SCALE]);
  }
  const [first] = ring;
  return first ? [...ring, [...first]] : ring;
}

/** 还原楼的几何：差值累加回整数坐标再换成度，环补上首点；一个面是 Polygon，几个面是 MultiPolygon */
export function decodeShape(shape: BuildingShape): Polygon | MultiPolygon {
  const polygons = shape.map(rings => rings.map(decodeRing));
  const [only] = polygons;
  return only && polygons.length === 1
    ? { type: 'Polygon', coordinates: only }
    : { type: 'MultiPolygon', coordinates: polygons };
}

function itemAt<T>(items: readonly T[], index: number, what: string): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`${what}的序号 ${index} 超出范围`);
  }
  return item;
}

// 没有值的字段不写
const optional = (name: string, value: number | null) => (value === null ? {} : { [name]: value });

/** 校验文件，换成产业面的属性和每栋楼的几何、属性（cya_guid 是所在产业面的 guid） */
export function decodeBuildings(raw: unknown): DemoBuildings {
  const { parcels: table, buildings: columns } = buildingFileSchema.parse(raw);
  const parcels = table.guid.map(
    (guid, index): DemoParcel => ({
      guid,
      cc: itemAt(table.cc, index, '产业面的列'),
      type: itemAt(table.type, index, '产业面的列'),
      farea: itemAt(table.farea, index, '产业面的列'),
      county: itemAt(table.county, index, '产业面的列')
    })
  );
  const buildings = columns.guid.map((guid, index): DemoBuilding => {
    const at = <T>(column: readonly T[]) => itemAt(column, index, '楼的列');
    const parcel = itemAt(parcels, at(columns.parcel), '产业面').guid;
    return {
      guid,
      parcel,
      geometry: decodeShape(at(columns.shape)),
      properties: {
        guid,
        ...optional('dscs', at(columns.dscs)),
        ...optional('height', at(columns.height)),
        ...optional('gbarea', at(columns.gbarea)),
        ...optional('farea', at(columns.farea)),
        cya_guid: parcel
      }
    };
  });
  return { parcels, buildings };
}
