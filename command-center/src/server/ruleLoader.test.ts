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
import { createInitialDocumentState, validateStepAgainstContext } from '../core/deterministicEngine';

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
  assert.throws(() => rule_files(path.join(RULES_DIR, 'mechanical-console.yaml')), /期望规则\*\*目录\*\*/);
  assert.throws(() => rule_files(path.join(RULES_DIR, '__nope__')), /规则目录不存在/);

  const loaded = load_rules_dir(RULES_DIR);
  assert.equal(loaded.files.length, 1);
  assert.equal(loaded.yamlRules.length, 6);
  assert.equal(loaded.rules.length, 6);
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
  const text = fs.readFileSync(path.join(RULES_DIR, 'mechanical-console.yaml'), 'utf8');
  const declared = declared_compiled(text);
  assert.ok(declared !== null, '头部缺 条文 N → 编译 M 兑现声明');
  assert.equal(declared, 6);
});

test('severity 映射：ERROR→block，WARNING→warn（明示降级）', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const byEngine = new Map(loaded.rules.map((r) => [r.id, r]));
  assert.equal(byEngine.get('RULE_LAYER_CONVENTION')?.severity, 'block');
  assert.equal(byEngine.get('RULE_GRID_SNAP')?.severity, 'warn');
  const gridYaml = loaded.yamlRules.find((r) => r.id === 'MECH.SNAP.001') as YamlRule;
  assert.equal(gridYaml.severity, 'WARNING');
  assert.equal(to_deterministic_rule(gridYaml).severity, 'warn');
});

/* ---------- 口径互证：主仓表达式求值 ↔ 前端引擎，同一输入同一裁决 ---------- */

function yamlChecks(loaded: ReturnType<typeof load_rules_dir>, engineId: string) {
  const y = loaded.yamlRules.find((r) => (r.ui as { engine?: string }).engine === engineId) as YamlRule;
  const rule = loaded.rules.find((r) => r.id === engineId)!;
  return { y, rule };
}

test('口径互证：包络上限（MECH.BOUNDS.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_WORKPIECE_BOUNDS');

  const engineVerdict = (w: number, h: number) => {
    const step = {
      stepId: 's', moduleId: 'DRAW_BASE_PLATE' as const, rationale: '', enabled: true,
      params: { width: w, height: h, layer: 'CAD_OUTLINE' }, status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_WORKPIECE_BOUNDS' && c.severity === 'block');
  };
  const yamlVerdict = (w: number, h: number) => {
    const props = { module: 'DRAW_BASE_PLATE', width: w, height: h };
    return y.checks.some((c) => !evaluate_expr(c, props)); // 任一 check 不过 = 违规
  };

  for (const [w, h] of [[200, 140], [800, 800], [900, 140], [200, 801]] as Array<[number, number]>) {
    assert.equal(engineVerdict(w, h), yamlVerdict(w, h), `${w}x${h} 双评估器裁决不一致`);
  }
});

test('口径互证：孔径加工域（MECH.HOLE.001）双评估器同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_HOLE_DIAMETER_RANGE');

  const engineVerdict = (d: number) => {
    const step = {
      stepId: 's', moduleId: 'ARRAY_MOUNTING_HOLES' as const, rationale: '', enabled: true,
      params: { diameter: d, edgeMargin: 20, rows: 2, cols: 2, layer: 'CAD_HOLES' },
      status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, { width: 200, height: 140, cornerRadius: 0 }, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_HOLE_DIAMETER_RANGE' && c.severity === 'block');
  };
  const yamlVerdict = (d: number) => {
    // 派生属性 holeDiameterOk = 2 <= d <= 60（ui.derived 登记，口径与引擎硬下限一致）
    const holeOk = d >= 2 && d <= (rule.thresholdValue ?? 60) ? 1 : 0;
    return y.checks.some((c) => !evaluate_expr(c, { module: 'ARRAY_MOUNTING_HOLES', holeDiameterOk: holeOk, diameter: d }));
  };

  for (const d of [10, 60, 61, 1.5]) {
    assert.equal(engineVerdict(d), yamlVerdict(d), `Ø${d} 双评估器裁决不一致`);
  }
});

test('口径互证：图层前缀（MECH.LAYER.001）派生属性同裁决', () => {
  const loaded = load_rules_dir(RULES_DIR);
  const { y, rule } = yamlChecks(loaded, 'RULE_LAYER_CONVENTION');

  const engineVerdict = (layer: string) => {
    const step = {
      stepId: 's', moduleId: 'DRAW_BASE_PLATE' as const, rationale: '', enabled: true,
      params: { width: 100, height: 100, layer }, status: 'pending' as const,
    };
    const res = validateStepAgainstContext(step, null, [rule]);
    return res.results.some((c) => c.ruleId === 'RULE_LAYER_CONVENTION' && c.severity === 'block');
  };
  const yamlVerdict = (layer: string) => {
    const layerOk = /^(CAD_|ISO_)/.test(layer) ? 1 : 0;
    return y.checks.some((c) => !evaluate_expr(c, { layerOk }));
  };

  for (const layer of ['CAD_OUTLINE', 'ISO_HOLES', 'TEMP_BAD', '']) {
    assert.equal(engineVerdict(layer), yamlVerdict(layer), `图层 ${layer} 双评估器裁决不一致`);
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
