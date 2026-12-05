/**
 * planEditState —— 计划变动与图纸基线解耦的纯策略（M-K/K0-2）。
 *
 * 背景：改参数/启停/移步/删步原来一律 setDoc(初始态)——后果有二：
 * ① 下一条审计记录的 snapshotBefore 恒为空图，改图单退化成"出图清单"；
 * ② 审计链的"改后 = 前一条的改前"重建会把历史改写成"零实体变化"。
 *
 * 新口径：计划变动只摘执行标记（executedStepIds 清空），**实体与指令日志保留**——
 * 视口继续显示上次提交的图纸，作为下一次全量执行的改前基线。全量执行本就从空图
 * 重建整个计划（计划是唯一配方），所以基线保留不影响产物确定性；单步执行在
 * planDirty 时改为从空图起步，避免把新计划的第一步叠进旧图造成重复实体。
 */

import { CadDocumentState } from './cadTypes';

/** 计划变动横幅（首次从"已执行"转入 dirty 时提示一次）。 */
export const PLAN_DIRTY_NOTICE =
  '计划已变动：视口保留上次提交的图纸作为改前基线；重新执行后改图单将给出真实差异，单步执行将从空图重建。';

/** 是否需要提示：之前不脏（刚从已执行态转脏）且确有已提交产物时才提示。 */
export function shouldAnnouncePlanDirty(wasDirty: boolean, executedCount: number): boolean {
  return !wasDirty && executedCount > 0;
}

/** 计划变动后的图纸状态：只摘执行标记，实体/图层/指令日志原样保留（改前基线）。 */
export function nextDocAfterPlanEdit(doc: CadDocumentState): CadDocumentState {
  if (doc.executedStepIds.length === 0) return doc;
  return { ...doc, executedStepIds: [] };
}
