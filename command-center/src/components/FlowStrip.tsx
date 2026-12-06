import React from 'react';
import {
  ChevronRight,
  FileDown,
  FileText,
  Layers,
  ListChecks,
  Play,
  ShieldCheck,
} from 'lucide-react';

/** 链路段落语气：idle 未到 / done 已就绪 / warn 需注意 / block 被门禁拦下 */
type FlowTone = 'idle' | 'done' | 'warn' | 'block';

interface FlowSegment {
  key: string;
  title: string;
  detail: string;
  tone: FlowTone;
  Icon: React.ComponentType<{ className?: string }>;
}

interface FlowStripProps {
  prompt: string;
  stepCount: number;
  enabledStepCount: number;
  totalBlocks: number;
  totalWarnings: number;
  executedStepCount: number;
  entityCount: number;
  layerCount: number;
  /** 计划已改、视口仍是上次提交图纸（改前基线） */
  planDirty: boolean;
}

const TONE_CLASS: Record<FlowTone, { box: string; icon: string; detail: string }> = {
  idle: {
    box: 'border-slate-200 bg-slate-50',
    icon: 'text-slate-400',
    detail: 'text-slate-500',
  },
  done: {
    box: 'border-emerald-200 bg-emerald-50/60',
    icon: 'text-emerald-600',
    detail: 'text-emerald-800',
  },
  warn: {
    box: 'border-amber-300 bg-amber-50',
    icon: 'text-amber-600',
    detail: 'text-amber-900',
  },
  block: {
    box: 'border-red-300 bg-red-50',
    icon: 'text-red-600',
    detail: 'text-red-900',
  },
};

/**
 * 出图链路流程条：输入 → 计划 → 门禁 → 执行 → 图纸 → 导出。
 * 全部为派生量（无自身状态）——它只把 App 已有的状态摊平成一条可读的链路，
 * 不参与任何执行/门禁判定。
 */
export const FlowStrip: React.FC<FlowStripProps> = ({
  prompt,
  stepCount,
  enabledStepCount,
  totalBlocks,
  totalWarnings,
  executedStepCount,
  entityCount,
  layerCount,
  planDirty,
}) => {
  const hasPrompt = prompt.trim().length > 0;

  const segments: FlowSegment[] = [
    {
      key: 'input',
      title: '输入',
      detail: hasPrompt ? `已输入 ${prompt.trim().length} 字` : '待输入需求',
      tone: hasPrompt ? 'done' : 'idle',
      Icon: FileText,
    },
    {
      key: 'plan',
      title: '计划',
      detail: stepCount > 0 ? `${enabledStepCount}/${stepCount} 步启用` : '待生成计划',
      tone: stepCount > 0 ? 'done' : 'idle',
      Icon: ListChecks,
    },
    {
      key: 'gate',
      title: '门禁',
      detail:
        stepCount === 0
          ? '待计划'
          : totalBlocks > 0
          ? `${totalBlocks} 项阻断`
          : `全部通过 · 告警 ${totalWarnings}`,
      tone: stepCount === 0 ? 'idle' : totalBlocks > 0 ? 'block' : 'done',
      Icon: ShieldCheck,
    },
    {
      key: 'exec',
      title: '执行',
      detail: planDirty
        ? '计划已改 · 图纸=改前基线'
        : executedStepCount > 0
        ? `${executedStepCount}/${enabledStepCount} 步已执行`
        : '待执行',
      tone: planDirty ? 'warn' : executedStepCount > 0 ? 'done' : 'idle',
      Icon: Play,
    },
    {
      key: 'drawing',
      title: '图纸',
      detail: planDirty
        ? `${entityCount} 实体 · 改前基线`
        : entityCount > 0
        ? `${entityCount} 实体 · ${layerCount} 图层`
        : '空图',
      tone: planDirty ? 'warn' : entityCount > 0 ? 'done' : 'idle',
      Icon: Layers,
    },
    {
      key: 'export',
      title: '导出',
      detail: entityCount > 0 ? 'IR 就绪 · 可编译 DXF' : '等待图纸',
      tone: entityCount > 0 ? 'done' : 'idle',
      Icon: FileDown,
    },
  ];

  return (
    <ol
      aria-label="出图链路进度"
      className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2"
    >
      {segments.map((seg, idx) => {
        const tone = TONE_CLASS[seg.tone];
        const { Icon } = seg;
        return (
          <li
            key={seg.key}
            className={`relative border rounded-lg px-3 py-2 flex items-start gap-2 min-w-0 ${tone.box}`}
          >
            <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${tone.icon}`} />
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <span className="text-xs font-semibold text-slate-900 whitespace-nowrap">
                  {seg.title}
                </span>
              </div>
              <p className={`mt-0.5 text-[11px] leading-snug truncate ${tone.detail}`}>
                {seg.detail}
              </p>
            </div>
            {idx < segments.length - 1 && (
              <ChevronRight
                aria-hidden="true"
                className="hidden xl:block w-3.5 h-3.5 text-slate-300 absolute -right-[10px] top-1/2 -translate-y-1/2"
              />
            )}
          </li>
        );
      })}
    </ol>
  );
};
