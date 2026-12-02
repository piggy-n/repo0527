// 数值分档的档（ADR 0173）：叶子模块，不导入别的模块，过滤的登记表和别的按数值分档的地方共用时不成环

/** 数值分档的一档：从下限（含）到下一档的下限（不含），第一档不写下限、从 0 起，最后一档没有上限 */
export interface RangeBand {
  readonly label: string;
  readonly min?: number;
}

/** 分档的一档存进条件的样子：键按上下限写 */
export interface RangeBandKey {
  readonly key: string;
  readonly label: string;
  readonly min: number;
}

/** 各档的下限（第一档是 0）、叫法和键：键按上下限写（如"0-10""100-"），改了边界的档存下的勾选不再认 */
export function bandKeysOf(bands: readonly RangeBand[]): readonly RangeBandKey[] {
  return bands.map((band, index) => {
    const min = band.min ?? 0;
    return { key: `${min}-${bands[index + 1]?.min ?? ''}`, label: band.label, min };
  });
}
