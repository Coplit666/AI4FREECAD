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

test('validates and executes servo flange preset deterministically', () => {
  const preset = CAD_PRESETS[0];
  const steps: PlanStep[] = preset.steps.map((s, idx) => ({
    ...s,
    stepId: `step_${idx + 1}`,
    status: 'pending',
  }));

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(doc, steps, INITIAL_DETERMINISTIC_RULES, '2026-11-20T08:00:00Z');
  assert.equal(exec.blockedStepId, null);
  assert.equal(exec.executedStepIds.length, steps.length);

  // 1 plate + 1 bore + 4 mounting holes + 2 centerlines + 2 dimensions = 10 entities
  assert.equal(exec.nextDoc.entities.length, 10);

  const plate = exec.nextDoc.entities.find((e) => e.kind === 'plate');
  assert.ok(plate && plate.kind === 'plate');
  assert.equal(plate.width, 220);
  assert.equal(plate.height, 160);
  assert.equal(plate.cornerRadius, 12);

  const script = generateAutoLispScript(exec.nextDoc);
  assert.match(script, /\(defun c:AI4CAD_BUILD/);
  assert.match(script, /_RECTANG/);
  assert.match(script, /_CIRCLE/);
});

test('deterministic rule blocks fillet exceeding 45% of shortest plate side', () => {
  const plateStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'base', {
    width: 100,
    height: 100,
    layer: 'CAD_OUTLINE',
  });
  const badFillet = createPlanStepFromModule('ADD_CORNER_FILLET', 's2', 'too large', {
    radius: 50,
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically(
    [plateStep, badFillet],
    INITIAL_DETERMINISTIC_RULES,
    doc
  );

  assert.equal(validation.stepStatuses['s1'], 'validated');
  assert.equal(validation.stepStatuses['s2'], 'blocked');
  assert.equal(validation.totalBlocks, 1);

  const exec = executeFullPlan(doc, [plateStep, badFillet], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 's2');
  assert.equal(exec.executedStepIds.length, 1);
});

test('deterministic rule blocks hole array violating minimum edge clearance', () => {
  const plateStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'base', {
    width: 200,
    height: 140,
    layer: 'CAD_OUTLINE',
  });
  // Diameter 20 -> radius 10. edgeMargin 12 -> wall thickness = 2mm (< default 8mm)
  const badHoles = createPlanStepFromModule('ARRAY_MOUNTING_HOLES', 's2', 'tight holes', {
    diameter: 20,
    edgeMargin: 12,
    rows: 2,
    cols: 2,
    layer: 'CAD_HOLES',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically(
    [plateStep, badHoles],
    INITIAL_DETERMINISTIC_RULES,
    doc
  );
  assert.equal(validation.stepStatuses['s2'], 'blocked');
  const holeChecks = validation.checksByStep['s2'];
  assert.ok(holeChecks.some((c) => c.ruleId === 'RULE_MIN_EDGE_CLEARANCE' && c.severity === 'block'));
});

test('single-step execution skips disabled modules and respects layer convention rule', () => {
  const badLayerStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'bad layer', {
    width: 120,
    height: 120,
    layer: 'TEMP_BAD',
  });

  const doc = createInitialDocumentState();
  const res = executePlanStep(doc, badLayerStep, INITIAL_DETERMINISTIC_RULES);
  assert.equal(res.executed, false);
  assert.equal(res.nextDoc.entities.length, 0);
  assert.ok(res.checks.some((c) => c.ruleId === 'RULE_LAYER_CONVENTION'));
});
