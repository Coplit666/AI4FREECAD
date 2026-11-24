import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { fileURLToPath } from 'url';
import { CAD_PRESETS, INITIAL_CAD_MODULES } from './src/core/cadCatalog.ts';
import { CadModuleDefinition, CadModuleId } from './src/core/cadTypes.ts';
import {
  chatJsonResilient,
  LlmError,
  parseModelJson,
  readLlmConfig,
  resolveLlmModel,
} from './llmProvider.ts';
import { load_rules_dir, RuleFileError } from './src/server/ruleLoader.ts';
import { parseSkeletonWithDiagnosis } from './src/server/skeletonParser.ts';
import {
  createInitialDocumentState,
  validatePlanDeterministically,
} from './src/core/deterministicEngine.ts';
import { INITIAL_DETERMINISTIC_RULES } from './src/core/cadCatalog.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 装载顺序：.env.local 优先，.env 兜底；shell 环境变量始终最高（dotenv 默认不覆盖已存在变量）
dotenv.config({ path: path.join(__dirname, '.env.local') });
dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
/** DXF 产物目录（/out 静态下载）；IR 与对账报告同名落盘。 */
const OUT_DIR = path.join(__dirname, 'out');
/** ir2dxf 编译子进程超时（ms）。 */
const EXEC_TIMEOUT_MS = 60000;

const VALID_MODULE_IDS = new Set<string>(INITIAL_CAD_MODULES.map((m) => m.id));

/** LLM 塌缩观测（F1）+ 骨架命中观测（G3）：进程生命周期内的规划请求数 / 采样数 /
 *  失败采样数 / 骨架直出命中数 / 骨架未命中原因分布（指导词汇扩展优先级） */
const llmStats = {
  since: new Date().toISOString(),
  requests: 0,
  samples: 0,
  failedSamples: 0,
  skeletonHits: 0,
  skeletonMisses: {} as Record<string, number>,
};

interface PlanParsed {
  intentSummary?: string;
  steps?: Array<{
    moduleId: string;
    rationale: string;
    params?: Record<string, unknown>;
  }>;
}

export interface SanitizedStep {
  moduleId: CadModuleId;
  rationale: string;
  enabled: boolean;
  params: Record<string, string | number>;
}

type PlanAttempt = { intentSummary?: string; steps: SanitizedStep[] };

function sanitizeSteps(
  parsed: PlanParsed,
  catalog: CadModuleDefinition[]
): SanitizedStep[] {
  return (parsed.steps || [])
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
}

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

  // 少样本示例（从首个预设动态生成，与目录保持同步）：小模型对结构化映射高度
  // 依赖 in-context 模仿——没有示例时 qwen3.5-9b 会把孔阵列/倒圆/标注全映射成
  // 单一模块。示例要点：特征前必先基板；孔阵列用 ARRAY_MOUNTING_HOLES。
  const example = CAD_PRESETS[0];
  const examplePlan = {
    intentSummary: example.title,
    steps: example.steps.map((s) => ({
      moduleId: s.moduleId,
      rationale: s.rationale,
      params: s.params,
    })),
  };

  return `你是 AI4CAD Command Center 的工程规划调度器。
你的职责是将用户的自然语言 CAD 设计需求，拆解并映射到下方受控的确定性 CAD 操作模块序列（Execution Plan）。
重要原则：
1. 禁止自由发挥坐标绘图，只能选择工具箱中列出的 moduleId 并填充结构化参数。
2. 真正执行前将经过确定性规则引擎校验（最小壁厚、倒圆极限、图层规范等）。
3. 如果当前图纸尚未有基板（hasPlate=${Boolean(docSummary.hasPlate)}），且用户需求涉及特征（孔、槽、倒圆、中心线、标注），必须先安排 DRAW_BASE_PLATE。
4. 图层名称必须以 CAD_ 或 ISO_ 开头（例如 CAD_OUTLINE, CAD_HOLES, CAD_SLOTS, CAD_CENTER, CAD_DIM, CAD_ELEV）。
5. 使用简洁专业的中文工程语言编写 intentSummary 与每一步的 rationale。
6. 多个孔用一次 ARRAY_MOUNTING_HOLES（rows×cols+edgeMargin）表达，不要逐个画圆；
   倒圆用 ADD_CORNER_FILLET；中心线用 ADD_CENTERLINES；外廓尺寸用 ADD_LINEAR_DIMENSION。
7. 严格模仿下方示例的模块顺序与参数风格。
8. **不要输出 CREATE_LAYER 步骤、不要发明新图层名**——标准图层（CAD_OUTLINE/CAD_HOLES/
   CAD_SLOTS/CAD_CENTER/CAD_DIM/CAD_ELEV）在执行时自动创建，参数里的 layer 字段只能取这六个值。

可用 CAD 模块列表：
${catalogPrompt}

示例（供模仿的完整映射，不要原样照抄需求）：
需求："${example.prompt}"
正确计划：
${JSON.stringify(examplePlan, null, 1)}

输出要求：只输出一个 JSON 对象，结构为 {"intentSummary": string, "steps": [{"moduleId": string, "rationale": string, "params": object}]}，不要输出任何 JSON 以外的内容。`;
}

/* ---------- ir2dxf 桥接（M-C）：受控 IR → 真实 DXF 产物 ---------- */

/** Python 解释器：CC_PYTHON 显式指定 > 工作区 .venv（win32/linux 布局探测）。 */
function resolveBridgePython(): string | null {
  const override = process.env.CC_PYTHON?.trim();
  if (override) return override;
  const winPy = path.resolve(__dirname, '..', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winPy)) return winPy;
  const nixPy = path.resolve(__dirname, '..', '.venv', 'bin', 'python');
  if (fs.existsSync(nixPy)) return nixPy;
  return null;
}

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  spawnError?: Error;
  timedOut?: boolean;
}

function runBridge(python: string, moduleArgs: string[]): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(python, ['-I', '-m', ...moduleArgs], {
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, EXEC_TIMEOUT_MS);
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.on('error', (err: Error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, spawnError: err, timedOut });
    });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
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
  fs.mkdirSync(OUT_DIR, { recursive: true });
  app.use('/out', express.static(OUT_DIR));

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
      collapse: {
        since: llmStats.since,
        requests: llmStats.requests,
        samples: llmStats.samples,
        failedSamples: llmStats.failedSamples,
        skeletonHits: llmStats.skeletonHits,
        skeletonMisses: llmStats.skeletonMisses,
      },
    });
  });

  // 规则登记装载（M-D①）：rules/ 目录 YAML → 主仓 RuleLoader 口径（fail-loud）。
  // 装载失败 = 门禁宁可不开：500 + 具体原因，前端回退冻结快照并明示。
  app.get('/api/rules', (_req, res) => {
    try {
      const rulesDir = process.env.CC_RULES_DIR?.trim() || path.join(__dirname, 'rules');
      const loaded = load_rules_dir(rulesDir);
      res.json({
        ok: true,
        rules: loaded.rules,
        files: loaded.files.map((f) => path.basename(f)),
        treeDigest: loaded.treeDigest,
        contentDigest: loaded.contentDigest,
      });
    } catch (err: unknown) {
      const message =
        err instanceof RuleFileError
          ? err.message
          : `规则目录不可读：${err instanceof Error ? err.message : String(err)}`;
      res.status(500).json({ ok: false, error: `规则装载失败（门禁宁可不开）：${message}` });
    }
  });

  app.post('/api/plan', async (req, res) => {
    llmStats.requests++;
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (!prompt) {
        res.status(400).json({ error: '请输入自然语言 CAD 工程需求描述。' });
        return;
      }

      // F4 确定性骨架解析器（首选）：模板需求零 LLM 调用直出——零塌缩零幻觉零等待；
      // 解析不出的自由文本回退 LLM 路径（best-of-N + 门禁），miss 原因计入观测（G3）。
      const skeletonResult = parseSkeletonWithDiagnosis(prompt);
      if (skeletonResult.plan) {
        llmStats.skeletonHits++;
        res.json({
          intentSummary: skeletonResult.plan.intentSummary,
          steps: skeletonResult.plan.steps,
          skeleton: true,
          llm: { model: '(deterministic parser)', baseUrl: null, consensus: null },
        });
        return;
      }
      const skeletonMiss = skeletonResult.miss?.reason ?? 'unknown';
      llmStats.skeletonMisses[skeletonMiss] = (llmStats.skeletonMisses[skeletonMiss] ?? 0) + 1;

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

      // F2 自一致性投票：采样 N 份计划（llama-server parallel 槽位 ≥ N，墙钟不变），
      // 对 (moduleId, params) 多重集投票取出现 ≥⌈N/2⌉ 次的步骤——用模型自己的
      // 随机性投票掉它自己的随机幻觉。塌缩采样由 F1 的 chatJsonResilient 先行自愈。
      const samples = Math.max(1, Math.min(5, Number(process.env.LLM_PLAN_SAMPLES ?? 3) || 3));

      const attemptPlan = () =>
        chatJsonResilient(config, model, {
          system: buildSystemInstruction(catalog, docSummary),
          user: `用户工程需求：\n${prompt}`,
          jsonSchemaName: 'ai4cad_plan',
          jsonSchema: buildPlanJsonSchema(catalog),
        }).then(({ content }) => {
          llmStats.samples++;
          const parsed = parseModelJson(content) as PlanParsed;
          const steps = sanitizeSteps(parsed, catalog);
          if (steps.length === 0) {
            throw new LlmError(502, 'empty', '该次采样未匹配到受控 CAD 操作模块。');
          }
          return { intentSummary: parsed.intentSummary, steps };
        });

      const samplePromises: Array<Promise<PlanAttempt>> = Array.from(
        { length: samples },
        () => attemptPlan()
      );
      const settled = await Promise.allSettled(samplePromises);
      const plans = settled
        .filter((s): s is PromiseFulfilledResult<PlanAttempt> => s.status === 'fulfilled')
        .map((s) => s.value);
      const failures = settled.filter((s) => s.status === 'rejected');
      llmStats.failedSamples += failures.length;

      if (plans.length === 0) {
        throw failures[0]?.reason ?? new LlmError(502, 'empty', '全部采样均失败。');
      }

      // F2 选优（三信号，确定性可复算）：
      // ① 需求忠实度（首要）：prompt 中的数字（≥2）在计划参数中的覆盖率——
      //    照抄少样本示例的计划会被这一项压下去；
      // ② 门禁 block 数（×10）：塌缩/违规计划沉底；
      // ③ 重复步惩罚（×5）与 warn 数。精确参数投票已实测失效（模型连基板
      //    尺寸都会在采样间漂移），门禁打分单独用又选不出"忠于需求"的份。
      const promptNumbers = new Set<number>(
        (prompt.match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n: number) => n >= 2)
      );
      const scored = plans.map((p) => {
        const planSteps = p.steps.map((s, i) => ({ ...s, stepId: `ai_s${i}`, status: 'pending' as const }));
        const v = validatePlanDeterministically(planSteps, INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
        const dupKeys = new Set<string>();
        let duplicates = 0;
        const planNumbers = new Set<number>();
        for (const s of planSteps) {
          const k = `${s.moduleId}::${JSON.stringify(s.params)}`;
          if (dupKeys.has(k)) duplicates++;
          else dupKeys.add(k);
          for (const v2 of Object.values(s.params)) {
            if (typeof v2 === 'number' && v2 >= 2) planNumbers.add(v2);
          }
        }
        let matched = 0;
        for (const n of promptNumbers) if (planNumbers.has(n)) matched++;
        const faithful = promptNumbers.size === 0 ? 1 : matched / promptNumbers.size;
        const score =
          Math.round((1 - faithful) * 100) + v.totalBlocks * 10 + duplicates * 5 + v.totalWarnings;
        return {
          ...p,
          score,
          blocks: v.totalBlocks,
          duplicates,
          warnings: v.totalWarnings,
          faithful: Math.round(faithful * 100),
        };
      });
      scored.sort((a, b) => a.score - b.score || b.steps.length - a.steps.length);
      const best = scored[0];

      if (best.steps.length === 0) {
        res.status(422).json({
          error: '无法从该描述中匹配到受控 CAD 操作模块，请补充更具体的几何尺寸或特征描述。',
        });
        return;
      }

      res.json({
        intentSummary: best.intentSummary || '已完成工程语义拆解并生成模块化执行计划。',
        steps: best.steps,
        skeleton: false,
        skeletonMiss,
        llm: {
          model,
          baseUrl: config.baseUrl,
          selection: {
            samples,
            acceptedPlans: plans.length,
            failedSamples: failures.length,
            chosenScore: best.score,
            chosenFaithful: best.faithful,
            chosenBlocks: best.blocks,
            chosenDuplicates: best.duplicates,
            perSample: scored.map((s) => ({ steps: s.steps.length, blocks: s.blocks, duplicates: s.duplicates, faithful: s.faithful, score: s.score })),
          },
        },
      });
    } catch (err: unknown) {
      const { status, message } = llmErrorMessage(err);
      console.error('[AI4CAD /api/plan error]', err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/exec', async (req, res) => {
    const ir = req.body?.ir;
    if (
      !ir ||
      typeof ir !== 'object' ||
      !Array.isArray(ir?.layers) ||
      ir.layers.length === 0 ||
      !Array.isArray(ir?.entities)
    ) {
      res.status(400).json({ error: '缺少受控 IR（{ layers, entities }），请从审计导出页发起编译。' });
      return;
    }
    if (ir.entities.length === 0) {
      res.status(400).json({ error: '当前图纸无已执行实体，无可编译产物。请先执行计划。' });
      return;
    }

    const python = resolveBridgePython();
    if (!python) {
      res.status(500).json({
        error:
          '未找到 Python 解释器（工作区 .venv）。请先安装 ir2dxf 载体（pip install -e ir2dxf），或用 CC_PYTHON 显式指定解释器。',
      });
      return;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = `cc-${stamp}`;
    try {
      await fsp.mkdir(OUT_DIR, { recursive: true });
      const irPath = path.join(OUT_DIR, `${base}.ir.json`);
      const dxfPath = path.join(OUT_DIR, `${base}.dxf`);
      const reportPath = path.join(OUT_DIR, `${base}.report.json`);
      await fsp.writeFile(irPath, JSON.stringify(ir, null, 2), 'utf8');

      const run = await runBridge(python, ['ir2dxf', irPath, '-o', dxfPath, '--report', reportPath]);
      if (run.spawnError) {
        res.status(500).json({ error: `无法启动 ir2dxf 子进程：${run.spawnError.message}` });
        return;
      }
      if (run.timedOut) {
        res.status(504).json({ error: `ir2dxf 编译超时（${EXEC_TIMEOUT_MS}ms），已终止。` });
        return;
      }

      const report = await fsp.readFile(reportPath, 'utf8').then(JSON.parse).catch(() => null);

      if (run.code === 0) {
        res.json({
          ok: true,
          dxfUrl: `/out/${base}.dxf`,
          reportUrl: `/out/${base}.report.json`,
          report,
          ir_sha256: (report as { ir?: { sha256?: string } } | null)?.ir?.sha256 ?? null,
        });
        return;
      }
      if (run.code === 1) {
        res.status(422).json({
          ok: false,
          error: '确定性对账判红：staging 已删、产物零落盘，报告照留。',
          report,
        });
        return;
      }
      const missingModule = run.stderr.includes('No module named') && run.stderr.includes('ir2dxf');
      res.status(run.code === 2 ? 400 : 500).json({
        error: missingModule
          ? 'ir2dxf 载体未安装到该 Python 环境：pip install -e ir2dxf（工作区根目录）。'
          : `ir2dxf 前置不满足（exit ${run.code}）：${run.stderr.trim().slice(-400) || '详见对账报告'}`,
        report,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '未知错误';
      res.status(500).json({ error: `DXF 编译失败：${message}` });
    }
  });

  // DXF 装载（dxf2ir 载体）：前端上传 DXF（base64）→ fail-closed 提取受控 IR。
  // 未识别实体不判红，如实进报告（装载本来就是"带账目收进来"）。
  app.post('/api/load-dxf', async (req, res) => {
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : 'drawing.dxf';
    const contentBase64 = typeof req.body?.contentBase64 === 'string' ? req.body.contentBase64 : '';
    if (!contentBase64) {
      res.status(400).json({ error: '缺少 DXF 内容（contentBase64）。' });
      return;
    }

    const python = resolveBridgePython();
    if (!python) {
      res.status(500).json({
        error: '未找到 Python 解释器（工作区 .venv）。请先安装 dxf2ir 载体（pip install -e dxf2ir），或用 CC_PYTHON 显式指定。',
      });
      return;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = `import-${stamp}`;
    try {
      await fsp.mkdir(OUT_DIR, { recursive: true });
      const dxfPath = path.join(OUT_DIR, `${base}.dxf`);
      const irPath = path.join(OUT_DIR, `${base}.ir.json`);
      const reportPath = path.join(OUT_DIR, `${base}.report.json`);
      await fsp.writeFile(dxfPath, Buffer.from(contentBase64, 'base64'));

      const run = await runBridge(python, ['dxf2ir', dxfPath, '-o', irPath, '--report', reportPath]);
      if (run.spawnError) {
        res.status(500).json({ error: `无法启动 dxf2ir 子进程：${run.spawnError.message}` });
        return;
      }
      if (run.timedOut) {
        res.status(504).json({ error: `dxf2ir 装载超时（${EXEC_TIMEOUT_MS}ms），已终止。` });
        return;
      }

      const report = await fsp.readFile(reportPath, 'utf8').then(JSON.parse).catch(() => null);
      if (run.code === 0) {
        const ir = await fsp.readFile(irPath, 'utf8').then(JSON.parse).catch(() => null);
        res.json({
          ok: true,
          ir,
          report,
          dxfUrl: `/out/${base}.dxf`,
          reportUrl: `/out/${base}.report.json`,
        });
        return;
      }
      const missingModule = run.stderr.includes('No module named') && run.stderr.includes('dxf2ir');
      res.status(run.code === 2 ? 400 : 500).json({
        error: missingModule
          ? 'dxf2ir 载体未安装到该 Python 环境：pip install -e dxf2ir（工作区根目录）。'
          : `dxf2ir 前置不满足（exit ${run.code}）：${run.stderr.trim().slice(-400) || '详见报告'}`,
        report,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '未知错误';
      res.status(500).json({ error: `DXF 装载失败：${message}` });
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
