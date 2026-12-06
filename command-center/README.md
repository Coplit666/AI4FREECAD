# AI4CAD Command Center · 环保工艺 CAD

**环保工艺专业方向（化工污水处理）**的 CAD 自动化控制台：自然语言工艺需求解析
→ 受控 CAD 操作模块编排 → **确定性规则引擎**执行 → 审计导出。
当前领域词汇：构筑物（池体框+名称）/工艺管线/注释文本/中心线/尺寸标注/标高符号，
首攻图纸类型为**工艺流程图（PFD）**；**高程图（纵断面）已完成实现与四层验证**，
平面布置图为下一候选批次。

> 哲学与主仓 ai4cad 一致：**AI 只出主意，确定性引擎干活**。LLM 输出一律不信任——
> moduleId 白名单 + 参数消毒在服务端，几何边界校验（构筑物包络/文本字高域/管段长度/
> 图层规范/模数吸附/标高数值域/水质词表/构筑物序列合法性）在前端确定性引擎，执行全程留痕可回滚。
> 领域转型记录：M-H 前为机械安装板语域（历史验收档案见路线段 M-A~M-H）。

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

- `src/core/cadCatalog.ts` — 11 个工艺 CAD 模块 + 13 条确定性规则 + 8 个标准图层 + 化工废水 PFD / 高程图 / 平面布置图三个预设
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

**零 AI 模式**：未配置 LLM 时，预设方案（化工废水 PFD / 高程图）、受控编辑句式与手动模块编排
完全可用——规划步骤跳过，确定性校验与执行不受影响。

## LLM 后端配置（OpenAI 兼容接口）

只需三个环境变量：`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`。
`LLM_MODEL` 留空时服务会自动请求 `{LLM_BASE_URL}/models` 取第一个可用模型（本地推理友好）。

| 服务商 | LLM_BASE_URL | LLM_MODEL 示例 | 密钥 |
|---|---|---|---|
| **官方 llama.cpp（独立 server，推荐）** | `http://localhost:8080/v1` | 留空自动发现 | 可空 |
| LM Studio（本地） | `http://localhost:1234/v1` | 留空自动发现已加载模型 | 可空 |
| Ollama（本地） | `http://localhost:11434/v1` | 留空自动发现 | 可空 |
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

### qwen3.5 实测踩坑记录（2026-11-21，两独立问题 + 引擎结论更新）

- **思考关闭（两条路均验证）**：qwen3.5 系思考为模板硬编码，LM Studio 的 API 开关全无效
  （上游 bug #1990）。LM Studio 路径：改模型 Prompt 模板（末尾 if/else 块替换为无条件
  `{{- '<think>\n\n</think>\n\n' }}`）；**官方 llama.cpp 路径（推荐）**：按请求传
  `chat_template_kwargs={"enable_thinking":false}`（经 `LLM_EXTRA_BODY`，3.4s/次，
  LM Studio 不支持该参数）。
- **随机塌缩（归因 2026-11-22 定稿，上游实锤）**：Qwen3.5 = 混合架构（少量全注意力 +
  大量 **Gated DeltaNet/GDN** 层）；llama.cpp 的 GDN 支持初版合入即回退，其后端 kernel
  有一串已确认 garbage bug——Vulkan [#21888](https://github.com/ggml-org/llama.cpp/issues/21888)
  （驱动升级即愈）/[#27237](https://github.com/ggml-org/llama.cpp/issues/27237)
  （AMD 7900XTX ubatch=512 塌、1024/4096 不塌，以 stale 自动关闭**未真正修复**）；
  另见 SYCL [#21589](https://github.com/ggml-org/llama.cpp/issues/21589)、
  multi-GPU [#20052](https://github.com/ggml-org/llama.cpp/issues/20052)、
  Metal [#20342](https://github.com/ggml-org/llama.cpp/issues/20342)。
  "随机塌缩"的机理 = 每次请求的 batch/ubatch 形状不同踩中不同 kernel 路径。
  缓解（非根治）：CPU 后端塌缩概率最低（当前 8080 纯 CPU；注意 2026-10 也发现过
  CPU 后端 garbage bug——CPU 是"概率最低"而非"免疫"）；GPU 提速可试驱动升级或
  调大 Physical Batch Size（512→1024/4096，[#27237](https://github.com/ggml-org/llama.cpp/issues/27237) 实证）；
  换非 DeltaNet 模型（qwen3-4b-instruct-2507 等）可彻底绕开——**已评估并否决
  （2026-11-22 用户拍板：qwen3.5-9b 固定为规划模型，不下载新模型），改走 M-F 工程路线消化随机性。**
  MTP 是独立轨道（speculative decoding），GGUF 导出不含 MTP 权重，与塌缩无关。
- **架构兜底**：模型级不稳定由确定性门禁兜住——塌缩期产生的垃圾计划被
  规则引擎拦截，零落图（`scripts/plan-gate-check.mts` 可复演）。
- **流式注意（归因待重验）**：grammar 约束下 `stream:true` 曾观察到 200 空流，
  provider 已默认非流式；该现象当时处于塌缩期，未必是独立 bug。
  需要流式时 `LLM_EXTRA_BODY={"stream":true}`。
- **/v1/models 兼容**：provider 自动发现同时支持 OpenAI `data` 格式与
  llama.cpp 原生 `models` 格式（id/model/name 回退链）。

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
- **M-D 规则对齐 + digest 追溯链** ✅
  - 规则登记 `rules/mechanical-console.yaml` 为唯一真源，口径对齐主仓 RuleLoader
    （fail-loud / 开头操作符后必须数值 / severity 词表 ERROR·WARNING·INFO·HINT /
    `条文 N → 编译 M` 兑现判据）；`GET /api/rules` 装载失败即 500（门禁宁可不开），
    前端回退冻结快照并明示。severity 映射：ERROR→block，其余→warn（明示降级）。
    `ui:` 扩展块携带引擎键与 UI 阈值；超出表达式语言的语义落在派生属性
    （layerOk / wallThickness / filletRatio 等，与主仓 slope/Ct 同例）。
  - 一致性闸门（`npm test`）：YAML 映射 ↔ 引擎冻结快照逐字段相等 + 主仓表达式
    求值与前端引擎对同一输入**双评估同裁决**（口径互证）。
  - digest 追溯链（口径同主仓 digest.py：折 LF 再哈希 / canonical JSON 逐字节跨栈同构）：
    每条审计记录钉入 `rulesDigest`；IR 导出嵌入 `digest` 块（ir_sha256 / rules_sha256）；
    ir2dxf 报告自算 `ir.sha256`（canonical）与 `ir.file_sha256`（字节折 LF）——
    DXF → 报告 → IR → 规则快照，全链可独立重算核对。
- **M-E 修订闭环（支线内版）** 🚧
  - **会话持久化** ✅ 图纸/审计/规则/计划跨刷新保留（fail-safe localStorage，
    版本号键，损坏即回退初始态）；「重置会话」按钮恢复初始演示方案。
  - **DXF 装载（能改图）** ✅ `POST /api/load-dxf` 调 `dxf2ir` 载体（工作区 `../dxf2ir/`，
    与 ir2dxf 互补构成 IR↔DXF 双向）：**模板约束识别**——只认九类受控实体
    （矩形/倒圆矩形/胶囊槽/矩形口袋腔/圆/CENTER 线中心线/管线段/文本/三角箭头/线性标注），
    认不出的一条不丢如实列账；图层线型降级、ACI 颜色映射均明记 notes。判据：装载→导出→再装载
    逐实体签名零差异（往返不变量，含幂等轮次）。
  - **改图单导出** ✅（15f65d7，M-K 升 v2）：`changeSheet.ts` 实体几何签名多重集 diff
    （参数变更 = 删除+新增对）+ 审计链 successorSnapshot 唯一读法 + Markdown 改图单
    （schema `ai4cad.change-sheet/v2`，记录头含规则指纹）；审计页"改图单"格式
    （默认）+ 已提交记录选择器，浏览器实测渲染 ✓。
- **M-F 规划质量与韧性（模型固定期，2026-11-22 规划）** ✅ 收官（F0~F4 全落地）
  前提：用户决定不再下载新模型，qwen3.5-9b（官方 llama.cpp b12606，8080，纯 CPU）固定为规划模型；
  少样本/提示强化已验证无效 → 路线转向"用工程手段消化模型随机性"（详见 `../HANDOFF.md`）：
  - **F0 环境固化** ✅ `scripts/llama-server-8080.bat`（--jinja 必带，独立控制台模式）
  - **F1 塌缩自愈 + 观测** ✅ provider 塌缩签名检测自动重试 ≤2 次（退避 2s/8s）；
    /api/health 当日请求数/塌缩数统计
  - **F2 best-of-N 门禁选优** ✅（设计经实测修正：**精确参数投票失败**——采样间
    连基板尺寸都漂移，过半数凑不齐 → 422；改为三信号选优，首义=需求忠实度
    （prompt 数字在计划参数中的覆盖率），其次 block 数/重复步/warn。实测选中份
    faithful=25%、链仍残缺 → 确认 qwen3.5-9b 无法达成验收标准）
  - **F3 人工修正流** ✅ 一键应用门禁建议值；重复步幻觉徽标（333ea0a，npm 58/58）
  - **F4 确定性骨架解析器** ✅（9bdec58，用户拍板执行）——**M-F 终极路径，验收标准达成**：
    `src/server/skeletonParser.ts` 正则槽位直出（覆盖引擎全部 7 个可执行模块），
    骨架命中即零 LLM 调用（实测 2.08s vs LLM 90-452s）、解析不出基板锚点回退
    LLM best-of-N；验收全链实测：门禁 0 拦截 → 引擎 9 实体 → ir2dxf 对账 9/9 →
    DXF 交付；/api/health 增 skeletonHits 观测
- **M-G 骨架泛化（2026-11-22 规划并收官）** ✅ 收官（G0~G4 全落地，验收达成）
  F4 已证明"确定性直出"是唯一达标路径，但解析器只对一种句式族鲁棒——泛化提高
  实际可用性，纯确定性侧工作、无模型风险（详见 `../HANDOFF.md`）：
  - **G1 黄金语料库** ✅ `src/server/skeletonCorpus.ts` 35 条用例四桶（variant/
    omission/combo/negative）+ runner 自检（id 唯一、moduleId 全在引擎词汇表内、
    null 期望只许 negative 桶）；语料即规格，TDD 驱动泛化
  - **G2 变体扩展** ✅ 四桶独立提交（B1 尺寸句式/单位变体/基板锚点扫描、B2 倒圆
    语序反转+主孔"正中/中央/居中"变体+多孔 matchAll+偏移段内解析、B3 "四角"启发
    2×2 孔阵+M 公称直径/螺纹孔、B4 多槽 matchAll/量词/标注动词前置句式/编辑意图
    fail-closed）；**实测揪出并修复一个真 bug**：槽偏移固定 24 字符窗口跨子句把
    邻近主孔的 X=-80 串给槽（B4-07 回归钉住：偏移窗口限本子句、仅扫动词前缀）
  - **G3 miss 分类观测** ✅ `parseSkeletonWithDiagnosis`（原签名保持兼容）→
    missReason（empty-prompt/edit-intent/no-dimension-pair/no-base-anchor）→
    /api/health `skeletonMisses` 原因分布；LLM 兜底响应带 `skeletonMiss` 字段
  - **G4 前端引导** ✅ PlanBuilderPanel 引导卡：LLM 兜底计划伴随 4 个模板句式
    一键填入 + miss 原因人话；数据线 API 实证（skeleton:false + skeletonMiss
    端到端到达），浏览器内显示验证被 llama.cpp grammar 塌缩相位挡住（连续 5 次
    500 empty grammar stack，含重启后——fail-closed 如实报错、旧计划零污染）
  - **验收读数**：npm 102/102；浏览器三类变体全链（长宽句式+语序反转 /
    四角启发+缺省边距 / 双孔双槽 mega 组合）plan→gate(0 拦截)→exec(6/9/7 实体)
    →改图单→ir2dxf 对账 6/6、9/9、7/7 全绿→DXF 三件套落盘；
    /api/health skeletonHits/skeletonMisses 观测 live
- **M-I 领域转向：环保工艺（化工污水处理）CAD（2026-11-22 用户拍板当日收官）** ✅
  用户拍板完全替换机械领域资产、首攻工艺流程图 PFD。分层处置——
  **几何层保留**（六类实体 kind 为装载兼容资产，新增 `text` 单行文本与 `line` 管线段
  → 受控八类，ir2dxf/dxf2ir bump 0.3.0，含 reconcile TEXT 对账分支与
  dxf2ir 水平文本识别/CAD_PIPE 管线层分流/PLATE_LAYERS 扩 CAD_TANK）；
  **领域层全换**（模块 10→6：DRAW_PROCESS_TANK 池框+居中名称复合产出/
  DRAW_PROCESS_LINE/ADD_TEXT_NOTE + 3 个领域无关模块；规则 mechanical-console.yaml
  → wastewater-process.yaml，ENV.* 5 条——图层/构筑物包络 100000/模数吸附 500/
  文本字高域/管段长度域；语料 47 机械条全删 → 16 工艺条；三机械预设 →
  chemical-wastewater-pfd；SESSION_VERSION 3；前端文案/分类词表/占位符/引导卡全转向）。
  **骨架招牌：流程序列直出**——"调节池→中和反应池→…→排放口" 一句 = N 构筑物框
  （含名称文本+①…编号）+ N-1 管线段 + 自动等距排布；支持米单位 ×1000、引号注释、
  独立管线段。验收读数：npm 79/79；pytest ir2dxf 41 + dxf2ir 19；CLI 跨栈往返
  零差异；浏览器序列句式全链 23/23 对账 DXF。提交链 b0ccda1（I1 text/line）→
  7042475（I2+I3 置换）。后续候选：arrow 流向箭头 kind（3 顶点三角判据）、
  高程图（▽ 标高符号）、平面布置图、构筑物圆池形
- **M-J 高程图（2026-11-24 实现与四层验证收官）** ✅
  第 9 类实体 `arrow`（3 顶点闭合零凸度四向三角）进入 ir2dxf/dxf2ir 0.4.0；
  `ADD_ELEVATION_MARK` = ▽ 倒三角 + 标高线 + EL 文本三实体，专用 `CAD_ELEV`
  图层（图层即语义；CAD_DIM 上的任意直线仍不猜）；EL×1000，规则域 [-20,100]m；
  高程序列显式 `snap: 0`——真实标高不被 500 网格吸附挪位，普通 PFD 行为不变。
  **验收读数**：npm 87/87；pytest ir2dxf 46 + dxf2ir 23；TypeScript lint 零错误；
  真实 CLI 跨栈 23→23、6 图层、签名差 0、未识别 0；浏览器 11/11 步、23 实体、
  4 个 ▽ 多边形、改图单完整，EL150 被拦截且零实体零多边形。
  **验证当场修掉五类真 bug**：AutoLISP 漏 ▽；任意三角被主轴方向静默近似；
  网格吸附把 4350/4100/3600 挪成 4500/4000/3500；标高线落 CAD_DIM 导致装载
  19/23；M-J 插入吞掉旧 `test_rect_layer_split_plate_vs_pocket` 函数头。
- **领域规则深化：水质词表 + 构筑物序列合法性（2026-11-24 收官）** ✅
  `ENV.WQ.001`：8 个受控水质指标（CODcr/CODMn/BOD5/SS/NH3-N/TN/TP/pH）及别名；
  只扫紧邻进水/出水语境或数值的候选词，未知词/疑似拼写错误阻断；普通备注、单位、
  控制词不误杀；**不校数值、限值或规范适用性**。`ENV.SEQ.001/002`：12 类构筑物节点
  归一 + 显式允许/禁止迁移表；已知末端倒流/返回上游在计划预检阶段整体阻断（零半图），
  未登记节点/迁移只提示人工确认，不冒充通用工艺规范。规则注册在 YAML，词表/迁移表
  作为浏览器可用的 bundled 数据住 `src/core/domainRules.ts`，元数据一致性与别名唯一性有判据。
  `SESSION_VERSION` 3→4：旧会话不得恢复旧规则快照并跳过新规则装载。
  **验收读数**：npm **104/104**；lint 零错误；浏览器 9 条规则、TOC 拦截零图、
  非法序列拦截零图、未知节点仅 1 告警并正常出 8 实体。全计划任一 block 均零落盘。
- **M-K 修订闭环：P0 纠偏 → 确定性编辑 → 语义改图单（2026-12-05 收官）** ✅
  **设计原则：编辑 = 改计划，不改图**——计划是唯一配方，图纸恒为"计划 + 规则"的纯函数
  （全量从空图执行）；改图单 = diff(上次提交图纸, 新图纸)。零 LLM 调用、零 Python 载体改动。
  - **K0 纠偏**（f5c5eba）：视口取景纯函数 `viewportMath.ts`（九类实体包络 + 8% 边距适配 +
    模数网格档位，缩放域 0.002–200，描边 non-scaling-stroke、文字 8px 屏幕下限）——
    旧 0.4 下限把可视范围钳在 1700×1150，工艺域池体根本进不了视野；改前基线不再被清空
    （`planEditState.ts`：计划变动只摘执行标记，实体保留作改前基线，单步在脏态从空图起步）；
    预设与解析器同构（两个预设的 `(moduleId, params)` 序列 = `parseSkeletonPlan(preset.prompt)`，
    修掉高程第 3 条跌落线落进 ④ 池框、PFD 排放口尺寸/位置与解析器不一致）；
    兜底提示词抽到 `src/server/planPipeline.ts` 并搬回环保域（判据：出现的模块 id 全在目录内、
    `CAD_*` 全在六层标准图层内）；领域措辞唯一真源 `entityDescribe.ts`（改图单与视口共用）。
  - **K1 确定性编辑解析器**（`skeletonEditor.ts` + `core/planLinks.ts`）：受控句式
    改宽/改高/改标高/改名/方向移位/绝对移位/删除/插入/加标注；未动步骤保持 stepId；
    管线只在"原本就是边到边连接"时才重连，否则不动并告警点名；删除补连、插入让位并重连、
    编号顺延如实进摘要。fail-closed：目标找不到给候选、歧义拒绝、无变化拒绝、
    高程计划插入缺标高拒绝、空计划拒绝；非编辑句式返回 null 照旧走创建骨架/LLM。
    创建路径与编辑路径共用 `buildLinkParams`（创建输出逐字节不变，语料钉着）。
  - **K2/K3 接线**：`/api/plan` 顺序 = 创建骨架 → 编辑 → LLM；编辑成功回新计划（白名单消毒、
    保留 stepId/enabled、透传引擎级 `snap`），被拒 HTTP 200 给原因与候选；`/api/health`
    增 `editHits / editRefusals`；前端请求带 `currentSteps`，编辑成功置脏态并短暂高亮被改步骤，
    被拒出红卡（候选可点击填入提示词），引导卡增改宽/删池/追加/改标高模板。
  - **K4 语义改图单**：审计记录带 `objects`（`objectNamesOfPlan`），改前/改后按（对象名, kind）
    唯一配对给 Δ（矩形分"整体平移（尺寸未变）"与"宽 W1→W2（Δ）"；池框改了而名称文本只是
    跟随移动时并成一行）；配不上的走"新增/删除对象"，老记录无 `objects` 退回纯几何明细（如实）。
  - **K5 标注定位**：`ADD_CENTERLINES / ADD_LINEAR_DIMENSION` 增 `target`（空 = 最新基准构筑物，
    现行为不变；给了却找不到即 block），`SESSION_VERSION` 4→5。
  - **验收读数**：npm **159/159**（104 起步只增不减）；lint 零错误；pytest ir2dxf 46 + dxf2ir 23；
    CLI 跨栈往返 21 实体 / 6 图层 / 签名差 0 / 未识别 0；浏览器三种尺度取景（PFD 1%、高程 2%、
    单池 7%，全图可见文字可读）、基线保留 + 改图单"修改（按对象）宽 6000→8000（Δ+2000）"、
    `删除曝气池` 被拒给候选且计划不动、`删除中和反应池` 执行后 ENV.SEQ.002 给出"未登记工艺迁移"告警；
    `/api/health` 的 `editHits=4 / editRefusals=1` live。提交链 f5c5eba（K0）→ 0556d87（K1–K5）。
- **M-L PFD 表达力 + 平面布置图 v1（2026-12-05 收官）** ✅
  **圆池形**：新模块 `DRAW_ROUND_TANK`（diameter 口径）产出 `circle`(CAD_TANK, role=tank) + 居中名称文本；
  门禁 `ENV.TANK.002` 圆池直径上限（`RULE_ROUND_TANK_DIAMETER`），直径模数对齐复用 `RULE_GRID_SNAP`；
  标注锚定扩到圆池（`tankFrameOf` 归一为外接方框，圆池尺寸标注读作 `Ø… mm`）；`planLinks` 认两种池模块
  并把圆池几何归一为 `width=height=diameter`；编辑器增"直径改写"与"插入圆形池"，矩形池改直径/圆池改宽高
  一律 fail-closed 拒绝。**流向箭头**：`DRAW_PROCESS_LINE` 增 `arrow`（`none|mid`，opt-in 缺省不出），
  方向由端点派生、位置取管段中点、尺寸 300（▽ 标高符号是 200，两者口径不同）；仅轴对齐生成
  （DXF 装载只认四向等腰三角，斜向管线 warn 不出箭头），管长 < 300 放不下箭头即 block。
  **平面布置图 v1**：句式 `平面布置：A (x,y) → B (x,y) → …`（独立 split——`extractSequence` 会把
  `(x,y)` 当括号修饰剥掉；任一段缺坐标即 `layout-incomplete` fail-closed）；连接改**主导轴法**
  （横/竖边到边，PFD 与高程图逐字节不变，圆池边界点 = 圆心 ± 半径）；新门禁 `ENV.LAYOUT.001`
  构筑物不重叠（rect-rect / rect-circle / circle-circle，贴边不算；block 挂在真实池步上——
  挂不存在的 stepId 会让计划级门禁静默放行）。新预设「化工废水处理站平面布置图」与解析器同构。
  **验证当场修掉两个真 bug**：序列门禁只认矩形池（圆池被漏掉 → 既漏判非法迁移又误报"跳池"未登记迁移）；
  骨架未命中原因没随错误体回传（LLM 不可达时用户只看到"端点不可达"，看不见解析为什么没接）。
  **验收读数**：npm **187/187**；lint 零错误；pytest ir2dxf 46 + dxf2ir 24（载体行为零改动，只补测试）；
  CLI 跨栈往返 18 实体 / 6 图层 / 签名差 0 / 未识别 0；浏览器布局预设 18 实体（1 圆池 + 4 箭头）、
  重叠被拦且 0 实体、圆池改直径进改图单"Ø12000→Ø8000（Δ-4000）"、缺坐标句式给出
  `layout-incomplete` 原因。提交链 2bbd78c（圆池）→ 5713194（箭头 + 平面布置）。
- **M-M 管线穿池门禁 + 场地要素 v1（2026-12-06 收官）** ✅
  **管线不穿第三方池体**（`ENV.LAYOUT.002` / `RULE_PIPE_NO_CROSSING`，block，作用域=所有计划）：
  矩形池向内收缩 EPS 后做 Liang–Barsky 裁剪、圆池取圆心到线段最近距离；**贴边、端点落在池缘、
  端点恰在圆周上都不算穿**（边到边连接线的端点必然落在池缘上）；零长线段与非有限端点不判穿
  （由 `ENV.PIPE.001` 拦）。block 挂在**真实存在的管线步**上——挂不存在的 stepId 会让计划级门禁
  静默放行。这条门禁不是假想缺口：编辑语料 K1-07「把二沉池移到 (63000,0)」会让 ⑤→⑥ 管线
  从 39000 拉到 60000、直穿 ⑦排放口 的包络，此前无门禁拦截。
  **场地要素 v1**：三个新受控模块——`DRAW_SITE_BOUNDARY`（`CAD_SITE` 虚线层，单个 plate）、
  `DRAW_ROAD`（`CAD_ROAD` 实线层，轴对齐长条 plate；斜向由引擎合成 `RULE_ROAD_AXIS` block）、
  `ADD_NORTH_ARROW`（复用 `CAD_DIM`，三实体复合：外圈圆 + 指北三角 + `N` 字符，与标高符号同款
  复合口径）。标准图层 6 → 8 层（`CAD_SITE` / `CAD_ROAD`）。尺寸上限 `ENV.SITE.001` /
  `RULE_SITE_BOUNDS`（一条条文覆盖两个模块，不带 `when`）。解析器三个独立槽位**按子句作用域**
  取尺寸/坐标（否则组合句里"在 (x, y)"会被别的子句抢先命中）；缺尺寸或缺坐标即 `no-anchor`
  fail-closed。**连带修掉一个真 bug**：`tankFrameOf` 的 plate 分支原先不校图层，场地要素 plate
  会被 `findLatestTank` / `findTankByTarget` 误认成基准构筑物（中心线/尺寸标注会挂到用地边界上），
  现收紧为"plate 且 layer === 'CAD_TANK'"（与 circle 分支同口径，即"图层即语义"）。
  **载体**：dxf2ir `PLATE_LAYERS` 扩到 `CAD_SITE` / `CAD_ROAD`（否则这两层上的矩形会被判成
  pocket，语义错）并 bump **0.4.0 → 0.5.0**；ir2dxf 零改动（无图层白名单、无 circle role 白名单）。
  **v1 明确不做**：构筑物须落在用地边界内的门禁、道路中心线、场地要素的确定性编辑、自动排布。
  **验收读数**：npm **210/210**；lint 零错误；pytest ir2dxf 46 + dxf2ir **25**；CLI 跨栈往返
  （布局预设 18 实体 / 场地要素 5 实体 / 混合 8 实体）签名差 0 / 未识别 0；浏览器：场地要素渲染
  （边界虚线无填充、道路浅填充、指北针不画机械十字线）、图层条 8 层、斜向道路被拦且原因可读、
  改图单含"用地边界 / 道路 / 指北针"对象名。提交链 2a1b3b6（穿池门禁）→ 105a7a4（场地要素）。
- **M-N 平面布置自动排布（2026-12-06 收官）** ✅
  新增 `core/layoutArrange.ts`：不给坐标、由规则算池心坐标。**规则表是人工登记的保守子集**
  （`ARRANGE_MODES = ['single', 'double']`，未知不猜——未登记形态抛错，由解析器转 fail-closed miss）。
  **单排**与 PFD 骨架等距排布逐字节同构（列距 = 最大池宽 + `GAP_X` 3000，与 PFD 池间管段同口径）；
  **两排蛇形**（首排左→右、次排右→左，每排 ⌈n/2⌉ 个）——跨排那一对因此**同 x**，主导轴法给出竖向边到边，
  **天然不穿第三方池体**（依赖 M-M 落地的穿池门禁做验收判据）；次排池数不足时最左留空位（不补位、不猜）。
  行距缺省 = 最大池高 + `GAP_Y` 6000；句式可给「行距 N / 列距 N」显式覆盖（非正/非有限回退缺省）。
  句式 `平面布置：单排布置|两排布置 A → B → C`（前缀声明，段内仍可写 圆形/直径/尺寸）；
  **排布声明与显式坐标互斥**（两者同时出现即 `layout-incomplete` fail-closed）；
  带坐标句式**不接受**间距覆盖（不静默忽略用户参数）。
  验证当场修掉一个真缺陷：`row=0` 时 `-0 * rowPitch` 产出 `-0`，会流进计划参数与 IR 签名。
  **验收读数**：npm **229/229**；lint 零错误；pytest ir2dxf 46 + dxf2ir 25（零载体改动）；
  CLI 跨栈往返（单排 14 / 两排 14 / 两排+箭头 14 实体）签名差 0 / 未识别 0；
  浏览器：两排布置 18 实体 9 步全绿、单排布置 14 实体、三类 fail-closed（声明+坐标互斥 /
  未登记环形形态 / 带坐标句式给列距）均显示 `layout-incomplete` 且提示覆盖两种句式形态。
  `SESSION_VERSION` 不 bump（解析器句式扩展不涉及规则/模块/预设/catalog 冻结快照）。提交 6ac297c。
- **M-H 引擎词汇表扩展（2026-11-22 规划并当日收官）** ✅ 收官（H1~H3 全落地）
  词汇表从 7 个可执行模块扩到 10 个：圆周孔阵(PCD)/矩形口袋腔/沉头孔（详见 `../HANDOFF.md`）：
  - **H1 ARRAY_PCD_HOLES 圆周孔阵** ✅：孔位 2π/N 精确均分（起始角 +X），数量域 2-24、
    PCD>孔径、包络壁厚门禁；骨架双向语式（"分布圆 Ø120 上均布 6 个 Ø9mm 螺栓孔" /
    "圆周均布 8x Ø6mm 定位孔，PCD160"）；实体=普通圆（role 复用）→ Python 双包零改动；
    顺带修复 skeletonParser 全部 `${DIA}?` 组合量词绑定陷阱（`?` 绑到内层 `\s*` 使直径
    符号变必需——"开 28 的孔"/"PCD160" 无符号句式自 F4 起一直静默失配）
  - **H2 CUT_RECT_POCKET 矩形口袋腔** ✅：唯一新实体 kind `pocket`（与 plate 同形，
    x/y=左下角、r=0 LWPOLYLINE）——视口虚线描边/改图单签名/ir2dxf 六类白名单/
    dxf2ir 矩形按图层分流（`PLATE_LAYERS={CAD_OUTLINE}` 外轮廓层→plate、其余层→pocket）；
    ir2dxf+dxf2ir bump 0.2.0；对账复用 lwpolyline_signature 零改动；跨栈往返零差异；
    图层复用 CAD_SLOTS（五层标准不动）
  - **H3 CUT_COUNTERBORE 沉头孔** ✅：同心双圆复合（counterbore_face 大径 +
    counterbore_pilot 小径，role 扩展不进签名）→ Python 双包零改动、往返天然成立；
    径序门禁（沉头径>通孔径）；骨架三类语式含 M 公称通孔变体 + 沉头占用段参与主孔去重
    （"中心钻 Ø20 沉头孔"只出沉头步）
  - **骨架偏移取法统一**：槽/口袋腔升级为坐标前缀并入匹配段+段重叠去重（与主孔/PCD
    同款）——修复槽的双坐标子句丢 X 缺陷（"在 X=-40，Y=30 处"内含逗号）
  - **验收读数**：npm 124/124；pytest ir2dxf 34 + dxf2ir 16；浏览器三类新特性全链
    plan→gate(0 拦截)→exec(12/7/7 实体)→改图单→ir2dxf 对账 12/12、7/7、7/7 全绿→
    DXF 落盘；SESSION_VERSION 1→2（catalog 扩展防旧会话掩盖新模块）
