# HANDOFF · 2026-11-22 Command Center M-E 收官 + 模型固定期路线（M-F）

## 当前目标
AI4freeCAD 支线（`command-center/`）M-A~M-E 已全部落地并验证。**用户决定：不再下载新模型，qwen3.5-9b（官方 llama.cpp b12606，8080，纯 CPU）固定为规划模型** → 转入 M-F 路线：在模型不动的前提下，用工程手段把"自然语言→计划"的可用性拉满。

## 进度状态
- **已完成**
  - M-A~M-D 全链：自然语言→受限规划→确定性门禁→执行→真实 DXF→改图单（`command-center/README.md` 路线段有全表与判据）
  - M-E 三件：会话持久化（`src/core/persistence.ts`）、DXF 装载（`src/components/AuditExportView.tsx` 装载按钮 + `/api/load-dxf`）、改图单导出（`src/core/changeSheet.ts` + 审计页"改图单"格式与记录选择器）
  - 载体四件入库：`dxfrt 0.1.0`（M6）/ `retreg 0.1.0`（C8/D18）/ `ir2dxf 0.1.0`（IR→DXF）/ `dxf2ir 0.1.0`（DXF→IR 装载，模板约束识别 + 往返不变量判据）
  - 测试读数：npm 53/53（`cd command-center && npm test`）；pytest ir2dxf 28、dxf2ir 14（`.venv/Scripts/python.exe -m pytest <包>/tests -q`）
  - 浏览器实测 ✓：改图单渲染（规则指纹 4dd50542… 与登记一致）、装载 DXF 按钮、持久化恢复（IAB 页 localhost:3008）
  - 今日提交链：`3145ddd` 持久化 → `0e65d61` dxf2ir → `396696c` 归因修正 → `3fbc30c` 少样本 → `ee6dcc1` 图层名强化 → `15f65d7` 改图单 → `ee6dcc1`/`177d7d6` 提示与踩坑记录
- **进行中**
  - qwen3.5-9b 映射质量重验：基础设施已修（官方 llama.cpp b12606、8080、`--jinja`、按请求关思考），4 次请求 43~98s 全部干净返回零塌缩；但映射仍随机退化（最好 5 步对 4，最差槽/bore/centerline 刷屏）——天花板确认在模型侧，少样本（`server.ts` buildSystemInstruction 注入预设示例，`3fbc30c`）无效
- **未开始**
  - ~~换 `qwen3-4b-instruct-2507` 后的重验~~ **用户否决（2026-11-22）：不再下载新模型，qwen3.5-9b 固定**；收益评估存档于对话与记忆，若未来上游 GDN kernel 修稳（见 README 踩坑记录上游 issue 链）可重启此路
  - 主仓侧 E7/材料表边界矩阵、M6 收编工单（用户指示暂缓：先不管主仓）

## 关键决策与约束
- llama-server 启动**必须带 `--jinja`**：不带则 GGUF 模板不加载、`chat_template_kwargs` 失效（120s 不返回）。完整命令：`D:/lmstudio-mcp/official-llamacpp/llama-server.exe -m "C:/Users/15185/.lmstudio/models/unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-UD-Q4_K_XL.gguf" --port 8080 --host 127.0.0.1 -c 8192 --jinja`
- `command-center/.env.local` 的 `LLM_EXTRA_BODY={"max_tokens":3000,"chat_template_kwargs":{"enable_thinking":false}}` 必须保留：--jinja 后默认思考仍开（34s 空 content 实测），kwargs 是唯一关思考通道（llama.cpp 原生支持，LM Studio 不支持）
- qwen3.5-9b 塌缩归因定案：**模型层**（DeltaNet+MTP 在 llama.cpp 不成熟），LM Studio 捆绑运行时与官方构建均随机退化，形态随引擎而异（乱码 ?×N / grammar 400 / 空 content）；运行时护栏已撤销（换模型后无需），运行时锁定尝试均被启动更新器覆盖
- provider 默认非流式（grammar 约束下 stream:true 曾 200 空流）；三级降级 json_schema→json_object→none 覆盖官方 llama.cpp 的 grammar 栈崩溃塌缩形态
- 确定性门禁兜底：塌缩期垃圾计划零落图（复演：`cd command-center && npx tsx scripts/plan-gate-check.mts ../_demo/cc-e2e/qwen.plan.fewshot.json`）
- git log 中文偶发终端码页乱码——显示问题，`git show --format=%s` 核过存储正确

## 下一步路线（M-F：模型固定期的规划质量与韧性，2026-11-22 规划）

前提：模型不动（qwen3.5-9b @ 8080 官方 b12606，纯 CPU），少样本/提示强化已验证无效（3fbc30c、ee6dcc1），
故路线从"提高单次采样质量"转向"用工程手段消化随机性"。

- **F0 环境固化（0.5h）**：`scripts/llama-server-8080.bat` 固化本文件"关键决策"里的启动命令（--jinja 必带），
  用 serve-3008.bat 同款独立控制台模式解决"服务器随会话死"（serve-3008.bat 已验证该模式可行）
- **F1 塌缩自愈 + 塌缩率观测（0.5 天）**：provider 增加塌缩签名检测（空 content / `?`×N 重复 / 三级降级全失败）
  → 自动重试 ≤2 次（退避 2s/8s）；`/api/health` 增加当日请求数/塌缩数统计——把"持续抽样观察"自动化
- **F2 选优（已实现并验收，设计经一轮实测修正）**：`/api/plan` 采样 N=3（`LLM_PLAN_SAMPLES` 可调）
  → 每份过确定性门禁打分。**第一版"精确参数投票"实测失败**：模型连基板尺寸都在采样间漂移
  （180×120 抽成 200×140），(moduleId, params) 完全一致的键凑不齐过半数 → 422。
  修正为三信号选优（首义 = **需求忠实度**：prompt 数字在计划参数中的覆盖率，其次 block 数、
  重复步、warn）——塌缩/照抄少样本示例的份沉底。实测三采样 452s、选中份 faithful=25%
  （另两份 0%），基板 180×120 正确但链仍残缺（4 个重复垃圾基板、无倒圆/孔/标注）——
  **验收标准（链完整）确认无法由该模型达成，F4 确定性骨架解析器升级为达成标准的唯一路径**
- **F3 人工修正流（✅ 已落地）**：PlanBuilderPanel"一键应用建议值"（门禁 suggestedValue 字段，M-E 期已有）；
  **重复步徽标已补**（F3 新增）：与更早步骤模块+参数完全一致 → 步骤卡片显示"与第 N 步重复"琥珀徽标
  （幻觉输出的可视化标记，npm 58/58 全绿）
- **F4 确定性骨架解析器（✅ 已落地并达成验收标准，用户拍板执行）**：
  `src/server/skeletonParser.ts` 正则槽位抽取（基板/倒圆/主孔/孔阵/槽/中心线/标注，
  支持 Ø/φ/直径 变体、X/Y 正负偏移、缺省边距自动取安全值），8 单测含验收提示词全链用例；
  `/api/plan` 骨架优先——命中即零 LLM 调用直出（实测 2.08s vs LLM 路径 90-452s），
  解析不出基板锚点回退 LLM 路径（best-of-N + 门禁）。
  **验收标准达成**：模块链完整（基板→倒圆→主孔→孔阵→中心线→标注）、参数精确
  （180×120 / R8 / Ø28@(0,10) / 2×2 Ø6 边距15）、零塌缩零幻觉；门禁 0 拦截、
  引擎 9 实体、ir2dxf 对账 9/9、DXF 交付。`/api/health` 增 skeletonHits 观测
- **验收（沿用原换模型标准）**：3 次采样中 ≥2 次满足——基板步骤第一位且参数正确（180×120）、
  模块链含倒圆/主孔/阵列/中心线/标注、无重复步、零塌缩；对照基线 = `_demo/cc-e2e/qwen.plan.*.json` 历次档案。
  通过后 `npx tsx scripts/plan-gate-check.mts <计划文件>` + `/api/exec` 全链交付，更新记忆
- **执行顺序**：F0 → F1 → F2 → F3 →（拍板后）F4；每步独立可交付，F2 完成即重跑验收

## 风险与阻塞
- llama-server（8080）随启动它的会话/控制台存活——新窗口先按"关键决策"里的命令重启再测（F0 落地后改用 bat）
- Command Center（3008）用 `scripts/serve-3008.bat` 独立控制台模式最稳（后台任务机制挂不住长驻进程，实测两次静默退出）
- 服务残留进程杀树：`taskkill /F /T /PID <pid>`（TaskStop 杀不掉 Windows 子进程；先 `netstat -ano | grep LISTENING` 查 3008/8080）
- `reference/` 主仓快照停在 2026-11-01：E7 返资单/材料表边界矩阵可能已有进展，动主仓相关内容前先刷新快照
- qwen3.5-9b 模型层塌缩仍在：M-F 的 F1/F2 就是它的工程对策；塌缩期由门禁零落图兜底，结构化产物验收只认门禁全绿的运行
