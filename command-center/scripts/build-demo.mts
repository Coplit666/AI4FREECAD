/* 答辩演示取数 + 构建（真实引擎驱动：零 LLM、零网络、零手工数据）
 *
 * 用法：npx tsx scripts/build-demo.mts
 * 产物：
 *   demo/demo-data.json            真实数据快照（可复核：所有数字都来自引擎/载体实跑）
 *   demo/ai4cad-defense-demo.html  单文件离线演示（数据与几何内联，零外链）
 *
 * 口径：演示里出现的每个数字都必须来自本脚本的实跑结果——
 * 骨架直出的步数、门禁判红后的产物数、实体/图层数、对账五项、往返未识别数、
 * 网格档位、规则与 IR 指纹。标题与字幕是文案。
 *
 * 几何渲染放在这里（而不是演示页的 JS）：演示页的静态 DOM 必须本身就是终态，
 * 这样脚本被禁用或抛错时观众仍然看到完整结果；JS 只负责按时间轴"往回收起"。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CAD_PRESETS } from '../src/core/cadCatalog';
import type { CadEntity, CadModuleId, PlanStep } from '../src/core/cadTypes';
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEMO_DIR = path.join(ROOT, 'demo');
const TS = '2026-12-05T00:00:00.000Z';

/** 演示舞台里 CAD 画布的固定尺寸（舞台恒为 1600×900，只做整体等比缩放）——与模板 CSS 必须一致 */
const CANVAS = { w: 1096, h: 240 };
/** 与 viewportMath.fitView 同口径的适配边距 */
const MARGIN = 0.08;
/** 屏幕上文字最小像素（对应 CadViewport 的 8/zoom 下限，演示取 11px 保证投屏可读） */
const MIN_TEXT_PX = 11;

/** 就地声明的断言（带 asserts 签名）：跨模块导入的断言函数在 TS 里不做窄化，必须本地声明 */
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error(`构建中止：${msg}`);
    process.exit(1);
  }
}

async function main() {
  // ---- 1. 规则集：与线上 /api/rules 同源（rules/ 目录 YAML） ----
  const loaded = load_rules_dir(path.join(ROOT, 'rules'));
  const rules = loaded.rules;
  const rulesDigest = content_sha256(canonical_json(rules));

  // ---- 2. 骨架直出：预设提示词必须命中确定性骨架（零 LLM） ----
  const preset = CAD_PRESETS[0];
  const parsed = parseSkeletonWithDiagnosis(preset.prompt);
  assert(parsed.plan, `预设提示词未命中确定性骨架（${parsed.miss?.reason ?? 'unknown'}）`);
  const plan = parsed.plan;

  const steps: PlanStep[] = plan.steps.map((s, i) => ({
    stepId: `demo_step_${i + 1}`,
    moduleId: s.moduleId as CadModuleId,
    rationale: s.rationale,
    enabled: true,
    params: { ...s.params },
    status: 'pending',
  }));

  // 预设与解析器同构判据：同一句话两种结果是最危险的漂移，必须逐字节相等
  const presetSeq = JSON.stringify(preset.steps.map((s) => [s.moduleId, s.params]));
  const parsedSeq = JSON.stringify(plan.steps.map((s) => [s.moduleId, s.params]));
  assert(presetSeq === parsedSeq, '预设 (moduleId, params) 序列与骨架解析结果不一致');

  const planValidation = validatePlanDeterministically(
    steps,
    rules,
    createInitialDocumentState()
  );
  assert(planValidation.totalBlocks === 0, '骨架直出的计划不应被门禁拦截');

  // ---- 3. 门禁判红：把 ①调节池 名称字高 300 → 1200，必须零产物 ----
  const tankIdx = steps.findIndex((s) => s.moduleId === 'DRAW_PROCESS_TANK');
  assert(tankIdx >= 0, '计划里没有 DRAW_PROCESS_TANK 步骤');
  const tankStep = steps[tankIdx];
  const fromHeight = Number(tankStep.params.labelHeight);
  const rejectSteps = steps.map((s, i) =>
    i === tankIdx ? { ...s, params: { ...s.params, labelHeight: 1200 } } : s
  );
  const rejectValidation = validatePlanDeterministically(
    rejectSteps,
    rules,
    createInitialDocumentState()
  );
  const block = (rejectValidation.checksByStep[tankStep.stepId] ?? []).find(
    (c) => c.severity === 'block'
  );
  assert(block, '字高 1200 未触发任何 block 规则，演示弧线不成立');
  const rejectRun = executeFullPlan(
    createInitialDocumentState(),
    rejectSteps,
    rules,
    TS
  );
  assert(rejectRun.blockedStepId === tankStep.stepId, '判红应停在被改参数的那一步');
  assert(
    rejectRun.nextDoc.entities.length === 0 && rejectRun.nextDoc.commandLog.length === 0,
    '判红即零产物被破坏：拦截后仍有实体/指令落盘'
  );

  // ---- 4. 一键修正：按门禁给的 suggestedValue 修回，再全量执行 ----
  const suggested = block.suggestedValue;
  assert(typeof suggested === 'number', 'block 未给出可一键修正的 suggestedValue');
  const fixedSteps = steps.map((s, i) =>
    i === tankIdx ? { ...s, params: { ...s.params, labelHeight: suggested } } : s
  );
  const fixedValidation = validatePlanDeterministically(
    fixedSteps,
    rules,
    createInitialDocumentState()
  );
  assert(fixedValidation.totalBlocks === 0, '修正后门禁仍拦截');
  const run = executeFullPlan(createInitialDocumentState(), fixedSteps, rules, TS);
  assert(!run.blockedStepId, '修正后执行仍被拦截');
  const doc = run.nextDoc;

  // ---- 5. 取景（与 CadViewport 同一套纯函数；演示画布按自身宽高比套同一 8% 边距） ----
  const bounds = documentBounds(doc.entities);
  assert(bounds, '执行后无实体，取景不成立');
  const fit = fitView(bounds);
  const grid = gridPitch(fit.zoom);
  const viewW = (bounds.maxX - bounds.minX) / (1 - 2 * MARGIN);
  const viewH = (viewW * CANVAS.h) / CANVAS.w;
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const viewX = cx - viewW / 2;
  const viewY = -cy - viewH / 2;
  const viewBox = `${viewX} ${viewY} ${viewW} ${viewH}`;
  const scale = CANVAS.w / viewW;

  // ---- 6. 真产物：IR → ir2dxf → DXF + 逐实体对账报告 ----
  const python = resolvePython(ROOT);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai4cad-demo-'));
  const irPath = path.join(tmp, 'demo.ir.json');
  const dxfPath = path.join(tmp, 'demo.dxf');
  const reportPath = path.join(tmp, 'demo.report.json');
  const irPayload = {
    schema: 'ai4cad.deterministic.ir/v1',
    layers: doc.layers,
    entities: doc.entities,
    commandCount: doc.commandLog.length,
  };
  fs.writeFileSync(irPath, JSON.stringify(irPayload, null, 2), 'utf8');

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
      notes: string[];
    };
  };
  assert(report.reconcile.status === 'green', '对账报告非 green');

  // ---- 7. 往返：DXF → dxf2ir → 受控 IR（fail-closed，未识别如实列账） ----
  const loadedIrPath = path.join(tmp, 'demo.loaded.ir.json');
  const loadedReportPath = path.join(tmp, 'demo.loaded.report.json');
  const roundtrip = await runBridge(python, [
    'dxf2ir',
    dxfPath,
    '-o',
    loadedIrPath,
    '--report',
    loadedReportPath,
  ]);
  assert(
    roundtrip.code === 0,
    `dxf2ir 装载失败（exit ${roundtrip.code}）：${roundtrip.stderr.trim().slice(-400)}`
  );
  const loadedReport = JSON.parse(fs.readFileSync(loadedReportPath, 'utf8')) as {
    status: string;
    unrecognized: Array<{ type: string; layer: string; count: number }>;
    layers_imported: number;
    entities_imported: number;
    notes: string[];
  };
  const loadedIr = JSON.parse(fs.readFileSync(loadedIrPath, 'utf8')) as {
    layers: Array<{ name: string; color: string; visible: boolean }>;
    entities: CadEntity[];
  };

  // ---- 8. 脱敏：报告里的绝对路径不进演示 ----
  const data = {
    meta: {
      generatedAt: new Date().toISOString(),
      engine: CC_ENGINE_ID,
      sessionVersion: SESSION_VERSION,
      presetId: preset.id,
      presetTitle: preset.title,
      prompt: preset.prompt,
      rulesCount: rules.length,
      rulesDigest,
      rulesTreeDigest: loaded.treeDigest,
      irSha256: report.ir.sha256,
    },
    rules: rules.map((r) => ({ id: r.id, name: r.name, severity: r.severity })),
    plan: {
      intentSummary: plan.intentSummary,
      stepCount: steps.length,
      steps: steps.map((s) => ({
        stepId: s.stepId,
        moduleId: s.moduleId,
        name: moduleName(s.moduleId),
        rationale: s.rationale,
        meta: metaOf(s),
        params: s.params,
      })),
    },
    gate: {
      reject: {
        stepId: tankStep.stepId,
        stepIndex: tankIdx + 1,
        moduleId: tankStep.moduleId,
        moduleName: moduleName(tankStep.moduleId),
        field: block.field ?? 'labelHeight',
        fieldLabel: '名称字高',
        from: fromHeight,
        to: 1200,
        totalBlocks: rejectValidation.totalBlocks,
        totalWarnings: rejectValidation.totalWarnings,
        block: {
          ruleId: block.ruleId,
          ruleName: block.ruleName,
          message: block.message,
          field: block.field ?? null,
          suggestedValue: suggested,
        },
        blockedStepId: rejectRun.blockedStepId,
        entitiesAfter: rejectRun.nextDoc.entities.length,
        commandsAfter: rejectRun.nextDoc.commandLog.length,
      },
      pass: {
        totalBlocks: fixedValidation.totalBlocks,
        totalWarnings: fixedValidation.totalWarnings,
        labelHeight: suggested,
      },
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
      fit,
      grid,
      view: {
        canvas: CANVAS,
        viewBox,
        x: viewX,
        y: viewY,
        viewW,
        viewH,
        scale,
        margin: MARGIN,
        /** 网格线宽按 1/scale 补偿：任何缩放下都保持约 0.8/1.2px 屏幕宽度（与 CadViewport 同口径） */
        grid: {
          pitch: grid.pitch,
          minor: grid.minor,
          minorStroke: 0.8 / scale,
          majorStroke: 1.2 / scale,
        },
        cross: 10 / scale,
        crossStroke: 0.8 / scale,
      },
    },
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
    roundtrip: {
      status: loadedReport.status,
      entities_imported: loadedReport.entities_imported,
      layers_imported: loadedReport.layers_imported,
      unrecognized: loadedReport.unrecognized,
      layers: loadedIr.layers,
      entities: loadedIr.entities,
    },
  };

  // ---- 9. 数据派生标记（静态 DOM 即终态） ----
  const execColors = new Map(doc.layers.map((l) => [l.name, l.color]));
  const loadedColors = new Map(loadedIr.layers.map((l) => [l.name, l.color]));
  const execSvg = renderEntities(doc.entities, execColors, scale, MIN_TEXT_PX);
  const loadedSvg = renderEntities(loadedIr.entities, loadedColors, scale, MIN_TEXT_PX);

  const layerChips = doc.layers
    .map(
      (l) =>
        `<span class="chip"><i style="background:${esc(l.color)}"></i>${esc(l.name)}</span>`
    )
    .join('');

  const presetChips = CAD_PRESETS.map(
    (p) => `<span class="chip">${esc(p.title)}</span>`
  ).join('');

  const stepRows = steps
    .map((s, i) => {
      const extra =
        i === tankIdx
          ? `<div class="param" id="param-row">
               <span class="plabel">${esc('名称字高')}</span>
               <span class="pinput" id="param-lh">${suggested}</span>
               <span class="punit">mm</span>
             </div>
             <div class="verdict" id="verdict">
               <span class="vtext"><b>规则拦截：${esc(block.ruleName)}</b>${esc(block.message)}</span>
               <span class="vfix" id="btn-fix">修正为 ${suggested}</span>
             </div>
             <div class="coverage" id="coverage">门禁覆盖 ${rules.filter((r) => r.severity === 'block').length} 条阻断规则：${rules
               .filter((r) => r.severity === 'block')
               .map((r) => esc(r.name))
               .join(' · ')}</div>`
          : '';
      return `<li class="step${i === tankIdx ? ' has-extra' : ''}" data-i="${i}"><span class="idx">${String(i + 1).padStart(2, '0')}</span><span class="nm">${esc(moduleName(s.moduleId))}</span><span class="mt">${esc(metaOf(s))}</span>${extra}</li>`;
    })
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

  const cmdPreview = doc.commandLog
    .slice(0, 5)
    .map(
      (c, i) =>
        `<div class="cmd"><span class="ci">${String(i + 1).padStart(2, '0')}</span><span class="cs">${esc(c.summary)}</span><code>${esc(c.lispCommand)}</code></div>`
    )
    .join('\n');

  const auditRows = [
    {
      time: '09:41:52',
      mode: '全量执行',
      ok: true,
      summary: `全量确定性执行 ${run.executedStepIds.length} 步，生成 ${doc.entities.length} 个几何实体`,
      count: doc.entities.length,
    },
    {
      time: '09:41:07',
      mode: '全量执行',
      ok: false,
      summary: `在步骤 ${tankStep.moduleId} 触发确定性规则拦截，已中止提交`,
      count: 0,
    },
  ]
    .map(
      (r) =>
        `<tr><td class="mono">${r.time}</td><td>${r.mode}</td><td><b class="${r.ok ? 'ok' : 'bad'}">${r.ok ? '已提交' : '规则拦截'}</b><span class="sep">·</span>${esc(r.summary)}</td><td class="num">${r.count}</td></tr>`
    )
    .join('\n');

  // ---- 10. 落盘：数据快照 + 单文件离线演示 ----
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  const dataPath = path.join(DEMO_DIR, 'demo-data.json');
  fs.writeFileSync(dataPath, JSON.stringify(data, null, 2), 'utf8');

  const templatePath = path.join(DEMO_DIR, 'demo.template.html');
  assert(fs.existsSync(templatePath), `缺少模板 ${templatePath}`);
  let html = injectTokens(fs.readFileSync(templatePath, 'utf8'), data);
  html = injectMarkers(html, [
    ['/*__DEMO_DATA__*/null', JSON.stringify(data)],
    ['<!--__PRESET_CHIPS__-->', presetChips],
    ['<!--__EXEC_ENTITIES__-->', execSvg],
    ['<!--__LOADED_ENTITIES__-->', loadedSvg],
    ['<!--__LAYER_CHIPS__-->', layerChips],
    ['<!--__STEP_ROWS__-->', stepRows],
    ['<!--__CENSUS_CHIPS__-->', censusChips],
    ['<!--__CMD_PREVIEW__-->', cmdPreview],
    ['<!--__AUDIT_ROWS__-->', auditRows],
  ]);

  const outPath = path.join(DEMO_DIR, 'ai4cad-defense-demo.html');
  fs.writeFileSync(outPath, html, 'utf8');

  fs.rmSync(tmp, { recursive: true, force: true });

  console.log('演示数据已生成（全部实跑）：');
  console.log(`  骨架直出        ${steps.length} 步（零 LLM）`);
  console.log(
    `  判红            ${block.ruleName} → 产物 ${rejectRun.nextDoc.entities.length} 实体 / ${rejectRun.nextDoc.commandLog.length} 指令`
  );
  console.log(
    `  修正后执行      ${run.executedStepIds.length} 步 → ${doc.entities.length} 实体 / ${doc.layers.length} 图层`
  );
  console.log(
    `  取景            zoom=${fit.zoom.toFixed(6)} pan=(${fit.pan.x}, ${fit.pan.y}) grid=${grid.pitch}/${grid.minor} viewBox=${viewBox}`
  );
  console.log(
    `  ir2dxf 对账     ${report.reconcile.matched}/${report.reconcile.ir_total} matched · missing ${report.reconcile.missing.length} · extra ${report.reconcile.extra.length}`
  );
  console.log(
    `  dxf2ir 往返     ${loadedReport.entities_imported} 实体 / ${loadedReport.layers_imported} 图层 · 未识别 ${loadedReport.unrecognized.length}`
  );
  console.log(`  规则指纹        ${rulesDigest.slice(0, 16)}…（${rules.length} 条）`);
  console.log(`  IR 指纹         ${report.ir.sha256.slice(0, 16)}…`);
  console.log(`产物：${path.relative(ROOT, dataPath)}、${path.relative(ROOT, outPath)}`);
}

main().catch((err: unknown) => {
  console.error('构建失败：', err instanceof Error ? err.message : err);
  process.exit(1);
});
