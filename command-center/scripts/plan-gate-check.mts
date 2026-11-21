/* 临时演示：把 qwen3.5-9b 生成的真实计划喂给确定性门禁（fail-closed 验证） */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  createInitialDocumentState,
  executeFullPlan,
  validatePlanDeterministically,
} from '../src/core/deterministicEngine';
import { INITIAL_DETERMINISTIC_RULES } from '../src/core/cadCatalog';

const plan = JSON.parse(readFileSync(process.argv[2] ?? '../_demo/cc-e2e/qwen.plan.json', 'utf8'));
const steps = (plan.steps ?? []).map((s: Record<string, unknown>, i: number) => ({
  ...(s as object),
  stepId: `step_${i}`,
  status: 'pending' as const,
}));
console.log('LLM 计划步骤:', steps.map((s: { moduleId: string }) => s.moduleId).join(' → '));

const validation = validatePlanDeterministically(steps, INITIAL_DETERMINISTIC_RULES, createInitialDocumentState());
console.log('门禁预检: blocked', validation.totalBlocks, '项 / warn', validation.totalWarnings, '项');

const run = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
if (run.blockedStepId) {
  const idx = steps.findIndex((s: { stepId: string }) => s.stepId === run.blockedStepId);
  const checks = run.checksByStep[run.blockedStepId] ?? [];
  const block = checks.find((c) => c.severity === 'block');
  console.log(`判定: 第 ${idx + 1} 步 (${steps[idx].moduleId}) 被拦截 → 零落图`);
  console.log('拦截原因:', block?.message ?? '(见报告)');
} else {
  console.log('判定: 全部执行，实体', run.nextDoc.entities.length, '个');
}

// 无论拦截与否，导出该计划经门禁后的图纸状态 IR（空 = 无产物）
const ir = {
  schema: 'ai4cad.deterministic.ir/v1',
  layers: run.nextDoc.layers,
  entities: run.nextDoc.entities,
  commandCount: run.nextDoc.commandLog.length,
};
writeFileSync('../_demo/cc-e2e/qwen.plan.ir.json', JSON.stringify(ir, null, 2));
console.log('IR 已导出: qwen.plan.ir.json | 实体', ir.entities.length, '个');
