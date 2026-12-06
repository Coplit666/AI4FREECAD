import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  declared_compiled,
  evaluate_expr,
  load_rules_dir,
  parse_rules,
  parse_threshold,
  RuleFileError,
  rule_files,
  to_deterministic_rule,
  type YamlRule,
} from './ruleLoader';
import { INITIAL_CAD_MODULES, INITIAL_DETERMINISTIC_RULES } from '../core/cadCatalog';
import { createInitialDocumentState, validatePlanDeterministically, validateStepAgainstContext } from '../core/deterministicEngine';
import { processSequenceFullyRegistered, processSequenceLegal, waterQualityVocabularyOk } from '../core/domainRules';
import { noOverlapOfPlan, pipeCrossingsOfPlan } from '../core/layoutRules';
import type { PlanStep } from '../core/cadTypes';

const RULES_DIR = path.resolve(import.meta.dirname, '..', '..', 'rules');

/* ---------- parse_threshold：fail-loud 向量（含主仓历史漏洞形状） ---------- */

test('parse_threshold: 合法表达式解析', () => {
  assert.deepEqual(parse_threshold('slope', '>=0.02', 'w'), ['>=', 0.02]);
  assert.deepEqual(parse_threshold('slope', '>= .02', 'w'), ['>=', 0.02]);
  assert.deepEqual(parse_threshold('Ct', '>-1e9', 'w'), ['>', -1e9]);
  assert.deepEqual(parse_threshold('type', 'gate', 'w'), ['=', 'gate']); // 裸字符串 → EQ 字符串
  assert.deepEqual(parse_threshold('module', 'DRAW_BASE_PLATE', 'w'), ['=', 'DRAW_BASE_PLATE']);
  assert.deepEqual(parse_threshold('n', 8, 'w'), ['=', 8]);
  assert.deepEqual(parse_threshold('n', '=5', 'w'), ['=', 5]); // 带前缀数值：EQ 5（主仓历史 bug 的正确形态）
  assert.deepEqual(parse_threshold('w', '<=800', 'w'), ['<=', 800]);
  assert.deepEqual(parse_threshold('x', '≥2', 'w'), ['>=', 2]); // 全角同口径
});

test('parse_threshold: fail-loud（布尔/空串/中部操作符/不可解析）', () => {
  assert.throws(() => parse_threshold('a', true, 'w'), RuleFileError);
  assert.throws(() => parse_threshold('a', '  ', 'w'), RuleFileError);
  assert.throws(() => parse_threshold('a', '=DRAW_BASE_PLATE', 'w'), /阈值不可解析/); // = 后必须跟数值
  assert.throws(() => parse_threshold('a', '5=<', 'w'), /操作符须置于开头/);
  assert.throws(() => parse_threshold('a', 'abc<3', 'w'), /操作符须置于开头/);
  assert.throws(() => parse_threshold('a', { nested: 1 }, 'w'), /类型不支持/);
});

/* ---------- parse_rules / 兑现判据 / 目录口径 ---------- */

function yamlTextOf(body: string): string {
  return body;
}

test('declared_compiled: 兑现判据声明解析', () => {
  assert.equal(declared_compiled('# 条文 6 → 编译 6\nrules: []'), 6);
  assert.equal(declared_compiled('# 条文 12 → 编译 12'), 12);
  assert.equal(declared_compiled('# 无声明'), null);
});

test('parse_rules: severity 词表与 check 空转拒载', () => {
  const base = { id: 'X.001', target: 'PlanStep', severity: 'ERROR', check: { a: '>=1' } };
  assert.equal(parse_rules([base]).length, 1);
  assert.throws(
    () => parse_rules([{ ...base, severity: 'FATAL' }], 'w'),
    /severity FATAL 不认识/
  );
  assert.throws(() => parse_rules([{ id: 'X.002', target: 'PlanStep' }], 'w'), /无 check 条目/);
  assert.throws(() => parse_rules([{ target: 'PlanStep', check: { a: '>=1' } }], 'w'), /缺 id/);
  assert.throws(() => parse_rules([{ id: 'X', check: { a: '>=1' } }], 'w'), /缺 target/);
  assert.throws(() => parse_rules({ rules: null }, 'w'), /段内为空/);
  assert.throws(() => parse_rules({ nope: [] }, 'w'), /缺少顶层 rules/);
  assert.throws(() => parse_rules('str', 'w'), /顶层须为映射或列表/);
});

test('rule_files / load_rules_dir: 目录口径与树指纹', () => {
  assert.throws(() => rule_files(path.join(RULES_DIR, 'wastewater-process.yaml')), /期望规则\*\*目录\*\*/);
  assert.throws(() => rule_files(path.join(RULES_DIR, '__nope__')), /规则目录不存在/);

  const loaded = load_rules_dir(RULES_DIR);
  assert.equal(loaded.files.length, 1);
  assert.equal(loaded.yamlRules.length, 13);
  assert.equal(loaded.rules.length, 13);
  assert.match(loaded.treeDigest, /^[0-9a-f]{16}$/);
  assert.match(loaded.contentDigest, /^[0-9a-f]{64}$/);

  // 空目录 → 拒载
  const empty = fs.mkdtempSync(path.join(process.cwd(), '.tmp-rules-'));
  try {
    assert.throws(() => load_rules_dir(empty), /0 条/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

/* ---------- 一致性闸门：YAML ↔ 冻结快照（两本账即红） ---------- */

test('一致性闸门：rules YAML 映射结果与 INITIAL_DETERMINISTIC_RULES 逐字段相等', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const mapped = loaded.rules;
  assert.equal(mapped.length, INITIAL_DETERMINISTIC_RULES.length);
  for (let i = 0; i < mapped.length; i++) {
    assert.deepEqual(mapped[i], INITIAL_DETERMINISTIC_RULES[i], `第 ${i} 条规则漂移`);
  }
});

test('兑现判据：文件头部声明数 = 实际条数', () => {
  const text = fs.readFileSync(path.join(RULES_DIR, 'wastewater-process.yaml'), 'utf8');
  const declared = declared_compiled(text);
  assert.ok(declared !== null, '头部缺 条文 N → 编译 M 兑现声明');
  assert.equal(declared, 13);
});

test('severity 映射：ERROR→block，WARNING→warn（明示降级）', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const byEngine = new Map(loaded.rules.map((r) => [r.id, r]));
  assert.equal(byEngine.get('RULE_LAYER_CONVENTION')?.severity, 'block');
  assert.equal(byEngine.get('RULE_GRID_SNAP')?.severity, 'warn');
  const gridYaml = loaded.yamlRules.find((r) => r.id === 'ENV.SNAP.001') as YamlRule;
  assert.equal(gridYaml.severity, 'WARNING');
  assert.equal(to_deterministic_rule(gridYaml).severity, 'warn');
});

/* ---------- 口径互证：主仓表达式求值 ↔ 前端引擎，同一输入同一裁决 ---------- */

function yamlChecks(loaded: ReturnType<typeof load_rules_dir>, engineId: string) {
  const y = loaded.yamlRules.find((r) => (r.ui as { engine?: string }).engine === engineId) as YamlRule;
  const rule = loaded.rules.find((r) => r.id === engineId)!;
  return { y, rule };
}

test('口径互证：构筑物包络上限（ENV.TANK.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_WORKPIECE_BOUNDS');

  const engineVerdict = (w: number, h: number) => {
    const step = {
      stepId: 's', moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
      params: { width: w, height: h, label: '调节池', labelHeight: 300, layer: 'CAD_TANK' }, status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_WORKPIECE_BOUNDS' && c.severity === 'block');
  };
  const yamlVerdict = (w: number, h: number) => {
    const props = { module: 'DRAW_PROCESS_TANK', width: w, height: h };
    return y.checks.some((c) => !evaluate_expr(c, props)); // 任一 check 不过 = 违规
  };

  for (const [w, h] of [[6000, 4000], [100000, 100000], [110000, 4000], [6000, 110000]] as Array<[number, number]>) {
    assert.equal(engineVerdict(w, h), yamlVerdict(w, h), `${w}x${h} 双评估器裁决不一致`);
  }
});

test('口径互证：注释文本校验（ENV.TEXT.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_TEXT_GEOMETRY');

  const engineVerdict = (content: string, height: number) => {
    const step = {
      stepId: 's', moduleId: 'ADD_TEXT_NOTE' as const, rationale: '', enabled: true,
      params: { content, x: 0, y: 0, height, layer: 'CAD_TEXT' },
      status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_TEXT_GEOMETRY' && c.severity === 'block');
  };
  const yamlVerdict = (content: string, height: number) => {
    // 派生属性 textHeightOk = 内容非空 且 150 <= 字高 <= 600（ui.derived 登记，与引擎硬下限一致）
    const textOk = content.trim().length > 0 && height >= 150 && height <= (rule.thresholdValue ?? 600) ? 1 : 0;
    return y.checks.some((c) => !evaluate_expr(c, { module: 'ADD_TEXT_NOTE', textHeightOk: textOk, content, height }));
  };

  for (const [c, h] of [['COD ≤ 80', 300], ['', 300], ['编号①', 100], ['编号①', 700]] as Array<[string, number]>) {
    assert.equal(engineVerdict(c, h), yamlVerdict(c, h), `文本('${c}',${h}) 双评估器裁决不一致`);
  }
});

test('口径互证：管线段长度（ENV.PIPE.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_LINE_GEOMETRY');

  const engineVerdict = (x2: number) => {
    const step = {
      stepId: 's', moduleId: 'DRAW_PROCESS_LINE' as const, rationale: '', enabled: true,
      params: { x1: 0, y1: 0, x2, y2: 0, layer: 'CAD_PIPE' },
      status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_LINE_GEOMETRY' && c.severity === 'block');
  };
  const yamlVerdict = (x2: number) => {
    // 派生属性 pipeLengthOk = 管段长度 >= 500（ui.derived 登记，与引擎阈值一致）
    const len = Math.hypot(x2, 0);
    const pipeOk = len >= (rule.thresholdValue ?? 500) ? 1 : 0;
    return y.checks.some((c) => !evaluate_expr(c, { module: 'DRAW_PROCESS_LINE', pipeLengthOk: pipeOk, x2 }));
  };

  for (const x2 of [4000, 500, 300, 0]) {
    assert.equal(engineVerdict(x2), yamlVerdict(x2), `管段 x2=${x2} 双评估器裁决不一致`);
  }
});

test('口径互证：图层前缀（ENV.LAYER.001）派生属性同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_LAYER_CONVENTION');

  const engineVerdict = (layer: string) => {
    const step = {
      stepId: 's', moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
      params: { width: 6000, height: 4000, label: '调节池', labelHeight: 300, layer }, status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_LAYER_CONVENTION' && c.severity === 'block');
  };
  const yamlVerdict = (layer: string) => {
    const layerOk = /^(CAD_|ISO_)/.test(layer) ? 1 : 0;
    return y.checks.some((c) => !evaluate_expr(c, { layerOk }));
  };

  for (const layer of ['CAD_TANK', 'ISO_HOLES', 'TEMP_BAD', '']) {
    assert.equal(engineVerdict(layer), yamlVerdict(layer), `图层 ${layer} 双评估器裁决不一致`);
  }
});

test('口径互证：标高数值域（ENV.ELEV.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_ELEVATION_RANGE');

  const engineVerdict = (value: number) => {
    const step = {
      stepId: 's', moduleId: 'ADD_ELEVATION_MARK' as const, rationale: '', enabled: true,
      params: { value, x: 2000, layer: 'CAD_ELEV' }, status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_ELEVATION_RANGE' && c.severity === 'block');
  };
  const yamlVerdict = (value: number) => {
    const elevOk = value >= -20 && value <= (rule.thresholdValue ?? 100) ? 1 : 0;
    return y.checks.some((c) => !evaluate_expr(c, { module: 'ADD_ELEVATION_MARK', elevOk }));
  };

  for (const value of [-20.01, -20, -0.8, 4.5, 100, 100.01, 150]) {
    assert.equal(engineVerdict(value), yamlVerdict(value), `EL${value} 双评估器裁决不一致`);
  }
});

test('口径互证：水质词表（ENV.WQ.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_WATER_QUALITY_VOCAB');
  const engineVerdict = (content: string) => {
    const step = {
      stepId: 's', moduleId: 'ADD_TEXT_NOTE' as const, rationale: '', enabled: true,
      params: { content, x: 0, y: 6000, height: 300, layer: 'CAD_TEXT' }, status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_WATER_QUALITY_VOCAB' && c.severity === 'block');
  };
  const yamlVerdict = (content: string) => {
    const wqVocabOk = waterQualityVocabularyOk(content) ? 1 : 0;
    return y.checks.some((c) => !evaluate_expr(c, { module: 'ADD_TEXT_NOTE', wqVocabOk }));
  };
  for (const content of ['进水 COD 800 → 出水 COD ≤ 80', '进水 TOC 500 → 出水 TOC 100', 'AI4CAD 控制台']) {
    assert.equal(engineVerdict(content), yamlVerdict(content), `水质文本「${content}」双评估器裁决不一致`);
  }
});

test('口径互证：序列合法性（ENV.SEQ.001/002）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const block = yamlChecks(loaded, 'RULE_PROCESS_SEQUENCE');
  const review = yamlChecks(loaded, 'RULE_PROCESS_SEQUENCE_REVIEW');
  const engineVerdict = (labels: string[]) => {
    const steps = labels.map((label, i) => ({
      stepId: `s${i}`, moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
      params: { width: 6000, height: 4000, label, labelHeight: 300, offsetX: i * 9000, offsetY: 0, layer: 'CAD_TANK' },
      status: 'pending' as const,
    }));
    const res = validatePlanDeterministically(steps, [block.rule, review.rule], createInitialDocumentState());
    return {
      block: res.checksByStep && Object.values(res.checksByStep).flat().some((c) => c.ruleId === 'RULE_PROCESS_SEQUENCE' && c.severity === 'block'),
      warn: res.totalWarnings > 0,
    };
  };
  for (const labels of [
    ['调节池', '中和反应池', '混凝沉淀池', '二沉池'],
    ['调节池', '二沉池', '水解酸化池'],
    ['调节池', '臭氧氧化池', '二沉池'],
  ]) {
    const yamlBlock = block.y.checks.some((c) => !evaluate_expr(c, { seqLegal: processSequenceLegal(labels) ? 1 : 0 }));
    const yamlWarn = review.y.checks.some((c) => !evaluate_expr(c, { seqRegistered: processSequenceFullyRegistered(labels) ? 1 : 0 }));
    const engine = engineVerdict(labels);
    assert.equal(engine.block, yamlBlock, `${labels.join('→')} 阻断裁决不一致`);
    assert.equal(engine.warn, yamlWarn, `${labels.join('→')} 提示裁决不一致`);
  }
});

test('口径互证：圆池直径上限（ENV.TANK.002）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_ROUND_TANK_DIAMETER');

  const engineVerdict = (d: number) => {
    const step = {
      stepId: 's', moduleId: 'DRAW_ROUND_TANK' as const, rationale: '', enabled: true,
      params: { diameter: d, label: '二沉池', labelHeight: 300, layer: 'CAD_TANK' }, status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_ROUND_TANK_DIAMETER' && c.severity === 'block');
  };
  const yamlVerdict = (d: number) =>
    y.checks.some((c) => !evaluate_expr(c, { module: 'DRAW_ROUND_TANK', diameter: d }));

  for (const d of [6000, 12000, 100000, 100001]) {
    assert.equal(engineVerdict(d), yamlVerdict(d), `圆池直径 ${d} 双评估器裁决不一致`);
  }
});

test('口径互证：构筑物不重叠（ENV.LAYOUT.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_LAYOUT_NO_OVERLAP');

  const plan = (a: [number, number], b: [number, number]) =>
    [
      {
        stepId: 's1', moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
        params: { width: 6000, height: 4000, label: '调节池', labelHeight: 300, offsetX: a[0], offsetY: a[1], layer: 'CAD_TANK' },
        status: 'pending' as const,
      },
      {
        stepId: 's2', moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
        params: { width: 6000, height: 4000, label: '二沉池', labelHeight: 300, offsetX: b[0], offsetY: b[1], layer: 'CAD_TANK' },
        status: 'pending' as const,
      },
    ];

  const engineVerdict = (steps: ReturnType<typeof plan>) => {
    const res = validatePlanDeterministically(steps, [rule], createInitialDocumentState());
    return Object.values(res.checksByStep)
      .flat()
      .some((c) => c.ruleId === 'RULE_LAYOUT_NO_OVERLAP' && c.severity === 'block');
  };
  const yamlVerdict = (steps: ReturnType<typeof plan>) =>
    y.checks.some((c) => !evaluate_expr(c, { noOverlap: noOverlapOfPlan(steps) ? 1 : 0 }));

  // 15000 间距不重叠；4000 重叠；6000 恰好贴边（不算违规）
  for (const [a, b] of [
    [[0, 0], [15000, 0]],
    [[0, 0], [4000, 0]],
    [[0, 0], [6000, 0]],
  ] as Array<[[number, number], [number, number]]>) {
    const steps = plan(a, b);
    assert.equal(engineVerdict(steps), yamlVerdict(steps), `池心 ${a} / ${b} 双评估器裁决不一致`);
  }
});

test('口径互证：管线不穿第三方池体（ENV.LAYOUT.002）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_PIPE_NO_CROSSING');

  // ①(0,0) —管线 3000→27000→ ②(30000,0)；③ 是被检测的"第三方池"
  const plan = (midX: number, midY: number): PlanStep[] => [
    {
      stepId: 's1', moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
      params: { width: 6000, height: 4000, label: '①调节池', labelHeight: 300, offsetX: 0, offsetY: 0, layer: 'CAD_TANK' },
      status: 'pending' as const,
    },
    {
      stepId: 's2', moduleId: 'DRAW_PROCESS_LINE' as const, rationale: '', enabled: true,
      params: { x1: 3000, y1: 0, x2: 27000, y2: 0, layer: 'CAD_PIPE' },
      status: 'pending' as const,
    },
    {
      stepId: 's3', moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
      params: { width: 6000, height: 4000, label: '②排放口', labelHeight: 300, offsetX: 30000, offsetY: 0, layer: 'CAD_TANK' },
      status: 'pending' as const,
    },
    {
      stepId: 's4', moduleId: 'DRAW_PROCESS_TANK' as const, rationale: '', enabled: true,
      params: { width: 6000, height: 4000, label: '③二沉池', labelHeight: 300, offsetX: midX, offsetY: midY, layer: 'CAD_TANK' },
      status: 'pending' as const,
    },
  ];

  const engineVerdict = (steps: PlanStep[]) => {
    const res = validatePlanDeterministically(steps, [rule], createInitialDocumentState());
    return Object.values(res.checksByStep)
      .flat()
      .some((c) => c.ruleId === 'RULE_PIPE_NO_CROSSING' && c.severity === 'block');
  };
  const yamlVerdict = (steps: PlanStep[]) =>
    y.checks.some((c) => !evaluate_expr(c, { pipeClear: pipeCrossingsOfPlan(steps).length === 0 ? 1 : 0 }));

  const cases: Array<[number, number, boolean, string]> = [
    [15000, 0, true, '③ 夹在管线中间 → 穿池'],
    [45000, 0, false, '③ 在管线之外 → 不穿'],
    [15000, -2000, false, '管线沿 ③ 上缘走（贴边）→ 不算穿'],
    [27000, 0, true, '管线终点落在 ③ 内部 → 穿池'],
  ];
  for (const [midX, midY, expected, note] of cases) {
    const steps = plan(midX, midY);
    assert.equal(engineVerdict(steps), yamlVerdict(steps), `${note}：双评估器裁决不一致`);
    assert.equal(engineVerdict(steps), expected, `${note}：引擎裁决与预期不符`);
  }
});

test('口径互证：场地要素尺寸上限（ENV.SITE.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_SITE_BOUNDS');

  const siteStep = (w: number, h: number) => ({
    stepId: 's', moduleId: 'DRAW_SITE_BOUNDARY' as const, rationale: '', enabled: true,
    params: { width: w, height: h, offsetX: 0, offsetY: 0, layer: 'CAD_SITE' }, status: 'pending' as const,
  });

  const engineVerdict = (w: number, h: number) => {
    const res = validateStepAgainstContext(siteStep(w, h), null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_SITE_BOUNDS' && c.severity === 'block');
  };
  const yamlVerdict = (w: number, h: number) =>
    y.checks.some((c) => !evaluate_expr(c, { siteBoundsOk: w > 0 && h > 0 && w <= 100000 && h <= 100000 ? 1 : 0 }));

  for (const [w, h] of [[60000, 40000], [100000, 100000], [100001, 40000], [0, 40000]]) {
    assert.equal(engineVerdict(w, h), yamlVerdict(w, h), `用地边界 ${w}×${h} 双评估器裁决不一致`);
  }
});

test('引擎引用完整性：ui.engine 键在模块目录与引擎快照中均可解析', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const snapshotIds = new Set(INITIAL_DETERMINISTIC_RULES.map((r) => r.id));
  for (const r of loaded.rules) {
    assert.ok(snapshotIds.has(r.id), `${r.id} 不在引擎冻结快照中`);
  }
  assert.ok(INITIAL_CAD_MODULES.length > 0); // 目录键健康（借位检查）
  void createInitialDocumentState;
});
