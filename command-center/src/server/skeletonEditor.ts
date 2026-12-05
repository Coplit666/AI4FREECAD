/**
 * skeletonEditor —— 确定性编辑解析器（M-K/K1）。
 *
 * 设计原则：**编辑 = 改计划，不改图**。计划是唯一配方，图纸恒为"计划 + 规则"的纯函数
 * （全量从空图执行）；所以编辑只产出新计划，改图单 = diff(上次提交图纸, 新图纸)。
 * 零 LLM 调用、零 Python 载体改动。
 *
 * 受控句式（不在清单内的一律不认）：
 *   改尺寸  把调节池的宽度改成 8000 / 二沉池宽度改为 10m      → width/height + 相邻管线重连
 *   改标高  把二沉池标高改成 EL+3.80                          → 池 offsetY + 其后标高步 value + 跌落线重连
 *   改名    把中和反应池改名为中和池                            → label（保留 ① 编号前缀）
 *   移位    把二沉池右移 2000 / 把二沉池移到 (63000,0)         → offsetX/offsetY + 重连
 *   删除    删除混凝沉淀池 / 把混凝沉淀池删掉                  → 删池 + 毗邻标高/管线步；前后皆有池则补一条连接
 *   插入    在混凝沉淀池后面加一个臭氧氧化池 / 加一个 8000x5000 的消毒池
 *   标注    给调节池加中心线 / 标注二沉池水平外廓              → 插入标注步，target=该池（依赖 K5）
 *
 * fail-closed：目标找不到 → target-not-found + 候选池名；一个名字命中多个 → ambiguous-target；
 * 改前改后无差 → no-change；管线只在"原本就是边到边连接"时才重连，否则不动并 warning 点名。
 * 非编辑句式返回 null（照旧走创建骨架 / LLM）。
 */
import { CadModuleId, PlanStep } from '../core/cadTypes';
import {
  PlanSequence,
  TankGeom,
  TankNode,
  buildLinkParams,
  isReversedLink,
  linkEndpoints,
  seqNumber,
  sequenceLinks,
  stripSeqNumber,
  tankGeomOf,
} from '../core/planLinks';
import { extractSizePair } from './skeletonParser';

export type EditOpKind =
  | 'resize'
  | 'elevation'
  | 'relabel'
  | 'relocate'
  | 'delete'
  | 'insert'
  | 'relink'
  | 'renumber'
  | 'annotate';

export interface EditOp {
  kind: EditOpKind;
  stepId: string;
  detail: string;
}

export type EditRefusalReason =
  | 'target-not-found'
  | 'ambiguous-target'
  | 'no-change'
  | 'unsupported'
  | 'elevation-required'
  | 'empty-plan';

export interface SkeletonEditApplied {
  applied: true;
  ops: EditOp[];
  steps: PlanStep[];
  summary: string;
  warnings: string[];
  /** 被改动的步骤 id（前端短暂高亮） */
  changedStepIds: string[];
}

export interface SkeletonEditRefused {
  applied: false;
  reason: EditRefusalReason;
  message: string;
  candidates?: string[];
}

export type SkeletonEditResult = SkeletonEditApplied | SkeletonEditRefused;

const NUM = String.raw`\d+(?:\.\d+)?`;
/** 池间标准管段长度（与创建路径同口径） */
const GAP = 3000;
/** 构筑物词尾惯例（与创建路径 extractTankName 同口径） */
const TANK_NAME_RE = /^[一-龥A-Za-z0-9/]{1,12}(?:池|井|口|器|塔|床)$/;

// ---- 句式（顺序敏感：先具体后宽泛）----
const ELEV_RE = new RegExp(
  `(?:把|将)?\\s*(.+?)\\s*的?\\s*标高\\s*(?:改成|改为|调整为|调成|变成|设为)\\s*(?:EL)?\\s*([+\\-]?${NUM})`
);
const RESIZE_RE = new RegExp(
  `(?:把|将)?\\s*(.+?)\\s*的?\\s*(宽度|宽|高度|高)\\s*(?:改成|改为|调整为|调成|变成|设为)\\s*(${NUM})\\s*(m|米)?`
);
/** 圆池直径改写（M-L）：只对圆池生效，矩形池没有直径口径 */
const DIAMETER_RESIZE_RE = new RegExp(
  `(?:把|将)?\\s*(.+?)\\s*的?\\s*直径\\s*(?:改成|改为|调整为|调成|变成|设为)\\s*(${NUM})\\s*(m|米)?`
);
const RENAME_RE = /(?:把|将)?\s*(.+?)\s*的?\s*(?:改名|重命名)\s*(?:为|成|叫)\s*(.+?)\s*[。.;；]?$/;
const MOVE_TO_RE = new RegExp(
  `(?:把|将)?\\s*(.+?)\\s*(?:移到|移动到|放到|置于)\\s*\\(?\\s*([+\\-]?${NUM})\\s*[,，]\\s*([+\\-]?${NUM})\\s*\\)?`
);
const SHIFT_RE = new RegExp(
  `(?:把|将)?\\s*(.+?)\\s*(右移|左移|上移|下移)\\s*(${NUM})\\s*(m|米)?`
);
const DELETE_PREFIX_RE = /^(?:请|帮我|麻烦)?\s*(?:删除|删掉|去掉|移除|拿掉)\s*(.+?)\s*[。.;；]?$/;
const DELETE_SUFFIX_RE = /(?:把|将)\s*(.+?)\s*(?:删除|删掉|去掉|移除|拿掉)\s*[。.;；]?$/;
const INSERT_AFTER_RE =
  /(?:在)?\s*(.+?)\s*(?:后面|之后|后)\s*(?:加|添加|追加|插入|增设)\s*(?:一个|一座|一条)?\s*(.+?)\s*[。.;；]?$/;
const INSERT_BEFORE_RE =
  /(?:在)?\s*(.+?)\s*(?:前面|之前|前)\s*(?:加|添加|追加|插入|增设)\s*(?:一个|一座|一条)?\s*(.+?)\s*[。.;；]?$/;
const APPEND_RE =
  /^(?:请|帮我|麻烦)?\s*(?:再|另外|还)?\s*(?:加|添加|追加|插入|增设)\s*(?:一个|一座|一条)?\s*(.+?)\s*[。.;；]?$/;
const CENTERLINE_RE = /(?:给|为)\s*(.+?)\s*(?:加|添加|生成|画)\s*中心线/;
const DIM_GIVE_RE =
  /(?:给|为)\s*(.+?)\s*(?:加|添加|生成|画)\s*(水平外廓标注|水平标注|垂直高度标注|垂直标注|外廓标注|高度标注)/;
const DIM_MARK_RE = /标注\s*(.+?)\s*(水平外廓|水平|垂直高度|垂直)/;

/** 创建动词在场的句子不是编辑句式（"画一个调节池，加中心线"归创建路径）。 */
const CREATION_VERB_RE = /(?:画|绘制|设计|新建|创建)/;

const TARGET_PREFIX_RE = /^(?:请|帮我|麻烦|把|将|给|为|在|这个|那个|该|本|一下|再|另外|还)+/;
const TARGET_SUFFIX_RE = /(?:的|这个|那个|该)+$/;

function normalizeTarget(raw: string): string {
  let t = raw.trim();
  t = t.replace(TARGET_PREFIX_RE, '').trim();
  t = t.replace(TARGET_SUFFIX_RE, '').trim();
  return stripSeqNumber(t);
}

/** 单值尺寸：m/米 或 <200 → ×1000（与 extractSizePair 同口径） */
function toGraphicUnits(raw: string, unit?: string): number {
  const v = Number(raw);
  if (!Number.isFinite(v)) return Number.NaN;
  return unit || v < 200 ? v * 1000 : v;
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function sameParams(a: Record<string, string | number>, b: Record<string, string | number>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => a[k] === b[k]);
}

interface EditContext {
  steps: PlanStep[];
  /** 改前序列（管线分类必须用改前几何） */
  seq: PlanSequence;
  ops: EditOp[];
  warnings: string[];
  changed: Set<string>;
  removed: Set<string>;
  usedIds: Set<string>;
}

function newStepId(ctx: EditContext, tag: string): string {
  let n = 1;
  let id = `edit_${tag}_${n}`;
  while (ctx.usedIds.has(id)) {
    n += 1;
    id = `edit_${tag}_${n}`;
  }
  ctx.usedIds.add(id);
  return id;
}

function geomOf(ctx: EditContext, stepId: string): TankGeom {
  const step = ctx.steps.find((s) => s.stepId === stepId);
  return step ? tankGeomOf(step) : { offsetX: 0, offsetY: 0, width: 0, height: 0 };
}

function patchStep(ctx: EditContext, stepId: string, params: Record<string, string | number>): void {
  const idx = ctx.steps.findIndex((s) => s.stepId === stepId);
  if (idx < 0) return;
  const next = { ...ctx.steps[idx].params, ...params };
  if (sameParams(ctx.steps[idx].params, next)) return;
  ctx.steps[idx] = { ...ctx.steps[idx], params: next, status: 'pending' };
  ctx.changed.add(stepId);
}

/** 按新池缘重连与指定池相邻的连接管线；非边到边管线一律不动并点名告警。 */
function relinkAround(ctx: EditContext, tankStepIds: string[], skipLineStepIds: string[] = []): void {
  for (const link of ctx.seq.links) {
    if (!tankStepIds.includes(link.from.stepId) && !tankStepIds.includes(link.to.stepId)) continue;
    const from = geomOf(ctx, link.from.stepId);
    const to = geomOf(ctx, link.to.stepId);
    const e = linkEndpoints(from, to);
    for (const lineId of link.lineStepIds) {
      if (skipLineStepIds.includes(lineId)) continue;
      const idx = ctx.steps.findIndex((s) => s.stepId === lineId);
      if (idx < 0) continue;
      const old = ctx.steps[idx];
      // 朝向按改前几何判（重连只改端点，不擅自翻转管线方向）
      const reversed = isReversedLink(old, link.from.geom, link.to.geom);
      const params = {
        ...old.params,
        x1: reversed ? e.x2 : e.x1,
        y1: reversed ? e.y2 : e.y1,
        x2: reversed ? e.x1 : e.x2,
        y2: reversed ? e.y1 : e.y2,
      };
      if (sameParams(old.params, params)) continue;
      ctx.steps[idx] = { ...old, params, status: 'pending' };
      ctx.changed.add(lineId);
      ctx.ops.push({
        kind: 'relink',
        stepId: lineId,
        detail: `重连管线 ${link.from.name}→${link.to.name}：(${params.x1}, ${params.y1}) → (${params.x2}, ${params.y2})`,
      });
    }
    for (const fid of link.foreignLineStepIds) {
      const f = ctx.steps.find((s) => s.stepId === fid);
      if (!f) continue;
      ctx.warnings.push(
        `管线 (${f.params.x1}, ${f.params.y1}) → (${f.params.x2}, ${f.params.y2}) 不是 ${link.from.name}→${link.to.name} 的边到边连接，未重连。`
      );
    }
  }
}

/** 编号顺延：按当前序列序重排 ①… 前缀（名称文本会随之进改图单，摘要如实注明）。 */
function renumber(ctx: EditContext): void {
  const seq = sequenceLinks(ctx.steps);
  for (const tank of seq.tanks) {
    const want = `${seqNumber(tank.ordinal)}${tank.name}`;
    if (tank.label === want) continue;
    const idx = ctx.steps.findIndex((s) => s.stepId === tank.stepId);
    if (idx < 0) continue;
    ctx.steps[idx] = {
      ...ctx.steps[idx],
      params: { ...ctx.steps[idx].params, label: want },
      status: 'pending',
    };
    ctx.changed.add(tank.stepId);
    ctx.ops.push({ kind: 'renumber', stepId: tank.stepId, detail: `编号顺延：${tank.label} → ${want}` });
  }
}

function resolveTank(
  seq: PlanSequence,
  raw: string
): { node: TankNode } | { refusal: SkeletonEditRefused } {
  const target = normalizeTarget(raw);
  const all = seq.tanks.map((t) => t.name);
  if (!target) {
    return {
      refusal: {
        applied: false,
        reason: 'target-not-found',
        message: '未识别到目标构筑物名称。',
        candidates: all,
      },
    };
  }
  const exact = seq.tanks.filter((t) => t.name === target);
  if (exact.length === 1) return { node: exact[0] };
  if (exact.length > 1) {
    return {
      refusal: {
        applied: false,
        reason: 'ambiguous-target',
        message: `名称 "${target}" 在计划中命中 ${exact.length} 个构筑物，不猜——请先改名或补充区分。`,
        candidates: exact.map((t) => `${t.name}（第 ${t.ordinal + 1} 个）`),
      },
    };
  }
  const partial = seq.tanks.filter((t) => t.name.includes(target) || target.includes(t.name));
  if (partial.length === 1) return { node: partial[0] };
  if (partial.length > 1) {
    return {
      refusal: {
        applied: false,
        reason: 'ambiguous-target',
        message: `名称 "${target}" 模糊命中 ${partial.length} 个构筑物（${partial.map((t) => t.name).join('、')}），不猜。`,
        candidates: partial.map((t) => t.name),
      },
    };
  }
  return {
    refusal: {
      applied: false,
      reason: 'target-not-found',
      message: `计划中没有名为 "${target}" 的构筑物。`,
      candidates: all,
    },
  };
}

interface NewTankSpec {
  name: string;
  width: number;
  height: number;
  /** 圆池（M-L）：直径口径 */
  round: boolean;
  diameter: number;
  elev: number | null;
}

function parseNewTankSpec(raw: string): NewTankSpec | null {
  let t = raw.trim();
  const elevM = /EL\s*([+\-]?\d+(?:\.\d+)?)/i.exec(t);
  const elev = elevM ? Number(elevM[1]) : null;
  t = t.replace(/EL\s*[+\-]?\d+(?:\.\d+)?/i, ' ');
  // 圆池：名字前有 圆形|圆 且剩余名词 ≥2 字（与创建路径同口径）
  const roundM = /(?:圆形|圆)\s*([\u4e00-\u9fa5A-Za-z0-9/]{1,12}(?:池|井|口|器|塔|床))(?=[，。；！？\s]|$)/.exec(t);
  const diaM = new RegExp(`(?:直径|Φ|Ø|D)\\s*(?:为|是|=|:)?\\s*(${NUM})\\s*(m|米)?`).exec(t);
  const size = extractSizePair(t);
  t = t.replace(new RegExp(`${NUM}\\s*(?:m|米)?\\s*[x×]\\s*${NUM}\\s*(?:m|米)?`), ' ');
  t = t.replace(new RegExp(`(?:直径|Φ|Ø|D)\\s*(?:为|是|=|:)?\\s*${NUM}\\s*(?:m|米)?`), ' ');
  t = t.replace(/^[\s"'“”‘’]*(?:一个|一座|一条)?[\s"'“”‘’]*/, '');
  t = t.replace(/^的+/, '').replace(/的+$/, '').trim();
  if (roundM) {
    const v = diaM ? Number(diaM[1]) : Number.NaN;
    const diameter = Number.isFinite(v) ? (diaM![2] || v < 200 ? v * 1000 : v) : 6000;
    return { name: stripSeqNumber(roundM[1]), width: diameter, height: diameter, round: true, diameter, elev };
  }
  const name = stripSeqNumber(t);
  if (!name) return null;
  return { name, width: size?.w ?? 6000, height: size?.h ?? 4000, round: false, diameter: 0, elev };
}

function tankStep(
  stepId: string,
  label: string,
  geom: TankGeom,
  profile: boolean,
  round = false
): PlanStep {
  if (round) {
    return {
      stepId,
      moduleId: 'DRAW_ROUND_TANK',
      rationale: `工艺构筑物 ${label}（圆池，确定性编辑插入）`,
      enabled: true,
      params: {
        diameter: geom.width,
        label,
        labelHeight: 300,
        offsetX: geom.offsetX,
        offsetY: geom.offsetY,
        layer: 'CAD_TANK',
        ...(profile ? { snap: 0 } : {}),
      },
      status: 'pending',
    };
  }
  return {
    stepId,
    moduleId: 'DRAW_PROCESS_TANK',
    rationale: `工艺构筑物 ${label}（确定性编辑插入）`,
    enabled: true,
    params: {
      width: geom.width,
      height: geom.height,
      label,
      labelHeight: 300,
      offsetX: geom.offsetX,
      offsetY: geom.offsetY,
      layer: 'CAD_TANK',
      ...(profile ? { snap: 0 } : {}),
    },
    status: 'pending',
  };
}

function lineStep(
  stepId: string,
  from: TankGeom,
  to: TankGeom,
  profile: boolean,
  rationale: string,
  arrow?: string
): PlanStep {
  return {
    stepId,
    moduleId: 'DRAW_PROCESS_LINE',
    rationale,
    enabled: true,
    params: buildLinkParams(from, to, profile, arrow),
    status: 'pending',
  };
}

function elevationStep(stepId: string, value: number, x: number): PlanStep {
  return {
    stepId,
    moduleId: 'ADD_ELEVATION_MARK',
    rationale: `标高符号 EL${value >= 0 ? '+' : ''}${value.toFixed(3)}（确定性编辑插入）`,
    enabled: true,
    params: { value, x, layer: 'CAD_ELEV' },
    status: 'pending',
  };
}

function finish(ctx: EditContext, original: PlanStep[]): SkeletonEditResult {
  const identical =
    ctx.steps.length === original.length &&
    ctx.steps.every(
      (s, i) =>
        s.stepId === original[i].stepId &&
        s.moduleId === original[i].moduleId &&
        s.enabled === original[i].enabled &&
        sameParams(s.params, original[i].params)
    );
  if (identical || ctx.ops.length === 0) {
    return {
      applied: false,
      reason: 'no-change',
      message: '改前改后计划无差异（参数与目标一致），未做任何改动。',
    };
  }
  // 未动步骤必须保持 stepId 与原样（改图单的对象配对靠它）
  for (const s of original) {
    if (ctx.changed.has(s.stepId) || ctx.removed.has(s.stepId)) continue;
    const now = ctx.steps.find((n) => n.stepId === s.stepId);
    if (!now || now.moduleId !== s.moduleId || !sameParams(now.params, s.params) || now.enabled !== s.enabled) {
      return {
        applied: false,
        reason: 'unsupported',
        message: '内部一致性校验失败：未动步骤被意外改动，已拒绝本次编辑。',
      };
    }
  }
  return {
    applied: true,
    ops: ctx.ops,
    steps: ctx.steps,
    summary: `确定性编辑（零 LLM 调用）：${ctx.ops.map((o) => o.detail).join('；')}`,
    warnings: ctx.warnings,
    changedStepIds: [...ctx.changed, ...ctx.removed],
  };
}

function applyResize(
  ctx: EditContext,
  node: TankNode,
  field: 'width' | 'height',
  value: number
): SkeletonEditRefused | null {
  if (node.round) {
    return {
      applied: false,
      reason: 'unsupported',
      message: `${node.name} 是圆池，没有${field === 'width' ? '宽度' : '高度'}口径；请改用"把${node.name}直径改成 …"。`,
      candidates: ctx.seq.tanks.map((t) => t.name),
    };
  }
  const old = Number(ctx.steps.find((s) => s.stepId === node.stepId)?.params[field]);
  patchStep(ctx, node.stepId, { [field]: value });
  ctx.ops.push({
    kind: 'resize',
    stepId: node.stepId,
    detail: `${node.name} ${field === 'width' ? '宽度' : '高度'} ${old}→${value}（Δ${value - old >= 0 ? '+' : ''}${value - old}）`,
  });
  relinkAround(ctx, [node.stepId]);
  return null;
}

/** 圆池直径改写（M-L）：只对圆池生效。 */
function applyDiameter(ctx: EditContext, node: TankNode, value: number): SkeletonEditRefused | null {
  if (!node.round) {
    return {
      applied: false,
      reason: 'unsupported',
      message: `${node.name} 是矩形池，没有直径口径；请改用宽度/高度。`,
      candidates: ctx.seq.tanks.map((t) => t.name),
    };
  }
  const old = Number(ctx.steps.find((s) => s.stepId === node.stepId)?.params.diameter);
  patchStep(ctx, node.stepId, { diameter: value });
  ctx.ops.push({
    kind: 'resize',
    stepId: node.stepId,
    detail: `${node.name} 直径 ${old}→${value}（Δ${value - old >= 0 ? '+' : ''}${value - old}）`,
  });
  relinkAround(ctx, [node.stepId]);
  return null;
}

function applyElevation(ctx: EditContext, node: TankNode, value: number): SkeletonEditRefused | null {
  const attached = ctx.seq.elevations.filter((e) => e.tank.stepId === node.stepId);
  if (attached.length === 0) {
    return {
      applied: false,
      reason: 'unsupported',
      message: `计划中 ${node.name} 没有标高步（不是高程图计划），无法按标高改位；请改用"移到 (x, y)"。`,
      candidates: ctx.seq.tanks.map((t) => t.name),
    };
  }
  const oy = round2(value * 1000);
  const oldOy = Number(ctx.steps.find((s) => s.stepId === node.stepId)?.params.offsetY);
  patchStep(ctx, node.stepId, { offsetY: oy });
  for (const e of attached) {
    patchStep(ctx, e.stepId, { value });
    ctx.ops.push({
      kind: 'elevation',
      stepId: e.stepId,
      detail: `${node.name} 标高步 EL→${value.toFixed(3)}`,
    });
  }
  ctx.ops.push({
    kind: 'elevation',
    stepId: node.stepId,
    detail: `${node.name} 池心 Y ${oldOy}→${oy}（EL${value >= 0 ? '+' : ''}${value.toFixed(3)}）`,
  });
  relinkAround(ctx, [node.stepId]);
  return null;
}

function applyRelabel(ctx: EditContext, node: TankNode, newName: string): void {
  const prefix = /^(?:[①-⑩]|\d+#)/.exec(node.label)?.[0] ?? '';
  const want = `${prefix}${newName}`;
  patchStep(ctx, node.stepId, { label: want });
  ctx.ops.push({ kind: 'relabel', stepId: node.stepId, detail: `${node.name} 改名 → ${want}` });
  // 标注步的 target 跟随改名（否则 K5 的按名定位会失配）
  for (const step of ctx.steps) {
    if (typeof step.params.target === 'string' && stripSeqNumber(step.params.target) === node.name) {
      patchStep(ctx, step.stepId, { target: newName });
    }
  }
}

function applyRelocate(ctx: EditContext, node: TankNode, offsetX: number, offsetY: number): void {
  const before = geomOf(ctx, node.stepId);
  patchStep(ctx, node.stepId, { offsetX, offsetY });
  ctx.ops.push({
    kind: 'relocate',
    stepId: node.stepId,
    detail: `${node.name} 池心 (${before.offsetX}, ${before.offsetY}) → (${offsetX}, ${offsetY})`,
  });
  relinkAround(ctx, [node.stepId]);
}

function applyDelete(ctx: EditContext, node: TankNode): void {
  const prevLink = ctx.seq.links.find((l) => l.to.stepId === node.stepId);
  const nextLink = ctx.seq.links.find((l) => l.from.stepId === node.stepId);
  const remove = new Set<string>([node.stepId]);
  for (const e of ctx.seq.elevations) if (e.tank.stepId === node.stepId) remove.add(e.stepId);
  for (const id of prevLink?.lineStepIds ?? []) remove.add(id);
  for (const id of nextLink?.lineStepIds ?? []) remove.add(id);
  for (const id of remove) ctx.removed.add(id);

  for (const link of [prevLink, nextLink]) {
    for (const fid of link?.foreignLineStepIds ?? []) {
      const f = ctx.steps.find((s) => s.stepId === fid);
      if (f) {
        ctx.warnings.push(
          `管线 (${f.params.x1}, ${f.params.y1}) → (${f.params.x2}, ${f.params.y2}) 不是边到边连接，未随 ${node.name} 删除。`
        );
      }
    }
  }

  const profile = ctx.seq.elevations.length > 0;
  const nextTankId = nextLink?.to.stepId;
  const kept = ctx.steps.filter((s) => !remove.has(s.stepId));
  const insertAt = nextTankId ? kept.findIndex((s) => s.stepId === nextTankId) : -1;
  const inserted: PlanStep[] = [];
  if (prevLink && nextLink && insertAt >= 0) {
    const id = newStepId(ctx, 'link');
    // 补连管线继承被删连接线的流向箭头设置
    const prevLine = ctx.steps.find((s) => s.stepId === prevLink.lineStepIds[0]);
    const inheritArrow = typeof prevLine?.params.arrow === 'string' ? prevLine.params.arrow : undefined;
    inserted.push(
      lineStep(
        id,
        prevLink.from.geom,
        nextLink.to.geom,
        profile,
        `${prevLink.from.name} → ${nextLink.to.name} 连接管线（删除 ${node.name} 后补连）`,
        inheritArrow
      )
    );
    ctx.changed.add(id);
    ctx.ops.push({
      kind: 'insert',
      stepId: id,
      detail: `补连管线 ${prevLink.from.name}→${nextLink.to.name}（原经 ${node.name}）`,
    });
  }
  ctx.steps = insertAt >= 0 ? [...kept.slice(0, insertAt), ...inserted, ...kept.slice(insertAt)] : kept;

  ctx.ops.push({
    kind: 'delete',
    stepId: node.stepId,
    detail: `删除 ${node.name}（连带 ${[...remove].length - 1} 个毗邻标高/管线步）`,
  });
  renumber(ctx);
}

function applyInsert(
  ctx: EditContext,
  anchor: TankNode | null,
  spec: NewTankSpec
): SkeletonEditRefused | null {
  const profile = ctx.seq.elevations.length > 0;
  if (profile && spec.elev === null) {
    return {
      applied: false,
      reason: 'elevation-required',
      message: `当前是高程图计划，插入 ${spec.name} 必须给出标高（如"加一个 ${spec.name} EL+3.95"），不猜设计值。`,
      candidates: ctx.seq.tanks.map((t) => t.name),
    };
  }
  if (!TANK_NAME_RE.test(spec.name)) {
    return {
      applied: false,
      reason: 'unsupported',
      message: `"${spec.name}" 不像构筑物名称（须以 池/井/口/器/塔/床 结尾），不猜。`,
      candidates: ctx.seq.tanks.map((t) => t.name),
    };
  }

  const anchorGeom = anchor ? geomOf(ctx, anchor.stepId) : { offsetX: -GAP - spec.width / 2, offsetY: 0, width: 0, height: 0 };
  const newGeom: TankGeom = {
    offsetX: anchorGeom.offsetX + anchorGeom.width / 2 + GAP + spec.width / 2,
    offsetY: spec.elev !== null ? round2(spec.elev * 1000) : anchorGeom.offsetY,
    width: spec.width,
    height: spec.height,
  };

  const nextLink = anchor ? ctx.seq.links.find((l) => l.from.stepId === anchor.stepId) : undefined;
  if (nextLink && nextLink.lineStepIds.length > 1) {
    return {
      applied: false,
      reason: 'unsupported',
      message: `${anchor?.name}→${nextLink.to.name} 的连接含 ${nextLink.lineStepIds.length} 条管线步，暂不支持在其间插入。`,
      candidates: ctx.seq.tanks.map((t) => t.name),
    };
  }

  // 后续池整体右移（新池宽 + 标准管段），保持等距排布
  const shift = spec.width + GAP;
  const shiftedIds: string[] = [];
  if (anchor) {
    for (const tank of ctx.seq.tanks) {
      if (tank.ordinal <= anchor.ordinal) continue;
      const g = geomOf(ctx, tank.stepId);
      patchStep(ctx, tank.stepId, { offsetX: g.offsetX + shift });
      shiftedIds.push(tank.stepId);
      ctx.ops.push({
        kind: 'relocate',
        stepId: tank.stepId,
        detail: `${tank.name} 池心 X ${g.offsetX}→${g.offsetX + shift}（为 ${spec.name} 让位）`,
      });
    }
  }
  // 让位后各池之间的连接线端点跟着变（原 anchor→next 那条将被复用为 anchor→新池，跳过）
  if (shiftedIds.length > 0) {
    relinkAround(ctx, shiftedIds, nextLink?.lineStepIds ?? []);
  }

  const label = `${seqNumber(anchor ? anchor.ordinal + 1 : 0)}${spec.name}`;
  const tankId = newStepId(ctx, 'tank');
  const block: PlanStep[] = [tankStep(tankId, label, newGeom, profile, spec.round)];
  if (profile && spec.elev !== null) {
    block.push(elevationStep(newStepId(ctx, 'elev'), spec.elev, newGeom.offsetX));
  }

  const anchorBlockEnd = anchor
    ? Math.max(
        anchor.index,
        ...ctx.seq.elevations.filter((e) => e.tank.stepId === anchor.stepId).map((e) => e.index)
      )
    : -1;

  // 原连接线（anchor→next）复用为 anchor→新池；新池→next 另起一条；流向箭头设置继承原连接线
  const reusedLinkId = nextLink?.lineStepIds[0];
  const reusedStep = reusedLinkId ? ctx.steps.find((s) => s.stepId === reusedLinkId) : undefined;
  const inheritArrow = typeof reusedStep?.params.arrow === 'string' ? reusedStep.params.arrow : undefined;
  const head: PlanStep[] = [];
  if (anchor) {
    head.push(
      lineStep(
        reusedLinkId ?? newStepId(ctx, 'link'),
        anchorGeom,
        newGeom,
        profile,
        `${anchor.name} → ${spec.name} 连接管线（插入直出）`,
        inheritArrow
      )
    );
  }
  const tail: PlanStep[] = [];
  if (nextLink) {
    const nextGeom = geomOf(ctx, nextLink.to.stepId);
    tail.push(
      lineStep(
        newStepId(ctx, 'link'),
        newGeom,
        nextGeom,
        profile,
        `${spec.name} → ${nextLink.to.name} 连接管线（插入直出）`,
        inheritArrow
      )
    );
  }

  const before = ctx.steps.slice(0, anchorBlockEnd + 1).filter((s) => s.stepId !== reusedLinkId);
  const after = ctx.steps.slice(anchorBlockEnd + 1).filter((s) => s.stepId !== reusedLinkId);
  ctx.steps = [...before, ...head, ...block, ...tail, ...after];

  for (const s of [...head, ...block, ...tail]) ctx.changed.add(s.stepId);
  ctx.ops.push({
    kind: 'insert',
    stepId: tankId,
    detail: spec.round
      ? `插入圆池 ${label}（Ø${spec.diameter} @ 圆心 (${newGeom.offsetX}, ${newGeom.offsetY})）`
      : `插入构筑物 ${label}（${spec.width}×${spec.height} @ 池心 (${newGeom.offsetX}, ${newGeom.offsetY})）`,
  });
  if (ctx.seq.tanks.some((t) => t.name === spec.name)) {
    ctx.warnings.push(`计划中已存在同名构筑物 ${spec.name}，后续编辑需先改名区分（歧义将被拒绝）。`);
  }
  renumber(ctx);
  return null;
}

function applyAnnotate(
  ctx: EditContext,
  node: TankNode,
  kind: 'centerlines' | 'dimension',
  axis: 'horizontal' | 'vertical'
): void {
  const moduleId: CadModuleId = kind === 'centerlines' ? 'ADD_CENTERLINES' : 'ADD_LINEAR_DIMENSION';
  const id = newStepId(ctx, kind === 'centerlines' ? 'cl' : 'dim');
  const step: PlanStep =
    kind === 'centerlines'
      ? {
          stepId: id,
          moduleId,
          rationale: `给 ${node.name} 加双向对称中心线（确定性编辑）`,
          enabled: true,
          params: { overhang: 500, layer: 'CAD_CENTER', target: node.name },
          status: 'pending',
        }
      : {
          stepId: id,
          moduleId,
          rationale: `给 ${node.name} 加${axis === 'horizontal' ? '水平' : '垂直'}外廓标注（确定性编辑）`,
          enabled: true,
          params: { axis, offset: 1000, layer: 'CAD_DIM', target: node.name },
          status: 'pending',
        };
  const at = ctx.steps.findIndex((s) => s.stepId === node.stepId);
  ctx.steps = [...ctx.steps.slice(0, at + 1), step, ...ctx.steps.slice(at + 1)];
  ctx.changed.add(id);
  ctx.ops.push({
    kind: 'annotate',
    stepId: id,
    detail: kind === 'centerlines' ? `给 ${node.name} 加中心线` : `给 ${node.name} 加${axis === 'horizontal' ? '水平' : '垂直'}外廓标注`,
  });
}

/**
 * 识别受控编辑句式并产出新计划。
 * @returns null = 非编辑句式（照旧走创建骨架 / LLM）；否则为 applied / 拒绝结果。
 */
export function parseSkeletonEdit(prompt: string, steps: PlanStep[]): SkeletonEditResult | null {
  const text = prompt.trim();
  if (!text) return null;
  if (CREATION_VERB_RE.test(text)) return null;

  const ctx: EditContext = {
    steps: steps.map((s) => ({ ...s, params: { ...s.params } })),
    seq: sequenceLinks(steps),
    ops: [],
    warnings: [],
    changed: new Set<string>(),
    removed: new Set<string>(),
    usedIds: new Set(steps.map((s) => s.stepId)),
  };
  const original = steps;

  const emptyPlan = (): SkeletonEditRefused => ({
    applied: false,
    reason: 'empty-plan',
    message: '当前计划为空，无可编辑对象；请先创建或载入计划。',
  });

  // ---- 改标高 ----
  const elevM = ELEV_RE.exec(text);
  if (elevM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, elevM[1]);
    if ('refusal' in r) return r.refusal;
    const refusal = applyElevation(ctx, r.node, Number(elevM[2]));
    if (refusal) return refusal;
    return finish(ctx, original);
  }

  // ---- 改尺寸 ----
  const sizeM = RESIZE_RE.exec(text);
  if (sizeM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, sizeM[1]);
    if ('refusal' in r) return r.refusal;
    const value = toGraphicUnits(sizeM[3], sizeM[4]);
    if (!Number.isFinite(value) || value <= 0) {
      return { applied: false, reason: 'unsupported', message: `尺寸值 "${sizeM[3]}" 无效。` };
    }
    const refusal = applyResize(ctx, r.node, /宽/.test(sizeM[2]) ? 'width' : 'height', value);
    if (refusal) return refusal;
    return finish(ctx, original);
  }

  // ---- 改直径（圆池，M-L）----
  const diaM = DIAMETER_RESIZE_RE.exec(text);
  if (diaM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, diaM[1]);
    if ('refusal' in r) return r.refusal;
    const value = toGraphicUnits(diaM[2], diaM[3]);
    if (!Number.isFinite(value) || value <= 0) {
      return { applied: false, reason: 'unsupported', message: `直径值 "${diaM[2]}" 无效。` };
    }
    const refusal = applyDiameter(ctx, r.node, value);
    if (refusal) return refusal;
    return finish(ctx, original);
  }

  // ---- 改名 ----
  const renameM = RENAME_RE.exec(text);
  if (renameM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, renameM[1]);
    if ('refusal' in r) return r.refusal;
    const newName = stripSeqNumber(renameM[2].trim());
    if (!newName) {
      return { applied: false, reason: 'unsupported', message: '新名称为空。' };
    }
    if (newName === r.node.name) {
      return { applied: false, reason: 'no-change', message: `新名称与原名称相同（${newName}），未做任何改动。` };
    }
    applyRelabel(ctx, r.node, newName);
    return finish(ctx, original);
  }

  // ---- 移到绝对坐标 ----
  const moveM = MOVE_TO_RE.exec(text);
  if (moveM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, moveM[1]);
    if ('refusal' in r) return r.refusal;
    const x = Number(moveM[2]);
    const y = Number(moveM[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { applied: false, reason: 'unsupported', message: '目标坐标无效。' };
    }
    applyRelocate(ctx, r.node, x, y);
    return finish(ctx, original);
  }

  // ---- 方向移位 ----
  const shiftM = SHIFT_RE.exec(text);
  if (shiftM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, shiftM[1]);
    if ('refusal' in r) return r.refusal;
    const delta = toGraphicUnits(shiftM[3], shiftM[4]);
    if (!Number.isFinite(delta)) {
      return { applied: false, reason: 'unsupported', message: `位移值 "${shiftM[3]}" 无效。` };
    }
    const g = geomOf(ctx, r.node.stepId);
    const dir = shiftM[2];
    const next =
      dir === '右移'
        ? { x: g.offsetX + delta, y: g.offsetY }
        : dir === '左移'
          ? { x: g.offsetX - delta, y: g.offsetY }
          : dir === '上移'
            ? { x: g.offsetX, y: g.offsetY + delta }
            : { x: g.offsetX, y: g.offsetY - delta };
    applyRelocate(ctx, r.node, next.x, next.y);
    return finish(ctx, original);
  }

  // ---- 删除 ----
  const delM = DELETE_PREFIX_RE.exec(text) ?? DELETE_SUFFIX_RE.exec(text);
  if (delM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, delM[1]);
    if ('refusal' in r) return r.refusal;
    applyDelete(ctx, r.node);
    return finish(ctx, original);
  }

  // ---- 插入（在…后/前；无位置则追加末尾）----
  const afterM = INSERT_AFTER_RE.exec(text);
  const beforeM = afterM ? null : INSERT_BEFORE_RE.exec(text);
  const appendM = afterM || beforeM ? null : APPEND_RE.exec(text);
  if (afterM || beforeM || appendM) {
    if (steps.length === 0) return emptyPlan();
    const raw = (afterM ?? beforeM ?? appendM)![2] ?? (appendM ? appendM[1] : '');
    const spec = parseNewTankSpec(raw);
    if (!spec) {
      return { applied: false, reason: 'unsupported', message: '未识别到要插入的构筑物名称。' };
    }
    let anchor: TankNode | null = null;
    if (afterM || beforeM) {
      const r = resolveTank(ctx.seq, (afterM ?? beforeM)![1]);
      if ('refusal' in r) return r.refusal;
      if (afterM) {
        anchor = r.node;
      } else {
        // "在 X 前面加" = 插到 X 的前一个池之后
        const prevLink = ctx.seq.links.find((l) => l.to.stepId === r.node.stepId);
        anchor = prevLink ? prevLink.from : null;
        if (!prevLink) {
          return {
            applied: false,
            reason: 'unsupported',
            message: `${r.node.name} 是序列首池，"在它前面加"会让新池成为无上游起点；请改用"在 X 后面加"或"加一个 …"。`,
            candidates: ctx.seq.tanks.map((t) => t.name),
          };
        }
      }
    } else {
      anchor = ctx.seq.tanks.length > 0 ? ctx.seq.tanks[ctx.seq.tanks.length - 1] : null;
    }
    const refusal = applyInsert(ctx, anchor, spec);
    if (refusal) return refusal;
    return finish(ctx, original);
  }

  // ---- 标注（中心线 / 线性标注，target=该池）----
  const clM = CENTERLINE_RE.exec(text);
  if (clM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, clM[1]);
    if ('refusal' in r) return r.refusal;
    applyAnnotate(ctx, r.node, 'centerlines', 'horizontal');
    return finish(ctx, original);
  }
  const dimM = DIM_GIVE_RE.exec(text) ?? DIM_MARK_RE.exec(text);
  if (dimM) {
    if (steps.length === 0) return emptyPlan();
    const r = resolveTank(ctx.seq, dimM[1]);
    if ('refusal' in r) return r.refusal;
    applyAnnotate(ctx, r.node, 'dimension', /垂直|高度/.test(dimM[2]) ? 'vertical' : 'horizontal');
    return finish(ctx, original);
  }

  return null;
}
