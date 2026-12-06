import { INITIAL_CAD_MODULES } from './cadCatalog';
import { validateProcessSequence, validateWaterQualityText } from './domainRules';
import { validateLayoutNoOverlap, validatePipeNoCrossing } from './layoutRules';
import { stripSeqNumber } from './planLinks';

/** M-L 流向箭头尺寸（底边 = 高 = 300；▽ 标高符号是 200，两者口径不同，见 README） */
const FLOW_ARROW_SIZE = 300;
/** 轴对齐判据容差（与 planLinks 同口径） */
const AXIS_EPS = 1e-6;
import {
  CadDocumentState,
  CadEntity,
  CadLayer,
  CadModuleDefinition,
  CadModuleId,
  CadPlateEntity,
  DeterministicRule,
  PlanStep,
  RuleCheckResult,
} from './cadTypes';

export function createInitialDocumentState(): CadDocumentState {
  return {
    layers: [
      { name: 'CAD_TANK', color: '#10B981', lineType: 'CONTINUOUS', visible: true },
      { name: 'CAD_PIPE', color: '#22D3EE', lineType: 'CONTINUOUS', visible: true },
      { name: 'CAD_TEXT', color: '#94A3B8', lineType: 'CONTINUOUS', visible: true },
      { name: 'CAD_CENTER', color: '#FB7185', lineType: 'CENTER', visible: true },
      { name: 'CAD_DIM', color: '#FBBF24', lineType: 'CONTINUOUS', visible: true },
      { name: 'CAD_ELEV', color: '#FBBF24', lineType: 'CONTINUOUS', visible: true },
      // M-M 场地要素：用地边界走虚线、道路走实线（同一图层只能一种线型，故分两层）
      { name: 'CAD_SITE', color: '#A78BFA', lineType: 'DASHED', visible: true },
      { name: 'CAD_ROAD', color: '#F59E0B', lineType: 'CONTINUOUS', visible: true },
    ],
    entities: [],
    commandLog: [],
    executedStepIds: [],
  };
}

export function cloneDocumentState(doc: CadDocumentState): CadDocumentState {
  return {
    layers: doc.layers.map((l) => ({ ...l })),
    entities: doc.entities.map((e) => ({ ...e })),
    commandLog: doc.commandLog.map((c) => ({ ...c })),
    executedStepIds: [...doc.executedStepIds],
  };
}

export function getModuleDefinition(
  moduleId: CadModuleId,
  catalog: CadModuleDefinition[] = INITIAL_CAD_MODULES
): CadModuleDefinition | undefined {
  return catalog.find((m) => m.id === moduleId);
}

export function createPlanStepFromModule(
  moduleId: CadModuleId,
  stepId: string,
  rationale?: string,
  overrides?: Record<string, string | number>,
  catalog: CadModuleDefinition[] = INITIAL_CAD_MODULES
): PlanStep {
  const def = getModuleDefinition(moduleId, catalog);
  const defaults: Record<string, string | number> = {};
  if (def) {
    for (const param of def.parameters) {
      defaults[param.key] = param.defaultValue;
    }
  }
  return {
    stepId,
    moduleId,
    rationale: rationale || (def ? def.summary : '手动编排 CAD 操作模块'),
    enabled: true,
    params: { ...defaults, ...(overrides || {}) },
    status: 'pending',
  };
}

export function applyGridSnap(value: number, gridStep: number): number {
  if (!Number.isFinite(value) || gridStep <= 0) return value;
  return Math.round(value / gridStep) * gridStep;
}

/** 构筑物包络框：矩形池 = CAD_TANK 上的 plate；圆池（M-L）= CAD_TANK 上的 circle 归一为外接方框。
 *  M-M：**plate 分支收紧为"图层即语义"**——场地要素（CAD_SITE 用地边界 / CAD_ROAD 道路）也是 plate，
 *  若不校图层就会被 findLatestTank / findTankByTarget 误认成基准构筑物，中心线与尺寸标注会挂到边界上。 */
interface TankFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
  /** true = 圆池（尺寸标注读作 Ø） */
  round: boolean;
}

function tankFrameOf(e: CadEntity): TankFrame | null {
  if (e.kind === 'plate' && e.layer === 'CAD_TANK') {
    return { x: e.x, y: e.y, width: e.width, height: e.height, cornerRadius: e.cornerRadius, round: false };
  }
  if (e.kind === 'circle' && e.layer === 'CAD_TANK') {
    const r = e.diameter / 2;
    return { x: e.cx - r, y: e.cy - r, width: e.diameter, height: e.diameter, cornerRadius: 0, round: true };
  }
  return null;
}

function findLatestTank(entities: CadEntity[]): TankFrame | undefined {
  for (let i = entities.length - 1; i >= 0; i--) {
    const frame = tankFrameOf(entities[i]);
    if (frame) return frame;
  }
  return undefined;
}

/**
 * K5 标注定位：按构筑物名称找池框（矩形池或圆池）。名称文本与池框同源（同一 sourceStepId）
 * 才算数，独立注释文本即便内容相同也不会被误认成构筑物。
 */
function findTankByTarget(entities: CadEntity[], target: string): TankFrame | undefined {
  const want = stripSeqNumber(target);
  if (!want) return undefined;
  for (let i = entities.length - 1; i >= 0; i--) {
    const e = entities[i];
    if (e.kind !== 'text' || stripSeqNumber(e.content) !== want) continue;
    for (const p of entities) {
      if (p.sourceStepId !== e.sourceStepId) continue;
      const frame = tankFrameOf(p);
      if (frame) return frame;
    }
  }
  return undefined;
}

/** K5 计划级预检：标注步给了 target 却在计划里找不到对应构筑物 → block（不猜）。 */
export function validateAnnotationTargets(
  steps: PlanStep[],
  _rules: DeterministicRule[]
): RuleCheckResult[] {
  const tankNames: string[] = [];
  const results: RuleCheckResult[] = [];
  for (const step of steps) {
    if (!step.enabled) continue;
    if (step.moduleId === 'DRAW_PROCESS_TANK' || step.moduleId === 'DRAW_ROUND_TANK') {
      tankNames.push(stripSeqNumber(String(step.params.label ?? '')));
      continue;
    }
    if (step.moduleId !== 'ADD_CENTERLINES' && step.moduleId !== 'ADD_LINEAR_DIMENSION') continue;
    const target = String(step.params.target ?? '').trim();
    if (!target) continue;
    const name = stripSeqNumber(target);
    if (tankNames.includes(name)) continue;
    results.push({
      stepId: step.stepId,
      ruleId: 'RULE_ANNOTATION_TARGET',
      ruleName: '标注依附实体校验',
      severity: 'block',
      field: 'target',
      message: `标注目标 "${target}" 在计划中找不到对应构筑物（已有：${tankNames.join('、') || '无'}）。`,
    });
  }
  return results;
}

function getRule(rules: DeterministicRule[], id: string): DeterministicRule | undefined {
  return rules.find((r) => r.id === id);
}

function checkLayerName(
  layerValue: unknown,
  stepId: string,
  rules: DeterministicRule[]
): RuleCheckResult | null {
  const rule = getRule(rules, 'RULE_LAYER_CONVENTION');
  if (!rule || !rule.enabled) return null;
  const layer = String(layerValue ?? '').trim();
  const prefix = rule.stringPrefix || 'CAD_';
  const valid = layer.startsWith(prefix) || layer.startsWith('ISO_');
  if (!valid) {
    return {
      stepId,
      ruleId: rule.id,
      ruleName: rule.name,
      severity: rule.severity,
      field: 'layer',
      suggestedValue: `${prefix}CUSTOM`,
      message: `图层名 "${layer || '(空)'}" 未遵守 ${prefix} 或 ISO_ 命名规范。`,
    };
  }
  return null;
}

function checkGridAlignment(
  stepId: string,
  field: string,
  value: number,
  rules: DeterministicRule[]
): RuleCheckResult | null {
  const rule = getRule(rules, 'RULE_GRID_SNAP');
  if (!rule || !rule.enabled) return null;
  const step = rule.thresholdValue ?? 1;
  if (step <= 0) return null;
  const snapped = applyGridSnap(value, step);
  if (Math.abs(snapped - value) > 1e-6) {
    return {
      stepId,
      ruleId: rule.id,
      ruleName: rule.name,
      severity: rule.severity,
      field,
      suggestedValue: snapped,
      message: `参数 ${field}=${value} 图形单位未对齐 ${step} 工程模数网格（建议 ${snapped}）。`,
    };
  }
  return null;
}

export function validateStepAgainstContext(
  step: PlanStep,
  virtualPlate: { width: number; height: number; cornerRadius: number } | null,
  rules: DeterministicRule[]
): {
  results: RuleCheckResult[];
  hasBlock: boolean;
  hasWarn: boolean;
  nextVirtualPlate: { width: number; height: number; cornerRadius: number } | null;
} {
  const results: RuleCheckResult[] = [];
  let nextPlate = virtualPlate ? { ...virtualPlate } : null;

  const boundsRule = getRule(rules, 'RULE_WORKPIECE_BOUNDS');
  const textRule = getRule(rules, 'RULE_TEXT_GEOMETRY');
  const lineRule = getRule(rules, 'RULE_LINE_GEOMETRY');
  const elevRule = getRule(rules, 'RULE_ELEVATION_RANGE');

  const maxBound = boundsRule?.enabled ? (boundsRule.thresholdValue ?? 100000) : 500000;
  const textThreshold = textRule?.enabled ? (textRule.thresholdValue ?? 600) : 5000;
  const lineThreshold = lineRule?.enabled ? (lineRule.thresholdValue ?? 500) : 0;
  const elevMax = elevRule?.enabled ? (elevRule.thresholdValue ?? 100) : 1000;

  if (step.moduleId === 'CREATE_LAYER') {
    const layerCheck = checkLayerName(step.params.layerName, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);
  }

  if (step.moduleId === 'DRAW_PROCESS_TANK') {
    const w = Number(step.params.width);
    const h = Number(step.params.height);
    const label = String(step.params.label ?? '').trim();
    const labelHeight = Number(step.params.labelHeight);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_WORKPIECE_BOUNDS',
        ruleName: boundsRule?.name || '构筑物包络尺寸上限',
        severity: 'block',
        field: !Number.isFinite(w) || w <= 0 ? 'width' : 'height',
        message: '构筑物平面宽与高必须为大于 0 的有效数值。',
      });
    } else if (boundsRule?.enabled && (w > maxBound || h > maxBound)) {
      results.push({
        stepId: step.stepId,
        ruleId: boundsRule.id,
        ruleName: boundsRule.name,
        severity: boundsRule.severity,
        field: w > maxBound ? 'width' : 'height',
        suggestedValue: maxBound,
        message: `构筑物尺寸 ${w}×${h} 图形单位超出总图幅面包络上限 (${maxBound})。`,
      });
    }

    if (!label) {
      results.push({
        stepId: step.stepId,
        ruleId: textRule?.id || 'RULE_TEXT_GEOMETRY',
        ruleName: textRule?.name || '工艺注释文本校验',
        severity: 'block',
        field: 'label',
        message: '构筑物名称不得为空（名称随池体居中标注）。',
      });
    } else if (textRule?.enabled && (!Number.isFinite(labelHeight) || labelHeight < 150 || labelHeight > textThreshold)) {
      results.push({
        stepId: step.stepId,
        ruleId: textRule.id,
        ruleName: textRule.name,
        severity: textRule.severity,
        field: 'labelHeight',
        suggestedValue: Math.min(Math.max(Number.isFinite(labelHeight) ? labelHeight : 300, 150), textThreshold),
        message: `名称字高 ${labelHeight} 超出总图可读区间 [150, ${textThreshold}]。`,
      });
    }

    if (Number.isFinite(w)) {
      const gw = checkGridAlignment(step.stepId, 'width', w, rules);
      if (gw) results.push(gw);
    }
    if (Number.isFinite(h)) {
      const gh = checkGridAlignment(step.stepId, 'height', h, rules);
      if (gh) results.push(gh);
    }

    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      nextPlate = { width: w, height: h, cornerRadius: 0 };
    }
  }

  if (step.moduleId === 'DRAW_ROUND_TANK') {
    const d = Number(step.params.diameter);
    const label = String(step.params.label ?? '').trim();
    const labelHeight = Number(step.params.labelHeight);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    const roundRule = getRule(rules, 'RULE_ROUND_TANK_DIAMETER');
    const maxDiameter = roundRule?.enabled ? (roundRule.thresholdValue ?? 100000) : 500000;

    if (!Number.isFinite(d) || d <= 0) {
      results.push({
        stepId: step.stepId,
        ruleId: roundRule?.id || 'RULE_ROUND_TANK_DIAMETER',
        ruleName: roundRule?.name || '圆池直径上限',
        severity: 'block',
        field: 'diameter',
        message: '圆池直径必须为大于 0 的有效数值。',
      });
    } else if (roundRule?.enabled && d > maxDiameter) {
      results.push({
        stepId: step.stepId,
        ruleId: roundRule.id,
        ruleName: roundRule.name,
        severity: roundRule.severity,
        field: 'diameter',
        suggestedValue: maxDiameter,
        message: `圆池直径 ${d} 图形单位超出总图幅面包络上限 (${maxDiameter})。`,
      });
    }

    if (!label) {
      results.push({
        stepId: step.stepId,
        ruleId: textRule?.id || 'RULE_TEXT_GEOMETRY',
        ruleName: textRule?.name || '工艺注释文本校验',
        severity: 'block',
        field: 'label',
        message: '构筑物名称不得为空（名称随圆池居中标注）。',
      });
    } else if (textRule?.enabled && (!Number.isFinite(labelHeight) || labelHeight < 150 || labelHeight > textThreshold)) {
      results.push({
        stepId: step.stepId,
        ruleId: textRule.id,
        ruleName: textRule.name,
        severity: textRule.severity,
        field: 'labelHeight',
        suggestedValue: Math.min(Math.max(Number.isFinite(labelHeight) ? labelHeight : 300, 150), textThreshold),
        message: `名称字高 ${labelHeight} 超出总图可读区间 [150, ${textThreshold}]。`,
      });
    }

    if (Number.isFinite(d) && d > 0) {
      const gd = checkGridAlignment(step.stepId, 'diameter', d, rules);
      if (gd) results.push(gd);
      // 圆池归一为外接方框，后续标注/中心线沿用同一锚定口径
      nextPlate = { width: d, height: d, cornerRadius: 0 };
    }
  }

  if (step.moduleId === 'DRAW_PROCESS_LINE') {
    const x1 = Number(step.params.x1);
    const y1 = Number(step.params.y1);
    const x2 = Number(step.params.x2);
    const y2 = Number(step.params.y2);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if ([x1, y1, x2, y2].some((v) => !Number.isFinite(v))) {
      results.push({
        stepId: step.stepId,
        ruleId: lineRule?.id || 'RULE_LINE_GEOMETRY',
        ruleName: lineRule?.name || '管线段长度校验',
        severity: 'block',
        field: 'x1',
        message: '管线段端点坐标必须为有效数值。',
      });
    } else {
      const length = Math.hypot(x2 - x1, y2 - y1);
      if (lineRule?.enabled && length < lineThreshold) {
        results.push({
          stepId: step.stepId,
          ruleId: lineRule.id,
          ruleName: lineRule.name,
          severity: lineRule.severity,
          field: 'x2',
          suggestedValue: lineThreshold,
          message: `管段长度 ${length.toFixed(0)} 图形单位低于最小图示长度 ${lineThreshold}（过短管线总图不可读）。`,
        });
      }

      // M-L 流向箭头门禁（引擎合成规则 id，先例 RULE_ANNOTATION_TARGET；不登记 YAML）
      if (String(step.params.arrow ?? 'none') === 'mid') {
        if (length < FLOW_ARROW_SIZE) {
          results.push({
            stepId: step.stepId,
            ruleId: 'RULE_FLOW_ARROW_FIT',
            ruleName: '流向箭头尺寸适配',
            severity: 'block',
            field: 'arrow',
            message: `管段长度 ${length.toFixed(0)} 图形单位放不下流向箭头（需 ≥ ${FLOW_ARROW_SIZE}）。`,
          });
        } else if (Math.abs(x2 - x1) > AXIS_EPS && Math.abs(y2 - y1) > AXIS_EPS) {
          results.push({
            stepId: step.stepId,
            ruleId: 'RULE_FLOW_ARROW_AXIS',
            ruleName: '流向箭头轴向约束',
            severity: 'warn',
            field: 'arrow',
            message: '斜向管线不生成流向箭头（DXF 装载只认四向等腰三角）；管线照常出图。',
          });
        }
      }
    }
  }

  if (step.moduleId === 'DRAW_SITE_BOUNDARY') {
    const w = Number(step.params.width);
    const h = Number(step.params.height);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    const siteRule = getRule(rules, 'RULE_SITE_BOUNDS');
    const maxSite = siteRule?.enabled ? (siteRule.thresholdValue ?? 100000) : 500000;

    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      results.push({
        stepId: step.stepId,
        ruleId: siteRule?.id || 'RULE_SITE_BOUNDS',
        ruleName: siteRule?.name || '场地要素尺寸上限',
        severity: 'block',
        field: !Number.isFinite(w) || w <= 0 ? 'width' : 'height',
        message: '用地边界宽与高必须为大于 0 的有效数值。',
      });
    } else if (siteRule?.enabled && (w > maxSite || h > maxSite)) {
      results.push({
        stepId: step.stepId,
        ruleId: siteRule.id,
        ruleName: siteRule.name,
        severity: siteRule.severity,
        field: w > maxSite ? 'width' : 'height',
        suggestedValue: maxSite,
        message: `用地边界尺寸 ${w}×${h} 图形单位超出总图幅面包络上限 (${maxSite})。`,
      });
    }

    if (Number.isFinite(w) && w > 0) {
      const gw = checkGridAlignment(step.stepId, 'width', w, rules);
      if (gw) results.push(gw);
    }
    if (Number.isFinite(h) && h > 0) {
      const gh = checkGridAlignment(step.stepId, 'height', h, rules);
      if (gh) results.push(gh);
    }
    // 场地要素不是构筑物：不改 nextVirtualPlate（中心线/尺寸标注仍依附最新池）
  }

  if (step.moduleId === 'DRAW_ROAD') {
    const x1 = Number(step.params.x1);
    const y1 = Number(step.params.y1);
    const x2 = Number(step.params.x2);
    const y2 = Number(step.params.y2);
    const width = Number(step.params.width);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    const siteRule = getRule(rules, 'RULE_SITE_BOUNDS');
    const maxSite = siteRule?.enabled ? (siteRule.thresholdValue ?? 100000) : 500000;

    if ([x1, y1, x2, y2, width].some((v) => !Number.isFinite(v))) {
      results.push({
        stepId: step.stepId,
        ruleId: siteRule?.id || 'RULE_SITE_BOUNDS',
        ruleName: siteRule?.name || '场地要素尺寸上限',
        severity: 'block',
        field: 'x1',
        message: '道路端点坐标与路宽必须为有效数值。',
      });
    } else {
      const length = Math.hypot(x2 - x1, y2 - y1);
      if (width <= 0 || length <= 0) {
        results.push({
          stepId: step.stepId,
          ruleId: siteRule?.id || 'RULE_SITE_BOUNDS',
          ruleName: siteRule?.name || '场地要素尺寸上限',
          severity: 'block',
          field: width <= 0 ? 'width' : 'x2',
          message: '路宽与道路长度必须为大于 0 的有效数值。',
        });
      } else {
        if (siteRule?.enabled && (width > maxSite || length > maxSite)) {
          results.push({
            stepId: step.stepId,
            ruleId: siteRule.id,
            ruleName: siteRule.name,
            severity: siteRule.severity,
            field: width > maxSite ? 'width' : 'x2',
            suggestedValue: maxSite,
            message: `道路尺寸（长 ${length.toFixed(0)} / 宽 ${width}）超出总图幅面包络上限 (${maxSite})。`,
          });
        }
        // M-M 引擎合成规则（不登记 YAML，先例 RULE_FLOW_ARROW_AXIS）：道路只画轴对齐长条
        if (Math.abs(x2 - x1) > AXIS_EPS && Math.abs(y2 - y1) > AXIS_EPS) {
          results.push({
            stepId: step.stepId,
            ruleId: 'RULE_ROAD_AXIS',
            ruleName: '道路轴向约束',
            severity: 'block',
            field: 'x2',
            message: '道路必须轴对齐（水平或垂直），斜向道路不在受控表达内。',
          });
        }
        const gw = checkGridAlignment(step.stepId, 'width', width, rules);
        if (gw) results.push(gw);
      }
    }
  }

  if (step.moduleId === 'ADD_NORTH_ARROW') {
    const x = Number(step.params.x);
    const y = Number(step.params.y);
    const size = Number(step.params.size);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    // M-M 引擎合成规则（不登记 YAML，先例 RULE_ANNOTATION_TARGET）
    if (![x, y, size].every((v) => Number.isFinite(v)) || size <= 0) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_NORTH_ARROW_SIZE',
        ruleName: '方位标尺寸校验',
        severity: 'block',
        field: 'size',
        message: '方位标圆心坐标与外圈直径必须为有效数值，且直径 > 0。',
      });
    } else {
      const gs = checkGridAlignment(step.stepId, 'size', size, rules);
      if (gs) results.push(gs);
    }
  }

  if (step.moduleId === 'ADD_TEXT_NOTE') {
    const content = String(step.params.content ?? '').trim();
    const height = Number(step.params.height);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!content) {
      results.push({
        stepId: step.stepId,
        ruleId: textRule?.id || 'RULE_TEXT_GEOMETRY',
        ruleName: textRule?.name || '工艺注释文本校验',
        severity: 'block',
        field: 'content',
        message: '工艺注释文本内容不得为空。',
      });
    } else if (textRule?.enabled && (!Number.isFinite(height) || height < 150 || height > textThreshold)) {
      results.push({
        stepId: step.stepId,
        ruleId: textRule.id,
        ruleName: textRule.name,
        severity: textRule.severity,
        field: 'height',
        suggestedValue: Math.min(Math.max(Number.isFinite(height) ? height : 300, 150), textThreshold),
        message: `字高 ${height} 超出总图可读区间 [150, ${textThreshold}]。`,
      });
    }
    results.push(...validateWaterQualityText(content, step.stepId, rules));
  }

  if (step.moduleId === 'ADD_ELEVATION_MARK') {
    const value = Number(step.params.value);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!Number.isFinite(value)) {
      results.push({
        stepId: step.stepId,
        ruleId: elevRule?.id || 'RULE_ELEVATION_RANGE',
        ruleName: elevRule?.name || '标高数值域校验',
        severity: 'block',
        field: 'value',
        message: '标高数值必须为有效数值（单位 m）。',
      });
    } else if (value < -20 || (elevRule?.enabled && value > elevMax)) {
      results.push({
        stepId: step.stepId,
        ruleId: elevRule?.id || 'RULE_ELEVATION_RANGE',
        ruleName: elevRule?.name || '标高数值域校验',
        severity: 'block',
        field: 'value',
        suggestedValue: Math.min(Math.max(value, -20), elevMax),
        message: `标高 EL${value}m 超出厂区竖向设计区间 [-20, ${elevMax}]m。`,
      });
    }
  }

  if (step.moduleId === 'ADD_CENTERLINES' || step.moduleId === 'ADD_LINEAR_DIMENSION') {
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);
    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_ANNOTATION_TARGET',
        ruleName: '标注依附实体校验',
        severity: 'block',
        message: '必须先生成基准构筑物，方可挂接基准中心线或尺寸标注。',
      });
    }
  }

  const hasBlock = results.some((r) => r.severity === 'block');
  const hasWarn = results.some((r) => r.severity === 'warn');

  if (results.length === 0) {
    results.push({
      stepId: step.stepId,
      ruleId: 'ALL_RULES_PASSED',
      ruleName: '全部确定性规则通过',
      severity: 'pass',
      message: '参数及几何边界校验合格，允许确定性执行。',
    });
  }

  return { results, hasBlock, hasWarn, nextVirtualPlate: nextPlate };
}

export function validatePlanDeterministically(
  steps: PlanStep[],
  rules: DeterministicRule[],
  currentDoc: CadDocumentState
): {
  stepStatuses: Record<string, 'validated' | 'blocked'>;
  checksByStep: Record<string, RuleCheckResult[]>;
  totalBlocks: number;
  totalWarnings: number;
} {
  const existingTank = findLatestTank(currentDoc.entities);
  let virtualPlate: { width: number; height: number; cornerRadius: number } | null = existingTank
    ? {
        width: existingTank.width,
        height: existingTank.height,
        cornerRadius: existingTank.cornerRadius,
      }
    : null;

  const stepStatuses: Record<string, 'validated' | 'blocked'> = {};
  const checksByStep: Record<string, RuleCheckResult[]> = {};
  let totalBlocks = 0;
  let totalWarnings = 0;

  for (const step of steps) {
    if (!step.enabled) {
      checksByStep[step.stepId] = [
        {
          stepId: step.stepId,
          ruleId: 'STEP_SKIPPED',
          ruleName: '模块已禁用',
          severity: 'pass',
          message: '该模块当前处于停用状态，执行阶段将跳过。',
        },
      ];
      stepStatuses[step.stepId] = 'validated';
      continue;
    }

    const { results, hasBlock, nextVirtualPlate } = validateStepAgainstContext(
      step,
      virtualPlate,
      rules
    );
    virtualPlate = nextVirtualPlate;
    checksByStep[step.stepId] = results;
    stepStatuses[step.stepId] = hasBlock ? 'blocked' : 'validated';
    totalBlocks += results.filter((r) => r.severity === 'block').length;
    totalWarnings += results.filter((r) => r.severity === 'warn').length;
  }

  // 计划级附加门禁：工艺序列合法性（M-J）+ 标注目标可解性（K5）+ 构筑物不重叠（M-L）+ 管线不穿池（M-M）
  const planLevelResults = [
    ...validateProcessSequence(steps, rules),
    ...validateAnnotationTargets(steps, rules),
    ...validateLayoutNoOverlap(steps, rules),
    ...validatePipeNoCrossing(steps, rules),
  ];
  for (const result of planLevelResults) {
    checksByStep[result.stepId] = [...(checksByStep[result.stepId] ?? []), result];
    if (result.severity === 'block') {
      stepStatuses[result.stepId] = 'blocked';
      totalBlocks += 1;
    } else if (result.severity === 'warn') {
      totalWarnings += 1;
    }
  }

  return { stepStatuses, checksByStep, totalBlocks, totalWarnings };
}

function ensureLayer(layers: CadLayer[], name: string, lineType: CadLayer['lineType'] = 'CONTINUOUS', color = '#F8FAFC'): CadLayer[] {
  const exists = layers.some((l) => l.name === name);
  if (exists) return layers;
  return [...layers, { name, color, lineType, visible: true }];
}

export function executePlanStep(
  doc: CadDocumentState,
  step: PlanStep,
  rules: DeterministicRule[],
  timestamp = '2026-11-20T08:00:00Z'
): {
  nextDoc: CadDocumentState;
  executed: boolean;
  checks: RuleCheckResult[];
} {
  if (!step.enabled) {
    return {
      nextDoc: doc,
      executed: false,
      checks: [],
    };
  }

  const latestTank = findLatestTank(doc.entities);
  const virtualPlate = latestTank
    ? {
        width: latestTank.width,
        height: latestTank.height,
        cornerRadius: latestTank.cornerRadius,
      }
    : null;

  const { results, hasBlock } = validateStepAgainstContext(step, virtualPlate, rules);
  if (hasBlock) {
    return {
      nextDoc: doc,
      executed: false,
      checks: results,
    };
  }

  const gridRule = getRule(rules, 'RULE_GRID_SNAP');
  const gridStep = gridRule?.enabled ? (gridRule.thresholdValue ?? 1) : 0;
  // 高程坐标是设计值：吸附会把 EL+4.35m 挪成 4.50m，池体/标高符号/跌落线彼此错位。
  // 高程序列显式 snap: 0；普通 PFD 仍按网格吸附（既有行为不变）。
  const snap = (v: number) => (step.params.snap === 0 ? v : (gridStep > 0 ? applyGridSnap(v, gridStep) : v));

  const nextDoc = cloneDocumentState(doc);
  let lispCommand = '';
  let summary = '';

  if (step.moduleId === 'CREATE_LAYER') {
    const layerName = String(step.params.layerName || 'CAD_TANK').trim();
    const lineType = (step.params.lineType as CadLayer['lineType']) || 'CONTINUOUS';
    const color = String(step.params.color || '#10B981');
    const idx = nextDoc.layers.findIndex((l) => l.name === layerName);
    if (idx >= 0) {
      nextDoc.layers[idx] = { ...nextDoc.layers[idx], lineType, color };
    } else {
      nextDoc.layers.push({ name: layerName, lineType, color, visible: true });
    }
    lispCommand = `(command "_-LAYER" "_M" "${layerName}" "_LT" "${lineType}" "${layerName}" "")`;
    summary = `初始化标准图层 ${layerName} (${lineType})`;
  }

  if (step.moduleId === 'DRAW_PROCESS_TANK') {
    const width = snap(Number(step.params.width));
    const height = snap(Number(step.params.height));
    const label = String(step.params.label ?? '').trim();
    const labelHeight = Number(step.params.labelHeight) || 300;
    const ox = snap(Number(step.params.offsetX));
    const oy = snap(Number(step.params.offsetY));
    const layer = String(step.params.layer || 'CAD_TANK');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#10B981');
    nextDoc.layers = ensureLayer(nextDoc.layers, 'CAD_TEXT', 'CONTINUOUS', '#94A3B8');

    const x1 = ox - width / 2;
    const y1 = oy - height / 2;

    // 复合产出：池体框（plate 形）+ 居中名称文本（text）
    // 文本宽度按 CJK 估算（每字 1em = 字高），插入点 = 居中偏移（确定性公式）
    const estWidth = label.length * labelHeight;
    nextDoc.entities.push({
      id: `tank_${step.stepId}`,
      kind: 'plate',
      layer,
      x: x1,
      y: y1,
      width,
      height,
      cornerRadius: 0,
      sourceStepId: step.stepId,
    });
    nextDoc.entities.push({
      id: `tanklabel_${step.stepId}`,
      kind: 'text',
      layer: 'CAD_TEXT',
      x: ox - estWidth / 2,
      y: oy - labelHeight / 2,
      height: labelHeight,
      content: label,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_RECTANG" "${x1},${y1}" "${ox + width / 2},${oy + height / 2}") (command "_-LAYER" "_S" "CAD_TEXT" "" "_TEXT" "${ox - estWidth / 2},${oy - labelHeight / 2}" ${labelHeight} "${label}")`;
    summary = `生成工艺构筑物 ${label}（${width}×${height} 图形单位）`;
  }

  if (step.moduleId === 'DRAW_ROUND_TANK') {
    const diameter = snap(Number(step.params.diameter));
    const label = String(step.params.label ?? '').trim();
    const labelHeight = Number(step.params.labelHeight) || 300;
    const cx = snap(Number(step.params.offsetX));
    const cy = snap(Number(step.params.offsetY));
    const layer = String(step.params.layer || 'CAD_TANK');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#10B981');
    nextDoc.layers = ensureLayer(nextDoc.layers, 'CAD_TEXT', 'CONTINUOUS', '#94A3B8');

    // 复合产出：圆池（circle，role=tank）+ 居中名称文本（与矩形池同一估算公式）
    const estWidth = label.length * labelHeight;
    nextDoc.entities.push({
      id: `roundtank_${step.stepId}`,
      kind: 'circle',
      layer,
      cx,
      cy,
      diameter,
      role: 'tank',
      sourceStepId: step.stepId,
    });
    nextDoc.entities.push({
      id: `tanklabel_${step.stepId}`,
      kind: 'text',
      layer: 'CAD_TEXT',
      x: cx - estWidth / 2,
      y: cy - labelHeight / 2,
      height: labelHeight,
      content: label,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_CIRCLE" "${cx},${cy}" "${diameter / 2}") (command "_-LAYER" "_S" "CAD_TEXT" "" "_TEXT" "${cx - estWidth / 2},${cy - labelHeight / 2}" ${labelHeight} "${label}")`;
    summary = `生成圆池构筑物 ${label}（Ø${diameter} 图形单位）`;
  }

  if (step.moduleId === 'DRAW_PROCESS_LINE') {
    const x1 = snap(Number(step.params.x1));
    const y1 = snap(Number(step.params.y1));
    const x2 = snap(Number(step.params.x2));
    const y2 = snap(Number(step.params.y2));
    const layer = String(step.params.layer || 'CAD_PIPE');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#22D3EE');

    nextDoc.entities.push({
      id: `pipe_${step.stepId}`,
      kind: 'line',
      layer,
      x1,
      y1,
      x2,
      y2,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_LINE" "${x1},${y1}" "${x2},${y2}" "")`;
    summary = `生成工艺管线段 (${x1}, ${y1}) → (${x2}, ${y2})`;

    // M-L 流向箭头：方向由管线端点派生、位置取管段中点；仅轴对齐生成（斜向由门禁 warn 拦截）
    if (String(step.params.arrow ?? 'none') === 'mid') {
      const horizontal = Math.abs(y2 - y1) <= AXIS_EPS;
      const vertical = Math.abs(x2 - x1) <= AXIS_EPS;
      if (horizontal || vertical) {
        const direction = horizontal ? (x2 >= x1 ? 'right' : 'left') : (y2 >= y1 ? 'up' : 'down');
        const ux = horizontal ? (x2 >= x1 ? 1 : -1) : 0;
        const uy = vertical ? (y2 >= y1 ? 1 : -1) : 0;
        // 尖端在中点前方 size/2，三角自尖端反向延伸 size（与 ir2dxf arrow_points 同口径）
        const tipX = (x1 + x2) / 2 + (ux * FLOW_ARROW_SIZE) / 2;
        const tipY = (y1 + y2) / 2 + (uy * FLOW_ARROW_SIZE) / 2;
        nextDoc.entities.push({
          id: `pipearrow_${step.stepId}`,
          kind: 'arrow',
          layer,
          x: tipX,
          y: tipY,
          size: FLOW_ARROW_SIZE,
          direction,
          sourceStepId: step.stepId,
        });
        const baseX = tipX - ux * FLOW_ARROW_SIZE;
        const baseY = tipY - uy * FLOW_ARROW_SIZE;
        const p1 = horizontal
          ? `${baseX},${baseY + FLOW_ARROW_SIZE / 2}`
          : `${baseX + FLOW_ARROW_SIZE / 2},${baseY}`;
        const p2 = horizontal
          ? `${baseX},${baseY - FLOW_ARROW_SIZE / 2}`
          : `${baseX - FLOW_ARROW_SIZE / 2},${baseY}`;
        lispCommand += ` (command "_-LAYER" "_S" "${layer}" "" "_PLINE" "${tipX},${tipY}" "${p1}" "${p2}" "_C" "")`;
        summary += ` + 流向箭头（${direction}）`;
      }
    }
  }

  if (step.moduleId === 'DRAW_SITE_BOUNDARY') {
    const width = snap(Number(step.params.width));
    const height = snap(Number(step.params.height));
    const ox = snap(Number(step.params.offsetX));
    const oy = snap(Number(step.params.offsetY));
    const layer = String(step.params.layer || 'CAD_SITE');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'DASHED', '#A78BFA');

    const x1 = ox - width / 2;
    const y1 = oy - height / 2;
    nextDoc.entities.push({
      id: `site_${step.stepId}`,
      kind: 'plate',
      layer,
      x: x1,
      y: y1,
      width,
      height,
      cornerRadius: 0,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_RECTANG" "${x1},${y1}" "${ox + width / 2},${oy + height / 2}")`;
    summary = `生成用地边界 ${width}×${height} 图形单位 @ 中心 (${ox}, ${oy})`;
  }

  if (step.moduleId === 'DRAW_ROAD') {
    const x1 = snap(Number(step.params.x1));
    const y1 = snap(Number(step.params.y1));
    const x2 = snap(Number(step.params.x2));
    const y2 = snap(Number(step.params.y2));
    const width = snap(Number(step.params.width));
    const layer = String(step.params.layer || 'CAD_ROAD');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#F59E0B');

    // 轴对齐长条：水平路 = x 跨度 × (中心线 ± 路宽之半)；竖向路反之
    const horizontal = Math.abs(y2 - y1) <= AXIS_EPS;
    const bx = horizontal ? Math.min(x1, x2) : Math.min(x1, x2) - width / 2;
    const by = horizontal ? Math.min(y1, y2) - width / 2 : Math.min(y1, y2);
    const bw = horizontal ? Math.abs(x2 - x1) : width;
    const bh = horizontal ? width : Math.abs(y2 - y1);
    nextDoc.entities.push({
      id: `road_${step.stepId}`,
      kind: 'plate',
      layer,
      x: bx,
      y: by,
      width: bw,
      height: bh,
      cornerRadius: 0,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_RECTANG" "${bx},${by}" "${bx + bw},${by + bh}")`;
    summary = `生成道路 ${bw}×${bh} 图形单位（路宽 ${width}）`;
  }

  if (step.moduleId === 'ADD_NORTH_ARROW') {
    const x = snap(Number(step.params.x));
    const y = snap(Number(step.params.y));
    const size = snap(Number(step.params.size));
    const layer = String(step.params.layer || 'CAD_DIM');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#FBBF24');

    // 三实体复合（与 ADD_ELEVATION_MARK 同款口径）：外圈圆 + 指北三角 + N 字符
    const triSize = size / 2;
    const half = triSize / 2;
    const tipX = x;
    const tipY = y + half;
    const textHeight = size / 4;
    nextDoc.entities.push({
      id: `northcircle_${step.stepId}`,
      kind: 'circle',
      layer,
      cx: x,
      cy: y,
      diameter: size,
      role: 'imported',
      sourceStepId: step.stepId,
    });
    nextDoc.entities.push({
      id: `northtri_${step.stepId}`,
      kind: 'arrow',
      layer,
      x: tipX,
      y: tipY,
      size: triSize,
      direction: 'up',
      sourceStepId: step.stepId,
    });
    nextDoc.entities.push({
      id: `northtext_${step.stepId}`,
      kind: 'text',
      layer,
      x: x - textHeight / 2,
      y: y + size / 2 + textHeight / 2,
      height: textHeight,
      content: 'N',
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_CIRCLE" "${x},${y}" "${size / 2}") (command "_PLINE" "${tipX},${tipY}" "${tipX - half},${tipY - triSize}" "${tipX + half},${tipY - triSize}" "_C" "") (command "_TEXT" "${x - textHeight / 2},${y + size / 2 + textHeight / 2}" ${textHeight} "N")`;
    summary = `生成方位标（指北针）Ø${size} @ (${x}, ${y})`;
  }

  if (step.moduleId === 'ADD_TEXT_NOTE') {
    const content = String(step.params.content ?? '').trim();
    const height = Number(step.params.height) || 300;
    const x = snap(Number(step.params.x));
    const y = snap(Number(step.params.y));
    const layer = String(step.params.layer || 'CAD_TEXT');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#94A3B8');

    nextDoc.entities.push({
      id: `text_${step.stepId}`,
      kind: 'text',
      layer,
      x,
      y,
      height,
      content,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_TEXT" "${x},${y}" ${height} "${content}")`;
    summary = `生成工艺注释文本 "${content}" @ (${x}, ${y})`;
  }

  if (step.moduleId === 'ADD_ELEVATION_MARK') {
    const value = Number(step.params.value);
    const x = snap(Number(step.params.x));
    const layer = String(step.params.layer || 'CAD_ELEV');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#FBBF24');

    // 标高值 ×1000 映射图形单位（1m = 1000）
    const y = Number((value * 1000).toFixed(2));
    const markSize = 200;
    // 复合产出三实体：▽ 倒三角（尖端指向标高线）+ 水平标高线 + EL 数值文本
    nextDoc.entities.push({
      id: `elevtri_${step.stepId}`,
      kind: 'arrow',
      layer,
      x,
      y,
      size: markSize,
      direction: 'down',
      sourceStepId: step.stepId,
    });
    nextDoc.entities.push({
      id: `elevline_${step.stepId}`,
      kind: 'line',
      layer,
      x1: x - 200,
      y1: y,
      x2: x + 900,
      y2: y,
      sourceStepId: step.stepId,
    });
    const sign = value >= 0 ? '+' : '-';
    const elevText = `EL${sign}${Math.abs(value).toFixed(3)}`;
    nextDoc.entities.push({
      id: `elevtext_${step.stepId}`,
      kind: 'text',
      layer,
      x: x + 1000,
      y: y + 100,
      height: 250,
      content: elevText,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "") (command "_PLINE" "${x},${y}" "${x - markSize / 2},${y + markSize}" "${x + markSize / 2},${y + markSize}" "_C" "") (command "_LINE" "${x},${y}" "${x + 900},${y}" "") (command "_TEXT" "${x + 1000},${y + 100}" 250 "${elevText}")`;
    summary = `生成标高符号 ${elevText} @ (${x}, ${y})`;
  }

  if (step.moduleId === 'ADD_CENTERLINES') {
    // K5：给了 target 就按名称定位，找不到即拦截（不回落最新池）
    const target = String(step.params.target ?? '').trim();
    const plate = target
      ? findTankByTarget(nextDoc.entities, target)
      : findLatestTank(nextDoc.entities);
    if (target && !plate) {
      return {
        nextDoc: doc,
        executed: false,
        checks: [
          {
            stepId: step.stepId,
            ruleId: 'RULE_ANNOTATION_TARGET',
            ruleName: '标注依附实体校验',
            severity: 'block',
            field: 'target',
            message: `标注目标 "${target}" 在当前图纸中找不到对应构筑物。`,
          },
        ],
      };
    }
    if (plate) {
      const overhang = Number(step.params.overhang || 500);
      const layer = String(step.params.layer || 'CAD_CENTER');
      nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CENTER', '#FB7185');
      // 以最新基准构筑物的几何中心对称展开（偏移池体同样适用）
      const cx = plate.x + plate.width / 2;
      const cy = plate.y + plate.height / 2;
      const hw = plate.width / 2 + overhang;
      const hh = plate.height / 2 + overhang;

      nextDoc.entities.push(
        {
          id: `cl_h_${step.stepId}`,
          kind: 'centerline',
          layer,
          x1: cx - hw,
          y1: cy,
          x2: cx + hw,
          y2: cy,
          sourceStepId: step.stepId,
        },
        {
          id: `cl_v_${step.stepId}`,
          kind: 'centerline',
          layer,
          x1: cx,
          y1: cy - hh,
          x2: cx,
          y2: cy + hh,
          sourceStepId: step.stepId,
        }
      );
      lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_LINE" "${cx - hw},${cy}" "${cx + hw},${cy}" "" "_LINE" "${cx},${cy - hh}" "${cx},${cy + hh}" "")`;
      summary = `生成双向对称中心线 (外延 ${overhang} 图形单位)`;
    }
  }

  if (step.moduleId === 'ADD_LINEAR_DIMENSION') {
    const target = String(step.params.target ?? '').trim();
    const plate = target
      ? findTankByTarget(nextDoc.entities, target)
      : findLatestTank(nextDoc.entities);
    if (target && !plate) {
      return {
        nextDoc: doc,
        executed: false,
        checks: [
          {
            stepId: step.stepId,
            ruleId: 'RULE_ANNOTATION_TARGET',
            ruleName: '标注依附实体校验',
            severity: 'block',
            field: 'target',
            message: `标注目标 "${target}" 在当前图纸中找不到对应构筑物。`,
          },
        ],
      };
    }
    if (plate) {
      const axis = step.params.axis === 'vertical' ? 'vertical' : 'horizontal';
      const offset = Number(step.params.offset || 1000);
      const layer = String(step.params.layer || 'CAD_DIM');
      nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#FBBF24');

      if (axis === 'horizontal') {
        const x1 = plate.x;
        const x2 = plate.x + plate.width;
        const y = plate.y;
        const dimLabel = plate.round ? `Ø${plate.width} mm` : `${plate.width} mm`;
        nextDoc.entities.push({
          id: `dim_h_${step.stepId}`,
          kind: 'dimension',
          layer,
          axis: 'horizontal',
          x1,
          y1: y,
          x2,
          y2: y,
          offset,
          label: dimLabel,
          sourceStepId: step.stepId,
        });
        lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_DIMLINEAR" "${x1},${y}" "${x2},${y}" "0,${y - offset}")`;
        summary = `标注水平外廓尺寸 ${dimLabel}`;
      } else {
        const y1 = plate.y;
        const y2 = plate.y + plate.height;
        const x = plate.x + plate.width;
        const dimLabel = plate.round ? `Ø${plate.height} mm` : `${plate.height} mm`;
        nextDoc.entities.push({
          id: `dim_v_${step.stepId}`,
          kind: 'dimension',
          layer,
          axis: 'vertical',
          x1: x,
          y1,
          x2: x,
          y2,
          offset,
          label: dimLabel,
          sourceStepId: step.stepId,
        });
        lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_DIMLINEAR" "${x},${y1}" "${x},${y2}" "${x + offset},0")`;
        summary = `标注垂直外廓尺寸 ${dimLabel}`;
      }
    }
  }

  nextDoc.executedStepIds.push(step.stepId);
  nextDoc.commandLog.push({
    id: `cmd_${step.stepId}_${nextDoc.commandLog.length + 1}`,
    stepId: step.stepId,
    moduleId: step.moduleId,
    lispCommand,
    summary,
    executedAt: timestamp,
  });

  return {
    nextDoc,
    executed: true,
    checks: results,
  };
}

export function executeFullPlan(
  initialDoc: CadDocumentState,
  steps: PlanStep[],
  rules: DeterministicRule[],
  timestamp = '2026-11-20T08:00:00Z'
): {
  nextDoc: CadDocumentState;
  executedStepIds: string[];
  blockedStepId: string | null;
  checksByStep: Record<string, RuleCheckResult[]>;
} {
  let currentDoc = cloneDocumentState(initialDoc);
  const executedStepIds: string[] = [];
  const checksByStep: Record<string, RuleCheckResult[]> = {};
  let blockedStepId: string | null = null;

  // 全计划预检：任何 block（含末步水质词表/尺寸门禁）都整体零落盘，不能留“前半段已画”的半图。
  const preflight = validatePlanDeterministically(steps, rules, initialDoc);
  const firstBlocked = steps.find((s) => preflight.stepStatuses[s.stepId] === 'blocked');
  if (firstBlocked) {
    return {
      nextDoc: cloneDocumentState(initialDoc),
      executedStepIds: [],
      blockedStepId: firstBlocked.stepId,
      checksByStep: preflight.checksByStep,
    };
  }
  const sequenceChecks = Object.values(preflight.checksByStep)
    .flat()
    .filter((r) => r.ruleId === 'RULE_PROCESS_SEQUENCE' || r.ruleId === 'RULE_PROCESS_SEQUENCE_REVIEW');

  for (const step of steps) {
    if (!step.enabled) {
      checksByStep[step.stepId] = [
        {
          stepId: step.stepId,
          ruleId: 'STEP_SKIPPED',
          ruleName: '模块已禁用',
          severity: 'pass',
          message: '该模块当前处于停用状态，执行阶段已跳过。',
        },
      ];
      continue;
    }

    const res = executePlanStep(currentDoc, step, rules, timestamp);
    checksByStep[step.stepId] = [
      ...res.checks,
      ...sequenceChecks.filter((r) => r.stepId === step.stepId),
    ];
    if (!res.executed) {
      blockedStepId = step.stepId;
      break; // fail-closed：首个拦截即停，后续步骤一律不执行
    }
    currentDoc = res.nextDoc;
    executedStepIds.push(step.stepId);
  }

  return {
    nextDoc: currentDoc,
    executedStepIds,
    blockedStepId,
    checksByStep,
  };
}

export function generateAutoLispScript(doc: CadDocumentState): string {
  const header = [
    ';; AI4CAD Deterministic AutoLISP Command Script',
    `;; Entities: ${doc.entities.length} | Layers: ${doc.layers.length}`,
    '(defun c:AI4CAD_BUILD (/ oldOsmode)',
    '  (setq oldOsmode (getvar "OSMODE"))',
    '  (setvar "OSMODE" 0)',
  ];

  const layerSetup = doc.layers.map(
    (l) => `  (command "_-LAYER" "_M" "${l.name}" "_LT" "${l.lineType}" "${l.name}" "")`
  );

  const body = doc.commandLog.map((c) => `  ;; ${c.summary}\n  ${c.lispCommand}`);

  const footer = [
    '  (setvar "OSMODE" oldOsmode)',
    '  (command "_ZOOM" "_E")',
    '  (princ "\\n[AI4CAD] 确定性图纸生成完毕。")',
    '  (princ)',
    ')',
  ];

  return [...header, ...layerSetup, ...body, ...footer].join('\n');
}
