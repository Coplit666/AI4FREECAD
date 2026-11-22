/// <reference types="node" />

/**
 * llmProvider — 通用 OpenAI 兼容 LLM 客户端（不绑定特定服务商）。
 *
 * 一个接口适配所有「OpenAI 兼容」端点：
 *   LM Studio  http://localhost:1234/v1                                 （本地，密钥可空）
 *   Ollama     http://localhost:11434/v1                                （本地，密钥可空）
 *   OpenAI     https://api.openai.com/v1
 *   智谱 GLM   https://open.bigmodel.cn/api/paas/v4
 *   DeepSeek   https://api.deepseek.com/v1
 *   Moonshot   https://api.moonshot.cn/v1
 *   Gemini     https://generativelanguage.googleapis.com/v1beta/openai
 *
 * 结构化输出采用三级降级：json_schema → json_object → none。
 * 每级失败仅当错误指向请求本身（400/422）时才降级；鉴权、限流、网络类错误立即抛出。
 * 注意：LLM 输出一律不信任——调用方（server.ts）随后仍做 moduleId 白名单 + 参数消毒。
 */

export interface LlmConfig {
  /** OpenAI 兼容根路径，以 /v1 类段结尾（不含 /chat/completions） */
  baseUrl: string;
  /** 本地推理服务允许空串 */
  apiKey: string;
  /** 空串 = 运行时通过 GET {baseUrl}/models 自动发现（适合 LM Studio） */
  model: string;
  temperature: number;
  timeoutMs: number;
  /** 顶层透传字段（LLM_EXTRA_BODY，JSON 对象）——provider 专属旋钮的通用出口，
   *  如 LM Studio 的 reasoning_budget、云端的 reasoning_effort。会覆盖 core 字段，
   *  但 response_format 由降级阶梯最后写入、不受其影响。 */
  extraBody?: Record<string, unknown>;
}

export type LlmFormatMode = 'json_schema' | 'json_object' | 'none';

export class LlmError extends Error {
  constructor(
    /** 0 = 网络/超时/连接失败；其余为上游 HTTP 状态或本地语义码 */
    readonly status: number,
    readonly phase: 'config' | 'discover' | 'request' | 'network' | 'parse' | 'empty',
    message: string
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export function readLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const baseUrl = (env.LLM_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!baseUrl) return null;
  let extraBody: Record<string, unknown> | undefined;
  const rawExtra = (env.LLM_EXTRA_BODY || '').trim();
  if (rawExtra) {
    try {
      const parsed = JSON.parse(rawExtra) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        extraBody = parsed as Record<string, unknown>;
      }
    } catch {
      throw new LlmError(0, 'config', `LLM_EXTRA_BODY 不是合法 JSON 对象：${rawExtra.slice(0, 120)}`);
    }
  }
  return {
    baseUrl,
    apiKey: (env.LLM_API_KEY || '').trim(),
    model: (env.LLM_MODEL || '').trim(),
    temperature: Number(env.LLM_TEMPERATURE ?? 0.2) || 0.2,
    timeoutMs: Number(env.LLM_TIMEOUT_MS ?? 120000) || 120000,
    extraBody,
  };
}

/** LLM_MODEL 未显式给出时，向端点查询可用模型并取第一个（LM Studio 即「已加载的模型」）。 */
export async function resolveLlmModel(config: LlmConfig): Promise<string> {
  if (config.model) return config.model;
  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}/models`, {
      method: 'GET',
      headers: authHeaders(config),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err: unknown) {
    throw new LlmError(
      0,
      'discover',
      `无法自动发现模型（${err instanceof Error ? err.message : '网络错误'}）。` +
        '请确认本地推理服务已启动并加载模型，或在 .env.local 显式设置 LLM_MODEL。'
    );
  }
  if (!res.ok) {
    throw new LlmError(
      res.status,
      'discover',
      `模型自动发现失败（HTTP ${res.status}）。请在 .env.local 显式设置 LLM_MODEL。`
    );
  }
  // 兼容两种列举格式：OpenAI 的 { data: [{id}] } 与 llama.cpp 原生的 { models: [{id|model|name}] }
  const data = (await res.json().catch(() => null)) as {
    data?: Array<{ id?: string }>;
    models?: Array<{ id?: string; model?: string; name?: string }>;
  } | null;
  const candidates: string[] = [
    ...(data?.data ?? []).map((m) => m?.id ?? ''),
    ...(data?.models ?? []).map((m) => m?.id ?? m?.model ?? m?.name ?? ''),
  ].filter((id) => id.length > 0);
  const first = candidates[0];
  if (!first) {
    throw new LlmError(502, 'discover', '端点未返回任何可用模型。请显式设置 LLM_MODEL。');
  }
  return first;
}

export interface ChatJsonRequest {
  system: string;
  user: string;
  jsonSchemaName: string;
  jsonSchema: Record<string, unknown>;
}

export interface ChatJsonResult {
  content: string;
  formatMode: LlmFormatMode;
}

const FORMAT_MODES: LlmFormatMode[] = ['json_schema', 'json_object', 'none'];

/** 流式优先：思考型本地模型（qwen3.5 等）非流式时响应头要等全量生成完，
 *  会撞 undici 300s 头超时墙；SSE 首字节即回。兼容各家 OpenAI 流块格式。 */
async function readStreamContent(res: Response): Promise<string> {
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream')) {
    // 端点忽略 stream:true 直接回 JSON → 按非流式解析
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === 'string' ? content : '';
  }
  const reader = res.body?.getReader();
  if (!reader) throw new LlmError(502, 'empty', '响应无可读流。');
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let done = false;
  while (!done) {
    const { done: rdDone, value } = await reader.read();
    if (rdDone) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') {
        done = true;
        break;
      }
      try {
        const chunk = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: unknown } }>;
        };
        const delta = chunk?.choices?.[0]?.delta;
        if (typeof delta?.content === 'string') content += delta.content;
      } catch {
        // 心跳/注释行，忽略
      }
    }
  }
  return content;
}

export async function chatJson(
  config: LlmConfig,
  model: string,
  req: ChatJsonRequest
): Promise<ChatJsonResult> {
  const messages = [
    { role: 'system', content: req.system },
    { role: 'user', content: req.user },
  ];
  let lastError: LlmError | null = null;

  for (const mode of FORMAT_MODES) {
    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: config.temperature,
      // 非流式默认：llama.cpp（LM Studio vulkan 2.67.0 实测）grammar 约束下流式返回空流；
      // 思考已由模板关闭时非流式秒级返回。需要流式的场景用 LLM_EXTRA_BODY={"stream":true} 覆盖。
      stream: false,
      ...(config.extraBody ?? {}),
    };
    if (mode === 'json_schema') {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: req.jsonSchemaName, schema: req.jsonSchema },
      };
    } else if (mode === 'json_object') {
      body.response_format = { type: 'json_object' };
    }

    let res: Response;
    try {
      res = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { ...authHeaders(config), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : '未知网络错误';
      const timedOut = detail.includes('timeout') || detail.includes('aborted') || detail.includes('Timeout');
      throw new LlmError(
        0,
        'network',
        timedOut
          ? `LLM 请求超时（${config.timeoutMs}ms）。可在 .env.local 调大 LLM_TIMEOUT_MS。`
          : `无法连接 LLM 端点 ${config.baseUrl}（${detail}）。本地服务请确认已启动。`
      );
    }

    if (res.ok) {
      const content = await readStreamContent(res);
      if (content.trim().length > 0) {
        return { content, formatMode: mode };
      }
      // 思考型模型（qwen3.5 系）会把 max_tokens 全部耗在 reasoning 上：上游 bug
      // lmstudio-bug-tracker#1990 —— API 关思考开关全被忽略。给可操作出路。
      throw new LlmError(
        502,
        'empty',
        '模型返回了空内容：思考把 token 预算耗尽。出路：① LM Studio → My Models → 本模型 → ' +
          '提示词模板，移除思考预填充；② 改用非思考模型（如 qwen3-4b-instruct）；' +
          '③ 调大 LLM_EXTRA_BODY 的 max_tokens。'
      );
    }

    const upstream = await res.text().catch(() => '');
    if (res.status === 400 || res.status === 422) {
      // 请求被拒：多半是 response_format 或 stream 不受支持 → 降一级输出模式重试
      lastError = new LlmError(res.status, 'request', `HTTP ${res.status}: ${truncate(upstream)}`);
      continue;
    }
    throw new LlmError(res.status, 'request', `HTTP ${res.status}: ${truncate(upstream)}`);
  }

  throw (
    lastError ??
    new LlmError(502, 'request', '所有结构化输出模式均被端点拒绝。')
  );
}

/** 容错解析模型输出：直接 parse 失败时，截取首尾大括号之间的内容重试（防 markdown 围栏包裹）。 */
export function parseModelJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    // fallthrough
  }
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(content.slice(start, end + 1));
    } catch {
      // fallthrough
    }
  }
  throw new LlmError(502, 'parse', '模型输出不是合法 JSON，无法生成执行计划。');
}

/** 塌缩签名（qwen3.5 DeltaNet 随机退化，见 README 踩坑记录）：
 *  空 content / 单字符（?）刷屏 / 完全不含 JSON 特征的花括号。 */
export function isDegenerateContent(content: string): boolean {
  const t = content.trim();
  if (t.length === 0) return true;
  if (/^[?？]{8,}$/.test(t)) return true;
  if (!t.includes('{') && !t.includes('[')) return true;
  return false;
}

const RETRYABLE_HTTP = new Set([0, 400, 408, 422, 500, 502, 503, 504]);

/** 塌缩自愈（F1）：chatJson 外层重试 ≤ retries 次（退避 2s/8s）。
 *  重试仅针对塌缩类失败（退化内容 / 空内容 / 网络与瞬态上游错误）；
 *  鉴权(401/403)、端点不存在(404)、限流(429) 立即抛出不重试。 */
export async function chatJsonResilient(
  config: LlmConfig,
  model: string,
  req: ChatJsonRequest,
  retries = 2
): Promise<ChatJsonResult & { attempts: number }> {
  const backoffs = [2000, 8000];
  let lastError: unknown;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    let result: ChatJsonResult;
    try {
      result = await chatJson(config, model, req);
    } catch (err: unknown) {
      lastError = err;
      const retryable =
        err instanceof LlmError
          ? err.status === 0 ||
            err.phase === 'empty' ||
            err.phase === 'parse' ||
            (err.phase === 'request' && RETRYABLE_HTTP.has(err.status))
          : true;
      if (!retryable || attempt > retries) throw err;
      await new Promise((r) => setTimeout(r, backoffs[Math.min(attempt - 1, backoffs.length - 1)]));
      continue;
    }
    if (isDegenerateContent(result.content)) {
      lastError = new LlmError(502, 'empty', '模型返回了退化内容（塌缩签名）。');
      if (attempt > retries) throw lastError;
      await new Promise((r) => setTimeout(r, backoffs[Math.min(attempt - 1, backoffs.length - 1)]));
      continue;
    }
    return { ...result, attempts: attempt };
  }
  throw lastError ?? new LlmError(502, 'request', 'LLM 请求失败。');
}

function authHeaders(config: LlmConfig): Record<string, string> {
  return config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {};
}

function truncate(text: string, max = 300): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed || '(无响应体)';
}
