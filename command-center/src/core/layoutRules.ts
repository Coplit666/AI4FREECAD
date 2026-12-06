/**
 * layoutRules —— 平面布置门禁：构筑物两两不重叠（M-L）+ 管线不穿第三方池体（M-M）。
 *
 * 不重叠判据（严格 `<`，贴边/相切不算违规）：
 *   rect-rect    : |ax-bx| < hxA+hxB && |ay-by| < hyA+hyB
 *   circle-circle: hypot(ax-bx, ay-by) < rA+rB
 *   rect-circle  : 圆心到矩形最近点距离 < r
 *
 * 穿池判据（严格进入**内部**，贴边/端点落在池缘/端点恰在圆周上不算）：
 *   rect : 包络向内收缩 EPS 后，线段与收缩矩形有正长度交集（Liang–Barsky）
 *   circle: 圆心到线段最近点距离 < r - EPS
 *   零长线段与非有限端点一律不判穿（由 RULE_LINE_GEOMETRY 的长度/端点有效性拦）
 *
 * 结果的 `stepId` **必须是真实存在的步**（重叠挂序号较大的池步，穿池挂管线步）——
 * `executeFullPlan` 用 `steps.find(s => preflight.stepStatuses[s.stepId] === 'blocked')`，
 * 挂不存在的 stepId 会让计划级门禁静默放行。
 */
import { DeterministicRule, PlanStep, RuleCheckResult } from './cadTypes';
import { isTankStep, tankGeomOf } from './planLinks';

export interface TankBox {
  stepId: string;
  index: number;
  label: string;
  round: boolean;
  cx: number;
  cy: number;
  /** 半宽（圆池 = 半径） */
  hx: number;
  /** 半高（圆池 = 半径） */
  hy: number;
}

export function tankBoxesOf(steps: PlanStep[]): TankBox[] {
  const boxes: TankBox[] = [];
  steps.forEach((step, index) => {
    if (!step.enabled || !isTankStep(step)) return;
    const g = tankGeomOf(step);
    boxes.push({
      stepId: step.stepId,
      index,
      label: String(step.params.label ?? ''),
      round: step.moduleId === 'DRAW_ROUND_TANK',
      cx: g.offsetX,
      cy: g.offsetY,
      hx: g.width / 2,
      hy: g.height / 2,
    });
  });
  return boxes;
}

/** 两个构筑物包络是否相交（严格 `<`，贴边不算）。 */
export function tanksOverlap(a: TankBox, b: TankBox): boolean {
  if (a.round && b.round) {
    return Math.hypot(a.cx - b.cx, a.cy - b.cy) < a.hx + b.hx;
  }
  if (!a.round && !b.round) {
    return Math.abs(a.cx - b.cx) < a.hx + b.hx && Math.abs(a.cy - b.cy) < a.hy + b.hy;
  }
  const rect = a.round ? b : a;
  const circle = a.round ? a : b;
  const px = Math.min(Math.max(circle.cx, rect.cx - rect.hx), rect.cx + rect.hx);
  const py = Math.min(Math.max(circle.cy, rect.cy - rect.hy), rect.cy + rect.hy);
  return Math.hypot(circle.cx - px, circle.cy - py) < circle.hx;
}

/** 派生属性 noOverlap：任意两池均不相交 → true（YAML 口径互证用）。 */
export function noOverlapOfPlan(steps: PlanStep[]): boolean {
  const boxes = tankBoxesOf(steps);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (tanksOverlap(boxes[i], boxes[j])) return false;
    }
  }
  return true;
}

/** 计划级门禁：重叠即 block（挂在序号较大的真实池步上）。 */
export function validateLayoutNoOverlap(
  steps: PlanStep[],
  rules: DeterministicRule[]
): RuleCheckResult[] {
  const rule = rules.find((r) => r.id === 'RULE_LAYOUT_NO_OVERLAP');
  if (!rule || !rule.enabled) return [];
  const boxes = tankBoxesOf(steps);
  const results: RuleCheckResult[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (!tanksOverlap(boxes[i], boxes[j])) continue;
      results.push({
        stepId: boxes[j].stepId,
        ruleId: rule.id,
        ruleName: rule.name,
        severity: rule.severity,
        message: `构筑物重叠：${boxes[i].label} 与 ${boxes[j].label} 的包络相交（平面布置不允许叠放）。`,
      });
    }
  }
  return results;
}

/* ---------- M-M：管线不穿第三方池体 ---------- */

/** 几何判据容差（与 planLinks / 引擎箭头判据同口径） */
const EPS = 1e-6;

export interface PipeSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function segmentIsUsable(seg: PipeSegment): boolean {
  if (![seg.x1, seg.y1, seg.x2, seg.y2].every((v) => Number.isFinite(v))) return false;
  // 零长线段不判穿（长度门禁 RULE_LINE_GEOMETRY 已拦 < 500），且防 Liang–Barsky 除零
  return Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) > EPS;
}

/**
 * 线段是否进入矩形池**内部**：包络向内收缩 EPS 后做 Liang–Barsky 裁剪，
 * 裁剪区间长度 > EPS 才算穿（贴边、端点落在池缘、只擦过池角均不算）。
 */
export function segmentEntersRect(seg: PipeSegment, box: TankBox): boolean {
  if (!segmentIsUsable(seg)) return false;
  const hx = box.hx - EPS;
  const hy = box.hy - EPS;
  if (hx <= 0 || hy <= 0) return false;
  const minX = box.cx - hx;
  const maxX = box.cx + hx;
  const minY = box.cy - hy;
  const maxY = box.cy + hy;
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) <= EPS) return q >= 0; // 平行于该边界：q<0 则整段在外侧
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-dx, seg.x1 - minX)) return false;
  if (!clip(dx, maxX - seg.x1)) return false;
  if (!clip(-dy, seg.y1 - minY)) return false;
  if (!clip(dy, maxY - seg.y1)) return false;
  return t1 - t0 > EPS;
}

/** 线段是否进入圆池**内部**：圆心到线段最近点距离 < r - EPS（端点恰在圆周上不算）。 */
export function segmentEntersCircle(seg: PipeSegment, box: TankBox): boolean {
  if (!segmentIsUsable(seg)) return false;
  const r = box.hx - EPS;
  if (r <= 0) return false;
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const len2 = dx * dx + dy * dy;
  const t = Math.min(1, Math.max(0, ((box.cx - seg.x1) * dx + (box.cy - seg.y1) * dy) / len2));
  const px = seg.x1 + t * dx;
  const py = seg.y1 + t * dy;
  return Math.hypot(box.cx - px, box.cy - py) < r;
}

export interface PipeCrossing {
  /** 穿过池体的管线步（block 挂在它上面——真实存在的 stepId） */
  lineStepId: string;
  tank: TankBox;
}

/** 计划里所有"管线穿第三方池体"的配对（派生属性 pipeClear 的唯一算法）。 */
export function pipeCrossingsOfPlan(steps: PlanStep[]): PipeCrossing[] {
  const boxes = tankBoxesOf(steps);
  const crossings: PipeCrossing[] = [];
  for (const step of steps) {
    if (!step.enabled || step.moduleId !== 'DRAW_PROCESS_LINE') continue;
    const seg: PipeSegment = {
      x1: Number(step.params.x1),
      y1: Number(step.params.y1),
      x2: Number(step.params.x2),
      y2: Number(step.params.y2),
    };
    if (!segmentIsUsable(seg)) continue;
    for (const box of boxes) {
      const hits = box.round ? segmentEntersCircle(seg, box) : segmentEntersRect(seg, box);
      if (hits) crossings.push({ lineStepId: step.stepId, tank: box });
    }
  }
  return crossings;
}

/** 计划级门禁：管线穿第三方池体即 block（挂在该管线步上）。 */
export function validatePipeNoCrossing(
  steps: PlanStep[],
  rules: DeterministicRule[]
): RuleCheckResult[] {
  const rule = rules.find((r) => r.id === 'RULE_PIPE_NO_CROSSING');
  if (!rule || !rule.enabled) return [];
  return pipeCrossingsOfPlan(steps).map(({ lineStepId, tank }) => {
    const params = steps.find((s) => s.stepId === lineStepId)?.params ?? {};
    return {
      stepId: lineStepId,
      ruleId: rule.id,
      ruleName: rule.name,
      severity: rule.severity,
      message: `管线穿池：管线 (${params.x1}, ${params.y1}) → (${params.x2}, ${params.y2}) 穿过「${tank.label}」的包络（管线不得穿过第三方构筑物）。`,
    };
  });
}
