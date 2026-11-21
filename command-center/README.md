# AI4CAD Command Center

AI4CAD 自动化控制台：自然语言需求解析 → 受控 CAD 操作模块编排 → **确定性规则引擎**执行 → 审计导出。

> 哲学与主仓 ai4cad 一致：**AI 只出主意，确定性引擎干活**。LLM 输出一律不信任——
> moduleId 白名单 + 参数消毒在服务端，几何边界校验（最小壁厚/倒圆极限/图层规范/网格吸附）
> 在前端确定性引擎，执行全程留痕可回滚。

## 架构

```
自然语言需求 ──► /api/plan（LLM 受限规划，仅输出白名单内的 moduleId + 结构化参数）
                    │
                    ▼
            确定性规则引擎（前端）── block/warn 两级门禁 ──► 确定性执行
                    │                                        │
                    ▼                                        ▼
              规则拦截（零落图）                  图纸状态 + AutoLISP 指令流 + 审计快照
```

- `src/core/cadCatalog.ts` — 8 个 CAD 模块 + 6 条确定性规则 + 3 个工程预设
- `src/core/deterministicEngine.ts` — 校验/执行/审计，纯函数，可用 `npm test` 单测
- `llmProvider.ts` — 通用 **OpenAI 兼容** LLM 客户端（不绑定服务商，详见下表）
- `server.ts` — Express：`/api/plan`（LLM 规划 + 白名单消毒）、`/api/health`（含 LLM 配置状态）

## 快速开始

```bash
npm install
cp .env.example .env.local   # 按需配置 LLM 后端；不配置则进入零 AI 模式
npm run dev                  # http://localhost:3000
```

| 命令 | 说明 |
|---|---|
| `npm run dev` | 开发模式（Express + Vite 中间件） |
| `npm run build` | 生产构建到 `dist/`（`NODE_ENV=production npm start` 部署） |
| `npm run lint` | TypeScript 类型检查（noEmit） |
| `npm test` | 确定性引擎单测（node:test） |

**零 AI 模式**：未配置 LLM 时，预设方案（伺服法兰板/导轨滑座/传感器支架）与手动模块编排
完全可用——规划步骤跳过，确定性校验与执行不受影响。

## LLM 后端配置（OpenAI 兼容接口）

只需三个环境变量：`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`。
`LLM_MODEL` 留空时服务会自动请求 `{LLM_BASE_URL}/models` 取第一个可用模型（本地推理友好）。

| 服务商 | LLM_BASE_URL | LLM_MODEL 示例 | 密钥 |
|---|---|---|---|
| **LM Studio（本地）** | `http://localhost:1234/v1` | 留空自动发现已加载模型 | 可空 |
| **Ollama（本地）** | `http://localhost:11434/v1` | 留空自动发现 | 可空 |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` | 必填 |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` | 必填 |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | 必填 |
| Moonshot Kimi | `https://api.moonshot.cn/v1` | `kimi-k2-turbo-preview` | 必填 |
| Gemini（兼容层） | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` | 必填 |

可选：`LLM_TEMPERATURE`（默认 0.2）、`LLM_TIMEOUT_MS`（默认 120000）、`PORT`（默认 3000）。

结构化输出自动三级降级：`json_schema` → `json_object` → 纯指令约束，
以适配各家对 response_format 的支持差异；模型输出始终经过服务端白名单 + 参数消毒。

## LM Studio 接入（推荐起步路径）

1. LM Studio → Developer → Start Server（默认 `http://localhost:1234`）
2. 加载任意支持 tool-use/json 输出的模型（Qwen / GLM / Llama 系皆可）
3. `.env.local` 三行即可：

```
LLM_BASE_URL=http://localhost:1234/v1
LLM_API_KEY=
LLM_MODEL=
```

## 验证

```bash
curl http://localhost:3000/api/health
# {"ok":true,"service":"ai4cad-command-center","llm":{"configured":true,...}}
```

## 路线（M-A → M-E）

- **M-A 原型落地** ✅ 本仓库 `command-center/`
- **M-B 零 AI 可用** ✅ 预设 + 手动编排不依赖 LLM；provider 可插拔
- **M-C 桥接真实 DXF** ✅ `POST /api/exec` 调后端 `ir2dxf` 载体（工作区 `../ir2dxf/`）：
  受控 IR → ezdxf 忠实转录 → 回读逐实体对账，**判红即零落盘**（dxfrt 同款交付语义）。
  产物与报告落 `command-center/out/`（`/out/<name>.dxf` 直接下载）。
  前置：`.venv` 安装 `pip install -e ir2dxf`（或 `CC_PYTHON` 指定解释器）。
- **M-D 规则对齐主仓**：6 条规则映射主仓 RuleLoader 口径；审计导出对齐 digest 追溯链
- **M-E 并入修订闭环**：审计快照 before/after 作为改图单表达形式
