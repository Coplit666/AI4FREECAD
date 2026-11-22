/** skeletonParser —— F4 确定性骨架解析器（M-F 终极路径）+ M-G 骨架泛化。
 *
 *  背景：qwen3.5-9b（Q4）对"自然语言→受控模块映射"随机退化，三次独立实测确认
 *  模型侧天花板（少样本/提示强化/best-of-N 均无法达标）。本解析器用正则槽位抽取
 *  把常见机械模板需求**确定性直出**为受控计划——零塌缩、零幻觉、零 LLM 调用；
 *  解析不出基板锚点的自由文本回退 LLM 路径（best-of-N + 门禁）。
 *
 *  M-G/G1 起行为规格由黄金语料库钉住（`skeletonCorpus.ts`，逐条 node:test 回归），
 *  泛化按桶推进：B1 尺寸句式/单位变体/基板锚点扫描 → B2 倒圆主孔变体 →
 *  B3 "四角"启发 → B4 多槽量词。
 *
 *  覆盖模板（与 README 预设同族）：
 *    基板：  "设计一块 180x120mm 的…基板" / "180mm x 120mm" / "长 180 宽 120"
 *            （首个 ≥20×20 且未被特征占用的尺寸对；孔阵 2×2 打头不再误判）
 *    倒圆：  "四角倒圆 R8" / "倒圆角 R8"
 *    主孔：  "中心 Y=+10 处开 Ø28mm 镜头过孔" / "中心开 Ø40mm 定位孔"
 *    孔阵：  "四角 2x2 布置 Ø6mm 安装孔（边距 15mm）"
 *    槽：    "开 90x14mm 的水平腰形槽"（含 X/Y 偏移；多槽 matchAll，动词后允许
 *            "一个/一条/一道"量词）
 *    口袋腔： "挖 60x40mm 的矩形腔" / "铣 60x40 的减料腔"（M-H/H2，与槽同款偏移窗口）
 *    沉头孔： "Ø12 沉头孔，通孔 Ø5" / "沉头孔 Ø12/Ø5" / "Ø12 沉头 M8 螺栓孔"（M-H/H3，
 *            同心双圆复合，占用段参与主孔去重）
 *    中心线： "生成中心线"
 *    标注：  "水平外廓标注" / "垂直高度标注" / "标注水平外廓和垂直高度"（两者都提→两条）
 *
 *  编辑/删除类请求（"改成 240"/"删除中心孔"）不做骨架创建——fail-closed 回退 LLM。
 *
 *  产出模块顺序固定：基板→倒圆→主孔→沉头孔→PCD 圆周孔阵→矩形孔阵→槽→口袋腔→中心线→标注
 *  （与规则门禁同构）。纯函数，node:test 可单测。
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

/** 骨架未命中（回退 LLM）的原因枚举——G3 观测埋点用 */
export type SkeletonMissReason =
  | 'empty-prompt'
  | 'edit-intent'
  | 'no-dimension-pair'
  | 'no-base-anchor'
  | 'incomplete-pcd'
  | 'incomplete-counterbore';

/** 编辑/删除类请求不做骨架创建（fail-closed 交给 LLM 兜底如实作答） */
const EDIT_INTENT_RE =
  /改成|改为|(?:修改|调整|变更)\s*(?:基板|尺寸|参数|宽度|高度|孔径|半径|边距|偏移|图层)|(?:删除|去掉|移除)\s*(?:基板|中心孔|主孔|孔阵|安装孔|螺纹孔|螺丝孔|槽|倒圆|圆角|中心线|标注)/;

export interface SkeletonParseResult {
  plan: SkeletonPlan | null;
  /** plan 为 null 时的回退原因与细节 */
  miss?: { reason: SkeletonMissReason; detail?: string };
}

const NUM = String.raw`\d+(?:\.\d+)?`;
/** 直径引导符号：Ø/φ/Φ/"直径"汉字，以及 M 公称直径（螺纹孔 M6 → Ø6） */
const DIA = String.raw`(?:Ø|φ|Φ|直径|M)\s*`;
/** 孔类名词表（矩形孔阵/四角启发/PCD 圆周孔阵共用） */
const HOLE_NOUN = String.raw`(?:安装孔|螺栓孔|固定孔|锁紧孔|螺纹孔|螺丝孔|孔)`;
/** 数字与分隔符之间允许省略/携带的单位（"180mm x 120mm"、"180 毫米×120 毫米"） */
const UNIT = String.raw`(?:\s*(?:mm|毫米))?`;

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

interface PairCandidate {
  w: number;
  h: number;
  index: number;
}

/** 抽取全部尺寸对候选：N×M 连写（含可选 mm/毫米 单位）+ "长 N 宽 M" 句式，按文中位置排序 */
function extractPairs(text: string): PairCandidate[] {
  const out: PairCandidate[] = [];
  const xy = new RegExp(`(${NUM})\\s*${UNIT}\\s*[x×X]\\s*(${NUM})`, 'g');
  let m: RegExpExecArray | null;
  while ((m = xy.exec(text)) !== null) {
    out.push({ w: Number(m[1]), h: Number(m[2]), index: m.index });
  }
  const lw = new RegExp(
    `长(?:度)?\\s*(${NUM})\\s*${UNIT}\\s*[，,、]?\\s*宽(?:度)?\\s*(${NUM})`,
    'g'
  );
  while ((m = lw.exec(text)) !== null) {
    out.push({ w: Number(m[1]), h: Number(m[2]), index: m.index });
  }
  out.sort((a, b) => a.index - b.index);
  return out;
}

/** 判定尺寸对能否作基板锚点（引擎/门禁下限 20mm） */
function isPlausibleBase(p: PairCandidate): boolean {
  return p.w >= 20 && p.h >= 20;
}

export function parseSkeletonPlan(prompt: string): SkeletonPlan | null {
  return parseSkeletonWithDiagnosis(prompt).plan;
}

export function parseSkeletonWithDiagnosis(prompt: string): SkeletonParseResult {
  const text = prompt.trim();
  if (!text) return { plan: null, miss: { reason: 'empty-prompt' } };

  if (EDIT_INTENT_RE.test(text)) {
    return {
      plan: null,
      miss: { reason: 'edit-intent', detail: '编辑/删除类请求不做骨架创建，回退 LLM 如实作答' },
    };
  }

  const pairs = extractPairs(text);
  if (pairs.length === 0) {
    return { plan: null, miss: { reason: 'no-dimension-pair', detail: '未找到任何尺寸对（N×M 连写或"长 N 宽 M"）' } };
  }

  // 特征占用的尺寸对（孔阵 N×M、槽 L×W 等）不当基板锚点
  const claimed = new Set<number>();
  const claimInside = (start: number, end: number) => {
    pairs.forEach((p, i) => {
      if (p.index >= start && p.index < end) claimed.add(i);
    });
  };

  // ---- 特征抽取（先于基板选择）----

  // PCD 圆周孔阵（M-H/H1）：双向语序，孔数/孔径与分布圆直径按句窗（跨逗号）关联——
  //   "在分布圆 Ø120 上均布 6 个 Ø9mm 螺栓孔" / "6 个 Ø9mm 螺栓孔圆周均布，分布圆 Ø120"
  //   / "圆周均布 8x Ø6mm 定位孔，PCD160"
  // 偏移取法仿主孔：坐标前缀（"在 X=30，Y=-25 处"）并入匹配段后按段内解析，段重叠去重
  //（句级全文扫描会跨子句把邻近特征的坐标串给 PCD，B4-07 同类坑）
  const pcdMatches: Array<{ start: number; end: number; pcd: number }> = [];
  const pcdCore = `(?:分布圆|PCD)\\s*(?:${DIA})?\\s*(${NUM})\\s*(?:mm|毫米)?`;
  const pcdPatterns = [
    new RegExp(
      `(?:在|于)?\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM}(?:\\s*[，,]\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM})?\\s*处[^。；，]*?${pcdCore}`,
      'gi'
    ),
    new RegExp(pcdCore, 'gi'),
  ];
  for (const re of pcdPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      pcdMatches.push({ start: m.index, end: m.index + m[0].length, pcd: Number(m[m.length - 1]) });
    }
  }
  pcdMatches.sort((a, b) => a.start - b.start);
  const pcdSpecs: Array<{ dia: number; count: number; pcd: number; ox: number; oy: number }> = [];
  const pcdSpans: Array<[number, number]> = [];
  // 数量/孔径关联模式（在句窗内执行）：数量带"个" → "NxD"连写 → 名词后置"…孔 N 个"；
  // 名词前留惰性跳过段以覆盖"销孔/定位孔"等非枚举前缀（与主孔尾模式同款）
  const pcdCountPatterns = [
    new RegExp(`(${NUM})\\s*个\\s*(?:${DIA})?\\s*(${NUM})\\s*(?:mm|毫米)?\\s*的?[^，。；]{0,8}${HOLE_NOUN}`),
    new RegExp(`(${NUM})\\s*[x×]\\s*(?:${DIA})?\\s*(${NUM})\\s*(?:mm|毫米)?\\s*的?[^，。；]{0,8}${HOLE_NOUN}`),
    new RegExp(`(?:${DIA})?\\s*(${NUM})\\s*(?:mm|毫米)?\\s*的?[^，。；]{0,8}${HOLE_NOUN}[^。；，]{0,12}(${NUM})\\s*个`),
  ];
  for (const pmatch of pcdMatches) {
    if (pcdSpans.some(([ps, pe]) => pmatch.start < pe && ps < pmatch.end)) continue; // 重叠段去重
    const span = text.slice(pmatch.start, pmatch.end);
    // 句窗：PCD 关键词所在完整句（到 。；？！ 为止），孔数/孔径允许与分布圆跨逗号分写
    let s = pmatch.start;
    while (s > 0 && !'。；？！'.includes(text[s - 1])) s--;
    let e = pmatch.end;
    while (e < text.length && !'。；？！'.includes(text[e])) e++;
    const window = text.slice(s, e);
    for (let pi = 0; pi < pcdCountPatterns.length; pi++) {
      const cm = pcdCountPatterns[pi].exec(window);
      if (cm) {
        pcdSpecs.push({
          count: pi === 2 ? Number(cm[2]) : Number(cm[1]),
          dia: pi === 2 ? Number(cm[1]) : Number(cm[2]),
          pcd: pmatch.pcd,
          ox: axisOffset(span, 'X'),
          oy: axisOffset(span, 'Y'),
        });
        break;
      }
    }
    pcdSpans.push([pmatch.start, pmatch.end]);
  }
  // 有 PCD 意图关键词却提取不出完整槽位 → fail-closed 回退 LLM（宁可兜底，不给残缺计划）
  if (pcdSpecs.length === 0 && /圆周(?:均布|分布|排列)|分布圆|PCD/.test(text)) {
    return {
      plan: null,
      miss: { reason: 'incomplete-pcd', detail: '存在圆周分布孔意图但无法完整解析（孔数/孔径/分布圆直径需齐备）' },
    };
  }

  // 沉头孔（M-H/H3）：同心双圆复合——沉头径/通孔径按句窗关联（允许跨逗号），三类语式：
  //   "Ø12 沉头孔，通孔 Ø5" / "沉头孔 Ø12/Ø5" / "Ø12 沉头 M8 螺栓孔"
  // 须先于主孔抽取：沉头占用段参与主孔去重（"中心钻 Ø20 沉头孔"只出沉头步、不再出主孔步）
  const cbDiaPatterns = [
    // 负向前瞻：紧跟"螺栓孔/螺钉孔"的数字是通孔径（"沉头 M8 螺栓孔"），不当沉头径
    new RegExp(`沉头(?:孔)?\\s*的?\\s*(?:${DIA})?(${NUM})\\s*(?:mm|毫米)?(?!\\s*的?\\s*(?:螺栓孔|螺钉孔))`),
    new RegExp(`(?:${DIA})?(${NUM})\\s*(?:mm|毫米)?\\s*的?\\s*沉头`),
  ];
  const cbPilotPatterns = [
    new RegExp(`(?:通孔|贯穿孔|过孔)\\s*(?:${DIA})?(${NUM})\\s*(?:mm|毫米)?`),
    new RegExp(`\\/\\s*(?:${DIA})?(${NUM})\\s*(?:mm|毫米)?`),
    new RegExp(`(?:${DIA})?(${NUM})\\s*(?:mm|毫米)?\\s*的?\\s*(?:螺栓孔|螺钉孔)`),
  ];
  const counterbores: Array<{ cb: number; pilot: number; ox: number; oy: number }> = [];
  const cbSpans: Array<[number, number]> = [];
  const seenCbSentences = new Set<number>();
  const cbAnchorRe = /沉头/g;
  let ca: RegExpExecArray | null;
  while ((ca = cbAnchorRe.exec(text)) !== null) {
    // 句窗：沉头锚点所在完整句（到 。；？！ 为止）
    let s = ca.index;
    while (s > 0 && !'。；？！'.includes(text[s - 1])) s--;
    let e = ca.index;
    while (e < text.length && !'。；？！'.includes(text[e])) e++;
    if (seenCbSentences.has(s)) continue; // 同句多锚点只取首个
    seenCbSentences.add(s);
    const window = text.slice(s, e);
    let cb: number | null = null;
    for (const p of cbDiaPatterns) {
      const m = p.exec(window);
      if (m) {
        cb = Number(m[1]);
        break;
      }
    }
    if (cb === null) continue;
    let pilot: number | null = null;
    for (const p of cbPilotPatterns) {
      const m = p.exec(window);
      if (m) {
        pilot = Number(m[1]);
        break;
      }
    }
    if (pilot === null || pilot >= cb) continue; // 槽位不齐/径序非法 → 不产出（句守卫统一兜底）
    counterbores.push({
      cb,
      pilot,
      ox: axisOffset(window, 'X'),
      oy: axisOffset(window, 'Y'),
    });
    cbSpans.push([Math.max(s, ca.index - 12), Math.min(e, ca.index + 12)]);
  }
  // 有沉头意图却提取不出完整槽位 → fail-closed 回退 LLM（与 incomplete-pcd 同判据）
  if (counterbores.length === 0 && /沉头/.test(text)) {
    return {
      plan: null,
      miss: {
        reason: 'incomplete-counterbore',
        detail: '存在沉头孔意图但无法完整解析（沉头径 + 通孔径需齐备，如"Ø12 沉头孔，通孔 Ø5"）',
      },
    };
  }

  // 倒圆（两种语序："倒圆/圆角 R n" 与 "R n 圆角/倒圆"）
  const filletM = new RegExp(
    `(?:(?:倒圆|圆角)\\s*R\\s*(${NUM})|R\\s*(${NUM})\\s*的?(?:倒圆|圆角))`
  ).exec(text);
  const fillet = filletM ? Number(filletM[1] ?? filletM[2]) : null;

  // 主孔：两类句式 matchAll，按文本序输出、段重叠去重——
  //   ① 中心/正中/中央/居中 …开/钻/加工 Ød …孔（"中心右侧 X=+50 处开…"同属此类）
  //   ② (在/于) X/Y 坐标 …处 …开/钻/加工 Ød …孔
  // 偏移一律从各自匹配段内解析（不再全文扫描：多孔提示互不串偏移）
  const boreMatches: Array<{ start: number; end: number; dia: number; ox: number; oy: number }> = [];
  const boreTail = `\\s*(?:${DIA})?\\s*(${NUM})\\s*(?:mm)?\\s*的?[^，。；]*?(?:孔|过孔)`;
  const borePatterns = [
    new RegExp(`(?:中心|正中|中央|居中)[^。；，]*?(?:开|钻|加工)${boreTail}`, 'g'),
    new RegExp(
      `(?:在|于)?\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM}(?:\\s*[，,]\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM})?\\s*处[^。；，]*?(?:开|钻|加工)${boreTail}`,
      'g'
    ),
  ];
  for (const re of borePatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      boreMatches.push({
        start: m.index,
        end: m.index + m[0].length,
        dia: Number(m[1]),
        ox: 0,
        oy: 0,
      });
    }
  }
  boreMatches.sort((a, b) => a.start - b.start);
  const bores: Array<{ dia: number; ox: number; oy: number }> = [];
  const boreSpans: Array<[number, number]> = [];
  for (const bm of boreMatches) {
    if (boreSpans.some(([s, e]) => bm.start < e && s < bm.end)) continue; // 重叠段去重
    if (cbSpans.some(([s, e]) => bm.start < e && s < bm.end)) continue; // 沉头孔复合占用段（M-H/H3）
    const span = text.slice(bm.start, bm.end);
    bores.push({ dia: bm.dia, ox: axisOffset(span, 'X'), oy: axisOffset(span, 'Y') });
    boreSpans.push([bm.start, bm.end]);
  }

  // 孔阵：显式 N×M 邻接 Ød 安装孔优先；否则"四角"+孔名词 → 隐含 2×2 启发
  const arrayRe = new RegExp(
    `(${NUM})\\s*[x×X]\\s*(${NUM})\\s*(?:布置|排列|阵列|均布)?\\s*(?:${DIA})?\\s*(${NUM})\\s*(?:mm)?\\s*的?\\s*${HOLE_NOUN}`
  );
  const cornerHoleRe = new RegExp(
    `(?:四角|四个角|四个角落)[^。；，]*?(?:${DIA})?\\s*(${NUM})\\s*(?:mm|毫米)?\\s*的?\\s*${HOLE_NOUN}`
  );
  let arraySpec: { rows: number; cols: number; dia: number; margin: number } | null = null;
  const arrayM = arrayRe.exec(text);
  if (arrayM) {
    const rows = Number(arrayM[1]);
    const cols = Number(arrayM[2]);
    const dia = Number(arrayM[3]);
    const margin = firstNum(text.slice(arrayM.index), /边距\s*(\d+(?:\.\d+)?)/) ?? Math.ceil(dia / 2 + 8);
    if (rows >= 1 && cols >= 1 && rows <= 8 && cols <= 8) {
      arraySpec = { rows, cols, dia, margin };
      claimInside(arrayM.index, arrayM.index + arrayM[0].length);
    }
  } else {
    // "四角各打一个 Ø8mm 安装孔"：四角 → 2×2；显式阵列缺席时才启发（防叠加）
    const cornerM = cornerHoleRe.exec(text);
    if (cornerM) {
      const dia = Number(cornerM[1]);
      const margin = firstNum(text.slice(cornerM.index), /边距\s*(\d+(?:\.\d+)?)/) ?? Math.ceil(dia / 2 + 8);
      arraySpec = { rows: 2, cols: 2, dia, margin };
    }
  }

  // 腰形槽：动词（可带"一个/一条/一道"量词）+ L×W + 可选方向与偏移，matchAll 按文本序。
  // 偏移取法与主孔/PCD 同款：坐标前缀（"在 X=+40 处"/"在 X=-40，Y=30 处"双坐标子句）
  // 并入匹配段后段内解析，段重叠去重——固定窗口跨子句串坐标（B4-07 回归教训）。
  const slotCore = `(?:开|切削|铣|加工)\\s*(?:一个|一条|一道)?\\s*(${NUM})\\s*[x×X]\\s*(${NUM})\\s*(?:mm)?\\s*的?\\s*(水平|垂直)?\\s*(?:腰形|定位|调节)?槽`;
  const slotPatterns = [
    new RegExp(
      `(?:在|于)?\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM}(?:\\s*[，,]\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM})?\\s*处[^。；，]*?${slotCore}`,
      'g'
    ),
    new RegExp(slotCore, 'g'),
  ];
  const slotMatches: Array<{ start: number; end: number; length: number; width: number; orientation: 'horizontal' | 'vertical' }> = [];
  for (const re of slotPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      slotMatches.push({
        start: m.index,
        end: m.index + m[0].length,
        length: Number(m[1]),
        width: Number(m[2]),
        orientation: m[3] === '垂直' ? 'vertical' : 'horizontal',
      });
    }
  }
  slotMatches.sort((a, b) => a.start - b.start);
  const slots: Array<{ length: number; width: number; orientation: 'horizontal' | 'vertical'; ox: number; oy: number }> =
    [];
  const slotSpans: Array<[number, number]> = [];
  for (const sm of slotMatches) {
    if (slotSpans.some(([ss, se]) => sm.start < se && ss < sm.end)) continue; // 重叠段去重
    const span = text.slice(sm.start, sm.end);
    slots.push({
      length: sm.length,
      width: sm.width,
      orientation: sm.orientation,
      ox: axisOffset(span, 'X'),
      oy: axisOffset(span, 'Y'),
    });
    claimInside(sm.start, sm.end);
    slotSpans.push([sm.start, sm.end]);
  }

  // ---- 基板锚点：首个未被特征占用且 ≥20×20 的尺寸对 ----
  const baseIndex = pairs.findIndex((p, i) => !claimed.has(i) && isPlausibleBase(p));
  if (baseIndex < 0) {
    return {
      plan: null,
      miss: {
        reason: 'no-base-anchor',
        detail: `${pairs.length} 个尺寸对均不可作基板（被特征占用或低于 20mm 下限）`,
      },
    };
  }
  const base = pairs[baseIndex];

  // ---- 组装（模块顺序固定：基板→倒圆→主孔→沉头孔→PCD→孔阵→槽→口袋腔→中心线→标注）----
  const steps: SkeletonStep[] = [];
  const parts: string[] = [];

  steps.push({
    moduleId: 'DRAW_BASE_PLATE',
    rationale: `建立 ${base.w}×${base.h}mm 基准基板外轮廓（确定性解析）`,
    enabled: true,
    params: { width: base.w, height: base.h, layer: 'CAD_OUTLINE' },
  });
  parts.push(`基板 ${base.w}×${base.h}mm`);

  if (fillet !== null) {
    steps.push({
      moduleId: 'ADD_CORNER_FILLET',
      rationale: `基板四角倒圆 R${fillet}mm（确定性解析）`,
      enabled: true,
      params: { radius: fillet },
    });
    parts.push(`倒圆 R${fillet}`);
  }

  for (const { dia, ox, oy } of bores) {
    steps.push({
      moduleId: 'CUT_CENTER_BORE',
      rationale: `中心开设 Ø${dia}mm 定位主孔 @ (${ox}, ${oy})（确定性解析）`,
      enabled: true,
      params: { diameter: dia, offsetX: ox, offsetY: oy, layer: 'CAD_HOLES' },
    });
    parts.push(`主孔 Ø${dia} @ (${ox}, ${oy})`);
  }

  for (const { cb, pilot, ox, oy } of counterbores) {
    steps.push({
      moduleId: 'CUT_COUNTERBORE',
      rationale: `沉头孔：沉头 Ø${cb}mm + 通孔 Ø${pilot}mm @ (${ox}, ${oy})（确定性解析）`,
      enabled: true,
      params: { counterboreDiameter: cb, pilotDiameter: pilot, offsetX: ox, offsetY: oy, layer: 'CAD_HOLES' },
    });
    parts.push(`沉头孔 Ø${cb}/Ø${pilot}`);
  }

  for (const { dia, count, pcd, ox, oy } of pcdSpecs) {
    steps.push({
      moduleId: 'ARRAY_PCD_HOLES',
      rationale: `圆周均布 ${count} 个 Ø${dia}mm 孔 @ 分布圆 Ø${pcd}mm @ (${ox}, ${oy})（确定性解析）`,
      enabled: true,
      params: { diameter: dia, count, pcdDiameter: pcd, offsetX: ox, offsetY: oy, layer: 'CAD_HOLES' },
    });
    parts.push(`圆周孔阵 ${count}×Ø${dia} @ PCD${pcd}`);
  }

  if (arraySpec) {
    const { rows, cols, dia, margin } = arraySpec;
    steps.push({
      moduleId: 'ARRAY_MOUNTING_HOLES',
      rationale: `${rows}×${cols} 阵列布置 Ø${dia}mm 安装孔，孔心边距 ${margin}mm（确定性解析）`,
      enabled: true,
      params: { diameter: dia, edgeMargin: margin, rows, cols, layer: 'CAD_HOLES' },
    });
    parts.push(`孔阵 ${rows}×${cols} Ø${dia}（边距 ${margin}）`);
  }

  for (const { length, width, orientation, ox, oy } of slots) {
    steps.push({
      moduleId: 'CUT_KEYWAY_SLOT',
      rationale: `切削 ${length}×${width}mm ${orientation === 'horizontal' ? '水平' : '垂直'}腰形槽 @ (${ox}, ${oy})（确定性解析）`,
      enabled: true,
      params: { length, width, offsetX: ox, offsetY: oy, orientation, layer: 'CAD_SLOTS' },
    });
    parts.push(`腰形槽 ${length}×${width}`);
  }

  // 矩形口袋腔（M-H/H2）：动词（可带量词）+ W×H + 腔类名词，matchAll 按文本序；
  // 偏移取法与槽同款：坐标前缀并入匹配段（含双坐标子句）+ 段重叠去重
  const pocketCore = `(?:挖|切削|铣|开)\\s*(?:一个|一条|一道)?\\s*(${NUM})\\s*[x×X]\\s*(${NUM})\\s*(?:mm|毫米)?\\s*的?\\s*(?:(?:矩形|口袋|袋|减料)\\s*)*腔`;
  const pocketPatterns = [
    new RegExp(
      `(?:在|于)?\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM}(?:\\s*[，,]\\s*(?:X|Y)\\s*=?\\s*[+\\-±]?\\s*${NUM})?\\s*处[^。；，]*?${pocketCore}`,
      'g'
    ),
    new RegExp(pocketCore, 'g'),
  ];
  const pocketMatches: Array<{ start: number; end: number; width: number; height: number }> = [];
  for (const re of pocketPatterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      pocketMatches.push({
        start: m.index,
        end: m.index + m[0].length,
        width: Number(m[1]),
        height: Number(m[2]),
      });
    }
  }
  pocketMatches.sort((a, b) => a.start - b.start);
  const pockets: Array<{ width: number; height: number; ox: number; oy: number }> = [];
  const pocketSpans: Array<[number, number]> = [];
  for (const pk of pocketMatches) {
    if (pocketSpans.some(([ps, pe]) => pk.start < pe && ps < pk.end)) continue; // 重叠段去重
    const span = text.slice(pk.start, pk.end);
    pockets.push({
      width: pk.width,
      height: pk.height,
      ox: axisOffset(span, 'X'),
      oy: axisOffset(span, 'Y'),
    });
    claimInside(pk.start, pk.end);
    pocketSpans.push([pk.start, pk.end]);
  }
  for (const { width, height, ox, oy } of pockets) {
    steps.push({
      moduleId: 'CUT_RECT_POCKET',
      rationale: `切削 ${width}×${height}mm 矩形口袋腔 @ (${ox}, ${oy})（确定性解析）`,
      enabled: true,
      params: { width, height, offsetX: ox, offsetY: oy, layer: 'CAD_SLOTS' },
    });
    parts.push(`口袋腔 ${width}×${height}`);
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

  // 尺寸标注（水平/垂直可并存；"标注水平外廓和垂直高度"式动词前置句也认）
  const wantVertical = /垂直(?:高度)?标注|高度标注|总高标注|标注[^。；，]{0,10}垂直/.test(text);
  const wantHorizontal = /水平(?:外廓)?标注|外廓标注|总长标注|宽度标注|标注[^。；，]{0,10}水平/.test(text);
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

  return {
    plan: {
      intentSummary: `确定性解析（零 LLM 调用）：${parts.join('，') || `基板 ${base.w}×${base.h}mm`}`,
      steps,
    },
  };
}
