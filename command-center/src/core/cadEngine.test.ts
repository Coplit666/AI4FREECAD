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
import { PlanStep, CadLineEntity, CadTextEntity } from './cadTypes';
import { parseSkeletonPlan } from '../server/skeletonParser';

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

test('hydraulic profile preset executes 23 controlled entities with exact elevations', () => {
  const preset = CAD_PRESETS.find((p) => p.id === 'chemical-wastewater-hydraulic-profile');
  assert.ok(preset);
  const steps: PlanStep[] = preset.steps.map((s, idx) => ({
    ...s,
    stepId: `step_${idx + 1}`,
    status: 'pending',
  }));
  const doc = createInitialDocumentState();
  const validation = validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, doc);
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(doc, steps, INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  assert.equal(exec.executedStepIds.length, 11);
  const entities = exec.nextDoc.entities;
  assert.equal(entities.length, 23);
  assert.equal(entities.filter((e) => e.kind === 'plate').length, 4);
  assert.equal(entities.filter((e) => e.kind === 'arrow').length, 4);
  assert.equal(entities.filter((e) => e.kind === 'line').length, 7);
  assert.equal(entities.filter((e) => e.kind === 'text').length, 8);

  const arrows = entities.filter((e) => e.kind === 'arrow');
  assert.deepEqual(
    arrows.map((a) => [a.x, a.y, a.size, a.direction]),
    [[0, 4500, 200, 'down'], [9000, 4350, 200, 'down'],
     [18000, 4100, 200, 'down'], [27000, 3600, 200, 'down']],
  );
  assert.ok(arrows.every((a) => a.layer === 'CAD_ELEV'));
  const plates = entities.filter((e) => e.kind === 'plate');
  assert.deepEqual(plates.map((p) => [p.x, p.y]), [[-3000, 2500], [6000, 2350], [15000, 2100], [24000, 1600]]);
  const pipes = entities.filter((e) => e.kind === 'line' && e.id.startsWith('pipe_')) as CadLineEntity[];
  assert.deepEqual(
    pipes.map((l) => [l.x1, l.y1, l.x2, l.y2]),
    [[3000, 4500, 6000, 4350], [12000, 4350, 15000, 4100], [21000, 4100, 24000, 3600]],
  );
  const elevTexts = entities.filter((e) => e.kind === 'text' && e.id.startsWith('elevtext_')) as CadTextEntity[];
  assert.deepEqual(elevTexts.map((t) => t.content), ['EL+4.500', 'EL+4.350', 'EL+4.100', 'EL+3.600']);
  assert.ok(elevTexts.every((t) => t.layer === 'CAD_ELEV'));
});

test('elevation domain gate accepts boundaries and blocks out-of-range values', () => {
  for (const [value, blocked] of [
    [-20.01, true], [-20, false], [-0.8, false], [4.5, false],
    [100, false], [100.01, true], [150, true], [Number.NaN, true],
  ] as Array<[number, boolean]>) {
    const step = createPlanStepFromModule('ADD_ELEVATION_MARK', 's1', 'elev', {
      value, x: 2000, layer: 'CAD_ELEV',
    });
    const validation = validatePlanDeterministically([step], INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
    assert.equal(validation.totalBlocks, blocked ? 1 : 0, `EL${value} 门禁裁决不符`);
    if (blocked) {
      assert.ok(validation.checksByStep['s1'].some((c) => c.ruleId === 'RULE_ELEVATION_RANGE' && c.severity === 'block'));
    }
  }
});

test('elevation AutoLISP includes triangle and switches to CAD_ELEV', () => {
  const step = createPlanStepFromModule('ADD_ELEVATION_MARK', 's1', 'elev', {
    value: 4.5, x: 2000, layer: 'CAD_ELEV',
  });
  const res = executePlanStep(createInitialDocumentState(), step, INITIAL_DETERMINISTIC_RULES);
  assert.equal(res.executed, true);
  const script = generateAutoLispScript(res.nextDoc);
  assert.match(script, /"_S" "CAD_ELEV"/);
  assert.match(script, /_PLINE/);
  assert.match(script, /"2000,4500"/);
  assert.match(script, /"1900,4700"/);
  assert.match(script, /"2100,4700"/);
  assert.match(script, /EL\+4\.500/);
});

test('water quality vocabulary blocks unknown indicators before drawing', () => {
  const step = createPlanStepFromModule('ADD_TEXT_NOTE', 's1', 'water quality', {
    content: '进水 TOC 500 → 出水 TOC 100', x: 0, y: 6000, height: 300, layer: 'CAD_TEXT',
  });
  const validation = validatePlanDeterministically([step], INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(validation.totalBlocks, 1);
  assert.ok(validation.checksByStep['s1'].some((c) => c.ruleId === 'RULE_WATER_QUALITY_VOCAB' && c.severity === 'block'));
  const exec = executeFullPlan(createInitialDocumentState(), [step], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 's1');
  assert.equal(exec.nextDoc.entities.length, 0);
});

test('registered water quality indicators execute normally', () => {
  const step = createPlanStepFromModule('ADD_TEXT_NOTE', 's1', 'water quality', {
    content: '进水 COD 800 → 出水 COD ≤ 80', x: 0, y: 6000, height: 300, layer: 'CAD_TEXT',
  });
  const exec = executeFullPlan(createInitialDocumentState(), [step], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  assert.equal(exec.nextDoc.entities.length, 1);
});

test('late water-quality block leaves zero partial drawing', () => {
  const tank = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', 'tank', {
    width: 6000, height: 4000, label: '调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK',
  });
  const note = createPlanStepFromModule('ADD_TEXT_NOTE', 's2', 'water quality', {
    content: '进水 TOC 500 → 出水 TOC 100', x: 0, y: 6000, height: 300, layer: 'CAD_TEXT',
  });
  const exec = executeFullPlan(createInitialDocumentState(), [tank, note], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 's2');
  assert.equal(exec.executedStepIds.length, 0);
  assert.equal(exec.nextDoc.entities.length, 0);
});

test('illegal process sequence is rejected in plan preflight with zero partial drawing', () => {
  const labels = ['①调节池', '②二沉池', '③水解酸化池'];
  const steps: PlanStep[] = labels.map((label, i) => ({
    ...createPlanStepFromModule('DRAW_PROCESS_TANK', `s${i + 1}`, label, {
      width: 6000, height: 4000, label, labelHeight: 300,
      offsetX: i * 9000, offsetY: 0, layer: 'CAD_TANK',
    }),
  }));
  const validation = validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(validation.totalBlocks, 1);
  assert.equal(validation.stepStatuses['s3'], 'blocked');
  const exec = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 's3');
  assert.equal(exec.executedStepIds.length, 0);
  assert.equal(exec.nextDoc.entities.length, 0);
});

test('unregistered process node warns but does not invent a block', () => {
  const steps: PlanStep[] = ['①调节池', '②臭氧氧化池', '③二沉池'].map((label, i) => ({
    ...createPlanStepFromModule('DRAW_PROCESS_TANK', `s${i + 1}`, label, {
      width: 6000, height: 4000, label, labelHeight: 300,
      offsetX: i * 9000, offsetY: 0, layer: 'CAD_TANK',
    }),
  }));
  const validation = validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(validation.totalBlocks, 0);
  assert.ok(validation.totalWarnings >= 1);
  const exec = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  assert.equal(exec.nextDoc.entities.length, 6);
});

test('K0-3 预设与骨架解析器同构：预设的 (moduleId, params) 序列 = parseSkeletonPlan(preset.prompt)', () => {
  for (const preset of CAD_PRESETS) {
    const parsed = parseSkeletonPlan(preset.prompt);
    assert.ok(parsed, `预设 ${preset.id} 的提示词必须能被骨架解析器直出`);
    assert.deepStrictEqual(
      parsed.steps.map((s) => ({ moduleId: s.moduleId, params: s.params })),
      preset.steps.map((s) => ({ moduleId: s.moduleId, params: s.params })),
      `预设 ${preset.id} 与解析器输出不同构`
    );
  }
});

test('M-L 圆池：circle + 居中名称文本复合产出，直径口径与 AutoLISP', () => {
  const round = createPlanStepFromModule('DRAW_ROUND_TANK', 's1', '圆池', {
    diameter: 12000, label: '二沉池', labelHeight: 300, offsetX: 9000, offsetY: 0, layer: 'CAD_TANK',
  });
  const res = executePlanStep(createInitialDocumentState(), round, INITIAL_DETERMINISTIC_RULES);
  assert.equal(res.executed, true);

  const circle = res.nextDoc.entities.find((e) => e.kind === 'circle');
  assert.ok(circle && circle.kind === 'circle');
  assert.equal(circle.cx, 9000);
  assert.equal(circle.cy, 0);
  assert.equal(circle.diameter, 12000);
  assert.equal(circle.layer, 'CAD_TANK');
  assert.equal(circle.role, 'tank');

  const label = res.nextDoc.entities.find((e) => e.kind === 'text');
  assert.ok(label && label.kind === 'text');
  assert.equal(label.content, '二沉池');
  // 居中估算：3 字 × 300 字高 = 900，插入点 x = 9000 − 450
  assert.equal(label.x, 8550);
  assert.equal(label.layer, 'CAD_TEXT');

  const script = generateAutoLispScript(res.nextDoc);
  assert.match(script, /_CIRCLE/);
  assert.match(script, /"9000,0"/);
});

test('M-L 圆池门禁：直径 ≤0 与超上限均被拦截（零产物）', () => {
  for (const [d, blocked] of [
    [0, true], [-100, true], [6000, false], [100000, false], [100001, true],
  ] as Array<[number, boolean]>) {
    const step = createPlanStepFromModule('DRAW_ROUND_TANK', 's1', '圆池', {
      diameter: d, label: '二沉池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK',
    });
    const validation = validatePlanDeterministically([step], INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
    assert.equal(validation.totalBlocks, blocked ? 1 : 0, `圆池直径 ${d} 门禁裁决不符`);
    if (blocked) {
      assert.ok(
        validation.checksByStep['s1'].some((c) => c.ruleId === 'RULE_ROUND_TANK_DIAMETER' && c.severity === 'block')
      );
    }
    const exec = executeFullPlan(createInitialDocumentState(), [step], INITIAL_DETERMINISTIC_RULES);
    assert.equal(exec.nextDoc.entities.length, blocked ? 0 : 2, `圆池直径 ${d} 产物数不符`);
  }
});

test('M-L 圆池标注：target 按名定位到圆池，尺寸标注读作 Ø', () => {
  const tank = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', '矩形池', {
    width: 6000, height: 4000, label: '调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK',
  });
  const round = createPlanStepFromModule('DRAW_ROUND_TANK', 's2', '圆池', {
    diameter: 12000, label: '二沉池', labelHeight: 300, offsetX: 9000, offsetY: 0, layer: 'CAD_TANK',
  });
  const cl = createPlanStepFromModule('ADD_CENTERLINES', 's3', '中心线', {
    overhang: 500, layer: 'CAD_CENTER', target: '二沉池',
  });
  const dim = createPlanStepFromModule('ADD_LINEAR_DIMENSION', 's4', '标注', {
    axis: 'horizontal', offset: 1000, layer: 'CAD_DIM', target: '二沉池',
  });

  const validation = validatePlanDeterministically([tank, round, cl, dim], INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(createInitialDocumentState(), [tank, round, cl, dim], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const hLine = exec.nextDoc.entities.find((e) => e.kind === 'centerline');
  assert.ok(hLine && hLine.kind === 'centerline');
  // 圆池圆心 (9000,0) 半径 6000 + 外延 500 → 水平中心线 x ∈ [2500, 15500]
  assert.equal(hLine.x1, 2500);
  assert.equal(hLine.x2, 15500);
  const d = exec.nextDoc.entities.find((e) => e.kind === 'dimension');
  assert.ok(d && d.kind === 'dimension');
  assert.equal(d.label, 'Ø12000 mm');
});

test('K5 标注 target 按名称定位到指定构筑物（而非最新池）', () => {
  const tank1 = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', '①调节池', {
    width: 6000, height: 4000, label: '①调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK',
  });
  const tank2 = createPlanStepFromModule('DRAW_PROCESS_TANK', 's2', '②二沉池', {
    width: 6000, height: 4000, label: '②二沉池', labelHeight: 300, offsetX: 9000, offsetY: 0, layer: 'CAD_TANK',
  });
  const cl = createPlanStepFromModule('ADD_CENTERLINES', 's3', '中心线', {
    overhang: 500, layer: 'CAD_CENTER', target: '调节池',
  });
  const dim = createPlanStepFromModule('ADD_LINEAR_DIMENSION', 's4', '标注', {
    axis: 'horizontal', offset: 1000, layer: 'CAD_DIM', target: '调节池',
  });

  const validation = validatePlanDeterministically([tank1, tank2, cl, dim], INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(validation.totalBlocks, 0);

  const exec = executeFullPlan(createInitialDocumentState(), [tank1, tank2, cl, dim], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const hLine = exec.nextDoc.entities.find((e) => e.kind === 'centerline');
  assert.ok(hLine && hLine.kind === 'centerline');
  // 中心线以 ①调节池 (0,0) 为中心：x ∈ [-3500, 3500]（最新池是 ②二沉池 @ 9000，不能被误依附）
  assert.equal(hLine.x1, -3500);
  assert.equal(hLine.x2, 3500);
  const d = exec.nextDoc.entities.find((e) => e.kind === 'dimension');
  assert.ok(d && d.kind === 'dimension');
  assert.equal(d.x1, -3000);
  assert.equal(d.x2, 3000);
});

test('K5 标注 target 找不到 → 计划预检 block 且零产物；单步执行同样拦截', () => {
  const tank = createPlanStepFromModule('DRAW_PROCESS_TANK', 's1', '①调节池', {
    width: 6000, height: 4000, label: '①调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK',
  });
  const cl = createPlanStepFromModule('ADD_CENTERLINES', 's2', '中心线', {
    overhang: 500, layer: 'CAD_CENTER', target: '曝气池',
  });

  const validation = validatePlanDeterministically([tank, cl], INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(validation.totalBlocks, 1);
  assert.equal(validation.stepStatuses['s2'], 'blocked');
  assert.ok(
    validation.checksByStep['s2'].some((c) => c.ruleId === 'RULE_ANNOTATION_TARGET' && c.severity === 'block')
  );

  const exec = executeFullPlan(createInitialDocumentState(), [tank, cl], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 's2');
  assert.equal(exec.nextDoc.entities.length, 0);

  // 单步路径：图纸里没有该名称 → 不回落最新池，直接拦截
  const tankRes = executePlanStep(createInitialDocumentState(), tank, INITIAL_DETERMINISTIC_RULES);
  const clRes = executePlanStep(tankRes.nextDoc, cl, INITIAL_DETERMINISTIC_RULES);
  assert.equal(clRes.executed, false);
  assert.equal(clRes.nextDoc.entities.length, tankRes.nextDoc.entities.length);
  assert.ok(clRes.checks.some((c) => c.ruleId === 'RULE_ANNOTATION_TARGET'));
});
