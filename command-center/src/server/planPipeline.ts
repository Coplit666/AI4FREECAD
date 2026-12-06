/**
 * planPipeline —— LLM 兜底路径的提示词 / JSON Schema / 参数消毒纯函数（M-K/K0-4）。
 *
 * 背景：这三件原本内联在 server.ts，而 server.ts 导入即自启动（listen），无法直接单测；
 * 且兜底提示词仍停在机械域（基板/孔阵/倒圆、CAD_OUTLINE 等已删模块与图层），
 * 小模型照着示例会把环保需求映射成不存在的模块。这里抽成纯函数并把口径搬回环保工艺域。
 *
 * 判据（planPipeline.test.ts）：提示词里出现的模块 id 全在当前目录内，
 * 出现的 CAD_* 图层名全在 STANDARD_LAYERS 标准图层内。
 */
import { CAD_PRESETS, INITIAL_CAD_MODULES, STANDARD_LAYERS } from '../core/cadCatalog';
import { CadModuleDefinition, CadModuleId, PlanStep } from '../core/cadTypes';

export interface PlanParsed {
  intentSummary?: string;
  steps?: Array<{
    stepId?: string;
    moduleId: string;
    rationale: string;
    enabled?: boolean;
    params?: Record<string, unknown>;
  }>;
}

export interface SanitizedStep {
  stepId?: string;
  moduleId: CadModuleId;
  rationale: string;
  enabled: boolean;
  params: Record<string, string | number>;
}

/** 模块 id 白名单以冻结目录为准（请求体带来的 moduleCatalog 只用于参数消毒，不扩权）。 */
const VALID_MODULE_IDS = new Set<string>(INITIAL_CAD_MODULES.map((m) => m.id));

/** 引擎级参数（不在目录 schema 里，但执行引擎认）：高程步的 snap: 0 关网格吸附。 */
const ENGINE_EXTRA_PARAMS: Record<string, Array<{ key: string; type: 'number' | 'string' }>> = {
  DRAW_PROCESS_TANK: [{ key: 'snap', type: 'number' }],
  DRAW_ROUND_TANK: [{ key: 'snap', type: 'number' }],
  DRAW_PROCESS_LINE: [{ key: 'snap', type: 'number' }],
};

export function sanitizeModuleParams(
  moduleId: CadModuleId,
  rawParams: Record<string, unknown>,
  catalog: CadModuleDefinition[]
): Record<string, string | number> {
  const def =
    catalog.find((m) => m.id === moduleId) || INITIAL_CAD_MODULES.find((m) => m.id === moduleId);
  const out: Record<string, string | number> = {};
  if (!def) return out;

  for (const schema of def.parameters) {
    const raw = rawParams?.[schema.key];
    if (schema.type === 'number') {
      const parsed = typeof raw === 'number' ? raw : Number(raw);
      out[schema.key] = Number.isFinite(parsed) ? parsed : Number(schema.defaultValue);
    } else if (schema.type === 'select') {
      const str = typeof raw === 'string' ? raw : String(schema.defaultValue);
      const valid = schema.options?.some((o) => o.value === str);
      out[schema.key] = valid ? str : String(schema.defaultValue);
    } else {
      const str = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : String(schema.defaultValue);
      out[schema.key] = str;
    }
  }
  // 引擎级参数只在"原本就给了"时透传（不凭空补默认值）
  for (const extra of ENGINE_EXTRA_PARAMS[moduleId] ?? []) {
    const raw = rawParams?.[extra.key];
    if (raw === undefined || raw === null) continue;
    if (extra.type === 'number') {
      const parsed = typeof raw === 'number' ? raw : Number(raw);
      if (Number.isFinite(parsed)) out[extra.key] = parsed;
    } else if (typeof raw === 'string' && raw.trim()) {
      out[extra.key] = raw.trim();
    }
  }
  return out;
}

export function sanitizeSteps(
  parsed: PlanParsed,
  catalog: CadModuleDefinition[]
): SanitizedStep[] {
  return (parsed.steps || [])
    .filter((s) => VALID_MODULE_IDS.has(s.moduleId))
    .map((s) => {
      const moduleId = s.moduleId as CadModuleId;
      const step: SanitizedStep = {
        moduleId,
        rationale: s.rationale || 'AI 推荐操作模块',
        enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
        params: sanitizeModuleParams(moduleId, s.params || {}, catalog),
      };
      // 编辑路径要保住 stepId（改图单按 stepId 追溯对象），创建路径本来就没有
      if (typeof s.stepId === 'string' && s.stepId.trim()) step.stepId = s.stepId.trim();
      return step;
    });
}

/** 请求体带来的当前计划 → 受控 PlanStep[]（编辑器的输入；白名单外的模块/参数一律丢弃）。 */
export function sanitizeCurrentSteps(raw: unknown): PlanStep[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PlanStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as {
      stepId?: unknown;
      moduleId?: unknown;
      rationale?: unknown;
      enabled?: unknown;
      params?: unknown;
    };
    if (typeof s.moduleId !== 'string' || !VALID_MODULE_IDS.has(s.moduleId)) continue;
    const moduleId = s.moduleId as CadModuleId;
    let stepId = typeof s.stepId === 'string' && s.stepId.trim() ? s.stepId.trim() : `cur_${out.length + 1}`;
    while (seen.has(stepId)) stepId = `${stepId}_${out.length + 1}`;
    seen.add(stepId);
    out.push({
      stepId,
      moduleId,
      rationale: typeof s.rationale === 'string' ? s.rationale : '',
      enabled: s.enabled !== false,
      params: sanitizeModuleParams(
        moduleId,
        (s.params && typeof s.params === 'object' ? s.params : {}) as Record<string, unknown>,
        INITIAL_CAD_MODULES
      ),
      status: 'pending',
    });
  }
  return out;
}

/**
 * 由模块目录动态推导 JSON Schema（新增模块/参数时无需改这里）。
 * 仅约束类型与 moduleId 枚举；具体取值合法性由确定性规则引擎与参数消毒把关。
 */
export function buildPlanJsonSchema(catalog: CadModuleDefinition[]): Record<string, unknown> {
  const paramProps: Record<string, { type: 'number' | 'string' }> = {};
  for (const m of catalog) {
    for (const p of m.parameters) {
      paramProps[p.key] = { type: p.type === 'number' ? 'number' : 'string' };
    }
  }
  return {
    type: 'object',
    properties: {
      intentSummary: { type: 'string' },
      steps: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            moduleId: { type: 'string', enum: catalog.map((m) => m.id) },
            rationale: { type: 'string' },
            params: {
              type: 'object',
              properties: paramProps,
              additionalProperties: false,
            },
          },
          required: ['moduleId', 'rationale', 'params'],
          additionalProperties: false,
        },
      },
    },
    required: ['intentSummary', 'steps'],
    additionalProperties: false,
  };
}

export function buildSystemInstruction(
  catalog: CadModuleDefinition[],
  docSummary: { hasPlate?: boolean }
): string {
  const catalogPrompt = catalog
    .map((m) => {
      const paramsDesc = m.parameters
        .map(
          (p) =>
            `  - ${p.key} (${p.type}${p.unit ? `, unit=${p.unit}` : ''}, default=${p.defaultValue}${
              p.options ? `, options=[${p.options.map((o) => o.value).join('|')}]` : ''
            }): ${p.description}`
        )
        .join('\n');
      return `Module ${m.id} (${m.name}): ${m.summary}\nParameters:\n${paramsDesc}`;
    })
    .join('\n\n');

  // 少样本示例（从首个预设动态生成，与目录保持同步）：小模型对结构化映射高度依赖
  // in-context 模仿——没有示例时会把构筑物/管线/标注全映射成单一模块。
  const example = CAD_PRESETS[0];
  const examplePlan = {
    intentSummary: example.title,
    steps: example.steps.map((s) => ({
      moduleId: s.moduleId,
      rationale: s.rationale,
      params: s.params,
    })),
  };

  return `你是 AI4CAD Command Center 的环保工艺（化工污水处理）CAD 规划调度器。
你的职责是将用户的自然语言 CAD 需求，拆解并映射到下方受控的确定性 CAD 操作模块序列（Execution Plan）。
重要原则：
1. 禁止自由发挥坐标绘图，只能选择工具箱中列出的 moduleId 并填充结构化参数。
2. 真正执行前将经过确定性规则引擎校验（构筑物包络、管线最短图示长度、标高数值域、水质指标词表、构筑物序列工艺合法性）。
3. 工艺流程按"上游 → 下游"排列构筑物：每个构筑物一步 DRAW_PROCESS_TANK（矩形池）或 DRAW_ROUND_TANK（圆池，直径口径），相邻构筑物之间补一条 DRAW_PROCESS_LINE 连接管线（端点落在两池相邻池缘）。
4. 标高数值单位是米（m），图形单位是毫米（1m = 1000）；EL±x.xxx 文本由 ADD_ELEVATION_MARK 产出，不要自行换算或另排文本步。
5. 图层字段 layer 只能取以下标准图层：${STANDARD_LAYERS.join(' / ')}。
6. 复合产出说明：DRAW_PROCESS_TANK 一步产出"池体框 + 居中名称文本"两个实体；DRAW_ROUND_TANK 一步产出"圆池 + 居中名称文本"两个实体；ADD_ELEVATION_MARK 一步产出"▽ 标高符号 + 标高线 + EL 数值文本"三个实体；同一产出不要重复排步。
7. 中心线用 ADD_CENTERLINES，外廓尺寸用 ADD_LINEAR_DIMENSION，二者都依附最近的构筑物。
8. 不要输出 CREATE_LAYER 步骤、不要发明新图层名——标准图层在执行时自动创建。
9. 使用简洁专业的中文工程语言编写 intentSummary 与每一步的 rationale。
10. 严格模仿下方示例的模块顺序与参数风格。
11. 当前图纸状态：${
    docSummary.hasPlate
      ? '已有构筑物池体框，新需求可在其基础上追加管线/标注。'
      : '尚无构筑物；需求涉及构筑物、管线或标注时必须先排 DRAW_PROCESS_TANK。'
  }

可用 CAD 模块列表：
${catalogPrompt}

示例（供模仿的完整映射，不要原样照抄需求）：
需求："${example.prompt}"
正确计划：
${JSON.stringify(examplePlan, null, 1)}

输出要求：只输出一个 JSON 对象，结构为 {"intentSummary": string, "steps": [{"moduleId": string, "rationale": string, "params": object}]}，不要输出任何 JSON 以外的内容。`;
}
