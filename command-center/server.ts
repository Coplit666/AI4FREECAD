import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { INITIAL_CAD_MODULES } from './src/core/cadCatalog.ts';
import { CadModuleDefinition, CadModuleId } from './src/core/cadTypes.ts';
import {
  chatJson,
  LlmError,
  parseModelJson,
  readLlmConfig,
  resolveLlmModel,
} from './llmProvider.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

const VALID_MODULE_IDS = new Set<string>(INITIAL_CAD_MODULES.map((m) => m.id));

function sanitizeModuleParams(
  moduleId: CadModuleId,
  rawParams: Record<string, unknown>,
  catalog: CadModuleDefinition[]
): Record<string, string | number> {
  const def = catalog.find((m) => m.id === moduleId) || INITIAL_CAD_MODULES.find((m) => m.id === moduleId);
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
  return out;
}

/**
 * 由模块目录动态推导 JSON Schema（新增模块/参数时无需改这里）。
 * 仅约束类型与 moduleId 枚举；具体取值合法性由确定性规则引擎与参数消毒把关。
 */
function buildPlanJsonSchema(catalog: CadModuleDefinition[]): Record<string, unknown> {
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

function buildSystemInstruction(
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

  return `你是 AI4CAD Command Center 的工程规划调度器。
你的职责是将用户的自然语言 CAD 设计需求，拆解并映射到下方受控的确定性 CAD 操作模块序列（Execution Plan）。
重要原则：
1. 禁止自由发挥坐标绘图，只能选择工具箱中列出的 moduleId 并填充结构化参数。
2. 真正执行前将经过确定性规则引擎校验（最小壁厚、倒圆极限、图层规范等）。
3. 如果当前图纸尚未有基板（hasPlate=${Boolean(docSummary.hasPlate)}），且用户需求涉及特征（孔、槽、倒圆、中心线、标注），必须先安排 DRAW_BASE_PLATE。
4. 图层名称必须以 CAD_ 或 ISO_ 开头（例如 CAD_OUTLINE, CAD_HOLES, CAD_SLOTS, CAD_CENTER, CAD_DIM）。
5. 使用简洁专业的中文工程语言编写 intentSummary 与每一步的 rationale。

可用 CAD 模块列表：
${catalogPrompt}

输出要求：只输出一个 JSON 对象，结构为 {"intentSummary": string, "steps": [{"moduleId": string, "rationale": string, "params": object}]}，不要输出任何 JSON 以外的内容。`;
}

/** 把上游/网络错误映射为可操作的中文提示。 */
function llmErrorMessage(err: unknown): { status: number; message: string } {
  if (err instanceof LlmError) {
    if (err.status === 0) return { status: 503, message: err.message };
    if (err.status === 401 || err.status === 403)
      return {
        status: 502,
        message: `LLM 鉴权失败（HTTP ${err.status}）：API 密钥无效或无权限。请检查 LLM_API_KEY。`,
      };
    if (err.status === 404)
      return {
        status: 502,
        message: `LLM 端点或模型不存在（HTTP 404）：请检查 LLM_BASE_URL 路径与 LLM_MODEL 拼写。${err.message}`,
      };
    if (err.status === 429)
      return { status: 502, message: 'LLM 上游限流或配额不足（HTTP 429），请稍后重试。' };
    return { status: 502, message: `LLM 请求失败：${err.message}` };
  }
  const message = err instanceof Error ? err.message : '未知错误';
  return { status: 500, message: `执行计划生成失败：${message}` };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    const cfg = readLlmConfig();
    res.json({
      ok: true,
      service: 'ai4cad-command-center',
      llm: {
        configured: Boolean(cfg),
        baseUrl: cfg?.baseUrl ?? null,
        model: cfg?.model || '(auto-discover)',
        keyPresent: Boolean(cfg?.apiKey),
      },
    });
  });

  app.post('/api/plan', async (req, res) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (!prompt) {
        res.status(400).json({ error: '请输入自然语言 CAD 工程需求描述。' });
        return;
      }

      const config = readLlmConfig();
      if (!config) {
        res.status(503).json({
          error:
            '未配置 LLM 后端：请在 .env.local 设置 LLM_BASE_URL（本地 LM Studio 为 http://localhost:1234/v1）、LLM_API_KEY 与 LLM_MODEL。' +
            '预设方案与手动模块编排不受影响，可直接使用。',
        });
        return;
      }

      const catalog: CadModuleDefinition[] = Array.isArray(req.body?.moduleCatalog)
        ? req.body.moduleCatalog
        : INITIAL_CAD_MODULES;

      const docSummary = req.body?.currentDocSummary || { hasPlate: false };
      const model = await resolveLlmModel(config);

      const { content } = await chatJson(config, model, {
        system: buildSystemInstruction(catalog, docSummary),
        user: `用户工程需求：\n${prompt}`,
        jsonSchemaName: 'ai4cad_plan',
        jsonSchema: buildPlanJsonSchema(catalog),
      });

      const parsed = parseModelJson(content) as {
        intentSummary?: string;
        steps?: Array<{
          moduleId: string;
          rationale: string;
          params?: Record<string, unknown>;
        }>;
      };

      const validSteps = (parsed.steps || [])
        .filter((s) => VALID_MODULE_IDS.has(s.moduleId))
        .map((s) => {
          const moduleId = s.moduleId as CadModuleId;
          return {
            moduleId,
            rationale: s.rationale || 'AI 推荐操作模块',
            enabled: true,
            params: sanitizeModuleParams(moduleId, s.params || {}, catalog),
          };
        });

      if (validSteps.length === 0) {
        res.status(422).json({
          error: '无法从该描述中匹配到受控 CAD 操作模块，请补充更具体的几何尺寸或特征描述。',
        });
        return;
      }

      res.json({
        intentSummary: parsed.intentSummary || '已完成工程语义拆解并生成模块化执行计划。',
        steps: validSteps,
        llm: { model, baseUrl: config.baseUrl },
      });
    } catch (err: unknown) {
      const { status, message } = llmErrorMessage(err);
      console.error('[AI4CAD /api/plan error]', err);
      res.status(status).json({ error: message });
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI4CAD Command Center listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
