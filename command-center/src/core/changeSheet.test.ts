import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChangeSheet,
  changeSheetToMarkdown,
  diffDocuments,
  entitySignature,
  successorSnapshot,
} from './changeSheet';
import { createInitialDocumentState, executeFullPlan } from './deterministicEngine';
import { CAD_PRESETS, INITIAL_DETERMINISTIC_RULES } from './cadCatalog';
import { CadDocumentState, PlanStep } from './cadTypes';

function runServoPreset(): { doc: CadDocumentState; steps: PlanStep[] } {
  const steps = CAD_PRESETS[0].steps.map((s, i) => ({ ...s, stepId: `step_${i}`, status: 'pending' as const }));
  const run = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  return { doc: run.nextDoc, steps };
}

test('空图 → 伺服法兰：10 实体全部为新增（初始态已含标准图层，图层零变化）', () => {
  const { doc } = runServoPreset();
  const diff = diffDocuments(createInitialDocumentState(), doc);
  assert.equal(diff.counts.added, 10);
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
  const { doc } = runServoPreset();
  // auditLog 最新在前：r2 的改前 = r1 的改后
  const r1 = { id: 'r1', snapshotBefore: empty };
  const r2 = { id: 'r2', snapshotBefore: doc };
  const currentDoc = createInitialDocumentState(); // 之后又被清空
  const s1 = successorSnapshot([r2, r1], 'r1', currentDoc);
  assert.ok(s1);
  assert.equal(s1.before.entities.length, 0);
  assert.equal(s1.after.entities.length, 10); // r1 的改后 = r2 的改前
  const s2 = successorSnapshot([r2, r1], 'r2', currentDoc);
  assert.ok(s2);
  assert.equal(s2.before.entities.length, 10);
  assert.equal(s2.after.entities.length, 0); // 最新一条的改后 = 当前图纸
  assert.equal(successorSnapshot([r2, r1], 'ghost', currentDoc), null);
});

test('改图单 Markdown：完整结构与关键数字', () => {
  const empty = createInitialDocumentState();
  const { doc } = runServoPreset();
  const sheet = buildChangeSheet(empty, doc, {
    recordId: 'audit_1',
    timestamp: '2026-11-21T08:00:00.000Z',
    mode: 'batch',
    executedModules: ['DRAW_BASE_PLATE', 'ADD_CORNER_FILLET', 'CUT_CENTER_BORE', 'ARRAY_MOUNTING_HOLES', 'ADD_CENTERLINES', 'ADD_LINEAR_DIMENSION'],
    status: 'committed',
    summary: '全量确定性执行 6 步',
    rulesDigest: 'a'.repeat(64),
  });
  assert.equal(sheet.schema, 'ai4cad.change-sheet/v1');
  assert.equal(sheet.engine, 'ai4cad-command-center@0.1.0');
  const md = changeSheetToMarkdown(sheet);
  assert.match(md, /# AI4CAD 改图单/);
  assert.match(md, /记录编号：audit_1/);
  assert.match(md, /### 新增实体（10 个）/);
  assert.match(md, /220×160/);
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
