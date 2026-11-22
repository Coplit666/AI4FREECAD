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

test('PCD hole array executes with 2π/N angular distribution starting at +X', () => {
  const plateStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'base', {
    width: 240,
    height: 160,
    layer: 'CAD_OUTLINE',
  });
  const pcdStep = createPlanStepFromModule('ARRAY_PCD_HOLES', 's2', 'pcd holes', {
    diameter: 9,
    count: 6,
    pcdDiameter: 120,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_HOLES',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([plateStep, pcdStep], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(doc, [plateStep, pcdStep], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const holes = exec.nextDoc.entities.filter((e) => e.kind === 'circle');
  assert.equal(holes.length, 6);

  // k=0 → +X 轴 (60, 0)；k=1 → 60° → (30, 51.96)；k=3 → 180° → (-60, 0)
  assert.deepEqual(
    holes.map((h) => (h.kind === 'circle' ? [h.cx, h.cy] : null)),
    [
      [60, 0],
      [30, 51.96],
      [-30, 51.96],
      [-60, 0],
      [-30, -51.96],
      [30, -51.96],
    ]
  );
  assert.ok(holes.every((h) => h.kind === 'circle' && h.role === 'mounting_hole' && h.diameter === 9));
});

test('PCD hole array blocked when PCD circle reaches beyond plate wall clearance', () => {
  const plateStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'base', {
    width: 160,
    height: 120,
    layer: 'CAD_OUTLINE',
  });
  // reach = 0 + 65 + 5 = 70 > 80 - 8 = 72? → 160/2 - 70 = 10 ≥ 8 OK；
  // 改用 pcd 140：reach = 70+5 = 75 → wall = 80-75 = 5 < 8 → block
  const badPcd = createPlanStepFromModule('ARRAY_PCD_HOLES', 's2', 'too wide pcd', {
    diameter: 10,
    count: 6,
    pcdDiameter: 140,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_HOLES',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([plateStep, badPcd], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.stepStatuses['s2'], 'blocked');
  const checks = validation.checksByStep['s2'];
  assert.ok(checks.some((c) => c.ruleId === 'RULE_MIN_EDGE_CLEARANCE' && c.severity === 'block'));
  const suggested = checks.find((c) => c.field === 'pcdDiameter')?.suggestedValue;
  assert.ok(typeof suggested === 'number' && suggested >= 10 + 4);
});

test('PCD hole array blocked when count out of range or PCD not larger than hole', () => {
  const plateStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'base', {
    width: 200,
    height: 150,
    layer: 'CAD_OUTLINE',
  });
  const badCount = createPlanStepFromModule('ARRAY_PCD_HOLES', 's2', 'one hole', {
    diameter: 9,
    count: 1,
    pcdDiameter: 80,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_HOLES',
  });
  const overlapping = createPlanStepFromModule('ARRAY_PCD_HOLES', 's3', 'overlapping holes', {
    diameter: 30,
    count: 6,
    pcdDiameter: 24,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_HOLES',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically(
    [plateStep, badCount, overlapping],
    INITIAL_DETERMINISTIC_RULES,
    doc
  );
  assert.equal(validation.stepStatuses['s2'], 'blocked');
  assert.equal(validation.stepStatuses['s3'], 'blocked');
  assert.ok(validation.checksByStep['s2'].some((c) => c.ruleId === 'RULE_PCD_GEOMETRY' && c.field === 'count'));
  assert.ok(
    validation.checksByStep['s3'].some((c) => c.ruleId === 'RULE_PCD_GEOMETRY' && c.field === 'pcdDiameter')
  );
});

test('counterbore executes as concentric double circles (face + pilot)', () => {
  const plateStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'base', {
    width: 220,
    height: 160,
    layer: 'CAD_OUTLINE',
  });
  const cbStep = createPlanStepFromModule('CUT_COUNTERBORE', 's2', 'counterbore', {
    counterboreDiameter: 12,
    pilotDiameter: 5,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_HOLES',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([plateStep, cbStep], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(doc, [plateStep, cbStep], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const circles = exec.nextDoc.entities.filter((e) => e.kind === 'circle');
  assert.equal(circles.length, 2);
  const face = circles.find((c) => c.kind === 'circle' && c.role === 'counterbore_face');
  const pilot = circles.find((c) => c.kind === 'circle' && c.role === 'counterbore_pilot');
  assert.ok(face && pilot);
  assert.equal(face.diameter, 12);
  assert.equal(pilot.diameter, 5);
  assert.equal(face.cx, pilot.cx);
  assert.equal(face.cy, pilot.cy);
});

test('counterbore blocked when counterbore diameter is not larger than pilot', () => {
  const plateStep = createPlanStepFromModule('DRAW_BASE_PLATE', 's1', 'base', {
    width: 200,
    height: 150,
    layer: 'CAD_OUTLINE',
  });
  const badCb = createPlanStepFromModule('CUT_COUNTERBORE', 's2', 'inverted diameters', {
    counterboreDiameter: 4,
    pilotDiameter: 10,
    offsetX: 0,
    offsetY: 0,
    layer: 'CAD_HOLES',
  });

  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically([plateStep, badCb], INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.stepStatuses['s2'], 'blocked');
  assert.ok(
    validation.checksByStep['s2'].some((c) => c.ruleId === 'RULE_COUNTERBORE_GEOMETRY' && c.severity === 'block')
  );
});
