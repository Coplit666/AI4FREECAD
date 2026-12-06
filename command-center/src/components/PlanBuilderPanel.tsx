import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Plus,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { CAD_PRESETS } from '../core/cadCatalog';
import {
  SKELETON_EDIT_TEMPLATES,
  SKELETON_MISS_HINTS,
  SKELETON_TEMPLATE_EXAMPLES,
} from '../server/skeletonCorpus';
import { stripSeqNumber } from '../core/planLinks';
import {
  CadModuleDefinition,
  CadModuleId,
  CadPreset,
  PlanStep,
  RuleCheckResult,
} from '../core/cadTypes';

/** A2-1：卡片/区块标题/chip/次级按钮的复用类名（与 App、CadViewport 同一套 slate 口径） */
const CARD = 'bg-white border border-slate-200 rounded-xl';
const SECTION_HEAD = 'font-display text-sm font-semibold text-slate-900';
const CHIP =
  'px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap';
const BTN_GHOST =
  'px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-md whitespace-nowrap shrink-0 inline-flex items-center gap-1';

/** A1-4：计划来源徽标——"零 LLM 与否"必须在解析结果卡上一眼可见 */
const SOURCE_BADGE: Record<
  'preset' | 'skeleton' | 'edit' | 'llm',
  { label: string; cls: string }
> = {
  preset: { label: '工程预设', cls: 'bg-slate-100 text-slate-700 border-slate-300' },
  skeleton: {
    label: '骨架直出 · 零 LLM',
    cls: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  },
  edit: {
    label: '确定性编辑 · 零 LLM',
    cls: 'bg-blue-50 text-blue-800 border-blue-300',
  },
  llm: { label: 'LLM 兜底', cls: 'bg-amber-50 text-amber-800 border-amber-300' },
};

interface PlanBuilderPanelProps {
  prompt: string;
  onPromptChange: (val: string) => void;
  intentSummary: string | null;
  /** 本次计划是否走了骨架直出；null = 骨架命中或尚未规划，字符串 = miss 原因（G4 引导卡） */
  skeletonMiss: string | null;
  isGenerating: boolean;
  aiError: string | null;
  onGeneratePlan: () => void;
  onLoadPreset: (preset: CadPreset) => void;
  steps: PlanStep[];
  catalog: CadModuleDefinition[];
  stepStatuses: Record<string, 'validated' | 'blocked'>;
  checksByStep: Record<string, RuleCheckResult[]>;
  executedStepIds: string[];
  totalBlocks: number;
  totalWarnings: number;
  onUpdateParam: (stepId: string, key: string, value: string | number) => void;
  onToggleStepEnabled: (stepId: string) => void;
  onMoveStep: (stepId: string, direction: 'up' | 'down') => void;
  onRemoveStep: (stepId: string) => void;
  onAddModule: (moduleId: CadModuleId) => void;
  /** K3：确定性编辑被拒（原因 + 候选池名） */
  editRefusal?: { reason: string; message: string; candidates: string[] } | null;
  onDismissEditRefusal?: () => void;
  /** K3：刚被编辑改动的步骤（短暂高亮） */
  highlightStepIds?: string[];
  /** A1-4：当前计划来源（解析结果卡徽标口径）；null = 来源不可考（如恢复会话） */
  planSource?: 'preset' | 'skeleton' | 'edit' | 'llm' | null;
}

export const PlanBuilderPanel: React.FC<PlanBuilderPanelProps> = ({
  prompt,
  onPromptChange,
  intentSummary,
  skeletonMiss,
  isGenerating,
  aiError,
  onGeneratePlan,
  onLoadPreset,
  steps,
  catalog,
  stepStatuses,
  checksByStep,
  executedStepIds,
  totalBlocks,
  totalWarnings,
  onUpdateParam,
  onToggleStepEnabled,
  onMoveStep,
  onRemoveStep,
  onAddModule,
  editRefusal,
  onDismissEditRefusal,
  highlightStepIds,
  planSource = null,
}) => {
  const [selectedAddModule, setSelectedAddModule] = useState<CadModuleId>('DRAW_PROCESS_TANK');
  /** A1-5：步骤折叠态（blocked / 刚被编辑改动的步骤强制展开） */
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const allCollapsed = steps.length > 0 && steps.every((s) => collapsed[s.stepId]);

  /** K3：编辑模板锚定的构筑物名（取计划里第一个池，去掉 ① 编号） */
  const firstTankName = useMemo(() => {
    const tank = steps.find(
      (s) => s.moduleId === 'DRAW_PROCESS_TANK' || s.moduleId === 'DRAW_ROUND_TANK'
    );
    return tank ? stripSeqNumber(String(tank.params.label ?? '')) : '';
  }, [steps]);

  // F3 重复步检测：与更早步骤的模块+参数完全一致 → 幻觉标记（badge 由步骤卡片渲染）
  const duplicateOf = useMemo(() => {
    const m = new Map<string, number>();
    const firstByKey = new Map<string, number>();
    steps.forEach((s, i) => {
      const k = `${s.moduleId}::${JSON.stringify(s.params)}`;
      const first = firstByKey.get(k);
      if (first === undefined) firstByKey.set(k, i);
      else m.set(s.stepId, first);
    });
    return m;
  }, [steps]);

  const getModuleDef = (moduleId: CadModuleId) =>
    catalog.find((m) => m.id === moduleId);

  return (
    <aside
      aria-label="自然语言指令与执行计划编排"
      className="w-full lg:w-[460px] xl:w-[500px] shrink-0 flex flex-col gap-5"
    >
      {/* Natural Language Requirement & AI Planner Box */}
      <section className={`${CARD} p-4 flex flex-col gap-3.5`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className={SECTION_HEAD}>01. 自然语言需求解析</h2>
          <span className="text-xs text-slate-500">AI 仅生成结构化计划</span>
        </div>

        {/* Presets */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">工程预设样例</span>
          <div className="flex flex-wrap gap-1.5">
            {CAD_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onLoadPreset(preset)}
                className={`${CHIP} text-slate-700 bg-slate-100 hover:bg-slate-200 border-transparent`}
              >
                {preset.title}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="cad-nl-input" className="text-xs font-medium text-slate-700">
            CAD 设计意图描述
          </label>
          <textarea
            id="cad-nl-input"
            rows={3}
            value={prompt}
            onChange={(e) => onPromptChange(e.target.value)}
            placeholder="例如：调节池→中和反应池→混凝沉淀池→水解酸化池→接触氧化池→二沉池→排放口 的化工废水处理流程..."
            className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 resize-y"
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            工具选型与参数映射由 LLM 完成，几何生成受确定性规则约束
          </p>
          <button
            type="button"
            disabled={isGenerating || prompt.trim().length === 0}
            onClick={onGeneratePlan}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 rounded-lg transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {isGenerating ? '正在解析规划...' : '生成执行计划'}
          </button>
        </div>

        {aiError && (
          <div
            role="alert"
            className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 leading-relaxed"
          >
            {aiError}
          </div>
        )}

        {/* A1-4：解析结果卡 = 意图摘要 + 来源徽标 +（仅 miss 时）模板句式 chip，合并掉原来两张卡 */}
        {intentSummary && !aiError && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 leading-relaxed flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">解析结果</span>
              {planSource && (
                <span
                  className={`px-2 py-0.5 text-[11px] font-medium rounded border whitespace-nowrap ${SOURCE_BADGE[planSource].cls}`}
                >
                  {SOURCE_BADGE[planSource].label}
                </span>
              )}
            </div>
            <p>{intentSummary}</p>
            {skeletonMiss && (
              <>
                <p className="text-amber-800">
                  <span className="font-semibold">未命中确定性骨架</span>
                  （{SKELETON_MISS_HINTS[skeletonMiss] ?? skeletonMiss}），本计划由 LLM 兜底生成。
                  改用模板句式可零等待、零幻觉直出：
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {SKELETON_TEMPLATE_EXAMPLES.map((t) => (
                    <button
                      key={t.label}
                      type="button"
                      onClick={() => onPromptChange(t.prompt)}
                      className={`${CHIP} text-amber-800 bg-white border-amber-300 hover:bg-amber-100`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* K3 编辑被拒卡：计划不动，给原因与候选（目标不存在时候选可点击填入提示词） */}
        {editRefusal && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 flex flex-col gap-2">
            <p className="leading-relaxed">
              <span className="font-semibold">确定性编辑被拒</span>（{editRefusal.reason}）：
              {editRefusal.message}
            </p>
            {editRefusal.candidates.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-red-700">计划里的构筑物：</span>
                {editRefusal.reason === 'target-not-found'
                  ? editRefusal.candidates.map((name) => (
                      <button
                        key={name}
                        type="button"
                        onClick={() => onPromptChange(`把${name}的宽度改成 8000`)}
                        className="px-2 py-1 text-xs font-medium text-red-800 bg-white border border-red-300 hover:bg-red-100 rounded-md transition-colors whitespace-nowrap"
                      >
                        {name}
                      </button>
                    ))
                  : editRefusal.candidates.map((name) => (
                      <span
                        key={name}
                        className="px-2 py-1 text-xs font-medium text-red-800 bg-white border border-red-200 rounded-md whitespace-nowrap"
                      >
                        {name}
                      </span>
                    ))}
              </div>
            )}
            {onDismissEditRefusal && (
              <button
                type="button"
                onClick={onDismissEditRefusal}
                className="self-start text-xs underline"
              >
                知道了
              </button>
            )}
          </div>
        )}

        {/* K3 编辑引导卡：有计划时才显示（编辑 = 改计划，不改图）；A1-4 改成默认收起的 details */}
        {steps.length > 0 && firstTankName && (
          <details className="group bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-800">
            <summary className="px-3 py-2 cursor-pointer list-none flex items-center justify-between gap-2">
              <span className="font-semibold">确定性编辑句式 · 零 LLM（改计划不改图）</span>
              <ChevronDown className="w-3.5 h-3.5 shrink-0 text-blue-600 transition-transform group-open:rotate-180" />
            </summary>
            <div className="px-3 pb-3 flex flex-col gap-2">
              <p className="leading-relaxed">
                点模板填入提示词，再点「生成执行计划」。
              </p>
              <div className="flex flex-wrap gap-1.5">
                {SKELETON_EDIT_TEMPLATES.map((t) => (
                  <button
                    key={t.label}
                    type="button"
                    onClick={() => onPromptChange(t.prompt(firstTankName))}
                    className={`${CHIP} text-blue-800 bg-white border-blue-300 hover:bg-blue-100`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          </details>
        )}
      </section>

      {/* Deterministic Execution Plan Sequence */}
      <section className={`${CARD} p-4 flex flex-col gap-3.5`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={SECTION_HEAD}>02. 模块化执行计划</h2>
          <div className="flex items-center gap-2 text-xs tabular-nums">
            <span className="text-slate-600">共 {steps.length} 步</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className={totalBlocks > 0 ? 'text-red-600 font-semibold' : 'text-emerald-700 font-medium'}>
              拦截 {totalBlocks}
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className={totalWarnings > 0 ? 'text-amber-700 font-medium' : 'text-slate-500'}>
              告警 {totalWarnings}
            </span>
            {steps.length > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-300">·</span>
                <button
                  type="button"
                  onClick={() => {
                    const next: Record<string, boolean> = {};
                    if (!allCollapsed) steps.forEach((s) => (next[s.stepId] = true));
                    setCollapsed(next);
                  }}
                  className="font-medium text-slate-500 hover:text-slate-900 whitespace-nowrap"
                >
                  {allCollapsed ? '全部展开' : '全部折叠'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Manual Module Insertion */}
        <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
          <label htmlFor="manual-module-select" className="sr-only">
            选择要手动添加的 CAD 操作模块
          </label>
          <select
            id="manual-module-select"
            value={selectedAddModule}
            onChange={(e) => setSelectedAddModule(e.target.value as CadModuleId)}
            className="flex-1 min-w-0 px-2.5 py-1.5 text-xs text-slate-800 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          >
            {catalog.map((mod) => (
              <option key={mod.id} value={mod.id}>
                {mod.name} ({mod.id})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onAddModule(selectedAddModule)}
            className={BTN_GHOST}
          >
            <Plus className="w-3.5 h-3.5" />
            添加模块
          </button>
        </div>

        {/* Steps List */}
        {steps.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            执行计划为空。请点击上方工程预设、输入自然语言需求，或手动添加 CAD 模块。
          </div>
        ) : (
          <ol className="flex flex-col gap-3">
            {steps.map((step, index) => {
              const def = getModuleDef(step.moduleId);
              const checks = checksByStep[step.stepId] || [];
              const status = stepStatuses[step.stepId] || 'validated';
              const isExecuted = executedStepIds.includes(step.stepId);
              const blockCheck = checks.find((c) => c.severity === 'block');
              const warnCheck = checks.find((c) => c.severity === 'warn');
              // A1-5：折叠只收参数与理由；被拦截或刚被编辑改动的步骤强制展开（看原因优先）
              const isCollapsed =
                !!collapsed[step.stepId] &&
                status !== 'blocked' &&
                !highlightStepIds?.includes(step.stepId);

              return (
                <li
                  key={step.stepId}
                  id={`plan-step-el-${step.stepId}`}
                  data-testid={`plan-step-${index}`}
                  className={`border rounded-lg p-3 transition-colors ${
                    highlightStepIds?.includes(step.stepId)
                      ? 'bg-blue-50 border-blue-400 ring-2 ring-blue-300'
                      : !step.enabled
                      ? 'bg-slate-50 border-slate-200 opacity-65'
                      : status === 'blocked'
                      ? 'bg-red-50/30 border-red-300'
                      : isExecuted
                      ? 'bg-emerald-50/20 border-emerald-300'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  {/* Step Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={step.enabled}
                        onChange={() => onToggleStepEnabled(step.stepId)}
                        aria-label={`启用步骤 ${index + 1} ${def?.name || step.moduleId}`}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums">
                            {String(index + 1).padStart(2, '0')}.
                          </span>
                          <span className="text-sm font-semibold text-slate-900">
                            {def?.name || step.moduleId}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {step.moduleId}
                          </span>
                          {duplicateOf.get(step.stepId) !== undefined && (
                            <span
                              className="font-mono text-[11px] font-semibold text-amber-700 bg-amber-100 border border-amber-300 rounded px-1 py-px whitespace-nowrap"
                              title="与先前步骤的模块与参数完全一致——多为模型幻觉输出，建议直接删除"
                            >
                              与第 {(duplicateOf.get(step.stepId) ?? 0) + 1} 步重复
                            </span>
                          )}
                        </div>
                        {!isCollapsed && (
                          <p className="mt-0.5 text-xs text-slate-600 leading-snug">
                            {step.rationale}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsed((prev) => ({
                            ...prev,
                            [step.stepId]: !prev[step.stepId],
                          }))
                        }
                        aria-expanded={!isCollapsed}
                        aria-label={`${isCollapsed ? '展开' : '折叠'}步骤 ${index + 1} ${
                          def?.name || step.moduleId
                        }`}
                        className="p-1 text-slate-400 hover:text-slate-900 rounded"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => onMoveStep(step.stepId, 'up')}
                        aria-label={`上移步骤 ${index + 1} ${def?.name || step.moduleId}`}
                        className="p-1 text-slate-500 hover:text-slate-900 disabled:opacity-30 rounded"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={index === steps.length - 1}
                        onClick={() => onMoveStep(step.stepId, 'down')}
                        aria-label={`下移步骤 ${index + 1} ${def?.name || step.moduleId}`}
                        className="p-1 text-slate-500 hover:text-slate-900 disabled:opacity-30 rounded"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveStep(step.stepId)}
                        aria-label={`删除步骤 ${index + 1} ${def?.name || step.moduleId}`}
                        className="p-1 text-slate-400 hover:text-red-600 rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Configurable Parameters Grid */}
                  {!isCollapsed && def && def.parameters.length > 0 && (
                    <div className="mt-2.5 pt-2.5 border-t border-slate-100 grid grid-cols-2 gap-2">
                      {def.parameters.map((param) => {
                        const inputId = `${step.stepId}-${param.key}`;
                        const value = step.params[param.key] ?? param.defaultValue;
                        return (
                          <div key={param.key} className="flex flex-col gap-1">
                            <label
                              htmlFor={inputId}
                              className="text-[11px] font-medium text-slate-600 flex items-center justify-between gap-1"
                            >
                              <span className="truncate">{param.label}</span>
                              {param.unit && (
                                <span className="font-mono text-slate-400 shrink-0">
                                  {param.unit}
                                </span>
                              )}
                            </label>
                            {param.type === 'select' && param.options ? (
                              <select
                                id={inputId}
                                value={String(value)}
                                disabled={!step.enabled}
                                onChange={(e) =>
                                  onUpdateParam(step.stepId, param.key, e.target.value)
                                }
                                className="px-2 py-1 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                              >
                                {param.options.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>
                            ) : param.type === 'number' ? (
                              <input
                                id={inputId}
                                type="number"
                                step={param.step ?? 1}
                                value={value}
                                disabled={!step.enabled}
                                onChange={(e) =>
                                  onUpdateParam(
                                    step.stepId,
                                    param.key,
                                    e.target.value === '' ? 0 : Number(e.target.value)
                                  )
                                }
                                className="px-2 py-1 text-xs font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                              />
                            ) : (
                              <input
                                id={inputId}
                                type="text"
                                value={String(value)}
                                disabled={!step.enabled}
                                onChange={(e) =>
                                  onUpdateParam(step.stepId, param.key, e.target.value)
                                }
                                className="px-2 py-1 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Deterministic Rule Verdict & Quick Fix */}
                  <div className="mt-2.5 pt-2 border-t border-slate-100 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      {status === 'blocked' && blockCheck ? (
                        <span className="inline-flex items-center gap-1.5 text-red-700 font-medium">
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>规则拦截：{blockCheck.ruleName}</span>
                        </span>
                      ) : isExecuted ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>已确定性执行</span>
                        </span>
                      ) : warnCheck ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>规则告警：{warnCheck.ruleName}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-slate-600">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>规则校验通过 · 待执行</span>
                        </span>
                      )}

                      {(blockCheck?.suggestedValue !== undefined && blockCheck?.field) && (
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateParam(
                              step.stepId,
                              blockCheck.field!,
                              blockCheck.suggestedValue!
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-800 whitespace-nowrap shrink-0"
                        >
                          <Wrench className="w-3 h-3" />
                          修正为 {blockCheck.suggestedValue}
                        </button>
                      )}
                    </div>

                    {(blockCheck || warnCheck) && (
                      <p className="text-[11px] text-slate-600 leading-relaxed">
                        {(blockCheck || warnCheck)?.message}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </aside>
  );
};
