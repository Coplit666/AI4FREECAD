# HANDOFF · 2026-11-22 领域转向环保工艺（化工污水处理）CAD · M-I 收官

## 当前目标
**领域定位已转向：环保工艺专业方向（化工污水处理行业 CAD），首攻工艺流程图（PFD）**
（2026-11-22 用户拍板"完全转向替换"）。核心管线与双载体机制域无关全复用；
领域层（模块词汇表/规则/语料/预设/前端文案）已整体置换为环保工艺域（M-I 收官）。
模型不动决策不变：qwen3.5-9b（官方 llama.cpp b12606，8080，纯 CPU）固定为规划模型，
骨架序列直出为主路径、LLM best-of-N 兜底。

## 进度状态
- **已完成**
  - M-A~M-F 全链收官：自然语言→受限规划（F4 骨架直出为主，LLM best-of-N 兜底）→
    确定性门禁→执行→真实 DXF→改图单（`command-center/README.md` 路线段有全表与判据）
  - M-F 五件（F0~F4）全部落地：`scripts/llama-server-8080.bat`（F0）、塌缩自愈+观测（F1）、
    best-of-N 三信号选优（F2，设计经实测修正）、重复步徽标+一键应用建议值（F3）、
    确定性骨架解析器（F4，**验收标准达成**：2.08s 全链、门禁 0 拦截、ir2dxf 对账 9/9、
    零塌缩零幻觉，9bdec58）
  - 载体四件入库：`dxfrt 0.1.0`（M6）/ `retreg 0.1.0`（C8/D18）/ `ir2dxf 0.3.0`（IR→DXF，八类实体）/ `dxf2ir 0.3.0`（DXF→IR 装载，八类模板识别 + 往返不变量判据）
  - 测试读数：npm 79/79（`cd command-center && npm test`；语料随领域置换精简）；pytest ir2dxf 41、dxf2ir 19（`.venv/Scripts/python.exe -m pytest <包>/tests -q`，两包分开跑）
  - 浏览器实测 ✓：改图单渲染（规则指纹 4dd50542… 与登记一致）、装载 DXF 按钮、持久化恢复（IAB 页 localhost:3008）
- **进行中**
  - （无——M-H 已收官，下一步等用户拍板）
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

## 下一步路线（2026-11-22 M-I 收官后，待用户拍板）

- **PFD 深化候选**：arrow 流向箭头 kind（3 顶点闭合零凸度三角 on CAD_PIPE，与 4 顶点
  矩形判据正交——沉头孔/pocket 同款双包模式）；管径/流向属性进 pipe 语义；
  高程图（▽ 标高符号图元 + 水面线）；平面布置图（构筑物间距/管缝连接校验）
- **领域规则深化候选**：进出水水质指标登记（文本内容校验对接指标词表）、
  构筑物序列合法性（工艺单元衔接常识表）
- **交付打磨候选**：一键启动双服务 bat、部署文档、示例库；主仓 E7/材料表
  （用户已拍板暂缓，动前先刷新 reference/ 快照）

## 已完成路线存档

- **M-I 领域转向（2026-11-22 规划并当日收官，用户拍板"完全转向替换"+ PFD 首攻）**：
  提交链 b0ccda1（I1 text/line 两新 kind，受控八类，双包 0.3.0）→ 7042475（I2+I3
  领域层全置换）。几何层保留六类 kind 为装载兼容资产；领域层：模块 10→6（删 8 机械、
  新增 DRAW_PROCESS_TANK 复合产出/DRAW_PROCESS_LINE/ADD_TEXT_NOTE）、规则 YAML
  置换（ENV.* 5 条，三键零改线两新键接线）、语料 47→16 工艺条、预设→
  chemical-wastewater-pfd、SESSION_VERSION 3、前端文案全转向。
  **骨架招牌：流程序列直出**（A→B→C 一句 = N 池框+名称编号+N-1 管线，首段引导语
  剥离/米单位×1000/引号注释/段括号修饰剥离/引号段先剥离防 → 误触发序列）。
  实测修三类真 bug：引号内 → 误触发序列（引号段先剥离）、序列尾段吞括号修饰
  （段级括号剥离）、"删除二沉池"编辑守卫漏（动词-名词间修饰词放宽）。
  dxf2ir PLATE_LAYERS 扩 CAD_TANK（池体框=外轮廓语义，往返零差异前提）。
  验收：npm 79/79；pytest ir2dxf 41 + dxf2ir 19；CLI 跨栈往返零差异（PFD 预设
  21 实体）；浏览器序列句式全链 23/23 对账 DXF（7 池框+7 名称+6 管线+注释+中心线）。
  领域转型记录：M-H 前为机械安装板语域，历史验收档案见 README 路线段 M-A~M-H

- **M-H 引擎词汇表扩展（2026-11-22 规划并当日收官，用户拍板全做三个）**：
  词汇表 7→10 个可执行模块，提交链 7fa4a9f（H1 PCD）→ d51eeec（H2 pocket）→
  a80c79e（H3 沉头孔）。**架构三层分级**：①PCD/沉头孔不新增实体 kind（PCD 孔=普通圆
  role 复用；沉头孔=同心双圆 role 扩 counterbore_face/pilot 不进签名）→ Python 双包
  零源码改动；②pocket 新 kind 与 plate 同形（x/y=左下角、r=0 LWPOLYLINE）→ ir2dxf
  六类白名单+转录+签名三分支、dxf2ir 矩形按 PLATE_LAYERS={CAD_OUTLINE} 图层分流、
  双包 bump 0.2.0，对账/往返零改动；③规则沿用槽先例（引擎内部块
  RULE_PCD/POCKET/COUNTERBORE_GEOMETRY），孔径域复用 YAML 驱动的
  RULE_HOLE_DIAMETER_RANGE → 零 YAML 改动（条文 6→6 闸门不动）。
  **实测揪出并修复三类真 bug**：①skeletonParser 全部 `${DIA}?` 组合量词绑定陷阱
  （? 绑到内层 \s* 使直径符号变必需，无符号句式自 F4 起静默失配——H1 撞出）；
  ②"矩形口袋腔"双前缀复合名词断层（可选组只容一个 token——浏览器实测撞出）；
  ③槽的双坐标子句丢 X（"在 X=-40，Y=30 处"内含逗号）——槽/口袋腔统一升级为
  坐标前缀并入匹配段+段重叠去重（与主孔/PCD 同款）。SESSION_VERSION 1→2。
  验收：npm 124/124；pytest ir2dxf 34 + dxf2ir 16；CLI 跨栈往返零差异
  （pocket 装载→导出→再装载）；浏览器三类新特性全链对账 12/12、7/7、7/7 全绿
  DXF 落盘。语料 35→47 条（H1×6 / H2×6 / H3×5）

- **M-G 骨架泛化（2026-11-22 规划并当日收官）**：G0 文档同步 → G1 黄金语料库
  （`src/server/skeletonCorpus.ts` 35 条四桶 + runner 自检）→ G2 四桶独立提交
  （B1 尺寸句式/单位变体/基板锚点扫描、B2 倒圆语序+主孔变体+多孔 matchAll、
  B3 "四角"启发 2×2+M 公称直径、B4 多槽/量词/标注变体/编辑意图 fail-closed）→
  G3 missReason 分类观测（skeletonMisses 入 /api/health）→ G4 引导卡（模板句式
  一键填入）。**实测揪出并修复真 bug**：槽偏移 24 字符窗口跨子句串坐标（B4-07
  回归钉住）。验收：npm 102/102；浏览器三类变体全链对账 6/6、9/9、7/7 全绿
  DXF 落盘；G4 浏览器内显示被 llama.cpp grammar 塌缩相位挡住（数据线已 API
  实证，fail-closed 行为正常）。提交链 9cda765→4612a7f→8d1f94b→ecaacadf→
  94f8b82→c32d174→7f08602→b042a26→ea8a0f0（+43ae005/9215763 为用户侧同步
  修复 bat 编码/CRLF）
- **M-F（2026-11-22 收官）**：F0 环境固化 / F1 塌缩自愈+观测 / F2 best-of-N 选优 /
  F3 人工修正流 / F4 确定性骨架解析器（验收标准达成），执行顺序 F0→F1→F2→F3→F4
  全部落地；F2 实测修正设计（精确参数投票→三信号选优）；F4 实测 2.08s 全链
  （9bdec58）。原 F2"自一致性投票"设计因采样间基板尺寸漂移而不可行，档案见
  README M-F 段与对话记录

## 风险与阻塞
- llama-server（8080）随启动它的会话/控制台存活——新窗口先按"关键决策"里的命令重启再测（F0 落地后改用 bat）
- Command Center（3008）用 `scripts/serve-3008.bat` 独立控制台模式最稳（后台任务机制挂不住长驻进程，实测两次静默退出）
- **bat 双坑（2026-11-22 已修，43ae005 + 9215763）**：bat 文件必须纯 ASCII + CRLF 行尾——UTF-8 中文注释在 GBK 码页下撕裂 cmd 解析、LF 行尾会随机解析碎裂（实测把命令行撕成 `'e' 不是内部或外部命令`）；`.gitattributes` 已锁 bat/ps1 为 CRLF 兜底
- **grammar 塌缩相位可跨重启持续（2026-11-22 新数据点）**：06:30~06:40 连续 5 次 `empty grammar stack` 500（json_schema 模式），含 llama-server 全新重启后首请求——坏相位不是进程态而是请求形状×模型状态；期间 LLM 兜底路径全灭、骨架直出路径零影响（主路径已从模型上摘下，这正是 M-G 的结构性收益）
- 服务残留进程杀树：`taskkill /F /T /PID <pid>`（TaskStop 杀不掉 Windows 子进程；先 `netstat -ano | grep LISTENING` 查 3008/8080）
- `reference/` 主仓快照停在 2026-11-01：E7 返资单/材料表边界矩阵可能已有进展，动主仓相关内容前先刷新快照
- qwen3.5-9b 模型层塌缩仍在：M-F 的 F1/F2 就是它的工程对策；塌缩期由门禁零落图兜底，结构化产物验收只认门禁全绿的运行
- Git Bash 里 curl 直接传中文 JSON 体可能挂死（Git Bash→原生 exe 参数编码转换伪象，非应用问题）——测试一律 `printf > 文件` + `--data-binary @file`
