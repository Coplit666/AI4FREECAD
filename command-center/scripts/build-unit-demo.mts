/* 短版演示取数 + 构建：单个工艺单元主项（调节池）的 CAD 绘图，24 秒。
 *
 * 用法：npx tsx scripts/build-unit-demo.mts
 * 产物：
 *   demo/unit-demo-data.json        真实数据快照（数字全部来自引擎/载体实跑）
 *   demo/ai4cad-unit-demo.html      单文件离线演示（1920×1080 舞台，可直接录成 PPT 视频）
 *
 * 与长版的分工：长版讲"全链路 + 门禁判红 + 往返"，这一版只讲一件事——
 * 一句话 → 6 步受控计划 → 逐笔把一个工艺单元主项画出来，镜头随绘制动态推拉。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CadEntity, CadModuleId, PlanStep } from '../src/core/cadTypes';
import {
  createInitialDocumentState,
  executeFullPlan,
  validatePlanDeterministically,
} from '../src/core/deterministicEngine';
import { CC_ENGINE_ID, canonical_json, content_sha256 } from '../src/core/digest';
import { SESSION_VERSION } from '../src/core/persistence';
import { documentBounds, fitView, gridPitch } from '../src/core/viewportMath';
import { load_rules_dir } from '../src/server/ruleLoader';
import { parseSkeletonWithDiagnosis } from '../src/server/skeletonParser';
import {
  esc,
  injectMarkers,
  injectTokens,
  metaOf,
  moduleName,
  renderEntities,
  resolvePython,
  runBridge,
} from './demoShared.mts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEMO_DIR = path.join(ROOT, 'demo');
const TS = '2026-12-05T00:00:00.000Z';

/** 演示舞台里 CAD 画布的固定尺寸（舞台恒为 1920×1080）——与模板 CSS 必须一致 */
const CANVAS = { w: 1316, h: 592 };
const ASPECT = CANVAS.w / CANVAS.h;
/** 全图适配边距（与 viewportMath.fitView 同口径）；聚焦单件时留更多呼吸空间 */
const HOME_MARGIN = 0.08;
const ITEM_MARGIN = 0.12;
/** 聚焦镜头不小于全图宽度的 35%（避免把小件放得过大、丢失上下文） */
const MIN_ITEM_W_RATIO = 0.35;

/** 一句话需求：单池主项 = 池体框 + 名称 + 标高 + 注释 + 中心线 + 两个方向尺寸标注 */
const PROMPT =
  "画一个 8000x5000 的调节池，生成中心线，水平外廓标注，垂直高度标注，标高 EL+4.50，标注 '调节池 8000×5000' 在 (0, 6500)。";

/** 就地声明的断言（带 asserts 签名）：跨模块导入的断言函数在 TS 里不做窄化 */
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`构建中止：${msg}`);
    process.exit(1);
  }
}

function itemLabel(step: PlanStep): string {
  switch (step.moduleId) {
    case 'DRAW_PROCESS_TANK':
      return '池体框 + 名称';
    case 'DRAW_ROUND_TANK':
      return '圆池 + 名称';
    case 'ADD_ELEVATION_MARK':
      return '标高符号 ▽ + EL 数值';
    case 'ADD_TEXT_NOTE':
      return '注释文本';
    case 'ADD_CENTERLINES':
      return '对称中心线';
    case 'ADD_LINEAR_DIMENSION':
      return step.params.axis === 'vertical' ? '垂直尺寸标注' : '水平尺寸标注';
    case 'DRAW_PROCESS_LINE':
      return '连接管线';
    default:
      return moduleName(step.moduleId);
  }
}

/** 取景框：包络居中 + 边距，按画布宽高比补齐另一向。 */
function frameOf(
  entities: CadEntity[],
  margin: number,
  minW: number,
  maxW: number,
  /** 主体包络（池体）：把离它最近的那个点并进包络，聚焦小件时不丢主体上下文 */
  subject?: { minX: number; minY: number; maxX: number; maxY: number } | null
): { cx: number; cy: number; w: number; h: number; bounds: { minX: number; minY: number; maxX: number; maxY: number } } {
  const raw = documentBounds(entities);
  assert(raw, '取景对象为空');
  const b = { ...raw };
  if (subject) {
    const px = Math.min(Math.max((b.minX + b.maxX) / 2, subject.minX), subject.maxX);
    const py = Math.min(Math.max((b.minY + b.maxY) / 2, subject.minY), subject.maxY);
    b.minX = Math.min(b.minX, px);
    b.maxX = Math.max(b.maxX, px);
    b.minY = Math.min(b.minY, py);
    b.maxY = Math.max(b.maxY, py);
  }
  const w = Math.max(b.maxX - b.minX, 1);
  const h = Math.max(b.maxY - b.minY, 1);
  const fit = Math.max(w / (1 - 2 * margin), (h / (1 - 2 * margin)) * ASPECT);
  const viewW = Math.min(maxW, Math.max(minW, fit));
  return {
    cx: (b.minX + b.maxX) / 2,
    cy: (b.minY + b.maxY) / 2,
    w: viewW,
    h: viewW / ASPECT,
    bounds: b,
  };
}

async function main() {
  // ---- 1. 规则集：与线上 /api/rules 同源 ----
  const loaded = load_rules_dir(path.join(ROOT, 'rules'));
  const rules = loaded.rules;
  const rulesDigest = content_sha256(canonical_json(rules));

  // ---- 2. 骨架直出：一句话 → 6 步受控计划（零 LLM） ----
  const parsed = parseSkeletonWithDiagnosis(PROMPT);
  assert(parsed.plan, `提示词未命中确定性骨架（${parsed.miss?.reason ?? 'unknown'}）`);
  const plan = parsed.plan;
  const steps: PlanStep[] = plan.steps.map((s, i) => ({
    stepId: `unit_step_${i + 1}`,
    moduleId: s.moduleId as CadModuleId,
    rationale: s.rationale,
    enabled: true,
    params: { ...s.params },
    status: 'pending',
  }));

  // ---- 3. 门禁预检必须全绿（这一版不演判红，判红在长版里） ----
  const validation = validatePlanDeterministically(
    steps,
    rules,
    createInitialDocumentState()
  );
  assert(
    validation.totalBlocks === 0,
    `计划被门禁拦截 ${validation.totalBlocks} 项，演示弧线不成立`
  );

  // ---- 4. 全量确定性执行 ----
  const run = executeFullPlan(createInitialDocumentState(), steps, rules, TS);
  assert(!run.blockedStepId, '执行被拦截');
  const doc = run.nextDoc;

  // ---- 5. 取景：全图适配 + 逐件聚焦框（镜头推拉的依据） ----
  const bounds = documentBounds(doc.entities);
  assert(bounds, '执行后无实体');
  const fit = fitView(bounds);
  const grid = gridPitch(fit.zoom);
  const home = frameOf(doc.entities, HOME_MARGIN, 0, Number.POSITIVE_INFINITY);
  /** 静态 DOM 即终态：模板里直接写全图适配的 viewBox（SVG Y 轴由外层 scale(1,-1) 翻转） */
  const homeViewBox = `${home.cx - home.w / 2} ${-home.cy - home.h / 2} ${home.w} ${home.h}`;
  const minItemW = home.w * MIN_ITEM_W_RATIO;

  // 主体（第一件：池体）包络——聚焦小件时把它的最近点并进取景框，镜头推近但不丢主体
  const subjectIndexes: number[] = [];
  doc.entities.forEach((e, k) => {
    if (e.sourceStepId === steps[0].stepId) subjectIndexes.push(k);
  });
  const subjectBounds = documentBounds(subjectIndexes.map((k) => doc.entities[k]));
  assert(subjectBounds, '主体（池体）无实体');

  const items = steps.map((s, i) => {
    const entityIndexes: number[] = [];
    doc.entities.forEach((e, k) => {
      if (e.sourceStepId === s.stepId) entityIndexes.push(k);
    });
    assert(entityIndexes.length > 0, `第 ${i + 1} 步没有产出实体`);
    const frame = frameOf(
      entityIndexes.map((k) => doc.entities[k]),
      ITEM_MARGIN,
      minItemW,
      home.w,
      i === 0 ? null : subjectBounds
    );
    return {
      stepIndex: i + 1,
      stepId: s.stepId,
      moduleId: s.moduleId,
      label: itemLabel(s),
      entityIndexes,
      frame,
    };
  });

  // ---- 6. 真产物对账（ir2dxf）：证明这一张图能直接交付 ----
  const python = resolvePython(ROOT);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai4cad-unit-'));
  const irPath = path.join(tmp, 'unit.ir.json');
  const dxfPath = path.join(tmp, 'unit.dxf');
  const reportPath = path.join(tmp, 'unit.report.json');
  fs.writeFileSync(
    irPath,
    JSON.stringify(
      {
        schema: 'ai4cad.deterministic.ir/v1',
        layers: doc.layers,
        entities: doc.entities,
        commandCount: doc.commandLog.length,
      },
      null,
      2
    ),
    'utf8'
  );
  const compile = await runBridge(python, [
    'ir2dxf',
    irPath,
    '-o',
    dxfPath,
    '--report',
    reportPath,
  ]);
  assert(
    compile.code === 0,
    `ir2dxf 未全绿（exit ${compile.code}）：${compile.stderr.trim().slice(-400)}`
  );
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as {
    status: string;
    ir: { sha256: string; entities: number; layers: number; census: Record<string, number> };
    dxf: { entities: number };
    reconcile: {
      status: string;
      ir_total: number;
      dxf_total: number;
      matched: number;
      missing: string[];
      extra: string[];
    };
  };
  assert(report.reconcile.status === 'green', '对账报告非 green');
  fs.rmSync(tmp, { recursive: true, force: true });

  const data = {
    meta: {
      generatedAt: new Date().toISOString(),
      engine: CC_ENGINE_ID,
      sessionVersion: SESSION_VERSION,
      unit: '调节池',
      prompt: PROMPT,
      rulesCount: rules.length,
      rulesDigest,
      irSha256: report.ir.sha256,
    },
    plan: {
      intentSummary: plan.intentSummary,
      stepCount: steps.length,
      steps: steps.map((s) => ({
        stepId: s.stepId,
        moduleId: s.moduleId,
        name: moduleName(s.moduleId),
        label: itemLabel(s),
        rationale: s.rationale,
        meta: metaOf(s),
        params: s.params,
      })),
    },
    gate: {
      totalBlocks: validation.totalBlocks,
      totalWarnings: validation.totalWarnings,
    },
    exec: {
      executedSteps: run.executedStepIds.length,
      entityCount: doc.entities.length,
      layerCount: doc.layers.length,
      layers: doc.layers,
      entities: doc.entities,
      commandLog: doc.commandLog.map((c) => ({
        moduleId: c.moduleId,
        summary: c.summary,
        lispCommand: c.lispCommand,
      })),
      bounds,
      grid,
      canvas: CANVAS,
    },
    camera: { home: { ...home, viewBox: homeViewBox }, items },
    dxf: {
      status: report.status,
      ir: {
        entities: report.ir.entities,
        layers: report.ir.layers,
        census: report.ir.census,
        sha256: report.ir.sha256,
      },
      dxf: { entities: report.dxf.entities },
      reconcile: report.reconcile,
    },
  };

  // ---- 7. 数据派生标记 ----
  const colors = new Map(doc.layers.map((l) => [l.name, l.color]));
  const homeScale = CANVAS.w / home.w;
  const svg = renderEntities(doc.entities, colors, homeScale, 14);

  const layerChips = doc.layers
    .map(
      (l) =>
        `<span class="chip"><i style="background:${esc(l.color)}"></i>${esc(l.name)}</span>`
    )
    .join('');

  const stepRows = steps
    .map(
      (s, i) =>
        `<li class="step" data-i="${i}"><span class="idx">${String(i + 1).padStart(2, '0')}</span><span class="nm">${esc(itemLabel(s))}</span><span class="mt">${esc(metaOf(s))}</span></li>`
    )
    .join('\n');

  /** 指令流只留最近 3 条（卡片高度有限；静态 DOM 即终态，前几条预置隐藏） */
  const CMD_WINDOW = 3;
  const cmdRows = doc.commandLog
    .map(
      (c, i) =>
        `<div class="cmd" data-i="${i}"${i < doc.commandLog.length - CMD_WINDOW ? ' style="display:none"' : ''}><span class="ci">${String(i + 1).padStart(2, '0')}</span><span class="cs">${esc(c.summary)}</span><code>${esc(c.lispCommand)}</code></div>`
    )
    .join('\n');

  const censusLabels: Record<string, string> = {
    plate: '池体框',
    line: '管线',
    text: '文本',
    centerline: '中心线',
    circle: '圆池',
    slot: '长圆孔',
    pocket: '口袋腔',
    arrow: '箭头',
    dimension: '标注',
  };
  const censusChips = Object.entries(report.ir.census)
    .map(([k, v]) => `<span class="chip">${esc(censusLabels[k] ?? k)} ${v}</span>`)
    .join('');

  // ---- 8. 落盘 ----
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  const dataPath = path.join(DEMO_DIR, 'unit-demo-data.json');
  fs.writeFileSync(dataPath, JSON.stringify(data, null, 2), 'utf8');

  const templatePath = path.join(DEMO_DIR, 'unit-demo.template.html');
  assert(fs.existsSync(templatePath), `缺少模板 ${templatePath}`);
  let html = injectTokens(fs.readFileSync(templatePath, 'utf8'), data);
  html = injectMarkers(html, [
    ['/*__DEMO_DATA__*/null', JSON.stringify(data)],
    ['<!--__ENTITIES__-->', svg],
    ['<!--__LAYER_CHIPS__-->', layerChips],
    ['<!--__STEP_ROWS__-->', stepRows],
    ['<!--__CMD_ROWS__-->', cmdRows],
    ['<!--__CENSUS_CHIPS__-->', censusChips],
  ]);
  const outPath = path.join(DEMO_DIR, 'ai4cad-unit-demo.html');
  fs.writeFileSync(outPath, html, 'utf8');

  console.log('单元主项演示已生成（全部实跑）：');
  console.log(`  骨架直出        ${steps.length} 步（零 LLM）· 门禁 ${validation.totalBlocks} 阻断 / ${validation.totalWarnings} 告警`);
  console.log(`  执行            ${run.executedStepIds.length} 步 → ${doc.entities.length} 实体 / ${doc.layers.length} 图层`);
  console.log(`  镜头            全图 w=${home.w.toFixed(0)}；聚焦 ${items.map((it) => `${it.label} ${(home.w / it.frame.w).toFixed(2)}×`).join('、')}`);
  console.log(
    `  ir2dxf 对账     ${report.reconcile.matched}/${report.reconcile.ir_total} matched · missing ${report.reconcile.missing.length} · extra ${report.reconcile.extra.length}`
  );
  console.log(`  IR 指纹         ${report.ir.sha256.slice(0, 16)}…`);
  console.log(`产物：${path.relative(ROOT, dataPath)}、${path.relative(ROOT, outPath)}`);
}

main().catch((err: unknown) => {
  console.error('构建失败：', err instanceof Error ? err.message : err);
  process.exit(1);
});
