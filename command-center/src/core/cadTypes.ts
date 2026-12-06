export type CadModuleCategory = 'layer' | 'process' | 'annotation';

export type CadModuleId =
  | 'CREATE_LAYER'
  | 'DRAW_PROCESS_TANK'
  | 'DRAW_ROUND_TANK'
  | 'DRAW_PROCESS_LINE'
  | 'DRAW_SITE_BOUNDARY'
  | 'DRAW_ROAD'
  | 'ADD_NORTH_ARROW'
  | 'ADD_TEXT_NOTE'
  | 'ADD_ELEVATION_MARK'
  | 'ADD_CENTERLINES'
  | 'ADD_LINEAR_DIMENSION';

export interface ParameterOption {
  label: string;
  value: string;
}

export interface ParameterSchema {
  key: string;
  label: string;
  type: 'number' | 'string' | 'select';
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: ParameterOption[];
  defaultValue: string | number;
  description: string;
}

export interface CadModuleDefinition {
  id: CadModuleId;
  name: string;
  category: CadModuleCategory;
  summary: string;
  deterministicGuarantee: string;
  targetLayerDefault: string;
  parameters: ParameterSchema[];
}

export type RuleSeverity = 'block' | 'warn';

export interface DeterministicRule {
  id: string;
  name: string;
  description: string;
  category: string;
  enabled: boolean;
  severity: RuleSeverity;
  thresholdLabel?: string;
  thresholdValue?: number;
  thresholdUnit?: string;
  thresholdMin?: number;
  thresholdMax?: number;
  thresholdStep?: number;
  stringPrefix?: string;
  /** 规则出处登记（主仓口径：severity 词表 + source 溯源） */
  source?: string;
}

export type StepExecutionStatus = 'pending' | 'validated' | 'blocked' | 'executed';

export interface PlanStep {
  stepId: string;
  moduleId: CadModuleId;
  rationale: string;
  enabled: boolean;
  params: Record<string, string | number>;
  status: StepExecutionStatus;
}

export interface RuleCheckResult {
  stepId: string;
  ruleId: string;
  ruleName: string;
  severity: 'pass' | 'warn' | 'block';
  message: string;
  field?: string;
  suggestedValue?: string | number;
}

export interface CadLayer {
  name: string;
  color: string;
  lineType: 'CONTINUOUS' | 'CENTER' | 'DASHED';
  visible: boolean;
}

export interface CadPlateEntity {
  id: string;
  kind: 'plate';
  layer: string;
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
  sourceStepId: string;
}

export interface CadCircleEntity {
  id: string;
  kind: 'circle';
  layer: string;
  cx: number;
  cy: number;
  diameter: number;
  /** 沉头孔=同心双圆复合：counterbore_face 大径沉头 / counterbore_pilot 小径通孔（M-H/H3）；
   *  tank=圆池构筑物（M-L）；imported=dxf2ir 装载 CIRCLE 的实际取值（无角色语义） */
  role: 'mounting_hole' | 'center_bore' | 'counterbore_face' | 'counterbore_pilot' | 'tank' | 'imported';
  sourceStepId: string;
}

export interface CadSlotEntity {
  id: string;
  kind: 'slot';
  layer: string;
  cx: number;
  cy: number;
  length: number;
  width: number;
  orientation: 'horizontal' | 'vertical';
  sourceStepId: string;
}

/** 矩形减料口袋腔（M-H/H2）：铣削特征层上的锐角矩形轮廓，与 plate 同形（x/y=左下角）但语义为减料 */
export interface CadPocketEntity {
  id: string;
  kind: 'pocket';
  layer: string;
  x: number;
  y: number;
  width: number;
  height: number;
  sourceStepId: string;
}

export interface CadCenterlineEntity {
  id: string;
  kind: 'centerline';
  layer: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  sourceStepId: string;
}

/** 单行文本注释（M-I/I1）：x/y=插入点（基线左端），height=字高（图形单位），content 非空。
 *  工艺流程图的构筑物名称/编号/水质指标全靠它表达。 */
export interface CadTextEntity {
  id: string;
  kind: 'text';
  layer: string;
  x: number;
  y: number;
  height: number;
  content: string;
  sourceStepId: string;
}

/** 通用直线段（M-I/I1）：管线原语（CAD_PIPE 层）等；centerline 是 CENTER 线型的线类特例 */
export interface CadLineEntity {
  id: string;
  kind: 'line';
  layer: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  sourceStepId: string;
}

/** 实心三角箭头（M-J/J1）：x/y=尖端点，size=底边长，direction=尖端朝向。
 *  工艺管线流向箭头（正三角）与高程标高符号 ▽（倒三角）共用此原语。 */
export interface CadArrowEntity {
  id: string;
  kind: 'arrow';
  layer: string;
  x: number;
  y: number;
  size: number;
  direction: 'up' | 'down' | 'left' | 'right';
  sourceStepId: string;
}

export interface CadDimensionEntity {
  id: string;
  kind: 'dimension';
  layer: string;
  axis: 'horizontal' | 'vertical';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  offset: number;
  label: string;
  sourceStepId: string;
}

export type CadEntity =
  | CadPlateEntity
  | CadCircleEntity
  | CadSlotEntity
  | CadPocketEntity
  | CadCenterlineEntity
  | CadLineEntity
  | CadTextEntity
  | CadArrowEntity
  | CadDimensionEntity;

export interface CadCommandEntry {
  id: string;
  stepId: string;
  moduleId: CadModuleId;
  lispCommand: string;
  summary: string;
  executedAt: string;
}

export interface CadDocumentState {
  layers: CadLayer[];
  entities: CadEntity[];
  commandLog: CadCommandEntry[];
  executedStepIds: string[];
}

export interface ExecutionAuditRecord {
  id: string;
  timestamp: string;
  mode: 'single' | 'batch';
  executedModules: string[];
  ruleBlocks: number;
  ruleWarnings: number;
  entityCountAfter: number;
  status: 'committed' | 'rejected';
  summary: string;
  snapshotBefore: CadDocumentState;
  /** 执行时生效规则集内容指纹（canonical JSON sha256）——产物 → 规则快照追溯链 */
  rulesDigest?: string;
  /** K4：执行时的对象名映射（stepId → 对象名，planLinks.objectNamesOfPlan）——改图单按对象配对 */
  objects?: Record<string, string>;
}

export interface CadPreset {
  id: string;
  title: string;
  domain: string;
  prompt: string;
  steps: Omit<PlanStep, 'stepId' | 'status'>[];
}
