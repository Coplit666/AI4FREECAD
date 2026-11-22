import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_DETERMINISTIC_RULES, CAD_PRESETS } from './cadCatalog';
import {
  createInitialDocumentState,
  createPlanStepFromModule,
  executeFullPlan,
  executePlanStep,
  generateAutoLispScript,
  validatePlanDeterministically,
} from './deterministicEngine';
import { PlanStep } from './cadTypes';

test('validates and executes chemical wastewater PFD preset deterministically', () => {
  const preset = CAD_PRESETS[0];
  const steps: PlanStep[] = preset.steps.map((s, idx) => ({
    ...s,
    stepId: `step_${idx + 1}`,
    status: 'pending',
  }));

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(doc, steps, INITIAL_DETERMINISTIC_RULES, '2026-11-22T08:00:00Z');
  assert.equal(exec.blockedStepId, null);
  assert.equal(exec.executedStepIds.length, steps.length);

  // 7 构筑物（各 1 plate + 1 text）+ 6 管线 + 1 注释文本 = 21 实体
  const plates = exec.nextDoc.entities.filter((e) => e.kind === 'plate');
  const texts = exec.nextDoc.entities.filter((e) => e.kind === 'text');
  const lines = exec.nextDoc.entities.filter((e) => e.kind === 'line');
  assert.equal(plates.length, 7);
  assert.equal(texts.length, 8);
  assert.equal(lines.length, 6);
  assert.equal(exec.nextDoc.entities.length, 21);

  const firstTank = plates[0];
  assert.ok(firstTank);
  assert.equal(firstTank.layer, 'CAD_TANK');
  assert.equal(firstTank.width, 6000);
  assert.equal(firstTank.height, 4000);

  const script = generateAutoLispScript(exec.nextDoc);
  assert.match(script, /\(defun c:AI4CAD_BUILD/);
  assert.match(script, /_RECTANG/);
  assert.match(script, /_LINE/);
  assert.match(script, /_TEXT/);
});

test('tank label is centered by deterministic CJK width estimate', () => {
  const tank = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', 'tank', {
    width: 6000,
    height: 4000,
    label: '①调节池',
    labelHeight: 300,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_TANK',
  });
  const doc = createInitialDocumentState();
  const res = executePlanStep(doc, tank, INITIAL_DETERMINISTIC_RULES);
  assert.equal(res.executed, true);
  const label = res.nextDoc.entities.find((e) => e.kind === 'text');
  assert.ok(label && label.kind === 'text');
  // 估算宽度 = 字数 × 字高 = 4 × 300 = 1200（①为 1 个 JS 字符），插入点 x = 0 - 600（居中）
  assert.equal(label.x, -600);
  assert.equal(label.y, -150);
  assert.equal(label.content, '①调节池');
  assert.equal(label.layer, 'CAD_TEXT');
});

test('deterministic rule blocks tank exceeding envelope bound', () => {
  const badTank = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', 'too large', {
    width: 110000,
    height: 4000,
    label: '超大池',
    labelHeight: 300,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_TANK',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([badTank], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.stepStatuses['s1'], 'blocked');
  assert.equal(validation.totalBlocks, 1);
  assert.ok(
    validation.checksByStep['s1'].some((c) => c.ruleId === 'RULE_WORKPIECE_BOUNDS' && c.severity === 'block')
  );
});

test('deterministic rule blocks pipe shorter than minimum drawing length', () => {
  const badPipe = createPlanStepFromModule('DRAW_PROCESS_LINE', 's1', 'too short', {
    x1: 0,
    y1: 0,
    x2: 300,
    y2: 0,
    layer: 'CAD_PIPE',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([badPipe], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.stepStatuses['s1'], 'blocked');
  assert.ok(validation.checksByStep['s1'].some((c) => c.ruleId === 'RULE_LINE_GEOMETRY' && c.severity === 'block'));
});

test('deterministic rule blocks empty text note and out-of-range label height', () => {
  const emptyNote = createPlanStepFromModule('ADD_TEXT_NOTE', 's1', 'empty', {
    content: '   ',
    x: 0,
    y: 0,
    height: 300,
    layer: 'CAD_TEXT',
  });
  const tallNote = createPlanStepFromModule('ADD_TEXT_NOTE', 's2', 'too tall', {
    content: 'COD ≤ 80',
    x: 0,
    y: 0,
    height: 700,
    layer: 'CAD_TEXT',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([emptyNote, tallNote], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.stepStatuses['s1'], 'blocked');
  assert.equal(validation.stepStatuses['s2'], 'blocked');
  assert.ok(validation.checksByStep['s1'].some((c) => c.ruleId === 'RULE_TEXT_GEOMETRY'));
  assert.ok(validation.checksByStep['s2'].some((c) => c.ruleId === 'RULE_TEXT_GEOMETRY' && c.field === 'height'));
});

test('centerlines and dimension anchor to latest tank (offset tanks supported)', () => {
  const tank = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', 'tank', {
    width: 6000,
    height: 4000,
    label: '①调节池',
    labelHeight: 300,
    offsetX: 27000,
    offsetY: 0,
    layer: 'CAD_TANK',
  });
  const cl = createPlanStepFromModule('ADD_CENTERLINES', 's2', 'centerlines', {
    overhang: 500,
    layer: 'CAD_CENTER',
  });
  const dimStep = createPlanStepFromModule('ADD_LINEAR_DIMENSION', 's3', 'dimension', {
    axis: 'horizontal',
    offset: 1000,
    layer: 'CAD_DIM',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([tank, cl, dimStep], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(doc, [tank, cl, dimStep], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  // 中心线以构筑物中心 (27000, 0) 对称：水平线 x ∈ [23500, 30500]
  const hLine = exec.nextDoc.entities.find((e) => e.kind === 'centerline');
  assert.ok(hLine && hLine.kind === 'centerline');
  assert.equal(hLine.x1, 23500);
  assert.equal(hLine.x2, 30500);
  // 尺寸标注挂在构筑物包络（x ∈ [24000, 30000]）
  const dim = exec.nextDoc.entities.find((e) => e.kind === 'dimension');
  assert.ok(dim && dim.kind === 'dimension');
  assert.equal(dim.x1, 24000);
  assert.equal(dim.x2, 30000);
  assert.equal(dim.label, '6000 mm');
});

test('single-step execution skips disabled modules and respects layer convention rule', () => {
  const badLayerStep = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', 'bad layer', {
    width: 6000,
    height: 4000,
    label: '调节池',
    labelHeight: 300,
    offsetX: 0,
    offsetY: 0,
    layer: 'TEMP_BAD',
  });

  const doc = createInitialDocumentState();
  const res = executePlanStep(doc, badLayerStep, INITIAL_DETERMINISTIC_RULES);
  assert.equal(res.executed, false);
  assert.equal(res.nextDoc.entities.length, 0);
  assert.ok(res.checks.some((c) => c.ruleId === 'RULE_LAYER_CONVENTION'));
});
