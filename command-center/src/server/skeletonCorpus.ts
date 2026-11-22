/** skeletonCorpus —— M-G/G1 黄金语料库：骨架解析器的行为规格。
 *
 *  每条用例 = 真实风格的变体提示 + 期望计划（moduleId + params 精确快照）；
 *  expect 为 null 表示"应回退 LLM 路径"（骨架锚点缺失，fail-closed 交给兜底）。
 *  语料分四桶：variant 表述变体 / omission 省略缺省 / combo 多特征组合 / negative 负例。
 *
 *  用例按里程碑分桶入库（B1 尺寸句式 / B2 倒圆主孔 / B3 四角启发 / B4 多槽量词），
 *  每桶独立提交且 npm test 全绿——语料即 TDD 驱动，先落规格后补解析。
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

const plate = (width: number, height: number): SkeletonStepSpec => ({
  moduleId: 'DRAW_BASE_PLATE',
  params: { width, height, layer: 'CAD_OUTLINE' },
});

const fillet = (radius: number): SkeletonStepSpec => ({
  moduleId: 'ADD_CORNER_FILLET',
  params: { radius },
});

const bore = (diameter: number, offsetX = 0, offsetY = 0): SkeletonStepSpec => ({
  moduleId: 'CUT_CENTER_BORE',
  params: { diameter, offsetX, offsetY, layer: 'CAD_HOLES' },
});

const holeArray = (diameter: number, edgeMargin: number, rows: number, cols: number): SkeletonStepSpec => ({
  moduleId: 'ARRAY_MOUNTING_HOLES',
  params: { diameter, edgeMargin, rows, cols, layer: 'CAD_HOLES' },
});

const pcdArray = (
  diameter: number,
  count: number,
  pcdDiameter: number,
  offsetX = 0,
  offsetY = 0
): SkeletonStepSpec => ({
  moduleId: 'ARRAY_PCD_HOLES',
  params: { diameter, count, pcdDiameter, offsetX, offsetY, layer: 'CAD_HOLES' },
});

const pocket = (width: number, height: number, offsetX = 0, offsetY = 0): SkeletonStepSpec => ({
  moduleId: 'CUT_RECT_POCKET',
  params: { width, height, offsetX, offsetY, layer: 'CAD_SLOTS' },
});

const counterbore = (cbDia: number, pilotDia: number, offsetX = 0, offsetY = 0): SkeletonStepSpec => ({
  moduleId: 'CUT_COUNTERBORE',
  params: { counterboreDiameter: cbDia, pilotDiameter: pilotDia, offsetX, offsetY, layer: 'CAD_HOLES' },
});

const slot = (
  length: number,
  width: number,
  orientation: 'horizontal' | 'vertical',
  offsetX = 0,
  offsetY = 0
): SkeletonStepSpec => ({
  moduleId: 'CUT_KEYWAY_SLOT',
  params: { length, width, offsetX, offsetY, orientation, layer: 'CAD_SLOTS' },
});

const centerlines = (): SkeletonStepSpec => ({
  moduleId: 'ADD_CENTERLINES',
  params: { overhang: 12, layer: 'CAD_CENTER' },
});

const dimV = (): SkeletonStepSpec => ({
  moduleId: 'ADD_LINEAR_DIMENSION',
  params: { axis: 'vertical', offset: 24, layer: 'CAD_DIM' },
});

const dimH = (): SkeletonStepSpec => ({
  moduleId: 'ADD_LINEAR_DIMENSION',
  params: { axis: 'horizontal', offset: 24, layer: 'CAD_DIM' },
});

// ---- 语料本体 ----

export const SKELETON_CORPUS: SkeletonCorpusCase[] = [
  // ===== 基线桶（G1 基建时入库，全部为 F4 验收实测已通过的行为存档）=====
  {
    id: 'G1-01',
    category: 'combo',
    prompt:
      '设计一块 180x120mm 的传感器安装基板：第一步生成基板轮廓，四角倒圆 R8，中心 Y=+10 处开 Ø28mm 镜头过孔，四角 2x2 布置 Ø6mm 安装孔（边距 15mm），然后生成中心线和垂直高度标注。',
    expect: [plate(180, 120), fillet(8), bore(28, 0, 10), holeArray(6, 15, 2, 2), centerlines(), dimV()],
    note: 'F4 验收提示词原样存档（模块链完整：基板→倒圆→主孔→孔阵→中心线→标注）',
  },
  {
    id: 'G1-02',
    category: 'variant',
    prompt: '帮我生成一块 200x140mm 的基板',
    expect: [plate(200, 140)],
    note: '单步"画块板"是合法需求，仍直出不回退',
  },
  {
    id: 'G1-03',
    category: 'variant',
    prompt: '生成一块 300x180mm 的导轨底板，四角倒圆 R10，下部 Y=-42 处开 90x14mm 的水平腰形槽，生成中心线。',
    expect: [plate(300, 180), fillet(10), slot(90, 14, 'horizontal', 0, -42), centerlines()],
    note: '槽的负 Y 偏移 + 底板/导轨等基板词变体',
  },
  {
    id: 'G1-04',
    category: 'variant',
    prompt: '设计一块 220x160mm 基板，四角倒圆 R12，生成水平外廓标注和垂直高度标注。',
    expect: [plate(220, 160), fillet(12), dimV(), dimH()],
    note: '双标注并存；步骤序固定为垂直→水平（与文本顺序无关，解析器同构序）',
  },
  {
    id: 'G1-05',
    category: 'variant',
    prompt: '设计一块 150x100mm 基板，中心开 φ20mm 定位孔。',
    expect: [plate(150, 100), bore(20)],
    note: 'Ø 符号变体：φ',
  },
  {
    id: 'G1-06',
    category: 'variant',
    prompt: '设计一块 150x100mm 基板，中心开直径 20mm 定位孔。',
    expect: [plate(150, 100), bore(20)],
    note: 'Ø 符号变体："直径"汉字写法',
  },
  {
    id: 'G1-07',
    category: 'omission',
    prompt: '设计一块 200x140mm 基板，四角 2x2 布置 Ø10mm 安装孔。',
    expect: [plate(200, 140), holeArray(10, 13, 2, 2)],
    note: '孔阵缺省边距自动取安全值 ceil(Ø/2 + 8)',
  },
  {
    id: 'G1-08',
    category: 'omission',
    prompt: '设计一块 180x120mm 基板，中心开 Ø40mm 定位孔。',
    expect: [plate(180, 120), bore(40)],
    note: '主孔无 X/Y 偏移表述 → 缺省 (0, 0)',
  },
  {
    id: 'G1-09',
    category: 'combo',
    prompt:
      '设计一块 220x160mm 基板，四角倒圆 R8，中心 Y=+5 处开 Ø20mm 定位孔，2x2 布置 Ø8mm 安装孔（边距 12mm），开 60x10mm 的水平腰形槽，生成中心线，加水平外廓标注和垂直高度标注。',
    expect: [
      plate(220, 160),
      fillet(8),
      bore(20, 0, 5),
      holeArray(8, 12, 2, 2),
      slot(60, 10, 'horizontal'),
      centerlines(),
      dimV(),
      dimH(),
    ],
    note: '六模块紧凑组合（槽尺寸对 60×10 不得被误当基板锚点）',
  },
  {
    id: 'G1-10',
    category: 'negative',
    prompt: '帮我设计一个法兰',
    expect: null,
    note: '无任何尺寸对 → 骨架锚点缺失，回退 LLM',
  },
  {
    id: 'G1-11',
    category: 'negative',
    prompt: '设计一块 5x3mm 的小板',
    expect: null,
    note: '尺寸低于引擎门禁下限（20mm）→ 不当基板，回退 LLM',
  },

  // ===== B1 桶：尺寸句式 / 单位变体 / 基板锚点扫描 =====
  {
    id: 'B1-01',
    category: 'variant',
    prompt: '设计一块长 180 宽 120 的基板，生成中心线。',
    expect: [plate(180, 120), centerlines()],
    note: '"长 N 宽 M" 句式直出（无 N×M 连写）',
  },
  {
    id: 'B1-02',
    category: 'variant',
    prompt: '设计一块 180mm x 120mm 的基板，四角倒圆 R8。',
    expect: [plate(180, 120), fillet(8)],
    note: '尺寸对之间携带单位："180mm x 120mm"',
  },
  {
    id: 'B1-03',
    category: 'variant',
    prompt: '设计一块 180 毫米×120 毫米 的底板，生成水平外廓标注。',
    expect: [plate(180, 120), dimH()],
    note: '毫米单位 + × 符号 + 空格变体',
  },
  {
    id: 'B1-04',
    category: 'variant',
    prompt: '设计一块长 240mm、宽 160mm 的面板，中心开 Ø25mm 定位孔。',
    expect: [plate(240, 160), bore(25)],
    note: '长/宽句式 + mm + 中文顿号分隔',
  },
  {
    id: 'B1-05',
    category: 'variant',
    prompt: '四角 2x2 布置 Ø6mm 安装孔（边距 15mm）的 180x120 基板，生成中心线。',
    expect: [plate(180, 120), holeArray(6, 15, 2, 2), centerlines()],
    note: '孔阵尺寸对打头：基板锚点改为"首个 ≥20×20 且未被特征占用"的扫描（修复 2×2 打头整单判死）',
  },
  {
    id: 'B1-06',
    category: 'omission',
    prompt: '外形尺寸 240×160 的面板，四角倒圆 R10，生成中心线和垂直高度标注。',
    expect: [plate(240, 160), fillet(10), centerlines(), dimV()],
    note: '"外形尺寸"引导的尺寸对',
  },

  // ===== B2 桶：倒圆语序反转 + 主孔变体/多孔/偏移窗口化 =====
  {
    id: 'B2-01',
    category: 'variant',
    prompt: '设计一块 200x140mm 基板，R8 圆角，生成中心线。',
    expect: [plate(200, 140), fillet(8), centerlines()],
    note: '倒圆语序反转："R8 圆角"（半径在前）',
  },
  {
    id: 'B2-02',
    category: 'variant',
    prompt: '设计一块 220x160mm 基板，正中钻 Ø28mm 的通孔，生成中心线。',
    expect: [plate(220, 160), bore(28), centerlines()],
    note: '主孔"正中"变体 + "的通孔"名词（原解析器只认"中心"）',
  },
  {
    id: 'B2-03',
    category: 'variant',
    prompt: '设计一块 220x160mm 基板，居中开 Ø30 定位孔，加垂直高度标注。',
    expect: [plate(220, 160), bore(30), dimV()],
    note: '主孔"居中"变体 + 无单位孔径',
  },
  {
    id: 'B2-04',
    category: 'combo',
    prompt: '设计一块 300x200mm 基板，中心开 Ø40mm 主孔，在 X=-80 处钻 Ø12mm 销孔，生成中心线。',
    expect: [plate(300, 200), bore(40), bore(12, -80, 0), centerlines()],
    note: '双主孔各取各的偏移（旧实现全文扫描 X= 会把 -80 串给中心孔）',
  },
  {
    id: 'B2-05',
    category: 'variant',
    prompt: '设计一块 280x180mm 基板，在 X=60，Y=-40 处钻 Ø10mm 销孔，生成中心线。',
    expect: [plate(280, 180), bore(10, 60, -40), centerlines()],
    note: '纯坐标句式双偏移（在 X=…，Y=… 处），无中心关键词',
  },
  {
    id: 'B2-06',
    category: 'omission',
    prompt: '设计一块 180x120mm 基板，中央开 Ø22mm 过孔。',
    expect: [plate(180, 120), bore(22)],
    note: '主孔"中央"变体',
  },

  // ===== B3 桶："四角"启发 2×2 孔阵 + 孔阵变体 =====
  {
    id: 'B3-01',
    category: 'variant',
    prompt: '设计一块 200x140mm 基板，四角各打一个 Ø8mm 安装孔，生成中心线。',
    expect: [plate(200, 140), holeArray(8, 12, 2, 2), centerlines()],
    note: '"四角"+Ød 孔 → 隐含 2×2 孔阵（显式 N×M 缺席），缺省边距 ceil(8/2+8)=12',
  },
  {
    id: 'B3-02',
    category: 'omission',
    prompt: '200x140 基板，四角 Ø8 安装孔边距 20。',
    expect: [plate(200, 140), holeArray(8, 20, 2, 2)],
    note: '四角启发 + 无括号"边距 20"表述',
  },
  {
    id: 'B3-03',
    category: 'variant',
    prompt: '设计一块 260x180mm 底板，2x3 布置 Ø6mm 安装孔（边距 15mm），生成中心线。',
    expect: [plate(260, 180), holeArray(6, 15, 2, 3), centerlines()],
    note: '显式 2x3 阵列优先（rows×cols），启发不叠加',
  },
  {
    id: 'B3-04',
    category: 'variant',
    prompt: '设计一块 240x160mm 基板，四角各有一个 M6 螺纹孔，生成中心线。',
    expect: [plate(240, 160), holeArray(6, 11, 2, 2), centerlines()],
    note: 'M 螺纹公称直径当作安装孔径（M6 → Ø6），缺省边距 ceil(6/2+8)=11',
  },
  {
    id: 'B3-05',
    category: 'variant',
    prompt: '设计一块 180x120mm 基板，四角倒圆 R8，生成中心线和垂直高度标注。',
    expect: [plate(180, 120), fillet(8), centerlines(), dimV()],
    note: '防误触发回归："四角"归倒圆所有（句内无孔名词），不得启发 2×2 孔阵',
  },

  // ===== B4 桶：多槽 matchAll + 量词 + 标注句式变体 + 编辑意图负例 =====
  {
    id: 'B4-01',
    category: 'combo',
    prompt: '设计一块 300x180mm 底板，开 90x14mm 的水平腰形槽，再开一个 50x10 的垂直调节槽，生成中心线。',
    expect: [plate(300, 180), slot(90, 14, 'horizontal'), slot(50, 10, 'vertical'), centerlines()],
    note: '双槽 matchAll + "再开一个"量词（旧实现动词后量词不识别且只取首槽）',
  },
  {
    id: 'B4-02',
    category: 'variant',
    prompt: '设计一块 260x160mm 基板，在 X=+40 处开 80x12mm 的水平腰形槽，生成中心线。',
    expect: [plate(260, 160), slot(80, 12, 'horizontal', 40, 0), centerlines()],
    note: '槽的前置坐标偏移（回归存档：动词前 24 字符窗口内取 X=+40）',
  },
  {
    id: 'B4-03',
    category: 'variant',
    prompt: '设计一块 320x220mm 的控制基板，四角倒圆 R10，标注水平外廓和垂直高度。',
    expect: [plate(320, 220), fillet(10), dimV(), dimH()],
    note: '"标注水平外廓和垂直高度"动词前置句式（无"标注"后缀）',
  },
  {
    id: 'B4-04',
    category: 'combo',
    prompt:
      '设计一块 320x220mm 基板，中心开 Ø45mm 主轴孔，四角 3x3 布置 Ø8mm 安装孔（边距 18mm），开一条 90x14mm 的水平腰形槽，生成中心线。',
    expect: [plate(320, 220), bore(45), holeArray(8, 18, 3, 3), slot(90, 14, 'horizontal'), centerlines()],
    note: '"开一条"量词 + 3x3 大阵列组合',
  },
  {
    id: 'B4-05',
    category: 'negative',
    prompt: '把 200x140 基板的宽度改成 240，生成中心线。',
    expect: null,
    note: '编辑意图（改成）→ 骨架只管创建请求，fail-closed 回退 LLM',
  },
  {
    id: 'B4-06',
    category: 'negative',
    prompt: '删除中心孔和槽。',
    expect: null,
    note: '删除意图 → 回退 LLM（即使含受控名词也绝不创建）',
  },
  {
    id: 'B4-07',
    category: 'combo',
    prompt:
      '设计一块 300x200mm 的控制基板，中心开 Ø40mm 主孔，在 X=-80 处钻 Ø12mm 销孔，开 90x14mm 的水平腰形槽，再开一条 50x10 的垂直调节槽，标注水平外廓和垂直高度。',
    expect: [
      plate(300, 200),
      bore(40),
      bore(12, -80, 0),
      slot(90, 14, 'horizontal'),
      slot(50, 10, 'vertical'),
      dimV(),
      dimH(),
    ],
    note: '回归：孔坐标（X=-80）紧邻槽子句不得串给槽偏移（槽偏移窗口限本子句、仅扫动词前缀）',
  },

  // ===== H1 桶：PCD 圆周孔阵（M-H，双向语序 + 偏移 + incomplete 守卫）=====
  {
    id: 'H1-01',
    category: 'variant',
    prompt: '设计一块 240x160mm 基板，在分布圆 Ø120 上均布 6 个 Ø9mm 螺栓孔，生成中心线。',
    expect: [plate(240, 160), pcdArray(9, 6, 120), centerlines()],
    note: '"分布圆 Ød 上均布 N 个 Ø…" 正向语序',
  },
  {
    id: 'H1-02',
    category: 'variant',
    prompt: '设计一块 260x180mm 法兰底板，6 个 Ø9mm 安装孔圆周均布，分布圆 Ø140，中心开 Ø50mm 主孔。',
    expect: [plate(260, 180), bore(50), pcdArray(9, 6, 140)],
    note: '"N 个 Ød …圆周均布，分布圆 Øp" 数量前置语序；步骤序固定主孔在 PCD 前',
  },
  {
    id: 'H1-03',
    category: 'variant',
    prompt: '设计一块 300x200mm 基板，圆周均布 8x Ø6mm 定位孔，PCD160，在 X=+20 处开 50x10mm 的水平腰形槽。',
    expect: [plate(300, 200), pcdArray(6, 8, 160), slot(50, 10, 'horizontal', 20, 0)],
    note: '"NxD" 连写 + "PCDp" 英文缩写；与槽组合',
  },
  {
    id: 'H1-04',
    category: 'omission',
    prompt: '设计一块 280x200mm 基板，在 X=30，Y=-25 处分布圆 Ø100 上均布 4 个 Ø10mm 销孔。',
    expect: [plate(280, 200), pcdArray(10, 4, 100, 30, -25)],
    note: '分布圆圆心 X/Y 偏移（句窗内 axisOffset 关联）',
  },
  {
    id: 'H1-05',
    category: 'variant',
    prompt: '设计一块 220x160mm 基板，分布圆 Ø110 上均布 6 个 M5 螺纹孔，生成中心线。',
    expect: [plate(220, 160), pcdArray(5, 6, 110), centerlines()],
    note: 'M 公称直径在 PCD 句式内同样生效（M5 → Ø5）',
  },
  {
    id: 'H1-06',
    category: 'negative',
    prompt: '设计一块 200x150mm 基板，圆周均布若干螺栓孔。',
    expect: null,
    note: '有圆周分布意图但槽位不齐（无数量/孔径/分布圆）→ fail-closed 回退 LLM，不给残缺计划',
  },

  // ===== H2 桶：矩形口袋腔（M-H，腔类名词 + 与槽组合 + 下限交门禁）=====
  {
    id: 'H2-01',
    category: 'variant',
    prompt: '设计一块 300x200mm 基板，中部挖 60x40mm 的矩形腔，生成中心线。',
    expect: [plate(300, 200), pocket(60, 40), centerlines()],
    note: '"挖 W×H 的矩形腔"基础句式',
  },
  {
    id: 'H2-02',
    category: 'omission',
    prompt: '设计一块 320x220mm 基板，在 X=-40，Y=30 处铣 80x50 的口袋腔，标注水平外廓和垂直高度。',
    expect: [plate(320, 220), pocket(80, 50, -40, 30), dimV(), dimH()],
    note: '腔心 X/Y 偏移（前置坐标子句，与槽同款窗口语义）',
  },
  {
    id: 'H2-03',
    category: 'combo',
    prompt: '设计一块 340x240mm 底板，开 90x14mm 的水平腰形槽，再铣 60x40 的减料腔，生成中心线。',
    expect: [plate(340, 240), slot(90, 14, 'horizontal'), pocket(60, 40), centerlines()],
    note: '槽+腔组合：两对尺寸对各自被特征占用，互不串也不当基板锚点',
  },
  {
    id: 'H2-04',
    category: 'variant',
    prompt: '设计一块 260x180mm 基板，开一个 70x45 的袋腔，生成中心线。',
    expect: [plate(260, 180), pocket(70, 45), centerlines()],
    note: '"开一个"量词 + "袋腔"名词变体',
  },
  {
    id: 'H2-05',
    category: 'variant',
    prompt: '设计一块 200x150mm 基板，挖 3x2mm 的腔。',
    expect: [plate(200, 150), pocket(3, 2)],
    note: '低于 5mm 下限的腔仍由解析器直出——下限拦截是门禁职责（解析/门禁分工判据）',
  },
  {
    id: 'H2-06',
    category: 'variant',
    prompt: '设计一块 300x200mm 基板，在 X=-50，Y=20 处开 60x10mm 的水平腰形槽，生成中心线。',
    expect: [plate(300, 200), slot(60, 10, 'horizontal', -50, 20), centerlines()],
    note: '回归：槽的双坐标子句（X=-50，Y=20 内含逗号）偏移完整并入匹配段——旧子句窗口会把 X 丢在上一逗号子句',
  },

  // ===== H3 桶：沉头孔（M-H，三类语式 + 主孔去重 + incomplete 守卫）=====
  {
    id: 'H3-01',
    category: 'variant',
    prompt: '设计一块 220x160mm 基板，Ø12 沉头孔，通孔 Ø5，生成中心线。',
    expect: [plate(220, 160), counterbore(12, 5), centerlines()],
    note: '"Ød 沉头孔，通孔 Øp" 双句式（径/锚点跨逗号句窗关联）',
  },
  {
    id: 'H3-02',
    category: 'variant',
    prompt: '设计一块 240x180mm 基板，沉头孔 Ø14/Ø6，标注水平外廓。',
    expect: [plate(240, 180), counterbore(14, 6), dimH()],
    note: '"沉头孔 Ød/Øp" 斜杠连写',
  },
  {
    id: 'H3-03',
    category: 'variant',
    prompt: '设计一块 260x200mm 基板，中心打 Ø20 沉头 M8 螺栓孔，生成中心线。',
    expect: [plate(260, 200), counterbore(20, 8), centerlines()],
    note: '"Ød 沉头 M8 螺栓孔" M 公称通孔变体（"打"不在主孔动词表，避免误触发主孔）',
  },
  {
    id: 'H3-04',
    category: 'combo',
    prompt: '设计一块 260x200mm 基板，中心钻 Ø20 沉头孔，通孔 Ø8。',
    expect: [plate(260, 200), counterbore(20, 8)],
    note: '回归：沉头占用段参与主孔去重——"中心钻 Ø20 沉头孔"只出沉头步、不得再出主孔步',
  },
  {
    id: 'H3-05',
    category: 'negative',
    prompt: '设计一块 200x150mm 基板，打沉头孔。',
    expect: null,
    note: '有沉头意图但槽位不齐（无沉头径/通孔径）→ fail-closed 回退 LLM',
  },
];

// ---- G4 前端引导卡素材：骨架 miss 时的一键填入模板句式与原因人话 ----

/** 与语料同族的模板句式（保证确定性直出），按特征类型分标签 */
export const SKELETON_TEMPLATE_EXAMPLES: Array<{ label: string; prompt: string }> = [
  {
    label: '基板+倒圆+孔阵',
    prompt:
      '设计一块 180x120mm 的安装基板，四角倒圆 R8，四角 2x2 布置 Ø6mm 安装孔（边距 15mm），生成中心线和垂直高度标注。',
  },
  {
    label: '基板+中心主孔',
    prompt: '设计一块 220x160mm 的基板，中心 Y=+10 处开 Ø28mm 镜头过孔，生成中心线。',
  },
  {
    label: '基板+腰形槽',
    prompt: '设计一块 300x180mm 的底板，开 90x14mm 的水平腰形槽，标注水平外廓和垂直高度。',
  },
  {
    label: '主孔+偏移销孔',
    prompt: '设计一块 300x200mm 的基板，中心开 Ø40mm 主孔，在 X=-80 处钻 Ø12mm 销孔，生成中心线。',
  },
  {
    label: 'PCD 圆周孔阵',
    prompt: '设计一块 240x160mm 的法兰基板，中心开 Ø50mm 主孔，在分布圆 Ø120 上均布 6 个 Ø9mm 螺栓孔，生成中心线。',
  },
  {
    label: '基板+口袋腔',
    prompt: '设计一块 340x240mm 的底板，挖 80x50mm 的矩形口袋腔，开 90x14mm 的水平腰形槽，生成中心线。',
  },
  {
    label: '沉头孔',
    prompt: '设计一块 220x160mm 的基板，打 Ø12 沉头孔、通孔 Ø5，生成中心线。',
  },
];

/** miss 原因 → 用户可读提示（skeletonParser 的 SkeletonMissReason 全覆盖 + unknown 兜底） */
export const SKELETON_MISS_HINTS: Record<string, string> = {
  'empty-prompt': '提示为空',
  'edit-intent': '编辑/删除类请求由 LLM 兜底处理（骨架解析器只管创建请求）',
  'no-dimension-pair': '未识别到尺寸对（如 180x120 或"长 180 宽 120"）',
  'no-base-anchor': '尺寸对均无法作为基板锚点（需 ≥20×20mm 且未被孔阵/槽占用）',
  'incomplete-pcd': '圆周分布孔需要"孔数 + 孔径 + 分布圆直径"三要素齐备（如"分布圆 Ø120 上均布 6 个 Ø9mm 螺栓孔"）',
  'incomplete-counterbore': '沉头孔需要"沉头径 + 通孔径"两要素齐备（如"Ø12 沉头孔，通孔 Ø5"）',
  unknown: '提示句式超出骨架词汇',
};
