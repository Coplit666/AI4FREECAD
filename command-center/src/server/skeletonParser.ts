/** skeletonParser —— 确定性骨架解析器（M-I 环保工艺域：化工污水处理工艺流程图）。
 *
 *  背景：qwen3.5-9b（Q4）对"自然语言→受控模块映射"随机退化，三次独立实测确认
 *  模型侧天花板。本解析器用正则槽位抽取把常见**工艺流程**需求确定性直出为受控计划
 *  ——零塌缩、零幻觉、零 LLM 调用；解析不出锚点的自由文本回退 LLM 路径（best-of-N + 门禁）。
 *
 *  招牌能力：**流程序列直出**——"调节池→中和反应池→混凝沉淀池→二沉池→排放口"
 *  一句直出 N 个构筑物框（含名称文本）+ N-1 条管线段 + ①…编号，工艺流程图的最短路径。
 *
 *  覆盖句式（M-I 环保工艺域）：
 *    流程序列："调节池→中和反应池→混凝沉淀池→二沉池→排放口"（→/-> 变体；
 *            首段自动剥离引导语"画…流程图："；可选尺寸对修饰构筑物）
 *    单构筑物："画一个 8000x5000 的调节池" / "8m x 5m 的中和池"（m/米 → ×1000）
 *    文本注释："标注 'COD ≤ 80' 在 (100, 6000)"（引号内容；位置可选缺省排布）
 *    管线段：  "管线从 (3000,0) 到 (6000,0)"
 *    中心线：  "生成中心线"（依附最新基准构筑物）
 *    尺寸标注："水平外廓标注" / "垂直高度标注"（依附最新基准构筑物）
 *    平面布置（带坐标）："平面布置：A (x,y) → B (x,y)"（任一段缺坐标即 layout-incomplete）
 *    自动排布（M-N）：  "平面布置：两排布置 A → B → C"（前缀声明单排/两排；与显式坐标互斥；
 *                      可加"行距 N / 列距 N"覆盖缺省间距；规则表见 core/layoutArrange.ts）
 *
 *  编辑/删除类请求（"把调节池宽度改成…"）不做骨架创建——fail-closed 回退 LLM。
 *  单位口径：图形单位 mm（1m = 1000）；流程图为示意图，不做比例语义。
 *
 *  产出模块顺序固定：构筑物→管线→注释文本→中心线→尺寸标注（与规则门禁同构）。
 *  行为规格由黄金语料库钉住（skeletonCorpus.ts，逐条 node:test 回归）。纯函数。
 */

import { buildLinkParams, seqNumber } from '../core/planLinks';
import { arrange, type ArrangeMode } from '../core/layoutArrange';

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
export type SkeletonMissReason = 'empty-prompt' | 'edit-intent' | 'no-anchor' | 'layout-incomplete';

export interface SkeletonParseResult {
  plan: SkeletonPlan | null;
  /** plan 为 null 时的回退原因与细节 */
  miss?: { reason: SkeletonMissReason; detail?: string };
}

const NUM = String.raw`\d+(?:\.\d+)?`;
/** 编辑/删除/插入类请求不做骨架创建（fail-closed 交给确定性编辑器或 LLM 兜底如实作答）；
 *  动词与受控名词间允许少量修饰词（"删除二沉池"、"调整曝气池尺寸"）。
 *  K1：插入意图（"在二沉池后面加一个排放口"/"加一个消毒池"）同样不得被当成池名直出。 */
const EDIT_INTENT_RE =
  /改成|改为|改名|重命名|(?:修改|调整|变更)[\u4e00-\u9fa5]{0,4}(?:构筑物|尺寸|参数|宽度|高度|管线|标注|图层)|(?:删除|去掉|移除)\s*[\u4e00-\u9fa5]{0,6}(?:构筑物|池|井|口|器|塔|床|管线|管线段|中心线|标注|文本|注释)|(?:加|添加|追加|插入|增设)[^，。；！？\n]{0,24}(?:池|井|口|器|塔|床)/;

/** M-L 流向箭头 opt-in：命中则本句的连接线/显式管线带 arrow='mid'（缺省不出箭头，旧语料字节不变） */
const ARROW_OPTIN_RE = /流向箭头|带箭头|加箭头/;

function axisOffset(text: string, axis: 'X' | 'Y'): number {
  const m = new RegExp(`${axis}\\s*=?\\s*([+\\-±]?)\\s*(${NUM})`).exec(text);
  if (!m) return 0;
  const v = Number(m[2]);
  return m[1] === '-' ? -v : v;
}

/** 尺寸对抽取：N×M 连写；显式 m/米 单位 → ×1000（工艺构筑物是米级，裸数字按图形单位） */
export function extractSizePair(text: string): { w: number; h: number } | null {
  const m = new RegExp(`(${NUM})\\s*(m|米)?\\s*[x×]\\s*(${NUM})\\s*(m|米)?`).exec(text);
  if (!m) return null;
  let w = Number(m[1]);
  let h = Number(m[3]);
  const meter = Boolean(m[2] || m[4]);
  if (meter || (w < 200 && h < 200)) {
    w *= 1000;
    h *= 1000;
  }
  return { w, h };
}

/** 流程序列抽取：≥2 个非标点 token 以 →/-> 串联；首段剥离引导语（"画…流程图："） */
function extractSequence(text: string): string[] | null {
  const m = new RegExp(`([^，。；！？\\n]+(?:\\s*(?:→|->)\\s*[^，。；！？\\n]+)+)`).exec(text);
  if (!m) return null;
  const segments = m[1]
    .split(/\s*(?:→|->)\s*/)
    .map((seg) => seg.trim())
    .map((seg, idx) => {
      // 各段剥离括号修饰（"出水（构筑物 6000x4000）" → "出水"）
      let s = seg.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim();
      if (idx > 0) return s;
      // 首段剥离引导语：取冒号后的最后一段，再去前导动词
      const colonParts = s.split(/[：:]/);
      s = colonParts[colonParts.length - 1].trim();
      s = s.replace(/^(?:请|帮我|画|绘制|设计|生成|做)+/, '');
      return s.trim();
    })
    .filter((seg) => seg.length > 0);
  if (segments.length < 2) return null;
  return segments;
}

/** 单构筑物名抽取：句中最后一个以 池/井/口/器/塔/床 结尾的词（构筑物词尾惯例），剥离前导"的" */
function extractTankName(text: string): string | null {
  const m = new RegExp(`([\\u4e00-\\u9fa5A-Za-z0-9/]{1,12}(?:池|井|口|器|塔|床))(?=[，。；！？\\s]|$)`).exec(text);
  if (!m) return null;
  return m[1]
    .replace(/^(?:请|帮我|画|绘制|设计|生成|做)+/, '')
    .replace(/^(?:一个|一座|一条)+/, '')
    .replace(/^的/, '');
}

/**
 * 圆池判定（M-L）：名字前有 圆形|圆 **且** 剩余名词 ≥2 字（"圆池"不认，落回矩形，行为不变）。
 * label 剥掉 圆形 前缀——否则 domainRules 节点归一认不出，白吃一次序列告警。
 */
const ROUND_TANK_RE =
  /(?:圆形|圆)\s*([\u4e00-\u9fa5A-Za-z0-9/]{1,12}(?:池|井|口|器|塔|床))(?=[，。；！？\s]|$)/;
const DIAMETER_RE = new RegExp(`(?:直径|Φ|Ø|D)\\s*(?:为|是|=|:)?\\s*(${NUM})\\s*(m|米)?`);

function extractRoundTank(text: string): { name: string; diameter: number | null } | null {
  const m = ROUND_TANK_RE.exec(text);
  if (!m) return null;
  const dm = DIAMETER_RE.exec(text);
  let diameter: number | null = null;
  if (dm) {
    const v = Number(dm[1]);
    // 与 extractSizePair 同口径：显式 m/米 或 <200 → ×1000
    if (Number.isFinite(v)) diameter = dm[2] || v < 200 ? v * 1000 : v;
  }
  return { name: m[1], diameter };
}

/** 文本注释抽取：成对引号内容（直/弯单双引号），可选"在 (x, y)"位置 */
function extractTextNotes(text: string): Array<{ content: string; x: number; y: number }> {
  const out: Array<{ content: string; x: number; y: number }> = [];
  const re = /[''""]([^'"'"\n]{1,40}?)[''""]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const content = m[1].trim();
    if (!content) continue;
    // 邻域内找"在 (x, y)"位置；缺省位 (0, 6000 + idx*800) 由装配段按序排布
    const clauseStart = Math.max(0, m.index - 30);
    const window = text.slice(clauseStart, m.index + m[0].length + 30);
    const posRe = new RegExp(`在\\s*\\(?\\s*([+\\-]?)\\s*(${NUM})\\s*[,，]\\s*([+\\-]?)\\s*(${NUM})\\s*\\)?`);
    const pos = posRe.exec(window);
    let x = 0;
    let y = 0;
    if (pos) {
      x = (pos[1] === '-' ? -1 : 1) * Number(pos[2]);
      y = (pos[3] === '-' ? -1 : 1) * Number(pos[4]);
    }
    out.push({ content, x, y });
  }
  return out;
}

/** 管线段抽取："管线从 (x1,y1) 到 (x2,y2)"，matchAll */
function extractPipes(text: string): Array<{ x1: number; y1: number; x2: number; y2: number }> {
  const out: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const re = new RegExp(
    `管线?\\s*从?\\s*\\(?\\s*([+\\-]?)\\s*(${NUM})\\s*[,，]\\s*([+\\-]?)\\s*(${NUM})\\s*\\)?\\s*到\\s*\\(?\\s*([+\\-]?)\\s*(${NUM})\\s*[,，]\\s*([+\\-]?)\\s*(${NUM})\\s*\\)?`,
    'g'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({
      x1: (m[1] === '-' ? -1 : 1) * Number(m[2]),
      y1: (m[3] === '-' ? -1 : 1) * Number(m[4]),
      x2: (m[5] === '-' ? -1 : 1) * Number(m[6]),
      y2: (m[7] === '-' ? -1 : 1) * Number(m[8]),
    });
  }
  return out;
}

/** 单标高符号抽取：EL±x.xxx（可在"标高"引导词后），可选"在 x=N"水平位置 */
function extractElevationMark(text: string): { value: number; x: number } | null {
  const m = new RegExp(`标高?\\s*EL\\s*([+\\-]?\\d+(?:\\.\\d+)?)`).exec(text);
  if (!m) return null;
  const xm = new RegExp(`在\\s*x\\s*=?\\s*(${NUM})`).exec(text);
  return { value: Number(m[1]), x: xm ? Number(xm[1]) : 2000 };
}

/* ---------- M-M 场地要素（独立槽位，不进序列） ---------- */

/** "在 (x, y)" 位置（场地要素三句式共用；缺位置即 fail-closed） */
const AT_COORD_RE = new RegExp(
  `在\\s*\\(?\\s*([+\\-]?)\\s*(${NUM})\\s*[,，]\\s*([+\\-]?)\\s*(${NUM})\\s*\\)?`
);
const ROAD_RE = new RegExp(
  `道路\\s*从?\\s*\\(?\\s*([+\\-]?)\\s*(${NUM})\\s*[,，]\\s*([+\\-]?)\\s*(${NUM})\\s*\\)?\\s*到\\s*\\(?\\s*([+\\-]?)\\s*(${NUM})\\s*[,，]\\s*([+\\-]?)\\s*(${NUM})\\s*\\)?`,
  'g'
);
const ROAD_WIDTH_RE = new RegExp(`(?:路宽|宽)\\s*(?:为|是|=|:)?\\s*(${NUM})\\s*(m|米)?`);
const NORTH_SIZE_RE = new RegExp(`(?:直径|Φ|Ø)\\s*(?:为|是|=|:)?\\s*(${NUM})\\s*(m|米)?`);

/** 与 extractSizePair / extractRoundTank 同口径：显式 m/米 或 <200 → ×1000 */
function scaleLen(raw: string, unit: string | undefined): number {
  const v = Number(raw);
  if (!Number.isFinite(v)) return NaN;
  return unit || v < 200 ? v * 1000 : v;
}

function signedAt(m: RegExpExecArray, signIdx: number, numIdx: number): number {
  return (m[signIdx] === '-' ? -1 : 1) * Number(m[numIdx]);
}

/** 关键词所在的子句（"，。；！？" 切分）——场地要素三句式各自只在子句内取尺寸/坐标，
 *  否则组合句里"在 (x, y)"会被别的子句抢先命中。 */
function clausesWith(text: string, keyword: RegExp): string[] {
  return text
    .split(/[，。；！？\n]/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0 && keyword.test(c));
}

/** 用地边界：尺寸对 + "在 (x, y)" 缺一即 null（fail-closed） */
function extractSiteBoundary(text: string): { width: number; height: number; x: number; y: number } | null {
  for (const seg of clausesWith(text, /用地边界/)) {
    const size = extractSizePair(seg);
    const at = AT_COORD_RE.exec(seg);
    if (!size || !at) continue;
    return { width: size.w, height: size.h, x: signedAt(at, 1, 2), y: signedAt(at, 3, 4) };
  }
  return null;
}

/** 道路：端点对 + 路宽（路宽缺省 6000；端点缺一即跳过该子句） */
function extractRoads(text: string): Array<{ x1: number; y1: number; x2: number; y2: number; width: number }> {
  const out: Array<{ x1: number; y1: number; x2: number; y2: number; width: number }> = [];
  for (const seg of clausesWith(text, /道路/)) {
    const wm = ROAD_WIDTH_RE.exec(seg);
    const width = wm ? scaleLen(wm[1], wm[2]) : 6000;
    if (!Number.isFinite(width) || width <= 0) continue;
    ROAD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ROAD_RE.exec(seg)) !== null) {
      out.push({
        x1: signedAt(m, 1, 2),
        y1: signedAt(m, 3, 4),
        x2: signedAt(m, 5, 6),
        y2: signedAt(m, 7, 8),
        width,
      });
    }
  }
  return out;
}

/** 方位标（指北针）："在 (x, y)" 必需，直径缺省 1500 */
function extractNorthArrow(text: string): { x: number; y: number; size: number } | null {
  for (const seg of clausesWith(text, /指北针|方位标/)) {
    const at = AT_COORD_RE.exec(seg);
    if (!at) continue;
    const sm = NORTH_SIZE_RE.exec(seg);
    const size = sm ? scaleLen(sm[1], sm[2]) : 1500;
    if (!Number.isFinite(size) || size <= 0) continue;
    return { x: signedAt(at, 1, 2), y: signedAt(at, 3, 4), size };
  }
  return null;
}

export function parseSkeletonPlan(prompt: string): SkeletonPlan | null {
  return parseSkeletonWithDiagnosis(prompt).plan;
}

/* ---------- M-L 平面布置（序列带坐标）---------- */

/** 布局句式头：命中即走独立 split（extractSequence 会把 (x,y) 当括号修饰剥掉） */
const LAYOUT_HEAD_RE = /平面布置|布置图/;
/** 段内坐标（不锚定末尾：段尾允许跟"，带流向箭头。"这类从句） */
const LAYOUT_COORD_RE = new RegExp(`[（(]\\s*([+\\-]?${NUM})\\s*[,，]\\s*([+\\-]?${NUM})\\s*[)）]`);

interface LayoutItem {
  name: string;
  round: boolean;
  diameter: number | null;
  width: number;
  height: number;
  x?: number;
  y?: number;
}

/**
 * 段 = [圆形]名称 [直径 N | 宽x高] [(x, y)]。
 * requireCoord=true ：缺坐标即 null（带坐标句式，fail-closed）。
 * requireCoord=false：出现坐标即 null（自动排布句式——**排布声明与显式坐标互斥**，不猜）。
 */
function parseLayoutSegment(seg: string, requireCoord: boolean): LayoutItem | null {
  const coord = LAYOUT_COORD_RE.exec(seg);
  if (requireCoord && !coord) return null;
  if (!requireCoord && coord) return null;
  let x: number | undefined;
  let y: number | undefined;
  if (coord) {
    x = Number(coord[1]);
    y = Number(coord[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  }
  const rest = seg.replace(LAYOUT_COORD_RE, ' ').trim();
  const roundHit = extractRoundTank(rest);
  const name = roundHit ? roundHit.name : extractTankName(rest);
  if (!name) return null;
  const size = extractSizePair(rest);
  const diameter = roundHit ? (roundHit.diameter ?? 6000) : null;
  return {
    name,
    round: roundHit !== null,
    diameter,
    width: roundHit ? diameter! : (size?.w ?? 6000),
    height: roundHit ? diameter! : (size?.h ?? 4000),
    ...(x === undefined ? {} : { x, y }),
  };
}

/** M-N 排布声明（前缀）：只认人工登记的 单排 / 两排；未登记形态一律 fail-closed。 */
const ARRANGE_DECL_RE = /^\s*(单排|两排)\s*布置\s*/;
/** M-N 行距/列距显式覆盖（从句形式）：先剥离再切段，避免污染末段名称抽取 */
const PITCH_RE = new RegExp(`(行距|列距)\\s*(?:为|是|=|:)?\\s*(${NUM})\\s*(m|米)?`, 'g');

function extractPitches(text: string): { rowPitch?: number; colPitch?: number; rest: string } {
  let rowPitch: number | undefined;
  let colPitch: number | undefined;
  const rest = text.replace(PITCH_RE, (_m, kind: string, num: string, unit?: string) => {
    const v = scaleLen(num, unit);
    if (Number.isFinite(v) && v > 0) {
      if (kind === '行距') rowPitch = v;
      else colPitch = v;
    }
    return ' ';
  });
  return { rowPitch, colPitch, rest };
}

function parseLayoutPlan(text: string): SkeletonParseResult {
  const wantArrow = ARROW_OPTIN_RE.test(text) ? 'mid' : undefined;
  let body = text.replace(
    /^(?:请|帮我|画|绘制|设计|生成)?\s*(?:平面布置图|平面布置|布置图)\s*[：:]?\s*/,
    ''
  );
  const decl = ARRANGE_DECL_RE.exec(body);
  const mode: ArrangeMode | null = decl ? (decl[1] === '两排' ? 'double' : 'single') : null;
  if (decl) body = body.slice(decl[0].length);
  const pitches = extractPitches(body);
  body = pitches.rest;

  // 行距/列距只对自动排布生效；带坐标句式不接受间距覆盖（不静默忽略用户参数）
  if (!mode && (pitches.rowPitch !== undefined || pitches.colPitch !== undefined)) {
    return {
      plan: null,
      miss: {
        reason: 'layout-incomplete',
        detail: '行距/列距只对自动排布生效；带显式坐标的平面布置不接受间距覆盖',
      },
    };
  }

  const segs = body
    .split(/\s*(?:→|->)\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segs.length < 2) {
    return {
      plan: null,
      miss: {
        reason: 'layout-incomplete',
        detail: mode ? '自动排布至少需要 2 个构筑物' : '平面布置至少需要 2 个带坐标的构筑物',
      },
    };
  }
  const items: LayoutItem[] = [];
  for (const seg of segs) {
    const item = parseLayoutSegment(seg, mode === null);
    if (!item) {
      return {
        plan: null,
        miss: {
          reason: 'layout-incomplete',
          detail: mode
            ? `段「${seg}」不是「[圆形]名称 [直径/尺寸]」形状，或与排布声明冲突（排布声明与显式坐标互斥）`
            : `段「${seg}」不是「[圆形]名称 [直径/尺寸] (x, y)」形状`,
        },
      };
    }
    items.push(item);
  }

  // M-N 自动排布：池心坐标由规则算出（规则表见 core/layoutArrange.ts）
  if (mode) {
    const points = arrange(
      items.map((it) => ({ width: it.width, height: it.height })),
      { mode, colPitch: pitches.colPitch, rowPitch: pitches.rowPitch }
    );
    items.forEach((it, i) => {
      it.x = points[i].x;
      it.y = points[i].y;
    });
  }

  const steps: SkeletonStep[] = [];
  items.forEach((it, i) => {
    if (i > 0) {
      const prev = items[i - 1];
      steps.push({
        moduleId: 'DRAW_PROCESS_LINE',
        rationale: `${seqNumber(i - 1)}${prev.name} → ${seqNumber(i)}${it.name} 连接管线（平面布置直出）`,
        enabled: true,
        params: buildLinkParams(
          { offsetX: prev.x!, offsetY: prev.y!, width: prev.width, height: prev.height },
          { offsetX: it.x!, offsetY: it.y!, width: it.width, height: it.height },
          false,
          wantArrow
        ),
      });
    }
    const label = `${seqNumber(i)}${it.name}`;
    steps.push(
      it.round
        ? {
            moduleId: 'DRAW_ROUND_TANK',
            rationale: `工艺构筑物 ${label}（圆池，平面布置直出）`,
            enabled: true,
            params: {
              diameter: it.diameter!,
              label,
              labelHeight: 300,
              offsetX: it.x!,
              offsetY: it.y!,
              layer: 'CAD_TANK',
            },
          }
        : {
            moduleId: 'DRAW_PROCESS_TANK',
            rationale: `工艺构筑物 ${label}（平面布置直出）`,
            enabled: true,
            params: {
              width: it.width,
              height: it.height,
              label,
              labelHeight: 300,
              offsetX: it.x!,
              offsetY: it.y!,
              layer: 'CAD_TANK',
            },
          }
    );
  });

  return {
    plan: {
      intentSummary: `确定性解析（零 LLM 调用）：平面布置${mode ? `（${decl![1]}布置自动排布）` : ''} ${items.length} 个构筑物（${items
        .map((it, i) => `${seqNumber(i)}${it.name}(${it.x},${it.y})`)
        .join('→')}）`,
      steps,
    },
  };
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

  // M-L 平面布置：独立 split（extractSequence 会剥掉 (x,y) 括号修饰），缺坐标即 fail-closed
  if (LAYOUT_HEAD_RE.test(text)) return parseLayoutPlan(text);

  // ---- 槽位抽取（引号段先剥离：注释内容里的 →/尺寸对不参与流程解析）----
  const rawNotes = extractTextNotes(text);
  const workText = text.replace(/[''\"][^''\"]{1,40}?[''\"]/g, '，');
  const sequence = extractSequence(workText);
  const size = extractSizePair(workText);
  const singleName = sequence ? null : extractTankName(workText);
  const roundSingle = sequence ? null : extractRoundTank(workText);
  const wantArrow = ARROW_OPTIN_RE.test(text) ? 'mid' : undefined;
  const explicitPipes = extractPipes(text);
  const elevMark = extractElevationMark(text);

  const hasSequenceIntent = /→|->/.test(text);
  // M-M 场地要素（独立槽位：用地边界 / 道路 / 方位标）
  const siteBoundary = extractSiteBoundary(text);
  const roads = extractRoads(text);
  const northArrow = extractNorthArrow(text);
  const hasSite = Boolean(siteBoundary) || roads.length > 0 || Boolean(northArrow);

  if (
    !sequence &&
    !singleName &&
    !roundSingle &&
    rawNotes.length === 0 &&
    explicitPipes.length === 0 &&
    !elevMark &&
    !hasSite
  ) {
    return {
      plan: null,
      miss: {
        reason: 'no-anchor',
        detail: hasSequenceIntent
          ? '存在流程箭头但无法解析出构筑物序列（名称须为非标点词）'
          : '未识别到构筑物/管线/注释锚点（可用句式见引导卡）',
      },
    };
  }

  // ---- 装配（模块顺序：场地要素→构筑物→管线→注释→中心线→标注）----
  const steps: SkeletonStep[] = [];
  const parts: string[] = [];

  // M-M 场地要素先落（总平面图绘制习惯：场地包住构筑物）；它们不改基准构筑物锚定
  if (siteBoundary) {
    steps.push({
      moduleId: 'DRAW_SITE_BOUNDARY',
      rationale: `用地边界 ${siteBoundary.width}×${siteBoundary.height}（场地要素直出）`,
      enabled: true,
      params: {
        width: siteBoundary.width,
        height: siteBoundary.height,
        offsetX: siteBoundary.x,
        offsetY: siteBoundary.y,
        layer: 'CAD_SITE',
      },
    });
    parts.push(`用地边界 ${siteBoundary.width}×${siteBoundary.height}`);
  }
  for (const r of roads) {
    steps.push({
      moduleId: 'DRAW_ROAD',
      rationale: `道路 (${r.x1}, ${r.y1}) → (${r.x2}, ${r.y2})，路宽 ${r.width}（场地要素直出）`,
      enabled: true,
      params: {
        x1: r.x1,
        y1: r.y1,
        x2: r.x2,
        y2: r.y2,
        width: r.width,
        layer: 'CAD_ROAD',
      },
    });
    parts.push(`道路 (${r.x1},${r.y1})→(${r.x2},${r.y2}) 宽${r.width}`);
  }
  if (northArrow) {
    steps.push({
      moduleId: 'ADD_NORTH_ARROW',
      rationale: `方位标（指北针）Ø${northArrow.size}（场地要素直出）`,
      enabled: true,
      params: {
        x: northArrow.x,
        y: northArrow.y,
        size: northArrow.size,
        layer: 'CAD_DIM',
      },
    });
    parts.push(`指北针 Ø${northArrow.size}`);
  }

  const tankW = size?.w ?? 6000;
  const tankH = size?.h ?? 4000;
  const gap = 3000; // 池间管段长度

  if (sequence) {
    // 高程模式判定：每段 EL 齐备（"高程图 调节池 EL+4.50 → 中和池 EL+4.35"）
    const elevs = sequence.map((seg) => {
      const m = /EL\s*([+\-]?\d+(?:\.\d+)?)/i.exec(seg);
      return m ? Number(m[1]) : null;
    });
    const isProfile = elevs.every((v) => v !== null);
    const segName = (seg: string) =>
      seg.replace(/EL\s*[+\-]?\d+(?:\.\d+)?/i, '').trim() || seg.trim();

    // 逐段几何：矩形池用缺省/尺寸对，圆池段用直径（缺省 = 池宽缺省）；全矩形时与旧值逐字节一致
    const segs = sequence.map((seg, i) => {
      const round = extractRoundTank(seg);
      const ox = i * (tankW + gap);
      const oy = isProfile && elevs[i] !== null ? Number((elevs[i]! * 1000).toFixed(2)) : 0;
      const diameter = round ? (round.diameter ?? tankW) : null;
      return {
        name: round ? round.name : segName(seg),
        round,
        diameter,
        geom: {
          offsetX: ox,
          offsetY: oy,
          width: diameter ?? tankW,
          height: diameter ?? tankH,
        },
      };
    });

    segs.forEach((cur, i) => {
      // 装配序：前一构筑物 → 连接管线（高程模式为跌落线）→ 当前构筑物 → 标高符号
      if (i > 0) {
        steps.push({
          moduleId: 'DRAW_PROCESS_LINE',
          rationale: `${seqNumber(i - 1)}${segs[i - 1].name} → ${seqNumber(i)}${cur.name} 连接管线（${isProfile ? '水面跌落线' : '流程序列'}直出）`,
          enabled: true,
          // 共享连接构造器（planLinks.buildLinkParams）：创建路径与编辑路径同一公式
          params: buildLinkParams(segs[i - 1].geom, cur.geom, isProfile, wantArrow),
        });
      }
      const label = `${seqNumber(i)}${cur.name}`;
      steps.push(
        cur.round
          ? {
              moduleId: 'DRAW_ROUND_TANK',
              rationale: `工艺构筑物 ${label}（圆池，${isProfile ? '高程' : '流程'}序列直出）`,
              enabled: true,
              params: {
                diameter: cur.diameter!,
                label,
                labelHeight: 300,
                offsetX: cur.geom.offsetX,
                offsetY: cur.geom.offsetY,
                layer: 'CAD_TANK',
                ...(isProfile ? { snap: 0 } : {}),
              },
            }
          : {
              moduleId: 'DRAW_PROCESS_TANK',
              rationale: `工艺构筑物 ${label}（${isProfile ? '高程' : '流程'}序列直出）`,
              enabled: true,
              params: {
                width: tankW,
                height: tankH,
                label,
                labelHeight: 300,
                offsetX: cur.geom.offsetX,
                offsetY: cur.geom.offsetY,
                layer: 'CAD_TANK',
                ...(isProfile ? { snap: 0 } : {}),
              },
            }
      );
      if (isProfile && elevs[i] !== null) {
        steps.push({
          moduleId: 'ADD_ELEVATION_MARK',
          rationale: `标高符号 ${label} EL${elevs[i]! >= 0 ? '+' : ''}${elevs[i]!.toFixed(3)}（高程序列直出）`,
          enabled: true,
          params: { value: elevs[i]!, x: cur.geom.offsetX, layer: 'CAD_ELEV' },
        });
      }
    });
    parts.push(
      isProfile
        ? `高程流程 ${sequence.length} 个构筑物（${segs.map((s, i) => `${seqNumber(i)}${s.name} EL${elevs[i]! >= 0 ? '+' : ''}${elevs[i]!.toFixed(3)}`).join('→')}）`
        : `工艺流程 ${sequence.length} 个构筑物（${segs.map((s, i) => `${seqNumber(i)}${s.name}`).join('→')}）`
    );
  } else if (roundSingle) {
    const diameter = roundSingle.diameter ?? tankW;
    steps.push({
      moduleId: 'DRAW_ROUND_TANK',
      rationale: `工艺构筑物 ${roundSingle.name}（圆池，确定性解析）`,
      enabled: true,
      params: {
        diameter,
        label: roundSingle.name,
        labelHeight: 300,
        offsetX: 0,
        offsetY: 0,
        layer: 'CAD_TANK',
      },
    });
    parts.push(`圆池 ${roundSingle.name} Ø${diameter}`);
  } else if (singleName) {
    const ox = 0;
    steps.push({
      moduleId: 'DRAW_PROCESS_TANK',
      rationale: `工艺构筑物 ${singleName}（确定性解析）`,
      enabled: true,
      params: {
        width: tankW,
        height: tankH,
        label: singleName,
        labelHeight: 300,
        offsetX: ox,
        offsetY: 0,
        layer: 'CAD_TANK',
      },
    });
    parts.push(`构筑物 ${singleName} ${tankW}×${tankH}`);
  }

  for (const p of explicitPipes) {
    steps.push({
      moduleId: 'DRAW_PROCESS_LINE',
      rationale: `工艺管线段 (${p.x1}, ${p.y1}) → (${p.x2}, ${p.y2})（确定性解析）`,
      enabled: true,
      params: {
        x1: p.x1,
        y1: p.y1,
        x2: p.x2,
        y2: p.y2,
        layer: 'CAD_PIPE',
        ...(wantArrow ? { arrow: wantArrow } : {}),
      },
    });
    parts.push(`管线 (${p.x1},${p.y1})→(${p.x2},${p.y2})`);
  }

  if (!sequence && elevMark) {
    steps.push({
      moduleId: 'ADD_ELEVATION_MARK',
      rationale: `标高符号 EL${elevMark.value >= 0 ? '+' : ''}${elevMark.value.toFixed(3)}（确定性解析）`,
      enabled: true,
      params: { value: elevMark.value, x: elevMark.x, layer: 'CAD_ELEV' },
    });
    parts.push(`标高 EL${elevMark.value >= 0 ? '+' : ''}${elevMark.value.toFixed(3)} @ x=${elevMark.x}`);
  }

  rawNotes.forEach((n, idx) => {
    const x = n.x ?? 0;
    const y = n.y || 6000 + idx * 800;
    steps.push({
      moduleId: 'ADD_TEXT_NOTE',
      rationale: `工艺注释文本 "${n.content}"（确定性解析）`,
      enabled: true,
      params: { content: n.content, x, y, height: 300, layer: 'CAD_TEXT' },
    });
    parts.push(`注释 "${n.content}"`);
  });

  // 中心线
  if (/中心线/.test(text)) {
    steps.push({
      moduleId: 'ADD_CENTERLINES',
      rationale: '生成基准构筑物双向对称中心线（确定性解析）',
      enabled: true,
      params: { overhang: 500, layer: 'CAD_CENTER' },
    });
    parts.push('中心线');
  }

  // 尺寸标注（水平/垂直可并存）
  const wantVertical = /垂直(?:高度)?标注|高度标注|总高标注|标注[^。；，]{0,10}垂直/.test(text);
  const wantHorizontal = /水平(?:外廓)?标注|外廓标注|总长标注|宽度标注|标注[^。；，]{0,10}水平/.test(text);
  if (wantVertical) {
    steps.push({
      moduleId: 'ADD_LINEAR_DIMENSION',
      rationale: '标注垂直方向总高尺寸（确定性解析）',
      enabled: true,
      params: { axis: 'vertical', offset: 1000, layer: 'CAD_DIM' },
    });
    parts.push('垂直标注');
  }
  if (wantHorizontal) {
    steps.push({
      moduleId: 'ADD_LINEAR_DIMENSION',
      rationale: '标注水平方向总长尺寸（确定性解析）',
      enabled: true,
      params: { axis: 'horizontal', offset: 1000, layer: 'CAD_DIM' },
    });
    parts.push('水平标注');
  }

  return {
    plan: {
      intentSummary: `确定性解析（零 LLM 调用）：${parts.join('，')}`,
      steps,
    },
  };
}
