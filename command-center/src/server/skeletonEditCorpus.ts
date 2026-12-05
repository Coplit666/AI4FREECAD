/**
 * skeletonEditCorpus —— M-K/K1 确定性编辑解析器的黄金语料库。
 *
 * 每条用例 = 基础计划 + 编辑提示 + 期望结果（applied / refused / null）。
 * applied 用 overrides / remove / insertAfter 表达"基础计划改成什么样"，
 * 逐条钉住 stepId（未动步骤必须保持）+ moduleId + params（重连与编号顺延一并钉住）。
 *
 * 负例三类：目标不存在 / 歧义 / 无变化；另有"非编辑句式必须返回 null"与
 * "编辑句式不得被创建骨架直出"（runner 反查 parseSkeletonPlan）。
 */
import { CAD_PRESETS } from '../core/cadCatalog';
import { PlanStep } from '../core/cadTypes';
import type { EditOpKind, EditRefusalReason } from './skeletonEditor';

export interface EditStepSpec {
  stepId: string;
  moduleId: string;
  params: Record<string, string | number>;
}

export type EditExpect =
  | {
      kind: 'applied';
      /** 基础计划上按 stepId 覆盖的参数 */
      overrides?: Record<string, Record<string, string | number>>;
      /** 从基础计划里删掉的 stepId */
      remove?: string[];
      /** 在某步之后插入的新步（顺序敏感） */
      insertAfter?: { after: string; steps: EditStepSpec[] };
      /** 期望告警条数 */
      warnings?: number;
      /** 期望告警里必须出现的片段 */
      warningMatch?: string;
      /** 期望出现的操作类型 */
      opKinds?: EditOpKind[];
    }
  | { kind: 'refused'; reason: EditRefusalReason; candidates?: string[] }
  | { kind: 'null' };

export interface EditCorpusCase {
  id: string;
  base: PlanStep[];
  prompt: string;
  expect: EditExpect;
  note: string;
}

// ---- 基础计划 ----

function stepsOfPreset(id: string): PlanStep[] {
  const preset = CAD_PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error(`预设不存在：${id}`);
  return preset.steps.map((s, i) => ({
    ...s,
    stepId: `step_${i + 1}`,
    status: 'pending' as const,
  }));
}

/** PFD 预设（7 池 + 6 管线 + 1 注释），step_1…step_14 */
export const PFD_BASE = stepsOfPreset('chemical-wastewater-pfd');
/** 高程预设（4 池 + 4 标高 + 3 跌落线），step_1…step_11 */
export const PROFILE_BASE = stepsOfPreset('chemical-wastewater-hydraulic-profile');

/** 非序列计划：两池之间的管线端点不是边到边（编辑时只告警、不重连） */
export const FOREIGN_BASE: PlanStep[] = [
  {
    stepId: 'step_1',
    moduleId: 'DRAW_PROCESS_TANK',
    rationale: '①调节池',
    enabled: true,
    params: { width: 6000, height: 4000, label: '①调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK' },
    status: 'pending',
  },
  {
    stepId: 'step_2',
    moduleId: 'DRAW_PROCESS_LINE',
    rationale: '独立管线段',
    enabled: true,
    params: { x1: 3000, y1: 0, x2: 9000, y2: 0, layer: 'CAD_PIPE' },
    status: 'pending',
  },
  {
    stepId: 'step_3',
    moduleId: 'DRAW_PROCESS_TANK',
    rationale: '②二沉池',
    enabled: true,
    params: { width: 6000, height: 4000, label: '②二沉池', labelHeight: 300, offsetX: 9000, offsetY: 0, layer: 'CAD_TANK' },
    status: 'pending',
  },
];

/** 重名计划：两个二沉池（歧义裁决用） */
export const DUP_BASE: PlanStep[] = [
  FOREIGN_BASE[0],
  {
    stepId: 'step_2',
    moduleId: 'DRAW_PROCESS_LINE',
    rationale: '①调节池 → ②二沉池',
    enabled: true,
    params: { x1: 3000, y1: 0, x2: 6000, y2: 0, layer: 'CAD_PIPE' },
    status: 'pending',
  },
  FOREIGN_BASE[2],
  {
    stepId: 'step_4',
    moduleId: 'DRAW_PROCESS_LINE',
    rationale: '②二沉池 → ③二沉池',
    enabled: true,
    params: { x1: 12000, y1: 0, x2: 15000, y2: 0, layer: 'CAD_PIPE' },
    status: 'pending',
  },
  {
    stepId: 'step_5',
    moduleId: 'DRAW_PROCESS_TANK',
    rationale: '③二沉池',
    enabled: true,
    params: { width: 6000, height: 4000, label: '③二沉池', labelHeight: 300, offsetX: 18000, offsetY: 0, layer: 'CAD_TANK' },
    status: 'pending',
  },
];

export const EMPTY_BASE: PlanStep[] = [];

/** 圆池序列（M-L）：①调节池（矩形）→ ②二沉池（圆池 Ø6000）→ ③排放口（矩形） */
export const ROUND_BASE: PlanStep[] = [
  {
    stepId: 'step_1',
    moduleId: 'DRAW_PROCESS_TANK',
    rationale: '①调节池',
    enabled: true,
    params: { width: 6000, height: 4000, label: '①调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK' },
    status: 'pending',
  },
  {
    stepId: 'step_2',
    moduleId: 'DRAW_PROCESS_LINE',
    rationale: '①调节池 → ②二沉池',
    enabled: true,
    params: { x1: 3000, y1: 0, x2: 12000, y2: 0, layer: 'CAD_PIPE' },
    status: 'pending',
  },
  {
    stepId: 'step_3',
    moduleId: 'DRAW_ROUND_TANK',
    rationale: '②二沉池（圆池）',
    enabled: true,
    params: { diameter: 6000, label: '②二沉池', labelHeight: 300, offsetX: 15000, offsetY: 0, layer: 'CAD_TANK' },
    status: 'pending',
  },
  {
    stepId: 'step_4',
    moduleId: 'DRAW_PROCESS_LINE',
    rationale: '②二沉池 → ③排放口',
    enabled: true,
    params: { x1: 18000, y1: 0, x2: 21000, y2: 0, layer: 'CAD_PIPE' },
    status: 'pending',
  },
  {
    stepId: 'step_5',
    moduleId: 'DRAW_PROCESS_TANK',
    rationale: '③排放口',
    enabled: true,
    params: { width: 6000, height: 4000, label: '③排放口', labelHeight: 300, offsetX: 24000, offsetY: 0, layer: 'CAD_TANK' },
    status: 'pending',
  },
];

// ---- 语料本体 ----

export const SKELETON_EDIT_CORPUS: EditCorpusCase[] = [
  {
    id: 'K1-01',
    base: PFD_BASE,
    prompt: '把调节池的宽度改成 8000',
    expect: {
      kind: 'applied',
      overrides: { step_1: { width: 8000 }, step_2: { x1: 4000 } },
      opKinds: ['resize', 'relink'],
    },
    note: '改宽（图形单位直通）+ 相邻管线按新池缘重连（x1 3000→4000）',
  },
  {
    id: 'K1-02',
    base: PFD_BASE,
    prompt: '二沉池宽度改为 10m',
    expect: {
      kind: 'applied',
      overrides: {
        step_11: { width: 10000 },
        step_10: { x2: 40000 },
        step_12: { x1: 50000 },
      },
      opKinds: ['resize', 'relink'],
    },
    note: '米单位 ×1000（10m → 10000）+ 前后两条连接线同时重连',
  },
  {
    id: 'K1-03',
    base: PFD_BASE,
    prompt: '把调节池高度改成 5000',
    expect: { kind: 'applied', overrides: { step_1: { height: 5000 } }, opKinds: ['resize'] },
    note: '改高：池心 Y 不变 → 连接线端点不变，不产生重连 op',
  },
  {
    id: 'K1-04',
    base: PROFILE_BASE,
    prompt: '把二沉池标高改成 EL+3.80',
    expect: {
      kind: 'applied',
      overrides: { step_9: { y2: 3800 }, step_10: { offsetY: 3800 }, step_11: { value: 3.8 } },
      opKinds: ['elevation', 'relink'],
    },
    note: '改标高：池心 Y=EL×1000 + 其后标高步 value + 上游跌落线端点重连',
  },
  {
    id: 'K1-05',
    base: PFD_BASE,
    prompt: '把中和反应池改名为中和池',
    expect: { kind: 'applied', overrides: { step_3: { label: '②中和池' } }, opKinds: ['relabel'] },
    note: '改名保留 ① 编号前缀',
  },
  {
    id: 'K1-06',
    base: PFD_BASE,
    prompt: '把二沉池右移 2000',
    expect: {
      kind: 'applied',
      overrides: { step_11: { offsetX: 47000 }, step_10: { x2: 44000 }, step_12: { x1: 50000 } },
      opKinds: ['relocate', 'relink'],
    },
    note: '方向移位 + 前后连接线重连',
  },
  {
    id: 'K1-07',
    base: PFD_BASE,
    prompt: '把二沉池移到 (63000,0)',
    expect: {
      kind: 'applied',
      overrides: {
        step_11: { offsetX: 63000, offsetY: 0 },
        step_10: { x2: 60000 },
        // 移到下游池右侧后，⑥→⑦ 变成右→左：主导轴法给出 ⑥左缘 60000 → ⑦右缘 57000（旧公式会给出穿越两池的 66000→51000）
        step_12: { x1: 60000, x2: 57000 },
      },
      opKinds: ['relocate', 'relink'],
    },
    note: '绝对坐标移位（池心口径）+ 方向感知重连（右→左链路端点落在相邻池缘）',
  },
  {
    id: 'K1-08',
    base: PFD_BASE,
    prompt: '删除调节池',
    expect: {
      kind: 'applied',
      remove: ['step_1', 'step_2'],
      overrides: {
        step_3: { label: '①中和反应池' },
        step_5: { label: '②混凝沉淀池' },
        step_7: { label: '③水解酸化池' },
        step_9: { label: '④接触氧化池' },
        step_11: { label: '⑤二沉池' },
        step_13: { label: '⑥排放口' },
      },
      opKinds: ['delete', 'renumber'],
    },
    note: '删首池：连带删下游连接线（无上游则不补连）+ 编号顺延',
  },
  {
    id: 'K1-09',
    base: PFD_BASE,
    prompt: '删除混凝沉淀池',
    expect: {
      kind: 'applied',
      remove: ['step_4', 'step_5', 'step_6'],
      insertAfter: {
        after: 'step_3',
        steps: [
          {
            stepId: 'edit_link_1',
            moduleId: 'DRAW_PROCESS_LINE',
            params: { x1: 12000, y1: 0, x2: 24000, y2: 0, layer: 'CAD_PIPE' },
          },
        ],
      },
      overrides: {
        step_7: { label: '③水解酸化池' },
        step_9: { label: '④接触氧化池' },
        step_11: { label: '⑤二沉池' },
        step_13: { label: '⑥排放口' },
      },
      opKinds: ['insert', 'delete', 'renumber'],
    },
    note: '删中池：删池 + 两侧连接线，前后皆有池则补一条直连 + 编号顺延',
  },
  {
    id: 'K1-10',
    base: PFD_BASE,
    prompt: '删除排放口',
    expect: { kind: 'applied', remove: ['step_12', 'step_13'], opKinds: ['delete'] },
    note: '删尾池：连带删上游连接线（无下游则不补连），编号不变',
  },
  {
    id: 'K1-11',
    base: PFD_BASE,
    prompt: '在混凝沉淀池后面加一个臭氧氧化池',
    expect: {
      kind: 'applied',
      insertAfter: {
        after: 'step_6',
        steps: [
          {
            stepId: 'edit_tank_1',
            moduleId: 'DRAW_PROCESS_TANK',
            params: {
              width: 6000,
              height: 4000,
              label: '④臭氧氧化池',
              labelHeight: 300,
              offsetX: 27000,
              offsetY: 0,
              layer: 'CAD_TANK',
            },
          },
          {
            stepId: 'edit_link_1',
            moduleId: 'DRAW_PROCESS_LINE',
            params: { x1: 30000, y1: 0, x2: 33000, y2: 0, layer: 'CAD_PIPE' },
          },
        ],
      },
      overrides: {
        step_8: { x1: 39000, x2: 42000 },
        step_7: { offsetX: 36000, label: '⑤水解酸化池' },
        step_9: { offsetX: 45000, label: '⑥接触氧化池' },
        step_10: { x1: 48000, x2: 51000 },
        step_11: { offsetX: 54000, label: '⑦二沉池' },
        step_12: { x1: 57000, x2: 60000 },
        step_13: { offsetX: 63000, label: '⑧排放口' },
      },
      opKinds: ['relocate', 'relink', 'insert', 'renumber'],
    },
    note: '插入指定位置：原直连复用为"上游→新池"，新池→下游另起一条；后续池整体右移并重连 + 编号顺延',
  },
  {
    id: 'K1-12',
    base: PFD_BASE,
    prompt: '加一个 8000x5000 的消毒池',
    expect: {
      kind: 'applied',
      insertAfter: {
        after: 'step_13',
        steps: [
          {
            stepId: 'edit_link_1',
            moduleId: 'DRAW_PROCESS_LINE',
            params: { x1: 57000, y1: 0, x2: 60000, y2: 0, layer: 'CAD_PIPE' },
          },
          {
            stepId: 'edit_tank_1',
            moduleId: 'DRAW_PROCESS_TANK',
            params: {
              width: 8000,
              height: 5000,
              label: '⑧消毒池',
              labelHeight: 300,
              offsetX: 64000,
              offsetY: 0,
              layer: 'CAD_TANK',
            },
          },
        ],
      },
      opKinds: ['insert'],
    },
    note: '追加末尾：尺寸对直通 + 末尾补一条连接线，不动既有池',
  },
  {
    id: 'K1-13',
    base: PFD_BASE,
    prompt: '给调节池加中心线',
    expect: {
      kind: 'applied',
      insertAfter: {
        after: 'step_1',
        steps: [
          {
            stepId: 'edit_cl_1',
            moduleId: 'ADD_CENTERLINES',
            params: { overhang: 500, layer: 'CAD_CENTER', target: '调节池' },
          },
        ],
      },
      opKinds: ['annotate'],
    },
    note: '标注定位：中心线步带 target=该池（K5 引擎按名定位）',
  },
  {
    id: 'K1-14',
    base: PFD_BASE,
    prompt: '标注二沉池水平外廓',
    expect: {
      kind: 'applied',
      insertAfter: {
        after: 'step_11',
        steps: [
          {
            stepId: 'edit_dim_1',
            moduleId: 'ADD_LINEAR_DIMENSION',
            params: { axis: 'horizontal', offset: 1000, layer: 'CAD_DIM', target: '二沉池' },
          },
        ],
      },
      opKinds: ['annotate'],
    },
    note: '标注定位：线性标注步带 target=该池 + 轴向',
  },
  {
    id: 'K1-15',
    base: PFD_BASE,
    prompt: '把曝气池的宽度改成 8000',
    expect: {
      kind: 'refused',
      reason: 'target-not-found',
      candidates: ['调节池', '中和反应池', '混凝沉淀池', '水解酸化池', '接触氧化池', '二沉池', '排放口'],
    },
    note: '目标不存在 → fail-closed 拒绝并给候选池名',
  },
  {
    id: 'K1-16',
    base: DUP_BASE,
    prompt: '把二沉池的宽度改成 8000',
    expect: {
      kind: 'refused',
      reason: 'ambiguous-target',
      candidates: ['二沉池（第 2 个）', '二沉池（第 3 个）'],
    },
    note: '一个名字命中多个 → 歧义拒绝，绝不猜',
  },
  {
    id: 'K1-17',
    base: PFD_BASE,
    prompt: '把调节池的宽度改成 6000',
    expect: { kind: 'refused', reason: 'no-change' },
    note: '改前改后无差 → no-change 拒绝',
  },
  {
    id: 'K1-18',
    base: FOREIGN_BASE,
    prompt: '把调节池的宽度改成 8000',
    expect: {
      kind: 'applied',
      overrides: { step_1: { width: 8000 } },
      warnings: 1,
      warningMatch: '未重连',
      opKinds: ['resize'],
    },
    note: '非序列计划：端点不是边到边的管线不动，只告警点名',
  },
  {
    id: 'K1-19',
    base: PFD_BASE,
    prompt: '画一个 8000x5000 的调节池',
    expect: { kind: 'null' },
    note: '非编辑句式（含创建动词）→ null，照旧走创建骨架',
  },
  {
    id: 'K1-20',
    base: PFD_BASE,
    prompt: '在二沉池后面加一个排放口',
    expect: {
      kind: 'applied',
      insertAfter: {
        after: 'step_12',
        steps: [
          {
            stepId: 'edit_tank_1',
            moduleId: 'DRAW_PROCESS_TANK',
            params: {
              width: 6000,
              height: 4000,
              label: '⑦排放口',
              labelHeight: 300,
              offsetX: 54000,
              offsetY: 0,
              layer: 'CAD_TANK',
            },
          },
          {
            stepId: 'edit_link_1',
            moduleId: 'DRAW_PROCESS_LINE',
            params: { x1: 57000, y1: 0, x2: 60000, y2: 0, layer: 'CAD_PIPE' },
          },
        ],
      },
      overrides: {
        step_13: { offsetX: 63000, label: '⑧排放口' },
      },
      opKinds: ['insert', 'relocate', 'renumber'],
    },
    note: '插入句式不得被创建骨架当成池名直出（runner 反查 parseSkeletonPlan=null）',
  },
  {
    id: 'K1-21',
    base: PROFILE_BASE,
    prompt: '在混凝沉淀池后面加一个臭氧氧化池',
    expect: { kind: 'refused', reason: 'elevation-required' },
    note: '高程计划插入缺标高 → 拒绝，不猜设计值',
  },
  {
    id: 'K1-22',
    base: EMPTY_BASE,
    prompt: '把调节池的宽度改成 8000',
    expect: { kind: 'refused', reason: 'empty-plan' },
    note: '空计划无可编辑对象 → 拒绝',
  },
  {
    id: 'K1-23',
    base: ROUND_BASE,
    prompt: '把二沉池直径改成 12000',
    expect: {
      kind: 'applied',
      overrides: { step_2: { x2: 9000 }, step_3: { diameter: 12000 }, step_4: { x1: 21000 } },
      opKinds: ['resize', 'relink'],
    },
    note: '圆池直径改写（M-L）：圆池几何归一为外接方框，前后连接线按新圆缘重连',
  },
  {
    id: 'K1-24',
    base: ROUND_BASE,
    prompt: '在二沉池后面加一个圆形浓缩池',
    expect: {
      kind: 'applied',
      insertAfter: {
        after: 'step_4',
        steps: [
          {
            stepId: 'edit_tank_1',
            moduleId: 'DRAW_ROUND_TANK',
            params: {
              diameter: 6000,
              label: '③浓缩池',
              labelHeight: 300,
              offsetX: 24000,
              offsetY: 0,
              layer: 'CAD_TANK',
            },
          },
          {
            stepId: 'edit_link_1',
            moduleId: 'DRAW_PROCESS_LINE',
            params: { x1: 27000, y1: 0, x2: 30000, y2: 0, layer: 'CAD_PIPE' },
          },
        ],
      },
      overrides: { step_5: { offsetX: 33000, label: '④排放口' } },
      opKinds: ['relocate', 'insert', 'renumber'],
    },
    note: '插入圆池：圆形前缀判定 + 直径缺省 6000；后续池让位并编号顺延',
  },
  {
    id: 'K1-25',
    base: ROUND_BASE,
    prompt: '把二沉池右移 2000',
    expect: {
      kind: 'applied',
      overrides: { step_2: { x2: 14000 }, step_3: { offsetX: 17000 }, step_4: { x1: 20000 } },
      opKinds: ['relocate', 'relink'],
    },
    note: '圆池移位：连接线按新圆缘重连（圆池无宽高口径，边界点 = 圆心 ± 半径）',
  },
  {
    id: 'K1-26',
    base: ROUND_BASE,
    prompt: '把调节池直径改成 12000',
    expect: { kind: 'refused', reason: 'unsupported' },
    note: '口径错配：矩形池没有直径 → 拒绝（不猜）',
  },
];
