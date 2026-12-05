import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAN_DIRTY_NOTICE,
  nextDocAfterPlanEdit,
  shouldAnnouncePlanDirty,
} from './planEditState';
import { CadDocumentState } from './cadTypes';

function doc(executed: string[]): CadDocumentState {
  return {
    layers: [{ name: 'CAD_TANK', color: '#10B981', lineType: 'CONTINUOUS', visible: true }],
    entities: [
      {
        id: 'tank_1',
        kind: 'plate',
        layer: 'CAD_TANK',
        x: -3000,
        y: -2000,
        width: 6000,
        height: 4000,
        cornerRadius: 0,
        sourceStepId: 's1',
      },
    ],
    commandLog: [
      {
        id: 'cmd_1',
        stepId: 's1',
        moduleId: 'DRAW_PROCESS_TANK',
        lispCommand: '(command)',
        summary: '池体框',
        executedAt: '2026-12-05T00:00:00Z',
      },
    ],
    executedStepIds: executed,
  };
}

test('计划变动只摘执行标记：实体/图层/指令日志原样保留（改前基线）', () => {
  const before = doc(['s1', 's2']);
  const after = nextDocAfterPlanEdit(before);
  assert.deepEqual(after.executedStepIds, []);
  assert.equal(after.entities, before.entities);
  assert.equal(after.layers, before.layers);
  assert.equal(after.commandLog, before.commandLog);
  // 原对象不被就地改写
  assert.deepEqual(before.executedStepIds, ['s1', 's2']);
});

test('无已执行步骤时不动图纸（避免无谓重渲染）', () => {
  const before = doc([]);
  assert.equal(nextDocAfterPlanEdit(before), before);
});

test('脏态横幅只在"刚从未脏转脏且确有产物"时提示一次', () => {
  assert.equal(shouldAnnouncePlanDirty(false, 3), true);
  assert.equal(shouldAnnouncePlanDirty(true, 3), false);
  assert.equal(shouldAnnouncePlanDirty(false, 0), false);
  assert.match(PLAN_DIRTY_NOTICE, /改前基线/);
  assert.match(PLAN_DIRTY_NOTICE, /改图单/);
});
