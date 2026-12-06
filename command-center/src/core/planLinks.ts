/**
 * planLinks —— 计划序列结构的位置识别与对象命名（K1 编辑器 / K4 改图单共用）。
 *
 * 背景：计划是唯一配方，但"哪个管线步是甲→乙的连接线""哪个标高步属于哪个池"
 * 在创建路径里是内联在装配序里的隐式知识。编辑路径（改池宽后重连相邻管线）与
 * 改图单（按对象名配对改前/改后）都必须读同一份结构，否则两边各猜各的。
 *
 * 口径：
 *  - 只按**位置**识别，不看 rationale 文本：池步之间的管线步若端点等于
 *    "前一池右缘中点 → 后一池左缘中点"（容差 1e-6，正反两种朝向都认）即为连接线；
 *    端点不符的管线步归 foreign——编辑时一律不动，只告警点名。
 *  - 标高步归属它之前最近的池步（高程装配序：池 → 标高 → 跌落线 → 池）。
 *  - 步序按数组顺序，**不看 enabled**（计划是配方；停用步仍在序列里占位）。
 */
import { PlanStep } from './cadTypes';

/** 流程编号字符（构筑物顺序 → ①…⑩，超出用 n# 形式） */
export const SEQ_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'] as const;

export function seqNumber(i: number): string {
  return i < SEQ_NUMBERS.length ? SEQ_NUMBERS[i] : `${i + 1}#`;
}

/** 剥离流程编号前缀（①…⑩ / "n#"） */
export function stripSeqNumber(label: string): string {
  return label.replace(/^(?:[①-⑩]|\d+#)/, '').trim();
}

const EPS = 1e-6;

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPS;
}

export interface TankGeom {
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

export interface TankNode {
  stepId: string;
  /** 在 steps 数组中的下标 */
  index: number;
  /** 序列中的第几个池（0 基） */
  ordinal: number;
  /** 原始 label（含流程编号） */
  label: string;
  /** 去编号后的名称（对象名的基准） */
  name: string;
  /** true = 圆池（DRAW_ROUND_TANK，M-L） */
  round: boolean;
  geom: TankGeom;
}

export interface SequenceLink {
  from: TankNode;
  to: TankNode;
  /** 端点符合边到边公式的连接管线步——编辑时按新池缘重连 */
  lineStepIds: string[];
  /** 两池之间但端点不符公式的管线步——不动，只告警 */
  foreignLineStepIds: string[];
}

export interface ElevationAttachment {
  stepId: string;
  index: number;
  tank: TankNode;
}

export interface PlanSequence {
  tanks: TankNode[];
  /** 相邻池对（长度 = tanks.length - 1） */
  links: SequenceLink[];
  elevations: ElevationAttachment[];
  /** 不落在任何相邻池对之间的管线步（独立管线段） */
  standaloneLineStepIds: string[];
}

/** 池步判定：矩形池或圆池（M-L）。 */
export function isTankStep(step: PlanStep): boolean {
  return step.moduleId === 'DRAW_PROCESS_TANK' || step.moduleId === 'DRAW_ROUND_TANK';
}

export function tankGeomOf(step: PlanStep): TankGeom {
  const round = step.moduleId === 'DRAW_ROUND_TANK';
  const diameter = num(step.params.diameter);
  return {
    offsetX: num(step.params.offsetX),
    offsetY: num(step.params.offsetY),
    // 圆池归一为外接方框：主导轴法的边界点对圆池正好是 圆心 ± 半径
    width: round ? diameter : num(step.params.width),
    height: round ? diameter : num(step.params.height),
  };
}

/**
 * 边到边连接公式（**主导轴法**，M-L 平面布置）：
 *  - |dx| >= |dy|（含平局）：前池左/右缘中点 → 后池右/左缘中点；
 *  - |dy| > |dx|：前池上/下缘中点 → 后池下/上缘中点。
 * PFD（dy=0）与高程图（dy=-150，主导轴仍为 X）逐字节复现历史值；
 * 圆池归一为外接方框后，边界点正好是 圆心 ± 半径。
 * 两池圆心重合时退化为一条反向管线，由重叠门禁/管长门禁拦截（不产生 NaN）。
 */
export function linkEndpoints(
  from: TankGeom,
  to: TankGeom
): { x1: number; y1: number; x2: number; y2: number } {
  const dx = to.offsetX - from.offsetX;
  const dy = to.offsetY - from.offsetY;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const s = dx >= 0 ? 1 : -1;
    return {
      x1: from.offsetX + (s * from.width) / 2,
      y1: from.offsetY,
      x2: to.offsetX - (s * to.width) / 2,
      y2: to.offsetY,
    };
  }
  const s = dy >= 0 ? 1 : -1;
  return {
    x1: from.offsetX,
    y1: from.offsetY + (s * from.height) / 2,
    x2: to.offsetX,
    y2: to.offsetY - (s * to.height) / 2,
  };
}

/**
 * 相邻构筑物连接管线的参数——创建路径（skeletonParser）与编辑路径（skeletonEditor）共用。
 * 键序与历史输出逐字节一致（x1,y1,x2,y2,layer[,snap][,arrow]），语料 runner 钉着；
 * arrow 只在显式给出时出现（M-L 流向箭头 opt-in），旧语料字节不变。
 */
export function buildLinkParams(
  from: TankGeom,
  to: TankGeom,
  profile = false,
  arrow?: string
): Record<string, string | number> {
  const e = linkEndpoints(from, to);
  return {
    x1: e.x1,
    y1: e.y1,
    x2: e.x2,
    y2: e.y2,
    layer: 'CAD_PIPE',
    ...(profile ? { snap: 0 } : {}),
    ...(arrow ? { arrow } : {}),
  };
}

/** 管线步端点是否等于甲→乙的边到边公式（正反两种朝向都认）。 */
export function isEdgeToEdge(step: PlanStep, from: TankGeom, to: TankGeom): boolean {
  const e = linkEndpoints(from, to);
  const x1 = num(step.params.x1);
  const y1 = num(step.params.y1);
  const x2 = num(step.params.x2);
  const y2 = num(step.params.y2);
  const forward = near(x1, e.x1) && near(y1, e.y1) && near(x2, e.x2) && near(y2, e.y2);
  const backward = near(x1, e.x2) && near(y1, e.y2) && near(x2, e.x1) && near(y2, e.y1);
  return forward || backward;
}

/** 管线步是否与甲→乙的边到边公式**反向**（重连时保持原朝向）。 */
export function isReversedLink(step: PlanStep, from: TankGeom, to: TankGeom): boolean {
  const e = linkEndpoints(from, to);
  return (
    near(num(step.params.x1), e.x2) &&
    near(num(step.params.y1), e.y2) &&
    near(num(step.params.x2), e.x1) &&
    near(num(step.params.y2), e.y1)
  );
}

export function sequenceLinks(steps: PlanStep[]): PlanSequence {
  const tanks: TankNode[] = [];
  const links: SequenceLink[] = [];
  const elevations: ElevationAttachment[] = [];
  const standaloneLineStepIds: string[] = [];
  let pending: PlanStep[] = [];
  let current: TankNode | null = null;

  steps.forEach((step, index) => {
    if (isTankStep(step)) {
      const label = String(step.params.label ?? '');
      const node: TankNode = {
        stepId: step.stepId,
        index,
        ordinal: tanks.length,
        label,
        name: stripSeqNumber(label),
        round: step.moduleId === 'DRAW_ROUND_TANK',
        geom: tankGeomOf(step),
      };
      if (current) {
        links.push({
          from: current,
          to: node,
          lineStepIds: pending.filter((l) => isEdgeToEdge(l, current!.geom, node.geom)).map((l) => l.stepId),
          foreignLineStepIds: pending.filter((l) => !isEdgeToEdge(l, current!.geom, node.geom)).map((l) => l.stepId),
        });
      } else {
        standaloneLineStepIds.push(...pending.map((l) => l.stepId));
      }
      pending = [];
      tanks.push(node);
      current = node;
      return;
    }
    if (step.moduleId === 'DRAW_PROCESS_LINE') {
      pending.push(step);
      return;
    }
    if (step.moduleId === 'ADD_ELEVATION_MARK' && current) {
      elevations.push({ stepId: step.stepId, index, tank: current });
    }
  });
  standaloneLineStepIds.push(...pending.map((l) => l.stepId));

  return { tanks, links, elevations, standaloneLineStepIds };
}

/**
 * 计划 → 对象名（stepId → 名称），K4 改图单配对用：
 * 池名去编号、`管线:甲→乙`、`标高:甲`、`标注:甲`（target 优先，否则最近的池）、
 * `注释:内容`、`管线段`（独立管线）、`图层:名`。
 * 重名由调用方判唯一性——这里只给名字，不做去重。
 */
export function objectNamesOfPlan(steps: PlanStep[]): Record<string, string> {
  const seq = sequenceLinks(steps);
  const names: Record<string, string> = {};
  const tankById = new Map(seq.tanks.map((t) => [t.stepId, t]));
  const linkOfLine = new Map<string, SequenceLink>();
  for (const link of seq.links) for (const id of link.lineStepIds) linkOfLine.set(id, link);
  const tankOfElevation = new Map(seq.elevations.map((e) => [e.stepId, e.tank]));

  steps.forEach((step, index) => {
    const tank = tankById.get(step.stepId);
    if (tank) {
      names[step.stepId] = tank.name;
      return;
    }
    const link = linkOfLine.get(step.stepId);
    if (link) {
      names[step.stepId] = `管线:${link.from.name}→${link.to.name}`;
      return;
    }
    const elevTank = tankOfElevation.get(step.stepId);
    if (elevTank) {
      names[step.stepId] = `标高:${elevTank.name}`;
      return;
    }
    if (step.moduleId === 'ADD_CENTERLINES' || step.moduleId === 'ADD_LINEAR_DIMENSION') {
      const target = stripSeqNumber(String(step.params.target ?? ''));
      const anchor =
        target || [...seq.tanks].filter((t) => t.index < index).pop()?.name || '（无基准）';
      names[step.stepId] = `标注:${anchor}`;
      return;
    }
    if (step.moduleId === 'ADD_TEXT_NOTE') {
      names[step.stepId] = `注释:${String(step.params.content ?? '').trim()}`;
      return;
    }
    // M-M 场地要素：对象名固定（不依赖参数，重名由调用方判唯一性）
    if (step.moduleId === 'DRAW_SITE_BOUNDARY') {
      names[step.stepId] = '用地边界';
      return;
    }
    if (step.moduleId === 'DRAW_ROAD') {
      names[step.stepId] = '道路';
      return;
    }
    if (step.moduleId === 'ADD_NORTH_ARROW') {
      names[step.stepId] = '指北针';
      return;
    }
    if (step.moduleId === 'DRAW_PROCESS_LINE') {
      names[step.stepId] = '管线段';
      return;
    }
    if (step.moduleId === 'CREATE_LAYER') {
      names[step.stepId] = `图层:${String(step.params.layerName ?? '').trim()}`;
    }
  });

  return names;
}
