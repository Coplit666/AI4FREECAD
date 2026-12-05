import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeletonEdit } from './skeletonEditor';
import { parseSkeletonPlan } from './skeletonParser';
import {
  SKELETON_EDIT_CORPUS,
  type EditCorpusCase,
  type EditExpect,
  type EditStepSpec,
} from './skeletonEditCorpus';
import { INITIAL_CAD_MODULES } from '../core/cadCatalog';
import { PlanStep } from '../core/cadTypes';

/** M-K/K1 编辑语料 runner：语料即规格。
 *  applied 钉 stepId + moduleId + params（未动步骤必须保持 stepId，重连与编号顺延一并钉住）；
 *  refused 钉 reason（+ 候选）；null 钉"非编辑句式"；
 *  另：所有编辑句式都不得被创建骨架直出（反查 parseSkeletonPlan）。 */

const KNOWN_MODULE_IDS = new Set<string>(INITIAL_CAD_MODULES.map((m) => m.id));

function expectedSteps(base: PlanStep[], expect: Extract<EditExpect, { kind: 'applied' }>): EditStepSpec[] {
  const overrides = expect.overrides ?? {};
  const remove = new Set(expect.remove ?? []);
  const kept = base
    .filter((s) => !remove.has(s.stepId))
    .map((s) => ({
      stepId: s.stepId,
      moduleId: s.moduleId,
      params: { ...s.params, ...(overrides[s.stepId] ?? {}) },
    }));
  if (!expect.insertAfter) return kept;
  const at = kept.findIndex((s) => s.stepId === expect.insertAfter!.after);
  assert.ok(at >= 0, `insertAfter 锚点不存在：${expect.insertAfter.after}`);
  return [...kept.slice(0, at + 1), ...expect.insertAfter.steps, ...kept.slice(at + 1)];
}

test('编辑语料自检：id 唯一、moduleId 全在引擎词汇表内', () => {
  const seen = new Set<string>();
  for (const c of SKELETON_EDIT_CORPUS) {
    assert.ok(!seen.has(c.id), `语料 id 重复：${c.id}`);
    seen.add(c.id);
    for (const s of c.base) {
      assert.ok(KNOWN_MODULE_IDS.has(s.moduleId), `${c.id}: 基础计划 moduleId ${s.moduleId} 不在词汇表`);
    }
    if (c.expect.kind === 'applied') {
      for (const s of c.expect.insertAfter?.steps ?? []) {
        assert.ok(KNOWN_MODULE_IDS.has(s.moduleId), `${c.id}: 插入步 moduleId ${s.moduleId} 不在词汇表`);
      }
    }
  }
});

for (const c of SKELETON_EDIT_CORPUS) {
  test(`编辑语料 ${c.id}：${c.note}`, () => {
    const result = parseSkeletonEdit(c.prompt, c.base);

    if (c.expect.kind === 'null') {
      assert.equal(result, null, `${c.id}: 非编辑句式应返回 null`);
      return;
    }

    // 编辑句式不得被创建骨架当成创建请求直出
    assert.equal(parseSkeletonPlan(c.prompt), null, `${c.id}: 编辑句式被创建骨架直出了`);

    assert.ok(result, `${c.id}: 期望编辑裁决，实际返回 null（走了创建/LLM）`);
    if (c.expect.kind === 'refused') {
      assert.equal(result.applied, false, `${c.id}: 期望拒绝，实际应用了编辑`);
      if (result.applied) return;
      assert.equal(result.reason, c.expect.reason, `${c.id}: 拒绝原因不符`);
      if (c.expect.candidates) {
        assert.deepEqual(result.candidates, c.expect.candidates, `${c.id}: 候选池名不符`);
      }
      return;
    }

    assert.equal(result.applied, true, `${c.id}: 期望应用编辑，实际被拒（${result.applied ? '' : result.reason}）`);
    if (!result.applied) return;
    const exp = c.expect;

    const want = expectedSteps(c.base, exp);
    assert.deepEqual(
      result.steps.map((s) => ({ stepId: s.stepId, moduleId: s.moduleId, params: s.params })),
      want,
      `${c.id}: 编辑后计划不符`
    );
    assert.ok(result.steps.every((s) => s.enabled), `${c.id}: 编辑不得改变启用状态`);
    assert.ok(result.summary.startsWith('确定性编辑（零 LLM 调用）'), `${c.id}: 摘要须明示确定性来源`);
    assert.ok(result.changedStepIds.length > 0, `${c.id}: 应给出被改步骤 id`);
    if (exp.warnings !== undefined) {
      assert.equal(result.warnings.length, exp.warnings, `${c.id}: 告警条数不符`);
    }
    if (exp.warningMatch) {
      assert.ok(
        result.warnings.some((w) => w.includes(exp.warningMatch!)),
        `${c.id}: 告警未点名（${exp.warningMatch}）`
      );
    }
    if (exp.opKinds) {
      assert.deepEqual(
        [...new Set(result.ops.map((o) => o.kind))].sort(),
        [...new Set(exp.opKinds)].sort(),
        `${c.id}: 操作类型不符`
      );
    }
  });
}

test('编辑不改动入参计划（纯函数：调用方计划原样保留）', () => {
  const c: EditCorpusCase = SKELETON_EDIT_CORPUS.find((x) => x.id === 'K1-01')!;
  const before = JSON.stringify(c.base);
  parseSkeletonEdit(c.prompt, c.base);
  assert.equal(JSON.stringify(c.base), before);
});
