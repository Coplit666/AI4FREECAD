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
  return {
    baseUrl,
    apiKey: (env.LLM_API_KEY || '').trim(),
    model: (env.LLM_MODEL || '').trim(),
    temperature: Number(env.LLM_TEMPERATURE ?? 0.2) || 0.2,
    timeoutMs: Number(env.LLM_TIMEOUT_MS ?? 120000) || 120000,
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
  const data = (await res.json().catch(() => null)) as { data?: Array<{ id?: string }> } | null;
  const first = data?.data?.find((m) => typeof m?.id === 'string' && m.id)?.id;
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
      const data = (await res.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      } | null;
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim().length > 0) {
        return { content, formatMode: mode };
      }
      throw new LlmError(502, 'empty', '模型返回了空内容。');
    }

    const upstream = await res.text().catch(() => '');
    if (res.status === 400 || res.status === 422) {
      // 请求被拒：多半是 response_format 不受支持 → 降一级输出模式重试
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

function authHeaders(config: LlmConfig): Record<string, string> {
  return config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {};
}

function truncate(text: string, max = 300): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed || '(无响应体)';
}
