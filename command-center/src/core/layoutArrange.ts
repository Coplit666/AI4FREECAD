/**
 * layoutArrange —— 平面布置自动排布（M-N）：不给坐标，由规则算坐标。
 *
 * **规则表是人工登记的保守子集（未知不猜）**：只认 `single`（单排）与 `double`（两排蛇形）。
 * 新增排布形态必须先在此登记并补正反语料，不得由 LLM 临场扩表；未登记的声明一律 fail-closed。
 *
 * 口径：
 *  - 列距缺省 = 最大池宽 + GAP_X（3000，与 PFD 骨架池间管段同口径）
 *  - 行距缺省 = 最大池高 + GAP_Y（6000，跨排竖向连线留足图示长度）
 *  - 句式可给"行距 N / 列距 N"显式覆盖；显式值必须 > 0，否则回退缺省（不猜）
 *  - 单排：第 i 个池心 x = i × 列距，y = 0（与 PFD 骨架等距排布同构）
 *  - 两排蛇形：首排左→右、次排右→左（每排 ⌈n/2⌉ 个）。
 *    跨排连线因此是**同 x 的竖向边到边**（主导轴法给出纵向），天然不穿第三方池体；
 *    次排内部横向相邻但方向相反，linkEndpoints 方向感知同样不穿池。
 *  - 次排池数少于首排时最左侧留空位（不补位、不猜）
 *
 * 纯函数：只吃尺寸序列，吐池心坐标；不读图层、不碰规则集。
 */

export const ARRANGE_MODES = ['single', 'double'] as const;
export type ArrangeMode = (typeof ARRANGE_MODES)[number];

/** 列距缺省增量（图形单位；与 PFD 骨架池间管段长度同口径） */
export const GAP_X = 3000;
/** 行距缺省增量（图形单位） */
export const GAP_Y = 6000;

export interface ArrangeItem {
  /** 池宽（圆池 = 直径） */
  width: number;
  /** 池高（圆池 = 直径） */
  height: number;
}

export interface ArrangeOptions {
  mode: ArrangeMode;
  /** 列距显式覆盖（> 0 才生效，否则回退缺省） */
  colPitch?: number;
  /** 行距显式覆盖（> 0 才生效，否则回退缺省） */
  rowPitch?: number;
}

export interface ArrangedPoint {
  x: number;
  y: number;
}

/** 显式间距是否可用（必须为有限正数；否则回退缺省，不猜） */
function usable(v: number | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** 缺省列距 = 最大池宽 + GAP_X；缺省行距 = 最大池高 + GAP_Y。 */
export function defaultPitches(items: ArrangeItem[]): { colPitch: number; rowPitch: number } {
  const maxW = items.reduce((m, it) => Math.max(m, it.width), 0);
  const maxH = items.reduce((m, it) => Math.max(m, it.height), 0);
  return { colPitch: maxW + GAP_X, rowPitch: maxH + GAP_Y };
}

/** 两排蛇形每排个数（首排 ⌈n/2⌉，次排其余）。 */
export function perRowOf(count: number): number {
  return Math.ceil(count / 2);
}

/**
 * 排布：返回每个池的池心坐标（顺序与入参一致）。
 * 未登记的 mode 抛错——调用方（解析器）负责转成 fail-closed 的 miss。
 */
export function arrange(items: ArrangeItem[], options: ArrangeOptions): ArrangedPoint[] {
  if (!ARRANGE_MODES.includes(options.mode)) {
    throw new Error(`未登记的排布形态：${String(options.mode)}`);
  }
  const fallback = defaultPitches(items);
  const colPitch = usable(options.colPitch) ? options.colPitch : fallback.colPitch;
  const rowPitch = usable(options.rowPitch) ? options.rowPitch : fallback.rowPitch;

  if (options.mode === 'single') {
    return items.map((_, i) => ({ x: i * colPitch, y: 0 }));
  }

  const perRow = perRowOf(items.length);
  return items.map((_, i) => {
    const row = Math.floor(i / perRow);
    const j = i % perRow;
    // 蛇形：偶数排左→右，奇数排右→左；跨排连线因此同 x 竖向
    const col = row % 2 === 0 ? j : perRow - 1 - j;
    // row=0 时不能写成 -0 * rowPitch（会产出 -0，流进计划参数与 IR 签名）
    return { x: col * colPitch, y: row === 0 ? 0 : -row * rowPitch };
  });
}
