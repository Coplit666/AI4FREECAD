# HANDOFF · 2026-11-22 Command Center M-F 收官 + 骨架泛化路线（M-G）

## 当前目标
AI4freeCAD 支线（`command-center/`）M-A~M-E 已全部落地并验证。**用户决定：不再下载新模型，qwen3.5-9b（官方 llama.cpp b12606，8080，纯 CPU）固定为规划模型** → 转入 M-F 路线：在模型不动的前提下，用工程手段把"自然语言→计划"的可用性拉满。

## 进度状态
- **已完成**
  - M-A~M-F 全链收官：自然语言→受限规划（F4 骨架直出为主，LLM best-of-N 兜底）→
    确定性门禁→执行→真实 DXF→改图单（`command-center/README.md` 路线段有全表与判据）
  - M-F 五件（F0~F4）全部落地：`scripts/llama-server-8080.bat`（F0）、塌缩自愈+观测（F1）、
    best-of-N 三信号选优（F2，设计经实测修正）、重复步徽标+一键应用建议值（F3）、
    确定性骨架解析器（F4，**验收标准达成**：2.08s 全链、门禁 0 拦截、ir2dxf 对账 9/9、
    零塌缩零幻觉，9bdec58）
  - 载体四件入库：`dxfrt 0.1.0`（M6）/ `retreg 0.1.0`（C8/D18）/ `ir2dxf 0.1.0`（IR→DXF）/ `dxf2ir 0.1.0`（DXF→IR 装载，模板约束识别 + 往返不变量判据）
  - 测试读数：npm 58/58（`cd command-center && npm test`）；pytest ir2dxf 28、dxf2ir 14（`.venv/Scripts/python.exe -m pytest <包>/tests -q`）
  - 浏览器实测 ✓：改图单渲染（规则指纹 4dd50542… 与登记一致）、装载 DXF 按钮、持久化恢复（IAB 页 localhost:3008）
- **进行中**
  - **M-G 骨架泛化**（见下一步路线）：G0 文档收尾进行中，G1 语料库未开始
- **未开始**
  - ~~换 `qwen3-4b-instruct-2507` 后的重验~~ **用户否决（2026-11-22）：不再下载新模型，qwen3.5-9b 固定**；收益评估存档于对话与记忆，若未来上游 GDN kernel 修稳（见 README 踩坑记录上游 issue 链）可重启此路
  - M-H 引擎词汇表扩展（圆周孔阵/沉孔/pocket）——等 G3 miss 观测数据指认需求
  - 主仓侧 E7/材料表边界矩阵、M6 收编工单（用户指示暂缓：先不管主仓）

## 关键决策与约束
- llama-server 启动**必须带 `--jinja`**：不带则 GGUF 模板不加载、`chat_template_kwargs` 失效（120s 不返回）。完整命令：`D:/lmstudio-mcp/official-llamacpp/llama-server.exe -m "C:/Users/15185/.lmstudio/models/unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-UD-Q4_K_XL.gguf" --port 8080 --host 127.0.0.1 -c 8192 --jinja`
- `command-center/.env.local` 的 `LLM_EXTRA_BODY={"max_tokens":3000,"chat_template_kwargs":{"enable_thinking":false}}` 必须保留：--jinja 后默认思考仍开（34s 空 content 实测），kwargs 是唯一关思考通道（llama.cpp 原生支持，LM Studio 不支持）
- qwen3.5-9b 塌缩归因定案：**模型层**（DeltaNet+MTP 在 llama.cpp 不成熟），LM Studio 捆绑运行时与官方构建均随机退化，形态随引擎而异（乱码 ?×N / grammar 400 / 空 content）；运行时护栏已撤销（换模型后无需），运行时锁定尝试均被启动更新器覆盖
- provider 默认非流式（grammar 约束下 stream:true 曾 200 空流）；三级降级 json_schema→json_object→none 覆盖官方 llama.cpp 的 grammar 栈崩溃塌缩形态
- 确定性门禁兜底：塌缩期垃圾计划零落图（复演：`cd command-center && npx tsx scripts/plan-gate-check.mts ../_demo/cc-e2e/qwen.plan.fewshot.json`）
- git log 中文偶发终端码页乱码——显示问题，`git show --format=%s` 核过存储正确

## 下一步路线（M-G：骨架泛化——从"一条模板句式"到"一个骨架语法"，2026-11-22 规划，用户拍板）

前提：F4 已证明确定性直出是唯一达标路径（2.08s vs LLM 90-452s、零塌缩零幻觉），
但 `skeletonParser.ts`（196 行）目前只对一种句式族鲁棒——换一种说法即静默回退
LLM 路径。泛化 = 提高实际可用性的最短路径，纯确定性侧工作、无模型风险。

- **G0 文档收尾（0.5h）**：README 状态同步（M-E 改图单 ✅、M-F F0~F4 ✅ 收官）+
  本文件写入 M-G 路线
- **G1 黄金语料库（0.5 天）**：`src/server/skeletonCorpus.ts` 30~40 条变体提示 +
  期望计划快照（steps+params 深比对），node:test 逐条回归；语料分四桶——
  表述变体 / 省略缺省 / 多特征组合 / 应回退 LLM 的负例
- **G2 变体扩展（1 天，语料驱动 TDD，每桶独立提交）**：
  - B1 尺寸句式："长 N 宽 M" / 尺寸对间 mm 单位缺省（"180mm x 120mm"）/ 基板锚点
    改为"首个 ≥20×20 的尺寸对"扫描（现状：数组尺寸对 2×2 打头的提示直接判 null）
  - B2 倒圆语序反转（"R8 圆角"）；主孔"正中/中央/居中"变体 + 偏移扫描窗口化
    （现状 axisOffset 全文扫描，多孔提示会串偏移）+ 多主孔 matchAll
  - B3 "四角"+Ød 孔 → 隐含 2×2 孔阵（显式 N×M 优先）；"各打一个"量词变体
  - B4 多槽 matchAll（"开一个 50x10 的垂直调节槽"——现状动词后量词不识别）+
    组合与负例完善
- **G3 miss 分类观测（0.5 天）**：`parseSkeletonPlan` 保持签名兼容，新增诊断出口
  返回 missReason（no-dimension-pair / no-base-anchor 等）→ /api/plan 记录 →
  /api/health 计数，为 M-H 词汇扩展（圆周孔阵/沉孔/pocket）提供数据优先级
- **G4 前端引导（0.5 天）**：骨架 miss 时 PlanBuilderPanel 显示模板句式引导卡
  （一键填入示例句式）
- **验收标准**：语料正例 100% 直出且快照全对（跨变体同一计划）、负例全部干净回退
  LLM；npm test 全绿；浏览器实测 3 类变体提示全链（plan→gate→exec→DXF）
- **M-H 候选（等 G3 数据说话）**：引擎词汇表扩展——圆周孔阵（PCD）/沉头孔/
  pocket 腔，动五处（cadCatalog/deterministicEngine/规则 YAML/ir2dxf/dxf2ir）；
  让 miss 观测指认需求后再排

## 已完成路线存档

- **M-F（2026-11-22 收官）**：F0 环境固化 / F1 塌缩自愈+观测 / F2 best-of-N 选优 /
  F3 人工修正流 / F4 确定性骨架解析器（验收标准达成），执行顺序 F0→F1→F2→F3→F4
  全部落地；F2 实测修正设计（精确参数投票→三信号选优）；F4 实测 2.08s 全链
  （9bdec58）。原 F2"自一致性投票"设计因采样间基板尺寸漂移而不可行，档案见
  README M-F 段与对话记录

## 风险与阻塞
- llama-server（8080）随启动它的会话/控制台存活——新窗口先按"关键决策"里的命令重启再测（F0 落地后改用 bat）
- Command Center（3008）用 `scripts/serve-3008.bat` 独立控制台模式最稳（后台任务机制挂不住长驻进程，实测两次静默退出）
- 服务残留进程杀树：`taskkill /F /T /PID <pid>`（TaskStop 杀不掉 Windows 子进程；先 `netstat -ano | grep LISTENING` 查 3008/8080）
- `reference/` 主仓快照停在 2026-11-01：E7 返资单/材料表边界矩阵可能已有进展，动主仓相关内容前先刷新快照
- qwen3.5-9b 模型层塌缩仍在：M-F 的 F1/F2 就是它的工程对策；塌缩期由门禁零落图兜底，结构化产物验收只认门禁全绿的运行
