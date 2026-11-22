import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeletonPlan } from './skeletonParser';
import { SKELETON_CORPUS } from './skeletonCorpus';
import { INITIAL_CAD_MODULES } from '../core/cadCatalog';

/** M-G/G1 黄金语料库 runner：语料即规格，逐条回归 parseSkeletonPlan。
 *  正例钉 moduleId + params + enabled（rationale/intentSummary 属展示文本不比对，
 *  但 intentSummary 必须明示"确定性解析"来源）；负例钉 null（干净回退 LLM）。 */

const KNOWN_MODULE_IDS = new Set<string>(INITIAL_CAD_MODULES.map((m) => m.id));

test('语料库自检：id 唯一、moduleId 全在引擎词汇表内、null 期望只出现在 negative 桶', () => {
  const seen = new Set<string>();
  for (const c of SKELETON_CORPUS) {
    assert.ok(!seen.has(c.id), `语料 id 重复：${c.id}`);
    seen.add(c.id);
    if (c.expect === null) {
      assert.equal(c.category, 'negative', `${c.id}: null 期望的用例必须归 negative 桶`);
    } else {
      assert.notEqual(c.category, 'negative', `${c.id}: 非 negative 桶不允许 null 期望`);
      for (const s of c.expect) {
        assert.ok(
          KNOWN_MODULE_IDS.has(s.moduleId),
          `${c.id}: moduleId ${s.moduleId} 不在引擎词汇表（catalog 漂移？）`
        );
      }
    }
  }
});

for (const c of SKELETON_CORPUS) {
  test(`语料 ${c.id}［${c.category}］${c.note ?? ''}`, () => {
    const plan = parseSkeletonPlan(c.prompt);
    if (c.expect === null) {
      assert.equal(plan, null, `${c.id}: 期望回退 LLM（null），实际直出了计划`);
      return;
    }
    assert.ok(plan, `${c.id}: 期望骨架直出，实际返回 null（回退了 LLM）`);
    assert.ok(
      plan.intentSummary.startsWith('确定性解析（零 LLM 调用）'),
      `${c.id}: intentSummary 必须明示确定性来源`
    );
    assert.equal(
      plan.steps.length,
      c.expect.length,
      `${c.id}: 步数不符（期望 ${c.expect.length}，实际 ${plan.steps.length}）`
    );
    c.expect.forEach((exp, i) => {
      const step = plan.steps[i];
      assert.equal(step.moduleId, exp.moduleId, `${c.id} 第${i + 1}步模块不符`);
      assert.equal(step.enabled, true, `${c.id} 第${i + 1}步应启用`);
      assert.deepEqual(step.params, exp.params, `${c.id} 第${i + 1}步参数不符`);
    });
  });
}
