import { INITIAL_CAD_MODULES } from './cadCatalog';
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
      { name: 'CAD_OUTLINE', color: '#F8FAFC', lineType: 'CONTINUOUS', visible: true },
      { name: 'CAD_HOLES', color: '#38BDF8', lineType: 'CONTINUOUS', visible: true },
      { name: 'CAD_SLOTS', color: '#2DD4BF', lineType: 'CONTINUOUS', visible: true },
      { name: 'CAD_CENTER', color: '#FB7185', lineType: 'CENTER', visible: true },
      { name: 'CAD_DIM', color: '#FBBF24', lineType: 'CONTINUOUS', visible: true },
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

function findLatestPlate(entities: CadEntity[]): CadPlateEntity | undefined {
  for (let i = entities.length - 1; i >= 0; i--) {
    if (entities[i].kind === 'plate') {
      return entities[i] as CadPlateEntity;
    }
  }
  return undefined;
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
      message: `参数 ${field}=${value}mm 未对齐 ${step}mm 工程模数网格（建议 ${snapped}mm）。`,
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
  const clearanceRule = getRule(rules, 'RULE_MIN_EDGE_CLEARANCE');
  const filletRule = getRule(rules, 'RULE_FILLET_GEOMETRY');
  const holeRangeRule = getRule(rules, 'RULE_HOLE_DIAMETER_RANGE');

  const minClearance = clearanceRule?.enabled ? (clearanceRule.thresholdValue ?? 8) : 0;
  const maxBound = boundsRule?.enabled ? (boundsRule.thresholdValue ?? 800) : 10000;
  const maxHoleDia = holeRangeRule?.enabled ? (holeRangeRule.thresholdValue ?? 60) : 1000;

  if (step.moduleId === 'CREATE_LAYER') {
    const layerCheck = checkLayerName(step.params.layerName, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);
  }

  if (step.moduleId === 'DRAW_BASE_PLATE') {
    const w = Number(step.params.width);
    const h = Number(step.params.height);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_WORKPIECE_BOUNDS',
        ruleName: boundsRule?.name || '工件包络尺寸上限',
        severity: 'block',
        field: !Number.isFinite(w) || w <= 0 ? 'width' : 'height',
        message: '基板宽与高必须为大于 0 的有效数值。',
      });
    } else if (boundsRule?.enabled && (w > maxBound || h > maxBound)) {
      results.push({
        stepId: step.stepId,
        ruleId: boundsRule.id,
        ruleName: boundsRule.name,
        severity: boundsRule.severity,
        field: w > maxBound ? 'width' : 'height',
        suggestedValue: maxBound,
        message: `基板尺寸 ${w}×${h}mm 超出加工台最大包络限制 (${maxBound}mm)。`,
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

  if (step.moduleId === 'ADD_CORNER_FILLET') {
    const r = Number(step.params.radius);
    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: filletRule?.id || 'RULE_FILLET_GEOMETRY',
        ruleName: filletRule?.name || '倒圆半径几何收敛',
        severity: 'block',
        message: '执行倒圆角前必须先存在矩形基板轮廓 (DRAW_BASE_PLATE)。',
      });
    } else if (!Number.isFinite(r) || r < 1) {
      results.push({
        stepId: step.stepId,
        ruleId: filletRule?.id || 'RULE_FILLET_GEOMETRY',
        ruleName: filletRule?.name || '倒圆半径几何收敛',
        severity: 'block',
        field: 'radius',
        suggestedValue: 4,
        message: '倒圆半径必须大于等于 1mm。',
      });
    } else {
      const maxAllowedR = Math.floor(Math.min(nextPlate.width, nextPlate.height) * 0.45);
      if (filletRule?.enabled && r > maxAllowedR) {
        results.push({
          stepId: step.stepId,
          ruleId: filletRule.id,
          ruleName: filletRule.name,
          severity: filletRule.severity,
          field: 'radius',
          suggestedValue: maxAllowedR,
          message: `倒圆半径 R${r}mm 超过最短边 45% 安全极限 (最大允许 R${maxAllowedR}mm)。`,
        });
      } else {
        nextPlate.cornerRadius = r;
      }
      const gr = checkGridAlignment(step.stepId, 'radius', r, rules);
      if (gr) results.push(gr);
    }
  }

  if (step.moduleId === 'ARRAY_MOUNTING_HOLES') {
    const dia = Number(step.params.diameter);
    const margin = Number(step.params.edgeMargin);
    const rows = Math.round(Number(step.params.rows));
    const cols = Math.round(Number(step.params.cols));
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!Number.isFinite(dia) || dia < 2) {
      results.push({
        stepId: step.stepId,
        ruleId: holeRangeRule?.id || 'RULE_HOLE_DIAMETER_RANGE',
        ruleName: holeRangeRule?.name || '公称孔径加工域校验',
        severity: 'block',
        field: 'diameter',
        suggestedValue: 6,
        message: '安装孔直径必须 >= 2mm。',
      });
    } else if (holeRangeRule?.enabled && dia > maxHoleDia) {
      results.push({
        stepId: step.stepId,
        ruleId: holeRangeRule.id,
        ruleName: holeRangeRule.name,
        severity: holeRangeRule.severity,
        field: 'diameter',
        suggestedValue: maxHoleDia,
        message: `安装孔径 Ø${dia}mm 超出允许上限 (Ø${maxHoleDia}mm)。`,
      });
    }

    if (rows < 1 || cols < 1 || rows > 8 || cols > 8) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_ARRAY_BOUNDS',
        ruleName: '阵列行列数约束',
        severity: 'block',
        field: rows < 1 || rows > 8 ? 'rows' : 'cols',
        message: '安装孔阵列行列数必须在 1 至 8 之间。',
      });
    }

    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: clearanceRule?.id || 'RULE_MIN_EDGE_CLEARANCE',
        ruleName: clearanceRule?.name || '最小边距净空安全',
        severity: 'block',
        message: '布置安装孔阵列前必须先生成基准基板。',
      });
    } else {
      const actualEdgeWall = margin - dia / 2;
      if (clearanceRule?.enabled && actualEdgeWall < minClearance) {
        const suggestedMargin = Math.ceil(dia / 2 + minClearance);
        results.push({
          stepId: step.stepId,
          ruleId: clearanceRule.id,
          ruleName: clearanceRule.name,
          severity: clearanceRule.severity,
          field: 'edgeMargin',
          suggestedValue: suggestedMargin,
          message: `孔边到基板外缘剩余壁厚仅 ${actualEdgeWall.toFixed(1)}mm，低于最小安全壁厚 ${minClearance}mm（建议孔心边距 >= ${suggestedMargin}mm）。`,
        });
      }
      if (margin * 2 >= nextPlate.width || margin * 2 >= nextPlate.height) {
        results.push({
          stepId: step.stepId,
          ruleId: clearanceRule?.id || 'RULE_MIN_EDGE_CLEARANCE',
          ruleName: clearanceRule?.name || '最小边距净空安全',
          severity: 'block',
          field: 'edgeMargin',
          suggestedValue: Math.max(10, Math.floor(Math.min(nextPlate.width, nextPlate.height) / 4)),
          message: `对称边距 2×${margin}mm 超过基板包络 (${nextPlate.width}×${nextPlate.height}mm)，孔位发生交叠或越界。`,
        });
      }
    }

    if (Number.isFinite(margin)) {
      const gm = checkGridAlignment(step.stepId, 'edgeMargin', margin, rules);
      if (gm) results.push(gm);
    }
  }

  if (step.moduleId === 'ARRAY_PCD_HOLES') {
    const dia = Number(step.params.diameter);
    const count = Math.round(Number(step.params.count));
    const pcd = Number(step.params.pcdDiameter);
    const ox = Number(step.params.offsetX);
    const oy = Number(step.params.offsetY);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    // 孔径域（复用 YAML 驱动的 RULE_HOLE_DIAMETER_RANGE，与矩形孔阵同口径）
    if (!Number.isFinite(dia) || dia < 2) {
      results.push({
        stepId: step.stepId,
        ruleId: holeRangeRule?.id || 'RULE_HOLE_DIAMETER_RANGE',
        ruleName: holeRangeRule?.name || '公称孔径加工域校验',
        severity: 'block',
        field: 'diameter',
        suggestedValue: 6,
        message: '圆周分布孔直径必须 >= 2mm。',
      });
    } else if (holeRangeRule?.enabled && dia > maxHoleDia) {
      results.push({
        stepId: step.stepId,
        ruleId: holeRangeRule.id,
        ruleName: holeRangeRule.name,
        severity: holeRangeRule.severity,
        field: 'diameter',
        suggestedValue: maxHoleDia,
        message: `圆周分布孔径 Ø${dia}mm 超出允许上限 (Ø${maxHoleDia}mm)。`,
      });
    }

    // 数量域与 PCD-孔径关系（引擎内部几何块，仿 RULE_ARRAY_BOUNDS 先例）
    if (!Number.isFinite(count) || count < 2 || count > 24) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_PCD_GEOMETRY',
        ruleName: '圆周孔阵约束',
        severity: 'block',
        field: 'count',
        suggestedValue: 6,
        message: '圆周分布孔数量必须在 2 至 24 之间（1 个孔请用中心定位主轴孔）。',
      });
    }
    if (!Number.isFinite(pcd) || (Number.isFinite(dia) && pcd <= dia)) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_PCD_GEOMETRY',
        ruleName: '圆周孔阵约束',
        severity: 'block',
        field: 'pcdDiameter',
        suggestedValue: Number.isFinite(dia) ? Math.ceil(dia + 12) : 40,
        message: '分布圆直径 (PCD) 必须大于孔直径，否则相邻孔位重合。',
      });
    }

    // 包络检查：最远孔缘 = |偏移| + R + Ø/2（轴对齐包络，保守取向）
    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: clearanceRule?.id || 'RULE_MIN_EDGE_CLEARANCE',
        ruleName: clearanceRule?.name || '最小边距净空安全',
        severity: 'block',
        message: '布置圆周孔阵前必须先生成基准基板。',
      });
    } else if (Number.isFinite(pcd) && Number.isFinite(dia) && pcd > dia) {
      const reachX = Math.abs(Number.isFinite(ox) ? ox : 0) + pcd / 2 + dia / 2;
      const reachY = Math.abs(Number.isFinite(oy) ? oy : 0) + pcd / 2 + dia / 2;
      const minWall = Math.min(nextPlate.width / 2 - reachX, nextPlate.height / 2 - reachY);
      if (clearanceRule?.enabled && minWall < minClearance) {
        const failX = nextPlate.width / 2 - reachX <= nextPlate.height / 2 - reachY;
        const suggestedPcd = Math.floor(
          2 *
            ((failX ? nextPlate.width / 2 - Math.abs(Number.isFinite(ox) ? ox : 0) : nextPlate.height / 2 - Math.abs(Number.isFinite(oy) ? oy : 0)) -
              dia / 2 -
              minClearance)
        );
        results.push({
          stepId: step.stepId,
          ruleId: clearanceRule.id,
          ruleName: clearanceRule.name,
          severity: clearanceRule.severity,
          field: 'pcdDiameter',
          suggestedValue: Math.max(dia + 4, suggestedPcd),
          message: `圆周孔阵最远孔缘距基板外廓最小净空仅 ${minWall.toFixed(1)}mm，低于最小壁厚 ${minClearance}mm（建议分布圆直径 <= ${Math.max(dia + 4, suggestedPcd)}mm）。`,
        });
      }
    }

    if (Number.isFinite(pcd)) {
      const gp = checkGridAlignment(step.stepId, 'pcdDiameter', pcd, rules);
      if (gp) results.push(gp);
    }
    if (Number.isFinite(ox)) {
      const gox = checkGridAlignment(step.stepId, 'offsetX', ox, rules);
      if (gox) results.push(gox);
    }
    if (Number.isFinite(oy)) {
      const goy = checkGridAlignment(step.stepId, 'offsetY', oy, rules);
      if (goy) results.push(goy);
    }
  }

  if (step.moduleId === 'CUT_CENTER_BORE') {
    const dia = Number(step.params.diameter);
    const ox = Number(step.params.offsetX);
    const oy = Number(step.params.offsetY);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!Number.isFinite(dia) || dia < 4) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_MIN_EDGE_CLEARANCE',
        ruleName: '主轴孔径下限校验',
        severity: 'block',
        field: 'diameter',
        suggestedValue: 20,
        message: '主轴孔径必须 >= 4mm。',
      });
    }

    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: clearanceRule?.id || 'RULE_MIN_EDGE_CLEARANCE',
        ruleName: clearanceRule?.name || '最小边距净空安全',
        severity: 'block',
        message: '切割中心主轴孔前必须先生成基准基板。',
      });
    } else if (Number.isFinite(dia)) {
      const r = dia / 2;
      const distLeft = nextPlate.width / 2 + ox - r;
      const distRight = nextPlate.width / 2 - ox - r;
      const distBottom = nextPlate.height / 2 + oy - r;
      const distTop = nextPlate.height / 2 - oy - r;
      const minWall = Math.min(distLeft, distRight, distBottom, distTop);
      if (clearanceRule?.enabled && minWall < minClearance) {
        results.push({
          stepId: step.stepId,
          ruleId: clearanceRule.id,
          ruleName: clearanceRule.name,
          severity: clearanceRule.severity,
          field: 'diameter',
          suggestedValue: Math.max(10, Math.floor(Math.min(nextPlate.width, nextPlate.height) - 2 * minClearance)),
          message: `主轴孔边缘距基板外廓最小净空仅 ${minWall.toFixed(1)}mm，违反最小壁厚 ${minClearance}mm 规则。`,
        });
      }
    }

    if (Number.isFinite(ox)) {
      const gox = checkGridAlignment(step.stepId, 'offsetX', ox, rules);
      if (gox) results.push(gox);
    }
    if (Number.isFinite(oy)) {
      const goy = checkGridAlignment(step.stepId, 'offsetY', oy, rules);
      if (goy) results.push(goy);
    }
  }

  if (step.moduleId === 'CUT_COUNTERBORE') {
    const cb = Number(step.params.counterboreDiameter);
    const pilot = Number(step.params.pilotDiameter);
    const ox = Number(step.params.offsetX);
    const oy = Number(step.params.offsetY);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    // 两径各自过孔径域（复用 YAML 驱动的 RULE_HOLE_DIAMETER_RANGE 上限）
    for (const [key, dia, min] of [
      ['counterboreDiameter', cb, 4],
      ['pilotDiameter', pilot, 2],
    ] as const) {
      if (!Number.isFinite(dia) || dia < min) {
        results.push({
          stepId: step.stepId,
          ruleId: holeRangeRule?.id || 'RULE_HOLE_DIAMETER_RANGE',
          ruleName: holeRangeRule?.name || '公称孔径加工域校验',
          severity: 'block',
          field: key,
          suggestedValue: key === 'counterboreDiameter' ? 12 : 5,
          message: `沉头孔${key === 'counterboreDiameter' ? '沉头' : '通孔'}直径必须 >= ${min}mm。`,
        });
      } else if (holeRangeRule?.enabled && dia > maxHoleDia) {
        results.push({
          stepId: step.stepId,
          ruleId: holeRangeRule.id,
          ruleName: holeRangeRule.name,
          severity: holeRangeRule.severity,
          field: key,
          suggestedValue: maxHoleDia,
          message: `沉头孔${key === 'counterboreDiameter' ? '沉头' : '通孔'}径 Ø${dia}mm 超出允许上限 (Ø${maxHoleDia}mm)。`,
        });
      }
    }

    // 径序约束（引擎内部几何块）：沉头径必须大于通孔径
    if (Number.isFinite(cb) && Number.isFinite(pilot) && cb <= pilot) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_COUNTERBORE_GEOMETRY',
        ruleName: '沉头孔几何约束',
        severity: 'block',
        field: 'counterboreDiameter',
        suggestedValue: Math.ceil(pilot + 8),
        message: `沉头径 Ø${cb}mm 必须大于通孔径 Ø${pilot}mm（否则退化为普通通孔）。`,
      });
    }

    // 位置净空按大径（沉头面）四向检查，与主轴孔同口径
    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: clearanceRule?.id || 'RULE_MIN_EDGE_CLEARANCE',
        ruleName: clearanceRule?.name || '最小边距净空安全',
        severity: 'block',
        message: '打沉头孔前必须先生成基准基板。',
      });
    } else if (Number.isFinite(cb)) {
      const r = cb / 2;
      const distLeft = nextPlate.width / 2 + ox - r;
      const distRight = nextPlate.width / 2 - ox - r;
      const distBottom = nextPlate.height / 2 + oy - r;
      const distTop = nextPlate.height / 2 - oy - r;
      const minWall = Math.min(distLeft, distRight, distBottom, distTop);
      if (clearanceRule?.enabled && minWall < minClearance) {
        results.push({
          stepId: step.stepId,
          ruleId: clearanceRule.id,
          ruleName: clearanceRule.name,
          severity: clearanceRule.severity,
          field: 'counterboreDiameter',
          message: `沉头面边缘距基板外廓最小净空仅 ${minWall.toFixed(1)}mm，违反最小壁厚 ${minClearance}mm 规则。`,
        });
      }
    }

    if (Number.isFinite(ox)) {
      const gox = checkGridAlignment(step.stepId, 'offsetX', ox, rules);
      if (gox) results.push(gox);
    }
    if (Number.isFinite(oy)) {
      const goy = checkGridAlignment(step.stepId, 'offsetY', oy, rules);
      if (goy) results.push(goy);
    }
  }

  if (step.moduleId === 'CUT_KEYWAY_SLOT') {
    const length = Number(step.params.length);
    const width = Number(step.params.width);
    const ox = Number(step.params.offsetX);
    const oy = Number(step.params.offsetY);
    const orientation = step.params.orientation === 'vertical' ? 'vertical' : 'horizontal';
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!Number.isFinite(length) || !Number.isFinite(width) || length < width || width < 3) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_SLOT_GEOMETRY',
        ruleName: '腰形槽几何约束',
        severity: 'block',
        field: 'length',
        message: '腰形槽长度必须大于等于槽宽，且槽宽至少 3mm。',
      });
    }

    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: clearanceRule?.id || 'RULE_MIN_EDGE_CLEARANCE',
        ruleName: clearanceRule?.name || '最小边距净空安全',
        severity: 'block',
        message: '切割定位长槽前必须先生成基准基板。',
      });
    } else if (Number.isFinite(length) && Number.isFinite(width)) {
      const spanX = orientation === 'horizontal' ? length / 2 : width / 2;
      const spanY = orientation === 'horizontal' ? width / 2 : length / 2;
      const minWall = Math.min(
        nextPlate.width / 2 + ox - spanX,
        nextPlate.width / 2 - ox - spanX,
        nextPlate.height / 2 + oy - spanY,
        nextPlate.height / 2 - oy - spanY
      );
      if (clearanceRule?.enabled && minWall < minClearance) {
        results.push({
          stepId: step.stepId,
          ruleId: clearanceRule.id,
          ruleName: clearanceRule.name,
          severity: clearanceRule.severity,
          field: 'length',
          message: `腰形槽边缘距基板边界净空仅 ${minWall.toFixed(1)}mm，低于最小安全壁厚 ${minClearance}mm。`,
        });
      }
    }
  }

  if (step.moduleId === 'CUT_RECT_POCKET') {
    const w = Number(step.params.width);
    const h = Number(step.params.height);
    const ox = Number(step.params.offsetX);
    const oy = Number(step.params.offsetY);
    const layerCheck = checkLayerName(step.params.layer, step.stepId, rules);
    if (layerCheck) results.push(layerCheck);

    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 5 || h < 5) {
      results.push({
        stepId: step.stepId,
        ruleId: 'RULE_POCKET_GEOMETRY',
        ruleName: '口袋腔几何约束',
        severity: 'block',
        field: w < 5 ? 'width' : 'height',
        suggestedValue: 20,
        message: '口袋腔宽与高必须为 >= 5mm 的有效数值。',
      });
    }

    if (!nextPlate) {
      results.push({
        stepId: step.stepId,
        ruleId: clearanceRule?.id || 'RULE_MIN_EDGE_CLEARANCE',
        ruleName: clearanceRule?.name || '最小边距净空安全',
        severity: 'block',
        message: '切削口袋腔前必须先生成基准基板。',
      });
    } else if (Number.isFinite(w) && Number.isFinite(h)) {
      const minWall = Math.min(
        nextPlate.width / 2 + ox - w / 2,
        nextPlate.width / 2 - ox - w / 2,
        nextPlate.height / 2 + oy - h / 2,
        nextPlate.height / 2 - oy - h / 2
      );
      if (clearanceRule?.enabled && minWall < minClearance) {
        results.push({
          stepId: step.stepId,
          ruleId: clearanceRule.id,
          ruleName: clearanceRule.name,
          severity: clearanceRule.severity,
          field: 'width',
          message: `口袋腔边缘距基板边界净空仅 ${minWall.toFixed(1)}mm，低于最小安全壁厚 ${minClearance}mm。`,
        });
      }
    }

    if (Number.isFinite(ox)) {
      const gox = checkGridAlignment(step.stepId, 'offsetX', ox, rules);
      if (gox) results.push(gox);
    }
    if (Number.isFinite(oy)) {
      const goy = checkGridAlignment(step.stepId, 'offsetY', oy, rules);
      if (goy) results.push(goy);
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
        message: '必须先生成基准基板轮廓，方可挂接基准中心线或外廓尺寸标注。',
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
  const existingPlate = findLatestPlate(currentDoc.entities);
  let virtualPlate: { width: number; height: number; cornerRadius: number } | null = existingPlate
    ? {
        width: existingPlate.width,
        height: existingPlate.height,
        cornerRadius: existingPlate.cornerRadius,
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

  const latestPlate = findLatestPlate(doc.entities);
  const virtualPlate = latestPlate
    ? {
        width: latestPlate.width,
        height: latestPlate.height,
        cornerRadius: latestPlate.cornerRadius,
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
  const snap = (v: number) => (gridStep > 0 ? applyGridSnap(v, gridStep) : v);

  const nextDoc = cloneDocumentState(doc);
  let lispCommand = '';
  let summary = '';

  if (step.moduleId === 'CREATE_LAYER') {
    const layerName = String(step.params.layerName || 'CAD_OUTLINE').trim();
    const lineType = (step.params.lineType as CadLayer['lineType']) || 'CONTINUOUS';
    const color = String(step.params.color || '#F8FAFC');
    const idx = nextDoc.layers.findIndex((l) => l.name === layerName);
    if (idx >= 0) {
      nextDoc.layers[idx] = { ...nextDoc.layers[idx], lineType, color };
    } else {
      nextDoc.layers.push({ name: layerName, lineType, color, visible: true });
    }
    lispCommand = `(command "_-LAYER" "_M" "${layerName}" "_LT" "${lineType}" "${layerName}" "")`;
    summary = `初始化标准图层 ${layerName} (${lineType})`;
  }

  if (step.moduleId === 'DRAW_BASE_PLATE') {
    const width = snap(Number(step.params.width));
    const height = snap(Number(step.params.height));
    const layer = String(step.params.layer || 'CAD_OUTLINE');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer);
    const x1 = -width / 2;
    const y1 = -height / 2;
    const x2 = width / 2;
    const y2 = height / 2;

    const plate: CadPlateEntity = {
      id: `plate_${step.stepId}`,
      kind: 'plate',
      layer,
      x: x1,
      y: y1,
      width,
      height,
      cornerRadius: 0,
      sourceStepId: step.stepId,
    };
    nextDoc.entities.push(plate);
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_RECTANG" "${x1},${y1}" "${x2},${y2}")`;
    summary = `生成对称矩形基板 ${width}×${height}mm`;
  }

  if (step.moduleId === 'ADD_CORNER_FILLET') {
    const radius = snap(Number(step.params.radius));
    for (let i = nextDoc.entities.length - 1; i >= 0; i--) {
      if (nextDoc.entities[i].kind === 'plate') {
        const target = nextDoc.entities[i] as CadPlateEntity;
        target.cornerRadius = radius;
        lispCommand = `(command "_FILLET" "_R" ${radius} "_FILLET" "_P" (entlast))`;
        summary = `基板四角倒圆 R${radius}mm`;
        break;
      }
    }
  }

  if (step.moduleId === 'ARRAY_MOUNTING_HOLES') {
    const plate = findLatestPlate(nextDoc.entities);
    if (plate) {
      const diameter = Number(step.params.diameter);
      const margin = snap(Number(step.params.edgeMargin));
      const rows = Math.round(Number(step.params.rows));
      const cols = Math.round(Number(step.params.cols));
      const layer = String(step.params.layer || 'CAD_HOLES');
      nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#38BDF8');

      const minX = -plate.width / 2 + margin;
      const maxX = plate.width / 2 - margin;
      const minY = -plate.height / 2 + margin;
      const maxY = plate.height / 2 - margin;

      const coords: Array<{ x: number; y: number }> = [];
      for (let r = 0; r < rows; r++) {
        const y = rows === 1 ? 0 : minY + (r * (maxY - minY)) / (rows - 1);
        for (let c = 0; c < cols; c++) {
          const x = cols === 1 ? 0 : minX + (c * (maxX - minX)) / (cols - 1);
          coords.push({ x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) });
        }
      }

      coords.forEach((pt, idx) => {
        nextDoc.entities.push({
          id: `hole_${step.stepId}_${idx}`,
          kind: 'circle',
          layer,
          cx: pt.x,
          cy: pt.y,
          diameter,
          role: 'mounting_hole',
          sourceStepId: step.stepId,
        });
      });

      const circleCmds = coords
        .map((pt) => `(command "_CIRCLE" "${pt.x},${pt.y}" ${diameter / 2})`)
        .join(' ');
      lispCommand = `(command "_-LAYER" "_S" "${layer}" "") ${circleCmds}`;
      summary = `阵列生成 ${coords.length} 个 Ø${diameter}mm 安装孔 (${rows}×${cols})`;
    }
  }

  if (step.moduleId === 'ARRAY_PCD_HOLES') {
    const plate = findLatestPlate(nextDoc.entities);
    if (plate) {
      const diameter = Number(step.params.diameter);
      const count = Math.round(Number(step.params.count));
      const pcd = snap(Number(step.params.pcdDiameter));
      const ox = snap(Number(step.params.offsetX));
      const oy = snap(Number(step.params.offsetY));
      const layer = String(step.params.layer || 'CAD_HOLES');
      nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#38BDF8');

      // 孔位角度 2π/N 精确均分，起始角 +X 轴；坐标三角函数闭式计算后定点化
      const radius = pcd / 2;
      const coords: Array<{ x: number; y: number }> = [];
      for (let k = 0; k < count; k++) {
        const angle = (k * 2 * Math.PI) / count;
        coords.push({
          x: Number((ox + radius * Math.cos(angle)).toFixed(2)),
          y: Number((oy + radius * Math.sin(angle)).toFixed(2)),
        });
      }

      coords.forEach((pt, idx) => {
        nextDoc.entities.push({
          id: `pcd_${step.stepId}_${idx}`,
          kind: 'circle',
          layer,
          cx: pt.x,
          cy: pt.y,
          diameter,
          role: 'mounting_hole',
          sourceStepId: step.stepId,
        });
      });

      const circleCmds = coords
        .map((pt) => `(command "_CIRCLE" "${pt.x},${pt.y}" ${diameter / 2})`)
        .join(' ');
      lispCommand = `(command "_-LAYER" "_S" "${layer}" "") ${circleCmds}`;
      summary = `圆周均布 ${count} 个 Ø${diameter}mm 孔 @ 分布圆 Ø${pcd}mm @ (${ox}, ${oy})`;
    }
  }

  if (step.moduleId === 'CUT_CENTER_BORE') {
    const diameter = Number(step.params.diameter);
    const ox = snap(Number(step.params.offsetX));
    const oy = snap(Number(step.params.offsetY));
    const layer = String(step.params.layer || 'CAD_HOLES');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#38BDF8');

    nextDoc.entities.push({
      id: `bore_${step.stepId}`,
      kind: 'circle',
      layer,
      cx: ox,
      cy: oy,
      diameter,
      role: 'center_bore',
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_CIRCLE" "${ox},${oy}" ${diameter / 2})`;
    summary = `生成主轴定位孔 Ø${diameter}mm @ (${ox}, ${oy})`;
  }

  if (step.moduleId === 'CUT_COUNTERBORE') {
    const cbDia = Number(step.params.counterboreDiameter);
    const pilotDia = Number(step.params.pilotDiameter);
    const ox = snap(Number(step.params.offsetX));
    const oy = snap(Number(step.params.offsetY));
    const layer = String(step.params.layer || 'CAD_HOLES');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#38BDF8');

    // 沉头孔 = 同心双圆（2D 图纸惯例）：大径沉头面 + 小径通孔
    nextDoc.entities.push({
      id: `cbface_${step.stepId}`,
      kind: 'circle',
      layer,
      cx: ox,
      cy: oy,
      diameter: cbDia,
      role: 'counterbore_face',
      sourceStepId: step.stepId,
    });
    nextDoc.entities.push({
      id: `cbpilot_${step.stepId}`,
      kind: 'circle',
      layer,
      cx: ox,
      cy: oy,
      diameter: pilotDia,
      role: 'counterbore_pilot',
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "") (command "_CIRCLE" "${ox},${oy}" ${cbDia / 2}) (command "_CIRCLE" "${ox},${oy}" ${pilotDia / 2})`;
    summary = `生成沉头孔：沉头 Ø${cbDia}mm + 通孔 Ø${pilotDia}mm @ (${ox}, ${oy})`;
  }

  if (step.moduleId === 'CUT_KEYWAY_SLOT') {
    const length = snap(Number(step.params.length));
    const width = snap(Number(step.params.width));
    const ox = snap(Number(step.params.offsetX));
    const oy = snap(Number(step.params.offsetY));
    const orientation = step.params.orientation === 'vertical' ? 'vertical' : 'horizontal';
    const layer = String(step.params.layer || 'CAD_SLOTS');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#2DD4BF');

    nextDoc.entities.push({
      id: `slot_${step.stepId}`,
      kind: 'slot',
      layer,
      cx: ox,
      cy: oy,
      length,
      width,
      orientation,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_RECTANG" "${ox - length / 2},${oy - width / 2}" "${ox + length / 2},${oy + width / 2}")`;
    summary = `生成 ${length}×${width}mm ${orientation === 'horizontal' ? '水平' : '垂直'}腰形槽`;
  }

  if (step.moduleId === 'CUT_RECT_POCKET') {
    const width = snap(Number(step.params.width));
    const height = snap(Number(step.params.height));
    const ox = snap(Number(step.params.offsetX));
    const oy = snap(Number(step.params.offsetY));
    const layer = String(step.params.layer || 'CAD_SLOTS');
    nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#2DD4BF');

    nextDoc.entities.push({
      id: `pocket_${step.stepId}`,
      kind: 'pocket',
      layer,
      x: ox - width / 2,
      y: oy - height / 2,
      width,
      height,
      sourceStepId: step.stepId,
    });
    lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_RECTANG" "${ox - width / 2},${oy - height / 2}" "${ox + width / 2},${oy + height / 2}")`;
    summary = `切削 ${width}×${height}mm 矩形口袋腔 @ (${ox}, ${oy})`;
  }

  if (step.moduleId === 'ADD_CENTERLINES') {
    const plate = findLatestPlate(nextDoc.entities);
    if (plate) {
      const overhang = Number(step.params.overhang || 12);
      const layer = String(step.params.layer || 'CAD_CENTER');
      nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CENTER', '#FB7185');
      const hw = plate.width / 2 + overhang;
      const hh = plate.height / 2 + overhang;

      nextDoc.entities.push(
        {
          id: `cl_h_${step.stepId}`,
          kind: 'centerline',
          layer,
          x1: -hw,
          y1: 0,
          x2: hw,
          y2: 0,
          sourceStepId: step.stepId,
        },
        {
          id: `cl_v_${step.stepId}`,
          kind: 'centerline',
          layer,
          x1: 0,
          y1: -hh,
          x2: 0,
          y2: hh,
          sourceStepId: step.stepId,
        }
      );
      lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_LINE" "${-hw},0" "${hw},0" "" "_LINE" "0,${-hh}" "0,${hh}" "")`;
      summary = `生成双向对称中心线 (外延 ${overhang}mm)`;
    }
  }

  if (step.moduleId === 'ADD_LINEAR_DIMENSION') {
    const plate = findLatestPlate(nextDoc.entities);
    if (plate) {
      const axis = step.params.axis === 'vertical' ? 'vertical' : 'horizontal';
      const offset = Number(step.params.offset || 24);
      const layer = String(step.params.layer || 'CAD_DIM');
      nextDoc.layers = ensureLayer(nextDoc.layers, layer, 'CONTINUOUS', '#FBBF24');

      if (axis === 'horizontal') {
        const x1 = -plate.width / 2;
        const x2 = plate.width / 2;
        const y = -plate.height / 2;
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
          label: `${plate.width} mm`,
          sourceStepId: step.stepId,
        });
        lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_DIMLINEAR" "${x1},${y}" "${x2},${y}" "0,${y - offset}")`;
        summary = `标注水平外廓尺寸 ${plate.width} mm`;
      } else {
        const y1 = -plate.height / 2;
        const y2 = plate.height / 2;
        const x = plate.width / 2;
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
          label: `${plate.height} mm`,
          sourceStepId: step.stepId,
        });
        lispCommand = `(command "_-LAYER" "_S" "${layer}" "" "_DIMLINEAR" "${x},${y1}" "${x},${y2}" "${x + offset},0")`;
        summary = `标注垂直外廓尺寸 ${plate.height} mm`;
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

  for (const step of steps) {
    if (!step.enabled) continue;
    if (currentDoc.executedStepIds.includes(step.stepId)) {
      executedStepIds.push(step.stepId);
      continue;
    }

    const res = executePlanStep(currentDoc, step, rules, timestamp);
    checksByStep[step.stepId] = res.checks;

    if (!res.executed) {
      blockedStepId = step.stepId;
      break;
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
