/** skeletonParser —— F4 确定性骨架解析器（M-F 终极路径）。
 *
 *  背景：qwen3.5-9b（Q4）对"自然语言→受控模块映射"随机退化，三次独立实测确认
 *  模型侧天花板（少样本/提示强化/best-of-N 均无法达标）。本解析器用正则槽位抽取
 *  把常见机械模板需求**确定性直出**为受控计划——零塌缩、零幻觉、零 LLM 调用；
 *  解析不出基板锚点的自由文本回退 LLM 路径（best-of-N + 门禁）。
 *
 *  覆盖模板（与 README 预设同族）：
 *    基板：  "设计一块 180x120mm 的…基板"（首个 N×M 尺寸对）
 *    倒圆：  "四角倒圆 R8" / "倒圆角 R8"
 *    主孔：  "中心 Y=+10 处开 Ø28mm 镜头过孔" / "中心开 Ø40mm 定位孔"
 *    孔阵：  "四角 2x2 布置 Ø6mm 安装孔（边距 15mm）"
 *    槽：    "开 90x14mm 的水平腰形槽"（含 X/Y 偏移）
 *    中心线： "生成中心线"
 *    标注：  "水平外廓标注" / "垂直高度标注"（两者都提→两条）
 *
 *  产出模块顺序固定：基板→倒圆→主孔→孔阵→槽→中心线→标注（与规则门禁同构）。
 *  纯函数，node:test 可单测。
 */

export interface SkeletonStep {
  moduleId: string;
  rationale: string;
  enabled: true;
  params: Record<string, string | number>;
}

export interface SkeletonPlan {
  intentSummary: string;
  steps: SkeletonStep[];
}

const NUM = String.raw`\d+(?:\.\d+)?`;
const DIA = String.raw`(?:Ø|φ|Φ|直径)\s*`;

function firstNum(text: string, re: RegExp): number | null {
  const m = re.exec(text);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

function axisOffset(text: string, axis: 'X' | 'Y'): number {
  const m = new RegExp(`${axis}\\s*=?\\s*([+\\-±]?)\\s*(${NUM})`).exec(text);
  if (!m) return 0;
  const v = Number(m[2]);
  return m[1] === '-' ? -v : v;
}

/** 抽取全部 N×M 尺寸对（含位置），供基板/孔阵/槽消歧 */
function extractPairs(text: string): Array<{ w: number; h: number; index: number }> {
  const out: Array<{ w: number; h: number; index: number }> = [];
  const re = new RegExp(`(${NUM})\\s*[x×X]\\s*(${NUM})`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({ w: Number(m[1]), h: Number(m[2]), index: m.index });
  }
  return out;
}

export function parseSkeletonPlan(prompt: string): SkeletonPlan | null {
  const text = prompt.trim();
  if (!text) return null;

  const pairs = extractPairs(text);
  if (pairs.length === 0) return null; // 无任何尺寸 → 骨架锚点缺失，回退 LLM

  // 基板 = 首个 N×M（用户习惯先报基板尺寸）
  const base = pairs[0];
  if (!(base.w >= 20 && base.h >= 20)) return null; // 小于门禁下限的尺寸对不当基板

  const steps: SkeletonStep[] = [];
  const parts: string[] = [];

  steps.push({
    moduleId: 'DRAW_BASE_PLATE',
    rationale: `建立 ${base.w}×${base.h}mm 基准基板外轮廓（确定性解析）`,
    enabled: true,
    params: { width: base.w, height: base.h, layer: 'CAD_OUTLINE' },
  });
  parts.push(`基板 ${base.w}×${base.h}mm`);

  // 倒圆
  const fillet = firstNum(text, new RegExp(`(?:倒圆|圆角)\\s*R\\s*(${NUM})`));
  if (fillet !== null) {
    steps.push({
      moduleId: 'ADD_CORNER_FILLET',
      rationale: `基板四角倒圆 R${fillet}mm（确定性解析）`,
      enabled: true,
      params: { radius: fillet },
    });
    parts.push(`倒圆 R${fillet}`);
  }

  // 主孔（中心孔）：关键词"中心…开 Ød …孔"，含可选 X/Y 偏移
  const boreRe = new RegExp(
    `中心[^。；，]*?(?:开|钻|加工)\\s*${DIA}?\\s*(${NUM})\\s*(?:mm)?\\s*的?[^，。；]*?(?:孔|过孔)`
  );
  const boreDia = firstNum(text, boreRe);
  if (boreDia !== null) {
    const ox = axisOffset(text, 'X');
    const oy = axisOffset(text, 'Y');
    steps.push({
      moduleId: 'CUT_CENTER_BORE',
      rationale: `中心开设 Ø${boreDia}mm 定位主孔 @ (${ox}, ${oy})（确定性解析）`,
      enabled: true,
      params: { diameter: boreDia, offsetX: ox, offsetY: oy, layer: 'CAD_HOLES' },
    });
    parts.push(`主孔 Ø${boreDia} @ (${ox}, ${oy})`);
  }

  // 孔阵：N×M（第二个及以后的尺寸对）邻接 Ød 安装孔；边距取"边距 m"
  const arrayRe = new RegExp(
    `(${NUM})\\s*[x×X]\\s*(${NUM})\\s*(?:布置|排列|阵列|均布)?\\s*${DIA}?\\s*(${NUM})\\s*(?:mm)?\\s*的?\\s*(?:安装孔|螺栓孔|固定孔|锁紧孔|孔)`
  );
  const arrayM = arrayRe.exec(text);
  if (arrayM) {
    const rows = Number(arrayM[1]);
    const cols = Number(arrayM[2]);
    const dia = Number(arrayM[3]);
    const margin = firstNum(text.slice(arrayM.index), /边距\s*(\d+(?:\.\d+)?)/) ?? Math.ceil(dia / 2 + 8);
    if (rows >= 1 && cols >= 1 && rows <= 8 && cols <= 8) {
      steps.push({
        moduleId: 'ARRAY_MOUNTING_HOLES',
        rationale: `${rows}×${cols} 阵列布置 Ø${dia}mm 安装孔，孔心边距 ${margin}mm（确定性解析）`,
        enabled: true,
        params: { diameter: dia, edgeMargin: margin, rows, cols, layer: 'CAD_HOLES' },
      });
      parts.push(`孔阵 ${rows}×${cols} Ø${dia}（边距 ${margin}）`);
    }
  }

  // 腰形槽：动词 + L×W + 可选方向与偏移
  const slotRe = new RegExp(
    `(?:开|切削|铣|加工)\\s*(${NUM})\\s*[x×X]\\s*(${NUM})\\s*(?:mm)?\\s*的?\\s*(水平|垂直)?\\s*(?:腰形|定位|调节)?槽`
  );
  const slotM = slotRe.exec(text);
  if (slotM) {
    const length = Number(slotM[1]);
    const width = Number(slotM[2]);
    const orientation = slotM[3] === '垂直' ? 'vertical' : 'horizontal';
    const window = text.slice(Math.max(0, slotM.index - 24), slotM.index + slotM[0].length);
    const ox = axisOffset(window, 'X');
    const oy = axisOffset(window, 'Y');
    steps.push({
      moduleId: 'CUT_KEYWAY_SLOT',
      rationale: `切削 ${length}×${width}mm ${orientation === 'horizontal' ? '水平' : '垂直'}腰形槽 @ (${ox}, ${oy})（确定性解析）`,
      enabled: true,
      params: { length, width, offsetX: ox, offsetY: oy, orientation, layer: 'CAD_SLOTS' },
    });
    parts.push(`腰形槽 ${length}×${width}`);
  }

  // 中心线
  if (/中心线/.test(text)) {
    steps.push({
      moduleId: 'ADD_CENTERLINES',
      rationale: '生成双向对称基准中心线（确定性解析）',
      enabled: true,
      params: { overhang: 12, layer: 'CAD_CENTER' },
    });
    parts.push('中心线');
  }

  // 尺寸标注（水平/垂直可并存）
  const wantVertical = /垂直(?:高度)?标注|高度标注|总高标注/.test(text);
  const wantHorizontal = /水平(?:外廓)?标注|外廓标注|总长标注|宽度标注/.test(text);
  if (wantVertical) {
    steps.push({
      moduleId: 'ADD_LINEAR_DIMENSION',
      rationale: '标注垂直方向总高尺寸（确定性解析）',
      enabled: true,
      params: { axis: 'vertical', offset: 24, layer: 'CAD_DIM' },
    });
    parts.push('垂直标注');
  }
  if (wantHorizontal) {
    steps.push({
      moduleId: 'ADD_LINEAR_DIMENSION',
      rationale: '标注水平方向总长尺寸（确定性解析）',
      enabled: true,
      params: { axis: 'horizontal', offset: 24, layer: 'CAD_DIM' },
    });
    parts.push('水平标注');
  }

  if (steps.length <= 1) {
    // 只有基板却没有任何特征/标注，且原文明显是完整需求时——仍交付基板计划
    //（单步"画块板"是合法需求）；不视为解析失败。
  }

  return {
    intentSummary: `确定性解析（零 LLM 调用）：${parts.join('，') || `基板 ${base.w}×${base.h}mm`}`,
    steps,
  };
}
