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

test('M-L 流向箭头：四向几何由管线端点派生，位置取管段中点', () => {
  const cases = [
    { x1: 3000, y1: 0, x2: 9000, y2: 0, dir: 'right', tip: [6150, 0] },
    { x1: 9000, y1: 0, x2: 3000, y2: 0, dir: 'left', tip: [5850, 0] },
    { x1: 0, y1: 3000, x2: 0, y2: 9000, dir: 'up', tip: [0, 6150] },
    { x1: 0, y1: 9000, x2: 0, y2: 3000, dir: 'down', tip: [0, 5850] },
  ];
  for (const c of cases) {
    const step = createPlanStepFromModule('DRAW_PROCESS_LINE', 's1', '管线', {
      x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2, layer: 'CAD_PIPE', arrow: 'mid',
    });
    const res = executePlanStep(createInitialDocumentState(), step, INITIAL_DETERMINISTIC_RULES);
    assert.equal(res.executed, true);
    const arrow = res.nextDoc.entities.find((e) => e.kind === 'arrow');
    assert.ok(arrow && arrow.kind === 'arrow');
    assert.equal(arrow.direction, c.dir);
    assert.equal(arrow.x, c.tip[0]);
    assert.equal(arrow.y, c.tip[1]);
    assert.equal(arrow.size, 300);
    assert.equal(arrow.layer, 'CAD_PIPE');
    assert.equal(arrow.sourceStepId, 's1');
  }
});

test('M-L 流向箭头门禁：管段过短 block；斜向 warn 且只出管线不出箭头', () => {
  // 箭头门禁（需 ≥300）与管长门禁（需 ≥500）重叠，单独测箭头门禁时关掉管长规则
  const rulesNoLine = INITIAL_DETERMINISTIC_RULES.map((r) =>
    r.id === 'RULE_LINE_GEOMETRY' ? { ...r, enabled: false } : r
  );
  const short = createPlanStepFromModule('DRAW_PROCESS_LINE', 's1', '短管', {
    x1: 0, y1: 0, x2: 200, y2: 0, layer: 'CAD_PIPE', arrow: 'mid',
  });
  const v = validatePlanDeterministically([short], rulesNoLine, createInitialDocumentState());
  assert.equal(v.totalBlocks, 1);
  assert.ok(v.checksByStep['s1'].some((c) => c.ruleId === 'RULE_FLOW_ARROW_FIT' && c.severity === 'block'));

  const diag = createPlanStepFromModule('DRAW_PROCESS_LINE', 's2', '斜管', {
    x1: 0, y1: 0, x2: 4000, y2: 3000, layer: 'CAD_PIPE', arrow: 'mid',
  });
  const v2 = validatePlanDeterministically([diag], INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(v2.totalBlocks, 0);
  assert.ok(
    v2.checksByStep['s2'].some((c) => c.ruleId === 'RULE_FLOW_ARROW_AXIS' && c.severity === 'warn')
  );
  const exec = executeFullPlan(createInitialDocumentState(), [diag], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  assert.equal(exec.nextDoc.entities.filter((e) => e.kind === 'arrow').length, 0);
  assert.equal(exec.nextDoc.entities.filter((e) => e.kind === 'line').length, 1);
});

test('M-L 平面布置门禁：三种重叠各一例 block 且零产物；贴边不判违规', () => {
  const rect = (id: string, x: number, y: number) =>
    createPlanStepFromModule('DRAW_PROCESS_TANK', id, '池', {
      width: 6000, height: 4000, label: `池${id}`, labelHeight: 300, offsetX: x, offsetY: y, layer: 'CAD_TANK',
    });
  const round = (id: string, x: number, y: number, d: number) =>
    createPlanStepFromModule('DRAW_ROUND_TANK', id, '圆池', {
      diameter: d, label: `圆${id}`, labelHeight: 300, offsetX: x, offsetY: y, layer: 'CAD_TANK',
    });
  const check = (steps: PlanStep[]) =>
    validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());

  // rect-rect
  const rr = check([rect('s1', 0, 0), rect('s2', 4000, 0)]);
  assert.equal(rr.totalBlocks, 1);
  assert.equal(rr.stepStatuses['s2'], 'blocked', 'block 必须挂在真实池步上');
  assert.ok(
    rr.checksByStep['s2'].some((c) => c.ruleId === 'RULE_LAYOUT_NO_OVERLAP' && c.severity === 'block')
  );
  const execRR = executeFullPlan(createInitialDocumentState(), [rect('s1', 0, 0), rect('s2', 4000, 0)], INITIAL_DETERMINISTIC_RULES);
  assert.equal(execRR.blockedStepId, 's2');
  assert.equal(execRR.nextDoc.entities.length, 0, '重叠必须零产物');

  // circle-circle
  assert.equal(check([round('s1', 0, 0, 12000), round('s2', 9000, 0, 12000)]).totalBlocks, 1);
  // rect-circle
  assert.equal(check([rect('s1', 0, 0), round('s2', 5000, 0, 8000)]).totalBlocks, 1);
  // 贴边（恰好相切）不判违规
  assert.equal(check([rect('s1', 0, 0), rect('s2', 6000, 0)]).totalBlocks, 0);
});

test('M-L 序列门禁认圆池：圆池参与工艺序列裁决（非法迁移照样 block）', () => {
  const rect = (id: string, label: string, x: number) =>
    createPlanStepFromModule('DRAW_PROCESS_TANK', id, label, {
      width: 6000, height: 4000, label, labelHeight: 300, offsetX: x, offsetY: 0, layer: 'CAD_TANK',
    });
  const round = (id: string, label: string, x: number) =>
    createPlanStepFromModule('DRAW_ROUND_TANK', id, label, {
      diameter: 6000, label, labelHeight: 300, offsetX: x, offsetY: 0, layer: 'CAD_TANK',
    });

  // 调节池 → 中和反应池 → 混凝沉淀池 → 圆形二沉池 → 排放口：全部登记，零 block 零告警
  const ok = validatePlanDeterministically(
    [
      rect('s1', '调节池', 0),
      rect('s2', '中和反应池', 9000),
      rect('s3', '混凝沉淀池', 18000),
      round('s4', '二沉池', 27000),
      rect('s5', '排放口', 36000),
    ],
    INITIAL_DETERMINISTIC_RULES,
    createInitialDocumentState()
  );
  assert.equal(ok.totalBlocks, 0);
  assert.equal(ok.totalWarnings, 0, '圆池必须参与序列裁决，否则会误报"跳池"未登记迁移');

  // 圆形二沉池 → 调节池 是已登记的末端倒流 → block 且零产物
  const bad = validatePlanDeterministically(
    [round('s1', '二沉池', 0), rect('s2', '调节池', 9000)],
    INITIAL_DETERMINISTIC_RULES,
    createInitialDocumentState()
  );
  assert.equal(bad.totalBlocks, 1);
  assert.equal(bad.stepStatuses['s2'], 'blocked');
  const exec = executeFullPlan(
    createInitialDocumentState(),
    [round('s1', '二沉池', 0), rect('s2', '调节池', 9000)],
    INITIAL_DETERMINISTIC_RULES
  );
  assert.equal(exec.blockedStepId, 's2');
  assert.equal(exec.nextDoc.entities.length, 0);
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

/* ---------- M-M：管线不穿第三方池体（ENV.LAYOUT.002） ---------- */

const mmTank = (id: string, label: string, x: number, y = 0) =>
  createPlanStepFromModule('DRAW_PROCESS_TANK', id, label, {
    width: 6000, height: 4000, label, labelHeight: 300, offsetX: x, offsetY: y, layer: 'CAD_TANK',
  });
const mmRound = (id: string, label: string, x: number, y: number, d: number) =>
  createPlanStepFromModule('DRAW_ROUND_TANK', id, label, {
    diameter: d, label, labelHeight: 300, offsetX: x, offsetY: y, layer: 'CAD_TANK',
  });
const mmPipe = (id: string, x1: number, y1: number, x2: number, y2: number) =>
  createPlanStepFromModule('DRAW_PROCESS_LINE', id, '连接管线', { x1, y1, x2, y2, layer: 'CAD_PIPE' });
const mmCheck = (steps: PlanStep[]) =>
  validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
const mmCrossings = (res: ReturnType<typeof mmCheck>) =>
  Object.values(res.checksByStep)
    .flat()
    .filter((c) => c.ruleId === 'RULE_PIPE_NO_CROSSING');

test('M-M 管线穿池门禁：中间池被连线穿过 → block 且零产物（block 挂真实管线步）', () => {
  // 调节池(0,0) → 中和反应池(30000,0)，而 ③混凝沉淀池(15000,0) 夹在两者之间
  const steps = [
    mmTank('s1', '①调节池', 0),
    mmPipe('s2', 3000, 0, 27000, 0),
    mmTank('s3', '②中和反应池', 30000),
    mmPipe('s4', 27000, 0, 18000, 0),
    mmTank('s5', '③混凝沉淀池', 15000),
  ];
  const res = mmCheck(steps);
  const hits = mmCrossings(res);
  assert.equal(hits.length, 1, '只有 ①→② 管线穿池（②→③ 端点落在池缘，不算）');
  assert.equal(hits[0].severity, 'block');
  assert.equal(hits[0].stepId, 's2', 'block 必须挂在真实存在的管线步上');
  assert.ok(steps.some((s) => s.stepId === hits[0].stepId), '挂不存在的 stepId 会让计划级门禁静默放行');
  assert.equal(res.stepStatuses['s2'], 'blocked');
  assert.match(hits[0].message, /管线穿池/);
  assert.match(hits[0].message, /③混凝沉淀池/);

  const exec = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 's2');
  assert.equal(exec.nextDoc.entities.length, 0, '判红即零产物');
});

test('M-M 管线穿池门禁：贴边与端点落在池缘不算穿池', () => {
  // 管线沿 ③ 上缘走（y = 0 恰为 ③ 的上缘）：贴边不算
  const alongEdge = mmCheck([
    mmTank('s1', '①调节池', 0),
    mmPipe('s2', 3000, 0, 27000, 0),
    mmTank('s3', '②中和反应池', 30000),
    mmTank('s4', '③混凝沉淀池', 15000, -2000),
  ]);
  assert.equal(mmCrossings(alongEdge).length, 0, '贴边不算穿池');

  // 端点落在池缘（边到边连接线的常态）：不算
  const edgeToEdge = mmCheck([mmTank('s1', '①调节池', 0), mmPipe('s2', 3000, 0, 6000, 0), mmTank('s3', '②中和反应池', 9000)]);
  assert.equal(mmCrossings(edgeToEdge).length, 0, '端点落在池缘不算穿池');
});

test('M-M 管线穿池门禁：三个预设零新增 block（回归护栏）', () => {
  for (const preset of CAD_PRESETS) {
    const steps: PlanStep[] = preset.steps.map((s, idx) => ({
      ...s,
      stepId: `step_${idx + 1}`,
      status: 'pending',
    }));
    const res = mmCheck(steps);
    assert.equal(mmCrossings(res).length, 0, `预设 ${preset.id} 出现穿池误判`);
    assert.equal(res.totalBlocks, 0, `预设 ${preset.id} 出现新增 block`);
  }
});

test('M-M 管线穿池门禁：圆池内部穿池 block；端点恰在圆周上不算', () => {
  // 圆池 (15000,0) Ø6000：管线 3000→27000 过圆心 → 穿池
  const through = mmCheck([
    mmTank('s1', '①调节池', 0),
    mmPipe('s2', 3000, 0, 27000, 0),
    mmTank('s3', '②中和反应池', 30000),
    mmRound('s4', '③二沉池', 15000, 0, 6000),
  ]);
  assert.equal(mmCrossings(through).length, 1);
  assert.equal(through.stepStatuses['s2'], 'blocked');

  // 管线终点 (12000,0) 恰在圆周上（圆心 15000 − 半径 3000）→ 不算穿
  const tangent = mmCheck([
    mmTank('s1', '①调节池', 0),
    mmPipe('s2', 3000, 0, 12000, 0),
    mmTank('s3', '②中和反应池', 30000),
    mmRound('s4', '③二沉池', 15000, 0, 6000),
  ]);
  assert.equal(mmCrossings(tangent).length, 0, '端点恰在圆周上不算穿池');
});

test('M-M 管线穿池门禁：零长线段与非有限端点不误判、不抛异常', () => {
  const zero = mmCheck([mmTank('s1', '①调节池', 0), mmPipe('s2', 0, 0, 0, 0), mmTank('s3', '②中和反应池', 9000)]);
  assert.equal(mmCrossings(zero).length, 0, '零长线段不判穿（由 RULE_LINE_GEOMETRY 拦）');

  const nan = mmCheck([
    mmTank('s1', '①调节池', 0),
    createPlanStepFromModule('DRAW_PROCESS_LINE', 's2', '坏端点', {
      x1: Number.NaN, y1: 0, x2: 27000, y2: 0, layer: 'CAD_PIPE',
    }),
    mmTank('s3', '②中和反应池', 30000),
  ]);
  assert.equal(mmCrossings(nan).length, 0, '非有限端点不判穿（由 RULE_LINE_GEOMETRY 拦）');
});

test('M-M 管线穿池门禁：K1-07 编辑结果（把二沉池移到 63000）被拦', () => {
  // 复刻 skeletonEditCorpus K1-07 的编辑结果：⑥移到 x=63000 后 ⑤→⑥ 管线拉长到 60000，直穿 ⑦排放口
  const base = CAD_PRESETS.find((p) => p.id === 'chemical-wastewater-pfd')!;
  const steps: PlanStep[] = base.steps.map((s, idx) => ({
    ...s,
    stepId: `step_${idx + 1}`,
    status: 'pending',
  }));
  const byId = new Map(steps.map((s) => [s.stepId, s]));
  byId.get('step_11')!.params = { ...byId.get('step_11')!.params, offsetX: 63000, offsetY: 0 };
  byId.get('step_10')!.params = { ...byId.get('step_10')!.params, x2: 60000 };
  byId.get('step_12')!.params = { ...byId.get('step_12')!.params, x1: 60000, x2: 57000 };

  const res = mmCheck(steps);
  const hits = mmCrossings(res);
  assert.equal(hits.length, 1, '只有 ⑤→⑥ 管线穿 ⑦排放口');
  assert.equal(hits[0].stepId, 'step_10');
  assert.match(hits[0].message, /⑦排放口/);
  assert.equal(res.stepStatuses['step_10'], 'blocked');

  const exec = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 'step_10');
  assert.equal(exec.nextDoc.entities.length, 0);
});

/* ---------- M-N：平面布置自动排布（单排 / 两排蛇形） ---------- */

test('M-N 自动排布：两排蛇形产出的计划零 block、零穿池、零重叠（跨排连线同 x 竖向）', () => {
  const plan = parseSkeletonPlan(
    '平面布置：两排布置 调节池→中和反应池→混凝沉淀池→圆形二沉池 直径 12000→排放口。'
  );
  assert.ok(plan, '两排布置句式必须被解析器命中');
  const steps: PlanStep[] = plan!.steps.map((s, i) => ({
    ...s,
    stepId: `step_${i + 1}`,
    status: 'pending',
  })) as PlanStep[];

  const res = validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
  assert.equal(res.totalBlocks, 0, '蛇形排布不得触发任何门禁');
  assert.equal(mmCrossings(res).length, 0, '跨排连线同 x 竖向，不得穿第三方池体');

  // 蛇形：首排左→右、次排右→左；跨排那一对同 x
  const tanks = steps.filter((s) => s.moduleId === 'DRAW_PROCESS_TANK' || s.moduleId === 'DRAW_ROUND_TANK');
  assert.equal(tanks.length, 5);
  const ys = tanks.map((s) => Number(s.params.offsetY));
  assert.equal(ys[0], 0);
  assert.equal(ys[1], 0);
  assert.equal(ys[2], 0);
  assert.ok(ys[3] < 0 && ys[4] < 0, '次排在下方');
  assert.equal(Number(tanks[2].params.offsetX), Number(tanks[3].params.offsetX), '跨排那一对必须同 x');

  const exec = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  assert.ok(exec.nextDoc.entities.length > 0);
});

test('M-N 自动排布：单排布置与 PFD 骨架等距排布逐字节同构', () => {
  const single = parseSkeletonPlan('平面布置：单排布置 调节池→中和反应池→混凝沉淀池。');
  const pfd = parseSkeletonPlan('调节池→中和反应池→混凝沉淀池');
  assert.ok(single && pfd);
  assert.deepStrictEqual(
    single!.steps.map((s) => ({ moduleId: s.moduleId, params: s.params })),
    pfd!.steps.map((s) => ({ moduleId: s.moduleId, params: s.params })),
    '单排布置与 PFD 序列直出必须同构（列距口径一致）'
  );
});

test('M-N 自动排布：排布声明与显式坐标互斥；未登记形态与间距滥用一律 fail-closed', () => {
  // 声明 + 坐标 → 互斥拒绝
  assert.equal(parseSkeletonPlan('平面布置：两排布置 调节池 (0,0) → 中和反应池 (15000,0)。'), null);
  // 未登记形态（环形）
  assert.equal(parseSkeletonPlan('平面布置：环形布置 调节池→中和反应池→二沉池。'), null);
  // 带坐标句式不接受间距覆盖
  assert.equal(parseSkeletonPlan('平面布置：调节池 (0,0) → 中和反应池 (15000,0)，列距 20000。'), null);
  // 自动排布段数不足
  assert.equal(parseSkeletonPlan('平面布置：两排布置 调节池。'), null);
  // 回归护栏：带坐标句式行为不变
  const withCoords = parseSkeletonPlan('平面布置：调节池 (0,0) → 中和反应池 (15000,0)。');
  assert.ok(withCoords, '带坐标句式必须仍然命中');
});

test('M-M 场地要素：用地边界产出单个 plate，落虚线图层 CAD_SITE', () => {
  const site = createPlanStepFromModule('DRAW_SITE_BOUNDARY', 's1', '用地边界', {
    width: 60000, height: 40000, offsetX: 20000, offsetY: 10000, layer: 'CAD_SITE',
  });
  const res = mmCheck([site]);
  assert.equal(res.totalBlocks, 0);

  const exec = executeFullPlan(createInitialDocumentState(), [site], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const plates = exec.nextDoc.entities.filter((e) => e.kind === 'plate');
  assert.equal(plates.length, 1);
  assert.equal(plates[0].layer, 'CAD_SITE');
  assert.equal(plates[0].kind === 'plate' && plates[0].cornerRadius, 0);
  // 几何 = 中心 ± 半宽高
  assert.equal(plates[0].kind === 'plate' && plates[0].x, 20000 - 30000);
  assert.equal(plates[0].kind === 'plate' && plates[0].y, 10000 - 20000);
  const siteLayer = exec.nextDoc.layers.find((l) => l.name === 'CAD_SITE');
  assert.equal(siteLayer?.lineType, 'DASHED');
});

test('M-M 场地要素：道路水平/竖向各产出一个轴对齐 plate，落实线图层 CAD_ROAD', () => {
  const h = createPlanStepFromModule('DRAW_ROAD', 's1', '水平路', {
    x1: 0, y1: -8000, x2: 60000, y2: -8000, width: 6000, layer: 'CAD_ROAD',
  });
  const v = createPlanStepFromModule('DRAW_ROAD', 's2', '竖向路', {
    x1: 10000, y1: 0, x2: 10000, y2: 30000, width: 4000, layer: 'CAD_ROAD',
  });
  const res = mmCheck([h, v]);
  assert.equal(res.totalBlocks, 0);

  const exec = executeFullPlan(createInitialDocumentState(), [h, v], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const roads = exec.nextDoc.entities.filter((e) => e.kind === 'plate');
  assert.equal(roads.length, 2);
  const hr = roads[0];
  const vr = roads[1];
  assert.equal(hr.kind === 'plate' && hr.width, 60000);
  assert.equal(hr.kind === 'plate' && hr.height, 6000);
  assert.equal(hr.kind === 'plate' && hr.y, -8000 - 3000);
  assert.equal(vr.kind === 'plate' && vr.width, 4000);
  assert.equal(vr.kind === 'plate' && vr.height, 30000);
  assert.equal(vr.kind === 'plate' && vr.x, 10000 - 2000);
  const roadLayer = exec.nextDoc.layers.find((l) => l.name === 'CAD_ROAD');
  assert.equal(roadLayer?.lineType, 'CONTINUOUS');
});

test('M-M 场地要素：斜向道路 block（RULE_ROAD_AXIS）且零产物', () => {
  const bad = createPlanStepFromModule('DRAW_ROAD', 's1', '斜路', {
    x1: 0, y1: 0, x2: 3000, y2: 2000, width: 6000, layer: 'CAD_ROAD',
  });
  const res = mmCheck([bad]);
  assert.equal(res.totalBlocks, 1);
  assert.equal(res.stepStatuses['s1'], 'blocked');
  assert.ok(res.checksByStep['s1'].some((c) => c.ruleId === 'RULE_ROAD_AXIS' && c.severity === 'block'));

  const exec = executeFullPlan(createInitialDocumentState(), [bad], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, 's1');
  assert.equal(exec.nextDoc.entities.length, 0);
});

test('M-M 场地要素：尺寸超上限 / 非正 / 图层前缀违规各自 block', () => {
  const over = createPlanStepFromModule('DRAW_SITE_BOUNDARY', 's1', '超限', {
    width: 100001, height: 40000, offsetX: 0, offsetY: 0, layer: 'CAD_SITE',
  });
  assert.equal(mmCheck([over]).totalBlocks, 1);

  const nonPositive = createPlanStepFromModule('DRAW_SITE_BOUNDARY', 's2', '非正', {
    width: 0, height: 40000, offsetX: 0, offsetY: 0, layer: 'CAD_SITE',
  });
  assert.equal(mmCheck([nonPositive]).totalBlocks, 1);

  const badLayer = createPlanStepFromModule('DRAW_SITE_BOUNDARY', 's3', '坏图层', {
    width: 60000, height: 40000, offsetX: 0, offsetY: 0, layer: 'TEMP_BAD',
  });
  const res = mmCheck([badLayer]);
  assert.equal(res.totalBlocks, 1);
  assert.ok(res.checksByStep['s3'].some((c) => c.ruleId === 'RULE_LAYER_CONVENTION'));
});

test('M-M 场地要素：方位标产出 circle + arrow(up) + text("N") 三实体，同落 CAD_DIM', () => {
  const north = createPlanStepFromModule('ADD_NORTH_ARROW', 's1', '指北针', {
    x: 55000, y: 35000, size: 1500, layer: 'CAD_DIM',
  });
  const res = mmCheck([north]);
  assert.equal(res.totalBlocks, 0);

  const exec = executeFullPlan(createInitialDocumentState(), [north], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const es = exec.nextDoc.entities;
  assert.equal(es.length, 3);
  const circle = es.find((e) => e.kind === 'circle');
  const arrow = es.find((e) => e.kind === 'arrow');
  const text = es.find((e) => e.kind === 'text');
  assert.ok(circle && circle.kind === 'circle' && circle.diameter === 1500 && circle.role === 'imported');
  assert.ok(arrow && arrow.kind === 'arrow' && arrow.direction === 'up' && arrow.size === 750);
  assert.ok(text && text.kind === 'text' && text.content === 'N' && text.height === 375);
  assert.ok(es.every((e) => e.layer === 'CAD_DIM'), '方位标三实体同层');

  const zero = createPlanStepFromModule('ADD_NORTH_ARROW', 's2', '坏尺寸', {
    x: 0, y: 0, size: 0, layer: 'CAD_DIM',
  });
  assert.equal(mmCheck([zero]).totalBlocks, 1);
});

test('M-M tankFrameOf 收紧：场地要素 plate 不得被当成基准构筑物（中心线仍依附池）', () => {
  const site = createPlanStepFromModule('DRAW_SITE_BOUNDARY', 's1', '用地边界', {
    width: 60000, height: 40000, offsetX: 20000, offsetY: 10000, layer: 'CAD_SITE',
  });
  const tank = createPlanStepFromModule('DRAW_PROCESS_TANK', 's2', '①调节池', {
    width: 6000, height: 4000, label: '①调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK',
  });
  const cl = createPlanStepFromModule('ADD_CENTERLINES', 's3', '中心线', {
    overhang: 500, layer: 'CAD_CENTER',
  });

  const res = mmCheck([site, tank, cl]);
  assert.equal(res.totalBlocks, 0);

  const exec = executeFullPlan(createInitialDocumentState(), [site, tank, cl], INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const hLine = exec.nextDoc.entities.find((e) => e.kind === 'centerline');
  assert.ok(hLine && hLine.kind === 'centerline');
  // 中心线必须以 ①调节池 (0,0) 为中心：x ∈ [-3500, 3500]；若误认用地边界则是 [-10500, 50500]
  assert.equal(hLine.x1, -3500);
  assert.equal(hLine.x2, 3500);
});
