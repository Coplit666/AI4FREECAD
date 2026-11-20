import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { INITIAL_CAD_MODULES } from './src/core/cadCatalog.ts';
import { CadModuleDefinition, CadModuleId } from './src/core/cadTypes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

function createAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'ai4cad-command-center' });
  });

  app.post('/api/plan', async (req, res) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (!prompt) {
        res.status(400).json({ error: '请输入自然语言 CAD 工程需求描述。' });
        return;
      }

      const ai = createAiClient();
      if (!ai) {
        res.status(503).json({
          error:
            '未检测到有效的 GEMINI_API_KEY。请在 AI Studio 的 Settings > Secrets 中配置密钥，或使用预设方案与手动模块编排。',
        });
        return;
      }

      const catalog: CadModuleDefinition[] = Array.isArray(req.body?.moduleCatalog)
        ? req.body.moduleCatalog
        : INITIAL_CAD_MODULES;

      const docSummary = req.body?.currentDocSummary || { hasPlate: false };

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

      const systemInstruction = `你是 AI4CAD Command Center 的工程规划调度器。
你的职责是将用户的自然语言 CAD 设计需求，拆解并映射到下方受控的确定性 CAD 操作模块序列（Execution Plan）。
重要原则：
1. 禁止自由发挥坐标绘图，只能选择工具箱中列出的 moduleId 并填充结构化参数。
2. 真正执行前将经过确定性规则引擎校验（最小壁厚、倒圆极限、图层规范等）。
3. 如果当前图纸尚未有基板（hasPlate=${Boolean(docSummary.hasPlate)}），且用户需求涉及特征（孔、槽、倒圆、中心线、标注），必须先安排 DRAW_BASE_PLATE。
4. 图层名称必须以 CAD_ 或 ISO_ 开头（例如 CAD_OUTLINE, CAD_HOLES, CAD_SLOTS, CAD_CENTER, CAD_DIM）。
5. 使用简洁专业的中文工程语言编写 intentSummary 与每一步的 rationale。

可用 CAD 模块列表：
${catalogPrompt}`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `用户工程需求：\n${prompt}`,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              intentSummary: {
                type: Type.STRING,
                description: '对用户自然语言需求的工程化解析摘要（1-2句话）。',
              },
              steps: {
                type: Type.ARRAY,
                description: '按执行先后顺序排列的可配置 CAD 操作模块计划。',
                items: {
                  type: Type.OBJECT,
                  properties: {
                    moduleId: {
                      type: Type.STRING,
                      description:
                        '必须是 CREATE_LAYER, DRAW_BASE_PLATE, ARRAY_MOUNTING_HOLES, CUT_CENTER_BORE, CUT_KEYWAY_SLOT, ADD_CORNER_FILLET, ADD_CENTERLINES, ADD_LINEAR_DIMENSION 之一。',
                    },
                    rationale: {
                      type: Type.STRING,
                      description: '选择该操作模块及其参数的工程依据。',
                    },
                    params: {
                      type: Type.OBJECT,
                      description: '该模块对应的结构化参数对象（仅填写该模块所需字段）。',
                      properties: {
                        layerName: { type: Type.STRING },
                        lineType: { type: Type.STRING },
                        color: { type: Type.STRING },
                        width: { type: Type.NUMBER },
                        height: { type: Type.NUMBER },
                        layer: { type: Type.STRING },
                        diameter: { type: Type.NUMBER },
                        edgeMargin: { type: Type.NUMBER },
                        rows: { type: Type.NUMBER },
                        cols: { type: Type.NUMBER },
                        offsetX: { type: Type.NUMBER },
                        offsetY: { type: Type.NUMBER },
                        length: { type: Type.NUMBER },
                        orientation: { type: Type.STRING },
                        radius: { type: Type.NUMBER },
                        overhang: { type: Type.NUMBER },
                        axis: { type: Type.STRING },
                        offset: { type: Type.NUMBER },
                      },
                    },
                  },
                  required: ['moduleId', 'rationale', 'params'],
                },
              },
            },
            required: ['intentSummary', 'steps'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'AI 模型未返回有效的执行计划数据。' });
        return;
      }

      const parsed = JSON.parse(rawText) as {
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
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '生成执行计划时发生未知错误';
      console.error('[AI4CAD /api/plan error]', err);
      res.status(500).json({ error: `执行计划生成失败：${message}` });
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
