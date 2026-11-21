/* 跨栈端到端辅助脚本：把确定性引擎执行的图纸状态导出为 IR JSON（非仓库正式代码） */
import { writeFileSync } from 'node:fs';
import { createInitialDocumentState, executeFullPlan } from '../src/core/deterministicEngine';
import { CAD_PRESETS, INITIAL_DETERMINISTIC_RULES } from '../src/core/cadCatalog';

const presetIdx = Number(process.argv[2] ?? 0);
const outPath = process.argv[3] ?? '../_demo/cc-e2e/servo.ts-engine.ir.json';
const preset = CAD_PRESETS[presetIdx];
const steps = preset.steps.map((s, i) => ({ ...s, stepId: `step_${i}`, status: 'pending' as const }));
const run = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
if (run.blockedStepId) {
  console.error('preset unexpectedly blocked:', run.blockedStepId);
  process.exit(1);
}
const ir = {
  schema: 'ai4cad.deterministic.ir/v1',
  layers: run.nextDoc.layers,
  entities: run.nextDoc.entities,
  commandCount: run.nextDoc.commandLog.length,
};
writeFileSync(outPath, JSON.stringify(ir, null, 2));
console.log(`IR written: ${outPath} | entities=${ir.entities.length} layers=${ir.layers.length}`);
