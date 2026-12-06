# HANDOFF · 2026-12-06 M-M 收官（管线穿池门禁 + 场地要素 v1）

## 当前目标
环保工艺（化工污水处理）CAD：PFD / 高程图 / 平面布置图 v1 三类图纸齐备，圆池、流向箭头、场地要素（用地边界/道路/方位标）进入受控表达；管线穿第三方池体由计划级门禁拦截。下一步候选见"唯一的下一步"。

## 进度状态
- **已完成**
  - M-L 圆池形（2bbd78c）：`DRAW_ROUND_TANK`、`ENV.TANK.002`、标注按名锚定圆池、`planLinks` 认圆池、编辑器直径改写/插入圆形池、视口圆池观感、changeSheet 并行 `circle+text`、`SESSION_VERSION` 5→6；`dxf2ir` 补 arrow 签名分支 + 往返用例。
  - M-L 流向箭头 + 平面布置图 v1（5713194）：`DRAW_PROCESS_LINE` 增 `arrow`（`none|mid`，opt-in）、`planLinks.linkEndpoints` 主导轴法、`layoutRules.ts` + `ENV.LAYOUT.001` 构筑物不重叠、布局句式 `平面布置：A (x,y) → B (x,y)`（缺坐标 → `layout-incomplete`）、第三个预设与解析器同构。
  - **M-M 管线不穿第三方池体门禁**（2a1b3b6）：`ENV.LAYOUT.002` / `RULE_PIPE_NO_CROSSING`（block，作用域 = 所有计划）。矩形池向内收缩 EPS 后 Liang–Barsky 裁剪、圆池取圆心到线段最近距离；贴边 / 端点落在池缘 / 端点恰在圆周上**不算穿**；零长线段与非有限端点不判穿（由 `ENV.PIPE.001` 拦）。block 挂在**真实存在的管线步**上。`SESSION_VERSION` 6→7。
  - **M-M 场地要素 v1**（105a7a4）：`DRAW_SITE_BOUNDARY`（`CAD_SITE` 虚线层）/ `DRAW_ROAD`（`CAD_ROAD` 实线层，轴对齐长条；斜向由引擎合成 `RULE_ROAD_AXIS` block）/ `ADD_NORTH_ARROW`（复用 `CAD_DIM`，三实体复合：外圈圆 + 指北三角 + `N`）。标准图层 6→8。`ENV.SITE.001` / `RULE_SITE_BOUNDS` 一条条文覆盖两个模块（不带 `when`）。解析器三个独立槽位**按子句作用域**取尺寸/坐标。载体：dxf2ir `PLATE_LAYERS` 扩到 `CAD_SITE`/`CAD_ROAD` 并 bump **0.4.0 → 0.5.0**；ir2dxf 零改动。`SESSION_VERSION` 7→8。
  - 验证当场修掉一个真 bug：`tankFrameOf` 的 plate 分支原先不校图层，场地要素 plate 会被 `findLatestTank` / `findTankByTarget` 误认成基准构筑物（中心线/尺寸标注会挂到用地边界上）→ 收紧为"plate 且 layer === 'CAD_TANK'"（与 circle 分支同口径，即"图层即语义"）。
  - 读数：npm **210/210**；lint 零错误；pytest ir2dxf **46** + dxf2ir **25**（两个套件必须**分别**跑——同名 `test_cli.py` 合跑会 collection 冲突）；CLI 跨栈往返（布局预设 18 / 场地要素 5 / 混合 8 实体）签名差 0 / 未识别 0；浏览器：场地要素渲染（边界虚线无填充、道路浅填充、指北针不画机械十字线）、图层条 8 层、斜向道路被拦且原因可读、穿池被拦且点名两池、K1-07 编辑被拦、改图单含场地要素对象名。
  - 四载体：dxfrt 0.1.0 / retreg 0.1.0 / ir2dxf 0.4.0 / dxf2ir **0.5.0**。
- **进行中**
  - 无代码阻塞。
- **未开始**
  - 平面布置自动排布（"两排布置"这类确定性排布规则）；管线穿第三方池体之外的空间门禁；场地要素的确定性编辑（等用户拍板）。

## 关键决策与约束
- **编辑 = 改计划，不改图**；图纸恒为"计划 + 规则"的纯函数；改图单 = diff(上次提交图纸, 新图纸)。
- **判红即零产物**：全计划预检任何 block 都零落盘；**计划级 block 必须挂真实存在的 stepId**（`executeFullPlan` 用 `steps.find(...)`，挂假 id 会静默放行）。穿池 block 挂**管线步**、重叠 block 挂序号较大的池步。
- **未知不猜**：圆池判定要"圆形|圆 + ≥2 字名词"；布局段缺坐标即拒；场地要素缺尺寸或缺坐标即 `no-anchor`；矩形池改直径/圆池改宽高一律拒绝；箭头只在轴对齐管线生成；道路只画轴对齐长条。
- **穿池判据口径**：贴边、端点落在池缘、端点恰在圆周上**都不算穿**——边到边连接线的端点必然落在池缘上，若判穿则整类连接线全红。
- **规则两本账**：`rules/wastewater-process.yaml` 是唯一真源，`INITIAL_DETERMINISTIC_RULES` 是冻结快照，index-wise `deepEqual` 钉着；改 YAML 必须同批改快照 + 头部"条文 N → 编译 M" + `ruleLoader.test.ts` 三处计数（`yamlRules.length` / `rules.length` / `declared`）。
- **引擎合成规则不登记 YAML**：`RULE_FLOW_ARROW_AXIS` / `RULE_FLOW_ARROW_FIT` / `RULE_ANNOTATION_TARGET` / `RULE_ROAD_AXIS` / `RULE_NORTH_ARROW_SIZE`。
- **图层即语义**：`tankFrameOf` 只认 `CAD_TANK` 上的 plate / circle；场地要素 plate 不得被当成基准构筑物。
- **预设必须与解析器同构**：三个预设的 `(moduleId, params)` 序列 deepStrictEqual `parseSkeletonPlan(preset.prompt)`。
- **口径备案**：▽ 标高符号 `markSize=200`，流向箭头 300（同一 `arrow` 原语、不同尺寸，勿当成同口径）；方位标三角 = 外圈直径之半、`N` 字高 = 外圈直径之四（直径下限 600 保证字高 ≥ 150）。
- **会话换代**：规则/模块/预设/catalog 参数变更必须 bump `SESSION_VERSION`（M-M 两次：6→7、7→8）。
- **主仓约束仍有效**：C7 不做通用反向识别；D9 差异只点名；企业明文不进仓；`reference/ai4cad` 快照停在 2026-11-01，动主仓前先刷新。
- **LF 约束**：文本 LF、bat/ps1 CRLF；不批量手改行尾，交给 Git 归一。
- **scratch 口径**：`.zcode/`、`.trae/`、`result-image-1.jpg` 保持未跟踪。

## 唯一的下一步
M-M 家族已收官，继续推进需要用户拍板方向：**平面布置自动排布**（"两排布置"这类确定性排布规则——必须先人工登记排布规则表，不得由 LLM 临场扩表；且它依赖已落地的穿池门禁做验收判据）。其余候选：管线穿第三方池体之外的空间门禁（如"构筑物须落在用地边界内"）、场地要素的确定性编辑、道路中心线。拍板前不动代码。

## 风险与阻塞
- 布局句式的坐标解析用非锚定正则（段尾允许从句），若段内出现多个 `(x, y)` 只取第一个——扩句式必须补负例。
- 主导轴法在 45° 平局取 X，斜向连线端点不在中心连线上（确定、不穿池体，但视觉略偏）。
- 编辑器/布局的连接线重连已方向感知；旧计划里"右→左且用旧公式生成的穿越管线"会被判成非边到边连接（只告警不重连）——如实，不静默改。
- **K1-07 类编辑现在会被判红零产物**（`把二沉池移到 (63000,0)` → ⑤→⑥ 管线穿 ⑦排放口）。这是真实缺陷被拦，符合预期，不做例外白名单。
- 场地要素 v1 明确不做：构筑物须落在用地边界内的门禁、道路中心线、场地要素的确定性编辑。
- `tankFrameOf` 收紧属行为变更：池子 `layer` 非 `CAD_TANK` 时标注锚定失效（预设/语料全用 `CAD_TANK`，实测无回归）。
- UI 接线无组件测试基建，状态流类改动以浏览器实测为准（已实测通过）。
- qwen3.5-9b grammar 塌缩仍存在；结构化验收只认门禁全绿运行，骨架直出与确定性编辑路径不受影响。

## 三条教训
1. **新增"同类模块"必须同步盘点所有按 moduleId / kind / layer 过滤的判据**：圆池上线后序列门禁仍只认矩形池（漏判非法迁移 + 误报"跳池"）；场地要素上线后 `tankFrameOf` 的 plate 分支不校图层（中心线会挂到用地边界上）——这类漏网只有跑预设/浏览器全链才暴露，单测覆盖不到跨模块的判据。
2. **fail-closed 的原因必须可达**：骨架未命中只进 `/api/health` 观测、不进错误体，LLM 不可达时用户只看到"端点不可达"——拒绝要连原因一起交付，否则等于没拒绝。
3. **扩图层/实体前先查载体白名单**：dxf2ir 的 `PLATE_LAYERS` / `PIPE_LAYERS` 是显式模板约定常量，新图层上的矩形会被判成 pocket、新图层上的直线直接不认——扩之前必须确认载体改动面并 bump 版本，不得静默。
