import React from 'react';
import { RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { DeterministicRule, RuleSeverity } from '../core/cadTypes';

interface RulesEngineViewProps {
  rules: DeterministicRule[];
  totalBlocks: number;
  totalWarnings: number;
  planStepCount: number;
  onToggleRule: (ruleId: string) => void;
  onUpdateRuleSeverity: (ruleId: string, severity: RuleSeverity) => void;
  onUpdateRuleThreshold: (ruleId: string, value: number) => void;
  onResetRules: () => void;
}

export const RulesEngineView: React.FC<RulesEngineViewProps> = ({
  rules,
  totalBlocks,
  totalWarnings,
  planStepCount,
  onToggleRule,
  onUpdateRuleSeverity,
  onUpdateRuleThreshold,
  onResetRules,
}) => {
  const enabledCount = rules.filter((r) => r.enabled).length;

  return (
    <div className="max-w-[1280px] mx-auto px-6 py-6 flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            确定性规则引擎与安全门禁
          </h1>
          <p className="mt-1 text-sm text-slate-600 max-w-3xl">
            所有 AI 规划生成的执行计划或手动编排步骤，在真正写入 CAD 几何引擎前必须通过下列确定性规则校验。规则触发「阻断执行」时，任何指令都不会改变图纸状态。
          </p>
        </div>

        <button
          type="button"
          onClick={onResetRules}
          className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap inline-flex items-center gap-1.5"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          恢复默认工程规则
        </button>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs text-slate-500">已启用门禁规则</span>
          <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {enabledCount} / {rules.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs text-slate-500">当前计划步骤数</span>
          <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {planStepCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs text-slate-500">实时阻断项</span>
          <p
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              totalBlocks > 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {totalBlocks}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <span className="text-xs text-slate-500">实时告警项</span>
          <p
            className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
              totalWarnings > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {totalWarnings}
          </p>
        </div>
      </div>

      {/* Rules Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4 w-16">启用</th>
                <th className="py-3 px-4">规则名称与工程约束说明</th>
                <th className="py-3 px-4 w-32">类别</th>
                <th className="py-3 px-4 w-44">处置策略</th>
                <th className="py-3 px-4 w-56 text-right">可配置阈值</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {rules.map((rule) => {
                const toggleId = `rule-enable-${rule.id}`;
                const sevId = `rule-sev-${rule.id}`;
                const threshId = `rule-thresh-${rule.id}`;
                return (
                  <tr key={rule.id} className={rule.enabled ? 'bg-white' : 'bg-slate-50/70 opacity-70'}>
                    <td className="py-3.5 px-4 align-top">
                      <input
                        id={toggleId}
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={() => onToggleRule(rule.id)}
                        aria-label={`启用规则 ${rule.name}`}
                        className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                      />
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      <div className="flex items-center gap-2">
                        {rule.severity === 'block' ? (
                          <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                        ) : (
                          <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
                        )}
                        <label htmlFor={toggleId} className="font-semibold text-slate-900">
                          {rule.name}
                        </label>
                        <span className="font-mono text-xs text-slate-400">{rule.id}</span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                        {rule.description}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 align-top text-xs text-slate-600 whitespace-nowrap">
                      {rule.category}
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      <label htmlFor={sevId} className="sr-only">
                        {rule.name} 处置策略
                      </label>
                      <select
                        id={sevId}
                        value={rule.severity}
                        disabled={!rule.enabled}
                        onChange={(e) =>
                          onUpdateRuleSeverity(rule.id, e.target.value as RuleSeverity)
                        }
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                      >
                        <option value="block">阻断执行 (Block)</option>
                        <option value="warn">仅告警 (Warn)</option>
                      </select>
                    </td>
                    <td className="py-3.5 px-4 align-top text-right">
                      {rule.thresholdValue !== undefined ? (
                        <div className="inline-flex items-center justify-end gap-2">
                          <label htmlFor={threshId} className="text-xs text-slate-600 whitespace-nowrap">
                            {rule.thresholdLabel}
                          </label>
                          <input
                            id={threshId}
                            type="number"
                            min={rule.thresholdMin}
                            max={rule.thresholdMax}
                            step={rule.thresholdStep ?? 1}
                            disabled={!rule.enabled}
                            value={rule.thresholdValue}
                            onChange={(e) =>
                              onUpdateRuleThreshold(
                                rule.id,
                                e.target.value === '' ? 0 : Number(e.target.value)
                              )
                            }
                            className="w-20 px-2 py-1 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
                          />
                          <span className="text-xs font-mono text-slate-500">
                            {rule.thresholdUnit}
                          </span>
                        </div>
                      ) : rule.stringPrefix ? (
                        <span className="text-xs font-mono text-slate-600">
                          前缀 {rule.stringPrefix}* / ISO_*
                        </span>
                      ) : (
                        <span className="text-xs text-slate-500">几何拓扑自动计算</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
