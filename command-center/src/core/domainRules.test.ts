import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORBIDDEN_TRANSITIONS,
  PROCESS_NODES,
  WATER_QUALITY_INDICATORS,
  inspectWaterQualityText,
  processNodeOf,
  processSequenceFullyRegistered,
  processSequenceLegal,
  validateProcessSequence,
  waterQualityVocabularyOk,
} from './domainRules';
import { INITIAL_DETERMINISTIC_RULES } from './cadCatalog';
import { createPlanStepFromModule } from './deterministicEngine';
import { PlanStep } from './cadTypes';

test('water quality vocabulary accepts registered indicators and aliases', () => {
  for (const text of [
    '进水 COD 800 → 出水 COD ≤ 80',
    '进水 BOD5 300 → 出水 BOD5 20',
    '进水 SS 500 → 出水 SS 30',
    '进水 NH3-N 40 → 出水氨氮 5',
    '进水 TN 60 → 出水总氮 20',
    '进水 TP 8 → 出水总磷 1',
    '进水 pH 7.5 → 出水 pH 7.0',
    '进水 CODMn 400 → 出水高锰酸盐指数 50',
  ]) {
    assert.equal(waterQualityVocabularyOk(text), true, text);
  }
});

test('water quality vocabulary blocks unregistered terms and suggests typos', () => {
  assert.equal(waterQualityVocabularyOk('进水 TOC 500 → 出水 TOC 100'), false);
  const found = inspectWaterQualityText('进水 C0D 800 → 出水 C0D 80');
  assert.deepEqual(found, [{ token: 'C0D', suggestion: 'CODcr' }]);
});

test('water quality vocabulary does not scan ordinary non-water-quality text', () => {
  assert.equal(waterQualityVocabularyOk('AI4CAD 控制台 CAD_ELEV 图层'), true);
  assert.equal(waterQualityVocabularyOk('构筑物 6000×4000，单位 mm'), true);
  assert.equal(waterQualityVocabularyOk('进水 COD 800 → 出水 COD ≤ 80；AI4CAD 备注，PLC 联动'), true);
});

test('water quality vocabulary tables have unique normalized aliases', () => {
  const seen = new Set<string>();
  for (const indicator of WATER_QUALITY_INDICATORS) {
    for (const alias of indicator.aliases) {
      const key = alias.toUpperCase().replace(/[_\s-]/g, '');
      assert.equal(seen.has(key), false, `alias collision: ${alias}`);
      seen.add(key);
    }
  }
});

test('process nodes normalize numbered preset labels', () => {
  assert.equal(processNodeOf('①调节池'), 'equalization');
  assert.equal(processNodeOf('②中和反应池'), 'neutralization');
  assert.equal(processNodeOf('④二沉池'), 'secondary_clarifier');
  assert.equal(processNodeOf('臭氧氧化池'), null);
});

test('process sequence accepts registered preset chain and rejects upstream reversal', () => {
  const valid = ['①调节池', '②中和反应池', '③混凝沉淀池', '④二沉池'];
  assert.equal(processSequenceLegal(valid), true);
  assert.equal(processSequenceFullyRegistered(valid), true);
  const illegal = ['①调节池', '②二沉池', '③水解酸化池'];
  assert.equal(processSequenceLegal(illegal), false);
  assert.equal(FORBIDDEN_TRANSITIONS.has('secondary_clarifier>hydrolysis'), true);
});

test('unknown process node or transition is review-only, not invented legality', () => {
  const unknownNode = ['①调节池', '②臭氧氧化池', '③二沉池'];
  assert.equal(processSequenceLegal(unknownNode), true);
  assert.equal(processSequenceFullyRegistered(unknownNode), false);
  const unknownEdge = ['①曝气沉砂池', '②混凝沉淀池'];
  assert.equal(processSequenceLegal(unknownEdge), true);
  assert.equal(processSequenceFullyRegistered(unknownEdge), false);
});

function sequenceSteps(labels: string[]): PlanStep[] {
  return labels.map((label, i) => createPlanStepFromModule('DRAW_PROCESS_TANK', `s${i}`, label, {
    width: 6000, height: 4000, label, labelHeight: 300, offsetX: i * 9000, offsetY: 0, layer: 'CAD_TANK',
  }));
}

test('plan-level sequence validator blocks forbidden edge and warns unknown coverage', () => {
  const illegal = validateProcessSequence(sequenceSteps(['调节池', '二沉池', '水解酸化池']), INITIAL_DETERMINISTIC_RULES);
  assert.ok(illegal.some((r) => r.ruleId === 'RULE_PROCESS_SEQUENCE' && r.severity === 'block'));

  const review = validateProcessSequence(sequenceSteps(['调节池', '臭氧氧化池', '二沉池']), INITIAL_DETERMINISTIC_RULES);
  assert.ok(review.some((r) => r.ruleId === 'RULE_PROCESS_SEQUENCE_REVIEW' && r.severity === 'warn'));
  assert.equal(review.some((r) => r.severity === 'block'), false);
});

test('process node aliases are unique after normalization', () => {
  const seen = new Set<string>();
  for (const node of PROCESS_NODES) {
    for (const alias of node.aliases) {
      const key = alias.replace(/\s+/g, '').toUpperCase();
      assert.equal(seen.has(key), false, `node alias collision: ${alias}`);
      seen.add(key);
    }
  }
});
