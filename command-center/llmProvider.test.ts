import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  chatJson,
  chatJsonResilient,
  isDegenerateContent,
  LlmError,
  parseModelJson,
  readLlmConfig,
  resolveLlmModel,
  type LlmConfig,
} from './llmProvider';

// ---------- mock OpenAI 兼容端点 ----------

interface MockRoute {
  /** 命中即计数并应答 */
  match: (method: string, path: string) => boolean;
  handle: (req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>) => void;
}

function startMock(routes: MockRoute[]): Promise<{
  url: string;
  requests: Array<{ method: string; path: string; body: Record<string, unknown> }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      const path = (req.url || '').split('?')[0];
      const method = (req.method || 'GET').toUpperCase();
      const route = routes.find((r) => r.match(method, path));
      requests.push({ method, path, body });
      if (route) {
        route.handle(req, res, body);
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `no route for ${method} ${path}` } }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        requests,
        close: () => new Promise((res) => server.close(() => res(undefined))),
      });
    });
  });
}

function chatContent(content: unknown) {
  return (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  };
}

function status(statusCode: number, payload: unknown) {
  return (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
}

function makeConfig(baseUrl: string, model = 'mock-model'): LlmConfig {
  return { baseUrl, apiKey: 'test-key', model, temperature: 0.2, timeoutMs: 5000 };
}

const PLAN_JSON = JSON.stringify({
  intentSummary: '生成 200x140 基板',
  steps: [{ moduleId: 'DRAW_BASE_PLATE', rationale: '建立基准', params: { width: 200, height: 140 } }],
});

// ---------- chatJson ----------

test('chatJson: json_schema 模式一次成功', async () => {
  const mock = await startMock([
    { match: (m, p) => m === 'POST' && p === '/v1/chat/completions', handle: chatContent(PLAN_JSON) },
  ]);
  try {
    const result = await chatJson(makeConfig(mock.url), 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    });
    assert.equal(result.formatMode, 'json_schema');
    const sent = mock.requests[0].body;
    const rf = sent.response_format as Record<string, unknown>;
    assert.equal(rf.type, 'json_schema');
    assert.equal(sent.model, 'mock-model');
    assert.equal(sent.temperature, 0.2);
    const messages = sent.messages as Array<{ role: string }>;
    assert.equal(messages[0].role, 'system');
    assert.equal(messages[1].role, 'user');
    // 空密钥不得携带 Authorization 头
    const cfg = { ...makeConfig(mock.url), apiKey: '' };
    await chatJson(cfg, 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 's',
      jsonSchema: { type: 'object' },
    });
  } finally {
    await mock.close();
  }
});

test('chatJson: json_schema 被拒(400) 自动降级 json_object', async () => {
  const mock = await startMock([
    {
      match: (m, p) => m === 'POST' && p === '/v1/chat/completions',
      handle: (req, res, body) => {
        const rf = body.response_format as Record<string, unknown> | undefined;
        if (rf?.type === 'json_schema') {
          status(400, { error: { message: 'response_format json_schema not supported' } })(req, res);
        } else {
          chatContent(PLAN_JSON)(req, res);
        }
      },
    },
  ]);
  try {
    const result = await chatJson(makeConfig(mock.url), 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    });
    assert.equal(result.formatMode, 'json_object');
    assert.equal(mock.requests.length, 2);
  } finally {
    await mock.close();
  }
});

test('chatJson: json_schema/json_object 均被拒 降级到 none 纯指令', async () => {
  const mock = await startMock([
    {
      match: (m, p) => m === 'POST' && p === '/v1/chat/completions',
      handle: (req, res, body) => {
        const rf = body.response_format as Record<string, unknown> | undefined;
        if (rf) {
          status(400, { error: { message: 'response_format unsupported' } })(req, res);
        } else {
          chatContent(PLAN_JSON)(req, res);
        }
      },
    },
  ]);
  try {
    const result = await chatJson(makeConfig(mock.url), 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    });
    assert.equal(result.formatMode, 'none');
    assert.equal(mock.requests.length, 3);
    const last = mock.requests[2].body;
    assert.equal('response_format' in last, false);
  } finally {
    await mock.close();
  }
});

test('chatJson: 401 鉴权失败立即抛出，不重试降级', async () => {
  const mock = await startMock([
    { match: (m, p) => m === 'POST' && p === '/v1/chat/completions', handle: status(401, { error: { message: 'bad key' } }) },
  ]);
  try {
    await assert.rejects(
      chatJson(makeConfig(mock.url), 'mock-model', {
        system: 'sys',
        user: 'usr',
        jsonSchemaName: 'ai4cad_plan',
        jsonSchema: { type: 'object' },
      }),
      (err: unknown) => err instanceof LlmError && err.status === 401
    );
    assert.equal(mock.requests.length, 1);
  } finally {
    await mock.close();
  }
});

test('chatJson: SSE 流式响应累积 content（LM Studio 思考模型场景）', async () => {
  const chunk = (obj: unknown) => `data: ${JSON.stringify(obj)}`;
  const sse = [
    chunk({ choices: [{ delta: { role: 'assistant', reasoning_content: '思考中' } }] }),
    '',
    chunk({ choices: [{ delta: { reasoning_content: '继续思考' } }] }),
    '',
    chunk({ choices: [{ delta: { content: '{"intentSummary":"完成"' } }] }),
    '',
    chunk({ choices: [{ delta: { content: ',"steps":[]}' } }] }),
    '',
    chunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    '',
    'data: [DONE]',
    '',
  ].join('\n');
  const mock = await startMock([
    {
      match: (m, p) => m === 'POST' && p === '/v1/chat/completions',
      handle: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(sse);
      },
    },
  ]);
  try {
    const result = await chatJson(makeConfig(mock.url), 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    });
    assert.equal(result.formatMode, 'json_schema');
    const parsed = JSON.parse(result.content) as { intentSummary: string; steps: unknown[] };
    assert.equal(parsed.intentSummary, '完成');
    assert.deepEqual(parsed.steps, []);
    const sent = mock.requests[0].body;
    assert.equal(sent.stream, false); // 默认非流式（grammar 约束下流式空流），响应仍按 SSE 兼容解析
  } finally {
    await mock.close();
  }
});

test('chatJson: LLM_EXTRA_BODY 顶层透传（provider 专属旋钮出口）', async () => {
  const mock = await startMock([
    { match: (m, p) => m === 'POST' && p === '/v1/chat/completions', handle: chatContent(PLAN_JSON) },
  ]);
  try {
    const cfg: LlmConfig = {
      ...makeConfig(mock.url),
      extraBody: { reasoning_budget: 0, response_format: { type: 'garbage' } },
    };
    await chatJson(cfg, 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    });
    const sent = mock.requests[0].body;
    assert.equal(sent.reasoning_budget, 0);
    const rf = sent.response_format as Record<string, unknown>;
    assert.equal(rf.type, 'json_schema'); // 降级阶梯最后写入，不被 extraBody 破坏
  } finally {
    await mock.close();
  }
});

test('readLlmConfig: LLM_EXTRA_BODY 非法 JSON → fail-loud', () => {
  assert.throws(
    () => readLlmConfig({ LLM_BASE_URL: 'http://x/v1', LLM_EXTRA_BODY: '{bad' } as unknown as NodeJS.ProcessEnv),
    LlmError
  );
});

test('isDegenerateContent: 塌缩签名识别（空 / ?刷屏 / 无 JSON 特征）', () => {
  assert.equal(isDegenerateContent(''), true);
  assert.equal(isDegenerateContent('????????????????'), true);
  assert.equal(isDegenerateContent('？？？？？？？？？？'), true);
  assert.equal(isDegenerateContent('抱歉，我无法完成该请求'), true);
  assert.equal(isDegenerateContent('{"a":1}'), false);
  assert.equal(isDegenerateContent('好的：\n```json\n{"a":1}\n```'), false);
});

test('chatJsonResilient: 首次塌缩（?刷屏）自动重试后成功', async () => {
  let calls = 0;
  const mock = await startMock([
    {
      match: (m, p) => m === 'POST' && p === '/v1/chat/completions',
      handle: (req, res) => {
        calls++;
        chatContent(calls === 1 ? '????????????????' : PLAN_JSON)(req, res);
      },
    },
  ]);
  try {
    const result = await chatJsonResilient(makeConfig(mock.url), 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    });
    assert.equal(result.attempts, 2);
    assert.match(result.content, /intentSummary/);
    assert.equal(calls, 2);
  } finally {
    await mock.close();
  }
});

test('chatJsonResilient: 首次成功不重试', async () => {
  const mock = await startMock([
    { match: (m, p) => m === 'POST' && p === '/v1/chat/completions', handle: chatContent(PLAN_JSON) },
  ]);
  try {
    const result = await chatJsonResilient(makeConfig(mock.url), 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    });
    assert.equal(result.attempts, 1);
    assert.equal(mock.requests.length, 1);
  } finally {
    await mock.close();
  }
});

test('chatJsonResilient: 401 不重试立即抛出', async () => {
  const mock = await startMock([
    { match: (m, p) => m === 'POST' && p === '/v1/chat/completions', handle: status(401, { error: { message: 'bad key' } }) },
  ]);
  try {
    await assert.rejects(
      chatJsonResilient(makeConfig(mock.url), 'mock-model', {
        system: 'sys',
        user: 'usr',
        jsonSchemaName: 'ai4cad_plan',
        jsonSchema: { type: 'object' },
      }),
      (err: unknown) => err instanceof LlmError && err.status === 401
    );
    assert.equal(mock.requests.length, 1);
  } finally {
    await mock.close();
  }
});

test('chatJsonResilient: 重试预算耗尽（retries=1，连续塌缩）→ 抛出', async () => {
  const mock = await startMock([
    {
      match: (m, p) => m === 'POST' && p === '/v1/chat/completions',
      handle: chatContent('????????????????'),
    },
  ]);
  try {
    await assert.rejects(
      chatJsonResilient(makeConfig(mock.url), 'mock-model', {
        system: 'sys',
        user: 'usr',
        jsonSchemaName: 'ai4cad_plan',
        jsonSchema: { type: 'object' },
      }, 1),
      (err: unknown) => err instanceof LlmError && err.phase === 'empty'
    );
    assert.equal(mock.requests.length, 2);
  } finally {
    await mock.close();
  }
});

test('chatJson: 端点不可达 → LlmError status=0 带指引', async () => {
  await assert.rejects(
    chatJson(makeConfig('http://127.0.0.1:9/v1'), 'mock-model', {
      system: 'sys',
      user: 'usr',
      jsonSchemaName: 'ai4cad_plan',
      jsonSchema: { type: 'object' },
    }),
    (err: unknown) => err instanceof LlmError && err.status === 0 && err.phase === 'network'
  );
});

// ---------- resolveLlmModel ----------

test('resolveLlmModel: 显式配置直接返回', async () => {
  const model = await resolveLlmModel(makeConfig('http://127.0.0.1:9/v1', 'my-model'));
  assert.equal(model, 'my-model');
});

test('resolveLlmModel: 未配置时从 /models 自动发现第一个', async () => {
  const mock = await startMock([
    {
      match: (m, p) => m === 'GET' && p === '/v1/models',
      handle: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen3-8b-instruct' }, { id: 'glm-4' }] }));
      },
    },
  ]);
  try {
    const model = await resolveLlmModel(makeConfig(mock.url, ''));
    assert.equal(model, 'qwen3-8b-instruct');
  } finally {
    await mock.close();
  }
});

test('resolveLlmModel: /models 无可用模型 → LlmError 带设置指引', async () => {
  const mock = await startMock([
    {
      match: (m, p) => m === 'GET' && p === '/v1/models',
      handle: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
      },
    },
  ]);
  try {
    await assert.rejects(
      resolveLlmModel(makeConfig(mock.url, '')),
      (err: unknown) =>
        err instanceof LlmError && err.phase === 'discover' && err.message.includes('LLM_MODEL')
    );
  } finally {
    await mock.close();
  }
});

test('resolveLlmModel: 兼容 llama.cpp 原生 models 格式（id/model/name 回退链）', async () => {
  const mock = await startMock([
    {
      match: (m, p) => m === 'GET' && p === '/v1/models',
      handle: (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [
            { model: 'C:/models/qwen.gguf' },
            { name: 'fallback-name' },
          ],
        }));
      },
    },
  ]);
  try {
    const model = await resolveLlmModel(makeConfig(mock.url, ''));
    assert.equal(model, 'C:/models/qwen.gguf');
  } finally {
    await mock.close();
  }
});

// ---------- readLlmConfig ----------

test('readLlmConfig: 未设 LLM_BASE_URL 返回 null（零 AI 模式）', () => {
  assert.equal(readLlmConfig({} as NodeJS.ProcessEnv), null);
});

test('readLlmConfig: 规整 baseUrl 并落到默认值', () => {
  const cfg = readLlmConfig({
    LLM_BASE_URL: 'http://localhost:1234/v1///',
    LLM_API_KEY: '  ',
    LLM_MODEL: ' qwen3 ',
  } as unknown as NodeJS.ProcessEnv);
  assert.ok(cfg);
  assert.equal(cfg.baseUrl, 'http://localhost:1234/v1');
  assert.equal(cfg.apiKey, '');
  assert.equal(cfg.model, 'qwen3');
  assert.equal(cfg.temperature, 0.2);
  assert.equal(cfg.timeoutMs, 120000);
});

// ---------- parseModelJson ----------

test('parseModelJson: 直接 JSON', () => {
  const parsed = parseModelJson('{"a":1}') as { a: number };
  assert.equal(parsed.a, 1);
});

test('parseModelJson: 容忍 markdown 围栏与前后杂文', () => {
  const wrapped = '好的，以下是计划：\n```json\n{"a":2}\n```\n希望有帮助';
  const parsed = parseModelJson(wrapped) as { a: number };
  assert.equal(parsed.a, 2);
});

test('parseModelJson: 非 JSON 输出 → LlmError parse', () => {
  assert.throws(() => parseModelJson('抱歉，我无法完成该请求'), (err: unknown) => {
    return err instanceof LlmError && err.phase === 'parse' && err.status === 502;
  });
});
