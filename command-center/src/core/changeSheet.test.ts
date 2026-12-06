import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChangeSheet,
  changeSheetToMarkdown,
  diffDocuments,
  entitySignature,
  successorSnapshot,
} from './changeSheet';
import { createInitialDocumentState, createPlanStepFromModule, executeFullPlan } from './deterministicEngine';
import { CAD_PRESETS, INITIAL_DETERMINISTIC_RULES } from './cadCatalog';
import { objectNamesOfPlan } from './planLinks';
import { CadDocumentState, PlanStep } from './cadTypes';

function runPfdPreset(): { doc: CadDocumentState; steps: PlanStep[] } {
  const steps = CAD_PRESETS[0].steps.map((s, i) => ({ ...s, stepId: `step_${i}`, status: 'pending' as const }));
  const run = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  return { doc: run.nextDoc, steps };
}

test('空图 → 化工废水 PFD：21 实体全部为新增（初始态已含标准图层，图层零变化）', () => {
  const { doc } = runPfdPreset();
  const diff = diffDocuments(createInitialDocumentState(), doc);
  assert.equal(diff.counts.added, 21);
  assert.equal(diff.counts.removed, 0);
  assert.equal(diff.counts.unchanged, 0);
  assert.equal(diff.layersAdded.length, 0);
  assert.equal(diff.layersRemoved.length, 0);
  assert.equal(diff.layersChanged.length, 0);
});

test('参数变更表现为删除+新增一对（几何 diff 的诚实形状）', () => {
  const before = createInitialDocumentState();
  before.entities.push({
    id: 'p1', kind: 'plate', layer: 'CAD_OUTLINE', x: -100, y: -70, width: 200, height: 140,
    cornerRadius: 0, sourceStepId: 's1',
  });
  const after = createInitialDocumentState();
  after.entities.push({
    id: 'p1', kind: 'plate', layer: 'CAD_OUTLINE', x: -110, y: -80, width: 220, height: 160,
    cornerRadius: 0, sourceStepId: 's1',
  });
  const diff = diffDocuments(before, after);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
  assert.match(diff.added[0].summary, /220×160/);
  assert.match(diff.removed[0].summary, /200×140/);
});

test('同几何互抵：重复执行同一阵列不产生假变化', () => {
  const doc = createInitialDocumentState();
  doc.entities.push({
    id: 'c1', kind: 'circle', layer: 'CAD_HOLES', cx: 10, cy: 10, diameter: 6,
    role: 'mounting_hole', sourceStepId: 's1',
  });
  const same = createInitialDocumentState();
  same.entities.push({
    id: 'c2', kind: 'circle', layer: 'CAD_HOLES', cx: 10, cy: 10, diameter: 6,
    role: 'mounting_hole', sourceStepId: 's9', // id 不同、几何相同
  });
  const diff = diffDocuments(doc, same);
  assert.equal(diff.counts.added, 0);
  assert.equal(diff.counts.removed, 0);
  assert.equal(diff.counts.unchanged, 1);
});

test('图层变化单列：新增/颜色/可见性', () => {
  const before = createInitialDocumentState();
  const after = createInitialDocumentState();
  after.layers.push({ name: 'CAD_EXTRA', color: '#FF0000', lineType: 'CONTINUOUS', visible: true });
  after.layers = after.layers.map((l) =>
    l.name === 'CAD_CENTER' ? { ...l, color: '#FFFFFF' } : l
  );
  const diff = diffDocuments(before, after);
  assert.equal(diff.layersAdded.length, 1);
  assert.equal(diff.layersChanged.length, 1);
  assert.equal(diff.layersChanged[0].name, 'CAD_CENTER');
  assert.equal(diff.layersChanged[0].field, 'color');
});

test('successorSnapshot：审计链重建改前/改后', () => {
  const empty = createInitialDocumentState();
  const { doc } = runPfdPreset();
  // auditLog 最新在前：r2 的改前 = r1 的改后
  const r1 = { id: 'r1', snapshotBefore: empty };
  const r2 = { id: 'r2', snapshotBefore: doc };
  const currentDoc = createInitialDocumentState(); // 之后又被清空
  const s1 = successorSnapshot([r2, r1], 'r1', currentDoc);
  assert.ok(s1);
  assert.equal(s1.before.entities.length, 0);
  assert.equal(s1.after.entities.length, 21); // r1 的改后 = r2 的改前
  const s2 = successorSnapshot([r2, r1], 'r2', currentDoc);
  assert.ok(s2);
  assert.equal(s2.before.entities.length, 21);
  assert.equal(s2.after.entities.length, 0); // 最新一条的改后 = 当前图纸
  assert.equal(successorSnapshot([r2, r1], 'ghost', currentDoc), null);
});

test('改图单 Markdown：完整结构与关键数字', () => {
  const empty = createInitialDocumentState();
  const { doc } = runPfdPreset();
  const sheet = buildChangeSheet(empty, doc, {
    recordId: 'audit_1',
    timestamp: '2026-11-21T08:00:00.000Z',
    mode: 'batch',
    executedModules: ['DRAW_PROCESS_TANK', 'DRAW_PROCESS_LINE', 'ADD_TEXT_NOTE'],
    status: 'committed',
    summary: '全量确定性执行 14 步',
    rulesDigest: 'a'.repeat(64),
  });
  assert.equal(sheet.schema, 'ai4cad.change-sheet/v2');
  assert.equal(sheet.engine, 'ai4cad-command-center@0.1.0');
  const md = changeSheetToMarkdown(sheet);
  assert.match(md, /# AI4CAD 改图单/);
  assert.match(md, /记录编号：audit_1/);
  assert.match(md, /### 新增实体（21 个）/);
  assert.match(md, /6000×4000/);
  assert.match(md, /规则指纹：a{20,}/);
  assert.match(md, /## 图层变化/);
  assert.match(md, /零图层变化/); // 初始态与改后同为 5 标准图层
});

test('实体签名：id/role 不同不产生假差', () => {
  const a = {
    id: 'p1', kind: 'plate' as const, layer: 'CAD_OUTLINE', x: -10, y: -10, width: 20, height: 20,
    cornerRadius: 0, sourceStepId: 's1',
  };
  const b = { ...a, id: 'p2', sourceStepId: 's2' };
  assert.equal(entitySignature(a), entitySignature(b));
});

// ---- K4 对象级配对 ----

function pfdSteps(): PlanStep[] {
  return CAD_PRESETS[0].steps.map((s, i) => ({ ...s, stepId: `step_${i}`, status: 'pending' as const }));
}

function runSteps(steps: PlanStep[]): CadDocumentState {
  return executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES).nextDoc;
}

test('K4 对象级配对：改池宽 → 修改行给 Δ（宽 W1→W2），零新增/零删除', () => {
  const steps = pfdSteps();
  const before = runSteps(steps);
  const objects = objectNamesOfPlan(steps);
  // 编辑器口径：池宽 6000→8000，相邻连接线按新池缘重连（x1 3000→4000）
  const after = runSteps(
    steps.map((s, i) =>
      i === 0
        ? { ...s, params: { ...s.params, width: 8000 } }
        : i === 1
          ? { ...s, params: { ...s.params, x1: 4000 } }
          : s
    )
  );

  const diff = diffDocuments(before, after, objects);
  const tankRow = diff.modified.find((m) => m.object === '调节池' && m.kind === 'plate');
  assert.ok(tankRow, '应配出调节池的池框修改行');
  assert.match(tankRow.delta, /宽 6000→8000（Δ\+2000）/);
  const pipeRow = diff.modified.find((m) => m.object === '管线:调节池→中和反应池');
  assert.ok(pipeRow, '应配出连接线修改行');
  assert.match(pipeRow.delta, /端点/);
  assert.equal(diff.counts.added, 0);
  assert.equal(diff.counts.removed, 0);
  assert.equal(diff.addedObjects.length, 0);
  assert.equal(diff.removedObjects.length, 0);
  assert.equal(diff.counts.modified, diff.modified.length);
});

test('K4 平移 vs 改尺寸：池心移动记"整体平移（尺寸未变）"，名称文本跟随并成一行', () => {
  const steps = pfdSteps();
  const before = runSteps(steps);
  const objects = objectNamesOfPlan(steps);
  // 编辑器口径：池心 0→2000，相邻连接线按新池缘重连（x1 3000→5000）。
  // 不重连的计划会被 M-M 管线穿池门禁判红（管线起点落进加宽/移位后的池内）——真实编辑器从不产出这种计划。
  const after = runSteps(
    steps.map((s, i) =>
      i === 0
        ? { ...s, params: { ...s.params, offsetX: 2000 } }
        : i === 1
          ? { ...s, params: { ...s.params, x1: 5000 } }
          : s
    )
  );

  const diff = diffDocuments(before, after, objects);
  const rows = diff.modified.filter((m) => m.object === '调节池');
  assert.equal(rows.length, 1, '池框与名称文本应并成一行');
  assert.equal(rows[0].kind, 'plate');
  assert.match(rows[0].delta, /整体平移（尺寸未变）/);
  assert.match(rows[0].delta, /名称文本跟随移动（内容未变）/);
});

test('K4 改图单 v2 文本：修改（按对象）在前；旧记录无 objects 退回纯几何明细', () => {
  const steps = pfdSteps();
  const before = runSteps(steps);
  // 编辑器口径：改宽 6000→8000 + 相邻连接线按新池缘重连（x1 3000→4000）
  const after = runSteps(
    steps.map((s, i) =>
      i === 0
        ? { ...s, params: { ...s.params, width: 8000 } }
        : i === 1
          ? { ...s, params: { ...s.params, x1: 4000 } }
          : s
    )
  );
  const meta = {
    recordId: 'audit_k4',
    timestamp: '2026-12-05T00:00:00.000Z',
    mode: 'batch',
    executedModules: ['DRAW_PROCESS_TANK'],
    status: 'committed',
    summary: '全量确定性执行',
    rulesDigest: 'b'.repeat(64),
  };

  const withObjects = changeSheetToMarkdown(
    buildChangeSheet(before, after, { ...meta, objects: objectNamesOfPlan(steps) })
  );
  assert.match(withObjects, /### 修改（按对象）/);
  assert.match(withObjects, /宽 6000→8000（Δ\+2000）/);

  const legacy = changeSheetToMarkdown(buildChangeSheet(before, after, meta));
  assert.ok(!legacy.includes('### 修改（按对象）'), '无 objects 的老记录不得假装认识对象');
  assert.match(legacy, /### 新增实体/);
  assert.match(legacy, /### 删除实体/);
});

test('M-L 圆池对象级修改：改直径记 Δ；移位时名称文本跟随并成一行', () => {
  const step = createPlanStepFromModule('DRAW_ROUND_TANK', 'step_0', '圆池', {
    diameter: 6000, label: '二沉池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK',
  });
  const before = runSteps([step]);
  const objects = objectNamesOfPlan([step]);

  const resized = runSteps([{ ...step, params: { ...step.params, diameter: 12000 } }]);
  const diffDiameter = diffDocuments(before, resized, objects);
  const diameterRows = diffDiameter.modified.filter((m) => m.object === '二沉池');
  assert.equal(diameterRows.length, 1);
  assert.equal(diameterRows[0].kind, 'circle');
  assert.match(diameterRows[0].delta, /Ø6000→Ø12000（Δ\+6000）/);

  const moved = runSteps([{ ...step, params: { ...step.params, offsetX: 3000 } }]);
  const diffMove = diffDocuments(before, moved, objects);
  const moveRows = diffMove.modified.filter((m) => m.object === '二沉池');
  assert.equal(moveRows.length, 1, '圆池与名称文本应并成一行');
  assert.equal(moveRows[0].kind, 'circle');
  assert.match(moveRows[0].delta, /圆心/);
  assert.match(moveRows[0].delta, /名称文本跟随移动（内容未变）/);
});

test('M-M 场地要素进对象级配对：用地边界/道路/指北针都有对象名，改尺寸记 Δ', () => {
  const site = createPlanStepFromModule('DRAW_SITE_BOUNDARY', 'step_0', '用地边界', {
    width: 60000, height: 40000, offsetX: 20000, offsetY: 10000, layer: 'CAD_SITE',
  });
  const road = createPlanStepFromModule('DRAW_ROAD', 'step_1', '道路', {
    x1: 0, y1: -8000, x2: 60000, y2: -8000, width: 6000, layer: 'CAD_ROAD',
  });
  const north = createPlanStepFromModule('ADD_NORTH_ARROW', 'step_2', '指北针', {
    x: 55000, y: 35000, size: 1500, layer: 'CAD_DIM',
  });
  const steps = [site, road, north];
  const objects = objectNamesOfPlan(steps);
  assert.equal(objects['step_0'], '用地边界');
  assert.equal(objects['step_1'], '道路');
  assert.equal(objects['step_2'], '指北针');

  const before = runSteps(steps);
  const after = runSteps([{ ...site, params: { ...site.params, width: 80000 } }, road, north]);
  const diff = diffDocuments(before, after, objects);
  const siteRow = diff.modified.find((m) => m.object === '用地边界');
  assert.ok(siteRow, '用地边界应配出对象级修改行');
  assert.match(siteRow.delta, /宽 60000→80000（Δ\+20000）/);
  assert.match(siteRow.before, /用地边界/);
  assert.equal(diff.counts.added, 0);
  assert.equal(diff.counts.removed, 0);
});

test('M-L 给管线加流向箭头：箭头作为新增对象出现，管线对象仍配对', () => {
  const steps = pfdSteps();
  const before = runSteps(steps);
  const objects = objectNamesOfPlan(steps);
  const withArrow = runSteps(
    steps.map((s) =>
      s.moduleId === 'DRAW_PROCESS_LINE' ? { ...s, params: { ...s.params, arrow: 'mid' } } : s
    )
  );
  const diff = diffDocuments(before, withArrow, objects);
  assert.equal(diff.modified.length, 0, '管线几何未变，不应产生修改行');
  assert.equal(diff.addedObjects.length, 6, '6 条管线各派生一个箭头');
  assert.ok(diff.addedObjects.every((c) => c.kind === 'arrow' && c.object?.startsWith('管线:')));
  assert.equal(diff.added.length, 0);
  assert.equal(diff.removed.length, 0);
});

test('K4 重名不配对：同名多件不猜，走对象级新增/删除', () => {
  const plate = (id: string, stepId: string, width: number) => ({
    id, kind: 'plate' as const, layer: 'CAD_TANK', x: 0, y: 0, width, height: 4000,
    cornerRadius: 0, sourceStepId: stepId,
  });
  const before = createInitialDocumentState();
  before.entities.push(plate('t1', 's1', 6000), plate('t3', 's3', 6000));
  const after = createInitialDocumentState();
  after.entities.push(plate('t2', 's2', 8000), plate('t4', 's4', 8000));
  const diff = diffDocuments(before, after, { s1: '二沉池', s2: '二沉池', s3: '二沉池', s4: '二沉池' });
  assert.equal(diff.modified.length, 0);
  assert.equal(diff.addedObjects.length, 1);
  assert.equal(diff.removedObjects.length, 1);
  assert.equal(diff.addedObjects[0].object, '二沉池');
  assert.equal(diff.removedObjects[0].object, '二沉池');
  assert.equal(diff.counts.addedObjects, 2);
  assert.equal(diff.counts.removedObjects, 2);
});
