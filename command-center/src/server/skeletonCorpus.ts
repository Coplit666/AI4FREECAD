/** skeletonCorpus —— M-I 黄金语料库：骨架解析器的行为规格（环保工艺域 · 化工污水处理）。
 *
 *  每条用例 = 真实风格的工艺需求提示 + 期望计划（moduleId + params 精确快照）；
 *  expect 为 null 表示"应回退 LLM 路径"（骨架锚点缺失，fail-closed 交给兜底）。
 *  语料分四桶：variant 表述变体 / omission 省略缺省 / combo 多要素组合 / negative 负例。
 *
 *  用例按批次入库（I3 领域转向首批），npm test 全绿提交。
 *  注意：rationale/intentSummary 属展示文本不进快照（runner 只钉 moduleId+params+enabled）。
 */

export type SkeletonCorpusCategory = 'variant' | 'omission' | 'combo' | 'negative';

export interface SkeletonStepSpec {
  moduleId: string;
  params: Record<string, string | number>;
}

export interface SkeletonCorpusCase {
  id: string;
  category: SkeletonCorpusCategory;
  prompt: string;
  /** 期望直出的步骤（精确比对）；null = 应干净回退 LLM */
  expect: SkeletonStepSpec[] | null;
  /** 覆盖点说明（一句话） */
  note?: string;
}

// ---- 步骤规格构造器（与 skeletonParser 产出的 params 形状逐字段一致）----

const tank = (
  label: string,
  offsetX = 0,
  offsetY = 0,
  width = 6000,
  height = 4000,
  labelHeight = 300,
  layer = 'CAD_TANK',
  snap?: number
): SkeletonStepSpec => ({
  moduleId: 'DRAW_PROCESS_TANK',
  params: { width, height, label, labelHeight, offsetX, offsetY, layer, ...(snap === undefined ? {} : { snap }) },
});

const pline = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  layer = 'CAD_PIPE',
  snap?: number,
  arrow?: string
): SkeletonStepSpec => ({
  moduleId: 'DRAW_PROCESS_LINE',
  params: {
    x1,
    y1,
    x2,
    y2,
    layer,
    ...(snap === undefined ? {} : { snap }),
    ...(arrow === undefined ? {} : { arrow }),
  },
});

/** 圆池（M-L）：直径口径 */
const roundTank = (
  label: string,
  diameter = 6000,
  offsetX = 0,
  offsetY = 0,
  labelHeight = 300,
  layer = 'CAD_TANK',
  snap?: number
): SkeletonStepSpec => ({
  moduleId: 'DRAW_ROUND_TANK',
  params: { diameter, label, labelHeight, offsetX, offsetY, layer, ...(snap === undefined ? {} : { snap }) },
});

const tnote = (content: string, x = 0, y = 0, height = 300, layer = 'CAD_TEXT'): SkeletonStepSpec => ({
  moduleId: 'ADD_TEXT_NOTE',
  params: { content, x, y, height, layer },
});

/** 场地要素（M-M）：用地边界 / 道路 / 方位标 */
const site = (width: number, height: number, offsetX = 0, offsetY = 0, layer = 'CAD_SITE'): SkeletonStepSpec => ({
  moduleId: 'DRAW_SITE_BOUNDARY',
  params: { width, height, offsetX, offsetY, layer },
});
const road = (x1: number, y1: number, x2: number, y2: number, width: number, layer = 'CAD_ROAD'): SkeletonStepSpec => ({
  moduleId: 'DRAW_ROAD',
  params: { x1, y1, x2, y2, width, layer },
});
const north = (x: number, y: number, size: number, layer = 'CAD_DIM'): SkeletonStepSpec => ({
  moduleId: 'ADD_NORTH_ARROW',
  params: { x, y, size, layer },
});

const centerlines = (): SkeletonStepSpec => ({
  moduleId: 'ADD_CENTERLINES',
  params: { overhang: 500, layer: 'CAD_CENTER' },
});

const dimV = (): SkeletonStepSpec => ({
  moduleId: 'ADD_LINEAR_DIMENSION',
  params: { axis: 'vertical', offset: 1000, layer: 'CAD_DIM' },
});

const dimH = (): SkeletonStepSpec => ({
  moduleId: 'ADD_LINEAR_DIMENSION',
  params: { axis: 'horizontal', offset: 1000, layer: 'CAD_DIM' },
});

// ---- 语料本体 ----

export const SKELETON_CORPUS: SkeletonCorpusCase[] = [
  // ===== I3 桶：工艺流程图（PFD）领域句式 =====
  {
    id: 'I3-01',
    category: 'combo',
    prompt: '调节池→中和反应池→混凝沉淀池→二沉池→排放口',
    expect: [
      tank('①调节池', 0),
      pline(3000, 0, 6000, 0),
      tank('②中和反应池', 9000),
      pline(12000, 0, 15000, 0),
      tank('③混凝沉淀池', 18000),
      pline(21000, 0, 24000, 0),
      tank('④二沉池', 27000),
      pline(30000, 0, 33000, 0),
      tank('⑤排放口', 36000),
    ],
    note: '招牌句式：流程序列直出（5 构筑物 + 4 管线，等距排布，缺省 6000×4000 池型）',
  },
  {
    id: 'I3-02',
    category: 'variant',
    prompt: "画化工废水处理站工艺流程图：调节池→中和反应池→混凝沉淀池→水解酸化池→接触氧化池→二沉池→排放口，标注 '进水 COD 800'。",
    expect: [
      tank('①调节池', 0),
      pline(3000, 0, 6000, 0),
      tank('②中和反应池', 9000),
      pline(12000, 0, 15000, 0),
      tank('③混凝沉淀池', 18000),
      pline(21000, 0, 24000, 0),
      tank('④水解酸化池', 27000),
      pline(30000, 0, 33000, 0),
      tank('⑤接触氧化池', 36000),
      pline(39000, 0, 42000, 0),
      tank('⑥二沉池', 45000),
      pline(48000, 0, 51000, 0),
      tank('⑦排放口', 54000),
      tnote('进水 COD 800', 0, 6000),
    ],
    note: '首段引导语剥离（"画…流程图："）+ 尾部注释引号缺省排布（7 构筑物 + 6 管线 + 1 注释）',
  },
  {
    id: 'I3-03',
    category: 'variant',
    prompt: '粗格栅→细格栅→曝气沉砂池→生化池→出水（构筑物 6000x4000）。',
    expect: [
      tank('①粗格栅', 0, 0, 6000, 4000),
      pline(3000, 0, 6000, 0),
      tank('②细格栅', 9000, 0, 6000, 4000),
      pline(12000, 0, 15000, 0),
      tank('③曝气沉砂池', 18000, 0, 6000, 4000),
      pline(21000, 0, 24000, 0),
      tank('④生化池', 27000, 0, 6000, 4000),
      pline(30000, 0, 33000, 0),
      tank('⑤出水', 36000, 0, 6000, 4000),
    ],
    note: '序列尺寸修饰（括号内 6000x4000 作用于全部构筑物）+ 格栅/沉砂等非"池"字名词',
  },
  {
    id: 'I3-04',
    category: 'omission',
    prompt: '调节池→中和池（构筑物 6m x 4m）。',
    expect: [
      tank('①调节池', 0, 0, 6000, 4000),
      pline(3000, 0, 6000, 0),
      tank('②中和池', 9000, 0, 6000, 4000),
    ],
    note: '米单位尺寸自动 ×1000（6m x 4m → 6000×4000 图形单位）',
  },
  {
    id: 'I3-05',
    category: 'variant',
    prompt: '画一个 8000x5000 的调节池，生成中心线。',
    expect: [tank('调节池', 0, 0, 8000, 5000), centerlines()],
    note: '单构筑物（mm 尺寸字面直通）+ 中心线依附',
  },
  {
    id: 'I3-06',
    category: 'variant',
    prompt: '8m x 5m 的中和反应池，加水平外廓标注。',
    expect: [tank('中和反应池', 0, 0, 8000, 5000), dimH()],
    note: '单构筑物米单位 + 水平标注（依附基准构筑物）',
  },
  {
    id: 'I3-07',
    category: 'omission',
    prompt: '画一个圆形二沉池。',
    expect: [roundTank('二沉池', 6000)],
    note: '圆池（M-L）：圆形前缀判定 + 直径缺省 = 池宽缺省 6000；label 剥掉 圆形 前缀',
  },
  {
    id: 'I3-08',
    category: 'variant',
    prompt: "标注 '进水 COD 800 → 出水 COD ≤ 80' 在 (0, 6000)。",
    expect: [tnote('进水 COD 800 → 出水 COD ≤ 80', 0, 6000)],
    note: '引号文本 + 显式"在 (x, y)"位置',
  },
  {
    id: 'I3-09',
    category: 'variant',
    prompt: "标注 '②加药点：PAC 50mg/L'。",
    expect: [tnote('②加药点：PAC 50mg/L', 0, 6000)],
    note: '引号文本缺省位置（首条 y=6000 排布）',
  },
  {
    id: 'I3-10',
    category: 'variant',
    prompt: '管线从 (3000,0) 到 (6000,0)。',
    expect: [pline(3000, 0, 6000, 0)],
    note: '独立管线段（坐标直通）',
  },
  {
    id: 'I3-11',
    category: 'combo',
    prompt: '画一个 6000x4000 的调节池，管线从 (3000,0) 到 (9000,0)，标注 "DN200 输水管"。',
    expect: [
      tank('调节池', 0, 0, 6000, 4000),
      pline(3000, 0, 9000, 0),
      tnote('DN200 输水管', 0, 6000),
    ],
    note: '构筑物+管线+文本三要素组合',
  },
  {
    id: 'I3-12',
    category: 'combo',
    prompt: '调节池→混凝沉淀池→二沉池，生成中心线，标注水平外廓和垂直高度。',
    expect: [
      tank('①调节池', 0),
      pline(3000, 0, 6000, 0),
      tank('②混凝沉淀池', 9000),
      pline(12000, 0, 15000, 0),
      tank('③二沉池', 18000),
      centerlines(),
      dimV(),
      dimH(),
    ],
    note: '序列 + 中心线 + 双标注组合（标注依附最新基准构筑物）',
  },
  {
    id: 'I3-13',
    category: 'negative',
    prompt: '把调节池的宽度改成 8000。',
    expect: null,
    note: '编辑意图（改成）→ 骨架只管创建请求，fail-closed 回退 LLM',
  },
  {
    id: 'I3-14',
    category: 'negative',
    prompt: '删除二沉池。',
    expect: null,
    note: '删除意图 → 回退 LLM（即使含构筑物名词也绝不创建）',
  },
  {
    id: 'I3-15',
    category: 'negative',
    prompt: '帮我设计一个污水处理厂的整体方案。',
    expect: null,
    note: '无构筑物/管线/注释锚点 → 回退 LLM（"厂"不在构筑物词尾表）',
  },
  {
    id: 'I3-16',
    category: 'negative',
    prompt: '→→→',
    expect: null,
    note: '有箭头但无构筑物名 → no-anchor（fail-closed）',
  },

  // ===== R 桶：圆池（M-L，直径口径）=====
  {
    id: 'R-01',
    category: 'variant',
    prompt: '画一个直径 8000 的圆形二沉池。',
    expect: [roundTank('二沉池', 8000)],
    note: '圆池直径（图形单位直通）+ 名称剥掉 圆形 前缀',
  },
  {
    id: 'R-02',
    category: 'omission',
    prompt: '画一个直径 12m 的圆形二沉池。',
    expect: [roundTank('二沉池', 12000)],
    note: '圆池直径米单位 ×1000（12m → 12000）',
  },
  {
    id: 'R-03',
    category: 'combo',
    prompt: '调节池→圆形二沉池→排放口。',
    expect: [
      tank('①调节池', 0),
      pline(3000, 0, 6000, 0),
      roundTank('②二沉池', 6000, 9000),
      pline(12000, 0, 15000, 0),
      tank('③排放口', 18000),
    ],
    note: '序列内圆形段：圆池按直径归一几何，连接线端点仍落在两池相邻边界',
  },
  {
    id: 'R-04',
    category: 'variant',
    prompt: '画一个圆池。',
    expect: [tank('圆池')],
    note: '负例（不判圆池）：圆形|圆 后剩余名词不足 2 字 → 落回矩形池，行为不变',
  },
  {
    id: 'R-05',
    category: 'negative',
    prompt: '画一个圆形的设备。',
    expect: null,
    note: '负例：圆形 后无构筑物词尾 → 无锚点，fail-closed 回退 LLM',
  },

  // ===== A 桶：流向箭头（M-L，管线参数派生，opt-in）=====
  {
    id: 'A-01',
    category: 'combo',
    prompt: '调节池→中和反应池→二沉池，带流向箭头。',
    expect: [
      tank('①调节池', 0),
      pline(3000, 0, 6000, 0, 'CAD_PIPE', undefined, 'mid'),
      tank('②中和反应池', 9000),
      pline(12000, 0, 15000, 0, 'CAD_PIPE', undefined, 'mid'),
      tank('③二沉池', 18000),
    ],
    note: '流向箭头 opt-in：每条连接线带 arrow=mid（方向/位置由引擎按端点派生）',
  },
  {
    id: 'A-02',
    category: 'variant',
    prompt: '管线从 (3000,0) 到 (9000,0)，带流向箭头。',
    expect: [pline(3000, 0, 9000, 0, 'CAD_PIPE', undefined, 'mid')],
    note: '显式管线 + 箭头 opt-in',
  },
  {
    id: 'A-03',
    category: 'variant',
    prompt: '调节池→二沉池。',
    expect: [tank('①调节池', 0), pline(3000, 0, 6000, 0), tank('②二沉池', 9000)],
    note: '无 opt-in → params 不含 arrow 键（旧输出逐字节不变的判据）',
  },

  // ===== L 桶：平面布置（M-L，序列带坐标 + 主导轴连接）=====
  {
    id: 'L-01',
    category: 'combo',
    prompt: '平面布置：调节池 (0,0) → 中和反应池 (15000,0) → 混凝沉淀池 (30000,0) → 圆形二沉池 直径 12000 (30000,12000)。',
    expect: [
      tank('①调节池', 0, 0),
      pline(3000, 0, 12000, 0),
      tank('②中和反应池', 15000, 0),
      pline(18000, 0, 27000, 0),
      tank('③混凝沉淀池', 30000, 0),
      pline(30000, 2000, 30000, 6000),
      roundTank('④二沉池', 12000, 30000, 12000),
    ],
    note: '平面布置招牌句式：池按坐标落位 + 主导轴连接（横/竖），圆池按直径归一几何',
  },
  {
    id: 'L-02',
    category: 'negative',
    prompt: '平面布置：调节池 (0,0) → 中和反应池。',
    expect: null,
    note: '缺坐标 → fail-closed（layout-incomplete），绝不退化成等距 PFD',
  },
  {
    id: 'L-03',
    category: 'variant',
    prompt: '平面布置：调节池 (0,0) → 圆形二沉池 直径 12m (15000,0)。',
    expect: [
      tank('①调节池', 0, 0),
      pline(3000, 0, 9000, 0),
      roundTank('②二沉池', 12000, 15000, 0),
    ],
    note: '圆池直径米单位 ×1000；连接线端点落在圆池边界（圆心 − 半径）',
  },
  {
    id: 'L-04',
    category: 'variant',
    prompt: '平面布置：调节池 (0,0) → 中和反应池 (15000,0)，带流向箭头。',
    expect: [
      tank('①调节池', 0, 0),
      pline(3000, 0, 12000, 0, 'CAD_PIPE', undefined, 'mid'),
      tank('②中和反应池', 15000, 0),
    ],
    note: '平面布置 + 流向箭头 opt-in（段尾从句不影响坐标解析）',
  },
  {
    id: 'L-05',
    category: 'negative',
    prompt: '平面布置图。',
    expect: null,
    note: '只有句式头、段数 < 2 → fail-closed',
  },

  // ===== S 桶：场地要素（M-M，用地边界 / 道路 / 方位标，独立槽位）=====
  {
    id: 'S-01',
    category: 'variant',
    prompt: '用地边界 60m x 40m 在 (20000,10000)。',
    expect: [site(60000, 40000, 20000, 10000)],
    note: '用地边界：米单位尺寸对 ×1000 + "在 (x, y)" 中心定位',
  },
  {
    id: 'S-02',
    category: 'variant',
    prompt: '用地边界 60000x40000 在 (0,0)。',
    expect: [site(60000, 40000, 0, 0)],
    note: '用地边界：图形单位直通',
  },
  {
    id: 'S-03',
    category: 'negative',
    prompt: '用地边界 60m x 40m。',
    expect: null,
    note: '缺中心坐标 → fail-closed（no-anchor），不猜位置',
  },
  {
    id: 'S-04',
    category: 'variant',
    prompt: '道路从 (0,-5000) 到 (60000,-5000) 宽 6000。',
    expect: [road(0, -5000, 60000, -5000, 6000)],
    note: '道路：端点对 + 路宽（水平路）',
  },
  {
    id: 'S-05',
    category: 'omission',
    prompt: '道路从 (0,-5000) 到 (60000,-5000) 宽 6m。',
    expect: [road(0, -5000, 60000, -5000, 6000)],
    note: '路宽米单位 ×1000',
  },
  {
    id: 'S-06',
    category: 'variant',
    prompt: '道路从 (0,0) 到 (3000,2000)。',
    expect: [road(0, 0, 3000, 2000, 6000)],
    note: '斜向道路仍直出（路宽缺省 6000）——轴对齐是门禁职责（解析/门禁分工，同 J3-04 口径）',
  },
  {
    id: 'S-07',
    category: 'variant',
    prompt: '指北针 在 (55000,35000)。',
    expect: [north(55000, 35000, 1500)],
    note: '方位标：位置必需 + 直径缺省 1500',
  },
  {
    id: 'S-08',
    category: 'negative',
    prompt: '指北针。',
    expect: null,
    note: '缺位置 → fail-closed（no-anchor）',
  },

  // ===== N 桶：平面布置自动排布（M-N，单排 / 两排蛇形，规则表见 core/layoutArrange.ts）=====
  {
    id: 'N-01',
    category: 'variant',
    prompt: '平面布置：单排布置 调节池→中和反应池→混凝沉淀池→二沉池→排放口。',
    expect: [
      tank('①调节池', 0),
      pline(3000, 0, 6000, 0),
      tank('②中和反应池', 9000),
      pline(12000, 0, 15000, 0),
      tank('③混凝沉淀池', 18000),
      pline(21000, 0, 24000, 0),
      tank('④二沉池', 27000),
      pline(30000, 0, 33000, 0),
      tank('⑤排放口', 36000),
    ],
    note: '单排布置：与 PFD 骨架等距排布逐字节同构（列距 = 最大池宽 6000 + GAP_X 3000）',
  },
  {
    id: 'N-02',
    category: 'combo',
    prompt: '平面布置：两排布置 调节池→中和反应池→混凝沉淀池→二沉池→排放口。',
    expect: [
      tank('①调节池', 0, 0),
      pline(3000, 0, 6000, 0),
      tank('②中和反应池', 9000, 0),
      pline(12000, 0, 15000, 0),
      tank('③混凝沉淀池', 18000, 0),
      pline(18000, -2000, 18000, -8000),
      tank('④二沉池', 18000, -10000),
      pline(15000, -10000, 12000, -10000),
      tank('⑤排放口', 9000, -10000),
    ],
    note: '两排蛇形：perRow=3，首排左→右（y=0）、次排右→左（y=-10000）；③→④ 跨排连线同 x 竖向，天然不穿池',
  },
  {
    id: 'N-03',
    category: 'variant',
    prompt: '平面布置：两排布置 调节池→圆形二沉池 直径 12000→排放口。',
    expect: [
      tank('①调节池', 0, 0),
      pline(3000, 0, 9000, 0),
      roundTank('②二沉池', 12000, 15000, 0),
      pline(15000, -6000, 15000, -16000),
      tank('③排放口', 15000, -18000),
    ],
    note: '两排蛇形 + 圆池：圆池归一外接方框后列距 = 12000 + 3000 = 15000、行距 = 12000 + 6000 = 18000；perRow=2，②→③ 跨排连线仍同 x 竖向',
  },
  {
    id: 'N-04',
    category: 'omission',
    prompt: '平面布置：单排布置 调节池→中和反应池→排放口，列距 20000。',
    expect: [
      tank('①调节池', 0),
      pline(3000, 0, 17000, 0),
      tank('②中和反应池', 20000),
      pline(23000, 0, 37000, 0),
      tank('③排放口', 40000),
    ],
    note: '列距显式覆盖（从句形式先剥离，不污染末段名称抽取）',
  },
  {
    id: 'N-05',
    category: 'omission',
    prompt: '平面布置：两排布置 调节池→中和反应池→排放口，行距 20m。',
    expect: [
      tank('①调节池', 0, 0),
      pline(3000, 0, 6000, 0),
      tank('②中和反应池', 9000, 0),
      pline(9000, -2000, 9000, -18000),
      tank('③排放口', 9000, -20000),
    ],
    note: '行距显式覆盖 + 米单位 ×1000（20m → 20000）',
  },
  {
    id: 'N-06',
    category: 'negative',
    prompt: '平面布置：两排布置 调节池 (0,0) → 中和反应池 (15000,0)。',
    expect: null,
    note: '排布声明与显式坐标互斥 → fail-closed（不猜用哪一套）',
  },
  {
    id: 'N-07',
    category: 'negative',
    prompt: '平面布置：环形布置 调节池→中和反应池→二沉池。',
    expect: null,
    note: '未登记的排布形态 → fail-closed（规则表只认单排/两排，不得由 LLM 临场扩表）',
  },
  {
    id: 'N-08',
    category: 'negative',
    prompt: '平面布置：调节池 (0,0) → 中和反应池 (15000,0)，列距 20000。',
    expect: null,
    note: '带坐标句式不接受间距覆盖 → fail-closed（不静默忽略用户参数）',
  },
  {
    id: 'N-09',
    category: 'negative',
    prompt: '平面布置：两排布置 调节池。',
    expect: null,
    note: '自动排布段数 < 2 → fail-closed',
  },
  {
    id: 'N-10',
    category: 'combo',
    prompt: '平面布置：两排布置 调节池→中和反应池→混凝沉淀池→二沉池，带流向箭头。',
    expect: [
      tank('①调节池', 0, 0),
      pline(3000, 0, 6000, 0, 'CAD_PIPE', undefined, 'mid'),
      tank('②中和反应池', 9000, 0),
      pline(9000, -2000, 9000, -8000, 'CAD_PIPE', undefined, 'mid'),
      tank('③混凝沉淀池', 9000, -10000),
      pline(6000, -10000, 3000, -10000, 'CAD_PIPE', undefined, 'mid'),
      tank('④二沉池', 0, -10000),
    ],
    note: '自动排布 + 流向箭头 opt-in：4 池 perRow=2，②→③ 跨排竖向管线与 ③→④ 次排右→左管线同样派生箭头（轴对齐）',
  },

  // ===== J3 桶：高程图（M-J，标高符号 ▽/EL 序列/米级映射）=====
  {
    id: 'J3-01',
    category: 'combo',
    prompt: '高程图：调节池 EL+4.50 → 中和反应池 EL+4.35 → 二沉池 EL+3.80。',
    expect: [
      tank('①调节池', 0, 4500, 6000, 4000, 300, 'CAD_TANK', 0),
      { moduleId: 'ADD_ELEVATION_MARK', params: { value: 4.5, x: 0, layer: 'CAD_ELEV' } },
      pline(3000, 4500, 6000, 4350, 'CAD_PIPE', 0),
      tank('②中和反应池', 9000, 4350, 6000, 4000, 300, 'CAD_TANK', 0),
      { moduleId: 'ADD_ELEVATION_MARK', params: { value: 4.35, x: 9000, layer: 'CAD_ELEV' } },
      pline(12000, 4350, 15000, 3800, 'CAD_PIPE', 0),
      tank('③二沉池', 18000, 3800, 6000, 4000, 300, 'CAD_TANK', 0),
      { moduleId: 'ADD_ELEVATION_MARK', params: { value: 3.8, x: 18000, layer: 'CAD_ELEV' } },
    ],
    note: '招牌句式：高程序列直出（池框 y=EL×1000 + ▽ 标高符链 + 跌落连接线；装配序=线→池→标高交替）',
  },
  {
    id: 'J3-02',
    category: 'variant',
    prompt: '标高 EL+4.50 在 x=2000。',
    expect: [{ moduleId: 'ADD_ELEVATION_MARK', params: { value: 4.5, x: 2000, layer: 'CAD_ELEV' } }],
    note: '单标高符号（▽ + 标高线 + EL±x.xxx 文本三实体复合）',
  },
  {
    id: 'J3-03',
    category: 'omission',
    prompt: '标高 EL-0.80。',
    expect: [{ moduleId: 'ADD_ELEVATION_MARK', params: { value: -0.8, x: 2000, layer: 'CAD_ELEV' } }],
    note: '负标高（深井泵房/地下管线）+ 位置缺省 x=2000',
  },
  {
    id: 'J3-04',
    category: 'variant',
    prompt: '标高 EL+150。',
    expect: [{ moduleId: 'ADD_ELEVATION_MARK', params: { value: 150, x: 2000, layer: 'CAD_ELEV' } }],
    note: '超界标高仍由解析器直出——[-20, 100]m 域拦截是门禁职责（解析/门禁分工判据）',
  },
];

// ---- G4 前端引导卡素材：骨架 miss 时的一键填入模板句式与原因人话 ----

/** 与语料同族的模板句式（保证确定性直出），按特征类型分标签 */
export const SKELETON_TEMPLATE_EXAMPLES: Array<{ label: string; prompt: string }> = [
  {
    label: '化工废水处理流程',
    prompt: '调节池→中和反应池→混凝沉淀池→水解酸化池→接触氧化池→二沉池→排放口',
  },
  {
    label: '单构筑物',
    prompt: '画一个 8000x5000 的调节池，生成中心线。',
  },
  {
    label: '构筑物+管线+注释',
    prompt: '画一个 6000x4000 的调节池，管线从 (3000,0) 到 (9000,0)，标注 "DN200 输水管"。',
  },
  {
    label: '水质指标注释',
    prompt: "标注 '进水 COD 800 → 出水 COD ≤ 80' 在 (0, 6000)。",
  },
  {
    label: '高程图纵断面',
    prompt: '高程图：调节池 EL+4.50 → 中和反应池 EL+4.35 → 二沉池 EL+3.80。',
  },
  {
    label: '场地要素',
    prompt: '用地边界 60m x 40m 在 (20000,10000)，道路从 (0,-8000) 到 (60000,-8000) 宽 6000，指北针 在 (55000,35000)。',
  },
  {
    label: '平面布置（两排自动排布）',
    prompt: '平面布置：两排布置 调节池→中和反应池→混凝沉淀池→圆形二沉池 直径 12000→排放口，带流向箭头。',
  },
];

/** K3 编辑引导卡素材：受控编辑句式模板（按计划里的构筑物名一键填入） */
export const SKELETON_EDIT_TEMPLATES: Array<{ label: string; prompt: (tank: string) => string }> = [
  { label: '改宽', prompt: (t) => `把${t}的宽度改成 8000` },
  { label: '删池', prompt: (t) => `删除${t}` },
  { label: '追加', prompt: (t) => `在${t}后面加一个臭氧氧化池` },
  { label: '改标高', prompt: (t) => `把${t}标高改成 EL+3.80` },
];

/** miss 原因 → 用户可读提示（skeletonParser 的 SkeletonMissReason 全覆盖 + unknown 兜底） */
export const SKELETON_MISS_HINTS: Record<string, string> = {
  'empty-prompt': '提示为空',
  'edit-intent': '该编辑句式不在受控清单',
  'layout-incomplete':
    '平面布置句式不完整——带坐标：每段须是「[圆形]名称 [直径/尺寸] (x, y)」；自动排布：前缀「单排布置 / 两排布置」+ 每段「[圆形]名称 [直径/尺寸]」（两者互斥，可加「行距 N / 列距 N」）；两种都至少 2 段',
  'no-anchor': '未识别到工艺锚点——可用句式：构筑物序列（A→B→C）、单构筑物（8000x5000 的调节池）、管线（从 (x,y) 到 (x,y)）、引号注释文本',
  unknown: '提示句式超出骨架词汇',
};
