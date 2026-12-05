/**
 * layoutRules —— 平面布置门禁（M-L）：构筑物两两不重叠。
 *
 * 判据（严格 `<`，贴边/相切不算违规）：
 *   rect-rect    : |ax-bx| < hxA+hxB && |ay-by| < hyA+hyB
 *   circle-circle: hypot(ax-bx, ay-by) < rA+rB
 *   rect-circle  : 圆心到矩形最近点距离 < r
 *
 * 结果的 `stepId` **必须是真实存在的池步**（取序号较大者）——
 * `executeFullPlan` 用 `steps.find(s => preflight.stepStatuses[s.stepId] === 'blocked')`，
 * 挂不存在的 stepId 会让计划级门禁静默放行。
 * v1 边界：只判构筑物两两不相交，不查"管线穿第三方池体"。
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
