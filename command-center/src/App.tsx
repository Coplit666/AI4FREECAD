import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Eraser,
  FolderOpen,
  Play,
  RotateCcw,
  ShieldCheck,
  SkipForward,
  Trash2,
} from 'lucide-react';
import { AuditExportView } from './components/AuditExportView';
import { CadViewport } from './components/CadViewport';
import { FlowStrip } from './components/FlowStrip';
import { ModuleCatalogView } from './components/ModuleCatalogView';
import { PlanBuilderPanel } from './components/PlanBuilderPanel';
import { RulesEngineView } from './components/RulesEngineView';
import { TopBar, WorkspaceTab } from './components/TopBar';
import {
  CAD_PRESETS,
  INITIAL_CAD_MODULES,
  INITIAL_DETERMINISTIC_RULES,
} from './core/cadCatalog';
import {
  CadDocumentState,
  CadEntity,
  CadLayer,
  CadModuleDefinition,
  CadModuleId,
  CadPreset,
  DeterministicRule,
  ExecutionAuditRecord,
  PlanStep,
  RuleSeverity,
} from './core/cadTypes';
import {
  cloneDocumentState,
  createInitialDocumentState,
  createPlanStepFromModule,
  executeFullPlan,
  executePlanStep,
  validatePlanDeterministically,
} from './core/deterministicEngine';
import { canonical_json, content_sha256 } from './core/digest';
import { objectNamesOfPlan } from './core/planLinks';
import { SKELETON_MISS_HINTS } from './server/skeletonCorpus';
import {
  PLAN_DIRTY_NOTICE,
  nextDocAfterPlanEdit,
  shouldAnnouncePlanDirty,
} from './core/planEditState';
import { clearSession, loadSession, saveSession } from './core/persistence';

/** A2-1：控制台卡片/区块标题/次级按钮的复用类名（收敛重复的 slate 样式，不新造 @theme token） */
const CARD = 'bg-white border border-slate-200 rounded-xl';
const SECTION_HEAD = 'font-display text-sm font-semibold text-slate-900';
const BTN_GHOST =
  'px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap';

function buildStepsFromPreset(preset: CadPreset): PlanStep[] {
  return preset.steps.map((s, idx) => ({
    ...s,
    stepId: `step_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    status: 'pending',
  }));
}

function createBootState() {
  const initialPreset = CAD_PRESETS[0];
  const initialSteps: PlanStep[] = initialPreset.steps.map((s, idx) => ({
    ...s,
    stepId: `boot_step_${idx + 1}`,
    status: 'pending',
  }));
  const emptyDoc = createInitialDocumentState();
  const bootRun = executeFullPlan(
    emptyDoc,
    initialSteps,
    INITIAL_DETERMINISTIC_RULES,
    new Date().toISOString()
  );
  const initialAudit: ExecutionAuditRecord = {
    id: 'audit_boot_1',
    timestamp: new Date().toISOString(),
    mode: 'batch',
    executedModules: initialSteps.map((s) => s.moduleId),
    ruleBlocks: 0,
    ruleWarnings: 0,
    entityCountAfter: bootRun.nextDoc.entities.length,
    status: 'committed',
    summary: `初始化基准方案「${initialPreset.title}」(${bootRun.executedStepIds.length} 步)`,
    snapshotBefore: emptyDoc,
    rulesDigest: content_sha256(canonical_json(INITIAL_DETERMINISTIC_RULES)),
  };
  return {
    prompt: initialPreset.prompt,
    steps: initialSteps,
    doc: bootRun.nextDoc,
    auditLog: [initialAudit],
  };
}

export default function App() {
  const boot = useMemo(() => createBootState(), []);
  const saved = useMemo(() => loadSession(), []);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('console');
  const [catalog, setCatalog] = useState<CadModuleDefinition[]>(
    (saved?.catalog as CadModuleDefinition[] | undefined) ?? INITIAL_CAD_MODULES
  );
  const [rules, setRules] = useState<DeterministicRule[]>(
    (saved?.rules as DeterministicRule[] | undefined) ?? INITIAL_DETERMINISTIC_RULES
  );

  const [prompt, setPrompt] = useState<string>(saved?.prompt ?? boot.prompt);
  const [intentSummary, setIntentSummary] = useState<string | null>(
    saved?.intentSummary ?? '已加载基准方案：化工废水处理工艺流程图（全链路受确定性规则门禁保护）'
  );
  /** G4：本次计划是否骨架 miss（字符串=原因，LLM 兜底）；null = 骨架命中或未规划 */
  const [skeletonMiss, setSkeletonMiss] = useState<string | null>(null);;
  /** A1-4：当前计划来源（解析结果卡徽标口径——"零 LLM 与否"必须一眼可见）；恢复会话时来源不可考 = null */
  const [planSource, setPlanSource] = useState<'preset' | 'skeleton' | 'edit' | 'llm' | null>(
    saved ? null : 'preset'
  );
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const [steps, setSteps] = useState<PlanStep[]>((saved?.steps as PlanStep[] | undefined) ?? boot.steps);
  const [doc, setDoc] = useState<CadDocumentState>((saved?.doc as CadDocumentState | undefined) ?? boot.doc);
  const [auditLog, setAuditLog] = useState<ExecutionAuditRecord[]>(
    (saved?.auditLog as ExecutionAuditRecord[] | undefined) ?? boot.auditLog
  );
  const [executionBanner, setExecutionBanner] = useState<{
    tone: 'neutral' | 'success' | 'error';
    text: string;
  } | null>(null);
  const [rulesNote, setRulesNote] = useState<string | null>(null);
  /** A2-3：指令输出流折叠（视口是视觉主体，指令流默认收起一档） */
  const [showCommands, setShowCommands] = useState<boolean>(true);
  /** K0-2：计划与当前图纸是否脱钩（true = 视口保留上次提交图纸作为改前基线） */
  const [planDirty, setPlanDirty] = useState<boolean>(false);
  /** K3：确定性编辑被拒（原因 + 候选池名；候选可点击填入提示词） */
  const [editRefusal, setEditRefusal] = useState<{
    reason: string;
    message: string;
    candidates: string[];
  } | null>(null);
  /** K3：刚被编辑改动的步骤（短暂高亮） */
  const [highlightStepIds, setHighlightStepIds] = useState<string[]>([]);
  const highlightTimer = useRef<number | null>(null);

  // 计划变动统一入口：只摘执行标记、保留实体（改前基线），横幅只提示一次
  const markPlanEdited = () => {
    const wasDirty = planDirty;
    const executedCount = doc.executedStepIds.length;
    setPlanDirty(true);
    setDoc((prev) => nextDocAfterPlanEdit(prev));
    if (shouldAnnouncePlanDirty(wasDirty, executedCount)) {
      setExecutionBanner({ tone: 'neutral', text: PLAN_DIRTY_NOTICE });
    }
  };

  // M-D①：规则登记装载（fail-loud 服务端口径）。持久会话里的规则（含用户手调阈值）
  // 优先于登记装载——手调被装载覆盖是数据丢失。装载失败回退冻结快照并明示，不静默。
  useEffect(() => {
    if (saved?.rules) {
      setRulesNote('已恢复持久会话的规则集（跳过规则登记装载）。');
      return;
    }
    let cancelled = false;
    fetch('/api/rules')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: { rules?: DeterministicRule[]; treeDigest?: string }) => {
        if (cancelled || !data?.rules?.length) return;
        setRules(data.rules);
        setRulesNote(
          `规则登记已自 rules/ 装载：${data.rules.length} 条 · 树指纹 ${data.treeDigest ?? '—'}`
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setRulesNote(
          `规则登记装载失败，已回退冻结快照：${err instanceof Error ? err.message : '未知错误'}`
        );
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Real-time deterministic validation against current rules & document state
  const validation = useMemo(
    () => validatePlanDeterministically(steps, rules, createInitialDocumentState()),
    [steps, rules]
  );

  // M-D②：执行时生效规则集内容指纹——审计记录与导出共用（产物 → 规则快照追溯链）
  const rulesDigest = useMemo(() => content_sha256(canonical_json(rules)), [rules]);

  // K4：计划的对象名映射（stepId → 对象名），执行时随审计记录落账，改图单据此按对象配对
  const planObjects = useMemo(() => objectNamesOfPlan(steps), [steps]);

  // 会话持久化：任一状态变更即存（损坏/配额失败静默，见 persistence.ts）。
  // 不含瞬态 UI 状态（banner/错误/tab）与视口光标——那些不该跨刷新存在。
  useEffect(() => {
    saveSession({ prompt, intentSummary, steps, doc, auditLog, rules, catalog });
  }, [prompt, intentSummary, steps, doc, auditLog, rules, catalog]);

  const handleResetSession = () => {
    clearSession();
    window.location.reload();
  };

  // DXF 装载：既有图纸进视口（dxf2ir 载体，fail-closed——未识别项如实列账，不静默丢弃）
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isLoadingDxf, setIsLoadingDxf] = useState<boolean>(false);

  const handleLoadDxfFile = async (file: File) => {
    setIsLoadingDxf(true);
    setAiError(null);
    setExecutionBanner(null);
    try {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(new Error('文件读取失败'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/load-dxf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, contentBase64 }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok || !data?.ir) {
        setExecutionBanner({ tone: 'error', text: data?.error || 'DXF 装载请求失败。' });
        return;
      }
      const ir = data.ir as { layers: CadLayer[]; entities: CadEntity[] };
      setDoc({ layers: ir.layers, entities: ir.entities, commandLog: [], executedStepIds: [] });
      setSteps([]);
      setPlanSource(null);
      setPlanDirty(false);
      const un = (data.report?.unrecognized ?? []) as Array<{ type: string; layer: string; count: number }>;
      const unCount = un.reduce((n: number, u) => n + u.count, 0);
      setIntentSummary(
        `已装载 ${file.name}：${ir.entities.length} 实体 / ${ir.layers.length} 图层${
          unCount ? `，${unCount} 项未识别（fail-closed 如实入账）` : '，零未识别'
        }`
      );
      setExecutionBanner({
        tone: unCount ? 'neutral' : 'success',
        text: unCount
          ? `装载完成：${ir.entities.length} 实体已入视口；${unCount} 项未识别已如实列账（${un
              .map((u) => `${u.type}@${u.layer}×${u.count}`)
              .join('、')}）——报告可在 /out 下载。`
          : `装载完成：${ir.entities.length} 实体 / ${ir.layers.length} 图层全部识别，零未识别。`,
      });
    } catch (err: unknown) {
      setExecutionBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : '装载请求失败',
      });
    } finally {
      setIsLoadingDxf(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleLoadPreset = (preset: CadPreset) => {
    setPrompt(preset.prompt);
    setAiError(null);
    setEditRefusal(null);
    setSkeletonMiss(null);
    setPlanSource('preset');
    setIntentSummary(`已载入工程预设「${preset.title}」— 可直接修改模块参数或执行校验。`);
    const nextSteps = buildStepsFromPreset(preset);
    const hadDrawing = doc.entities.length > 0;
    setSteps(nextSteps);
    // K0-2：换计划同样保留图纸作为改前基线（改图单要的是真 diff，不是空图对空图）
    markPlanEdited();
    setExecutionBanner({
      tone: 'neutral',
      text: hadDrawing
        ? `已载入 ${nextSteps.length} 个模块化步骤；视口仍是上次提交图纸（改前基线），执行后改图单给出真实差异。`
        : `已载入 ${nextSteps.length} 个模块化步骤，画布为空等待确定性执行。`,
    });
  };

  const handleGeneratePlan = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setIsGenerating(true);
    setAiError(null);
    setExecutionBanner(null);

    try {
      const plateEntity = doc.entities.find((e) => e.kind === 'plate');
      const res = await fetch('/api/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          moduleCatalog: catalog,
          currentSteps: steps,
          currentDocSummary: {
            hasPlate: Boolean(plateEntity),
            width: plateEntity && plateEntity.kind === 'plate' ? plateEntity.width : undefined,
            height: plateEntity && plateEntity.kind === 'plate' ? plateEntity.height : undefined,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        // 确定性骨架未命中原因随错误体回传（LLM 不可达时也要让用户看见解析为什么没接）
        const missHint = data?.skeletonMiss
          ? `确定性骨架未命中（${data.skeletonMiss}）：${SKELETON_MISS_HINTS[data.skeletonMiss] ?? data.skeletonMiss}。`
          : '';
        // A1-4：错误卡互斥——规划失败时不能让上一轮的"编辑被拒"红卡同屏
        setEditRefusal(null);
        setAiError(`${missHint}${data?.error || 'AI 规划服务响应异常，请检查输入或稍后重试。'}`);
        return;
      }

      // K3 确定性编辑分支：applied=true → 换计划（保留图纸作改前基线）；false → 计划不动、给原因与候选
      const edit = data.edit as
        | {
            applied: true;
            summary: string;
            warnings?: string[];
            changedStepIds?: string[];
          }
        | { applied: false; reason: string; message: string; candidates?: string[] }
        | undefined;

      if (edit && edit.applied === false) {
        setSkeletonMiss(null);
        setEditRefusal({
          reason: edit.reason,
          message: edit.message,
          candidates: edit.candidates ?? [],
        });
        setExecutionBanner({ tone: 'error', text: `编辑被拒（${edit.reason}）：${edit.message}` });
        return;
      }

      if (edit && edit.applied === true) {
        const editedSteps: PlanStep[] = (data.steps || []).map(
          (
            s: {
              stepId?: string;
              moduleId: CadModuleId;
              rationale: string;
              enabled?: boolean;
              params: Record<string, string | number>;
            },
            idx: number
          ) => ({
            stepId: s.stepId || `edit_step_${Date.now()}_${idx}`,
            moduleId: s.moduleId,
            rationale: s.rationale,
            enabled: s.enabled !== false,
            params: s.params,
            status: 'pending' as const,
          })
        );
        setSkeletonMiss(null);
        setEditRefusal(null);
        setPlanSource('edit');
        setIntentSummary(edit.summary);
        setSteps(editedSteps);
        markPlanEdited();
        setExecutionBanner({
          tone: 'neutral',
          text: `${edit.summary}${
            edit.warnings?.length ? `；告警：${edit.warnings.join('；')}` : ''
          }。视口仍是上次提交图纸（改前基线），执行后改图单给出真实差异。`,
        });
        setHighlightStepIds(edit.changedStepIds ?? []);
        if (highlightTimer.current) window.clearTimeout(highlightTimer.current);
        highlightTimer.current = window.setTimeout(() => setHighlightStepIds([]), 2600);
        return;
      }

      setEditRefusal(null);
      setSkeletonMiss(data.skeleton === false ? data.skeletonMiss ?? 'unknown' : null);
      setPlanSource(data.skeleton === false ? 'llm' : 'skeleton');

      const nextSteps: PlanStep[] = (data.steps || []).map(
        (
          s: { moduleId: CadModuleId; rationale: string; params: Record<string, string | number> },
          idx: number
        ) => ({
          stepId: `ai_step_${Date.now()}_${idx}`,
          moduleId: s.moduleId,
          rationale: s.rationale,
          enabled: true,
          params: s.params,
          status: 'pending',
        })
      );

      setIntentSummary(data.intentSummary || '已完成意图拆解与工具匹配。');
      const hadDrawing = doc.entities.length > 0;
      setSteps(nextSteps);
      // K0-2：换计划保留图纸作为改前基线（K3 的编辑分支沿用同一口径）
      markPlanEdited();
      setExecutionBanner({
        tone: 'neutral',
        text: hadDrawing
          ? `AI 已匹配 ${nextSteps.length} 个确定性操作模块；视口仍是上次提交图纸（改前基线），请核查参数后执行。`
          : `AI 已匹配 ${nextSteps.length} 个确定性操作模块，请核查参数并点击执行。`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '网络请求失败';
      // A1-4：错误卡互斥——网络失败时清掉上一轮的"编辑被拒"红卡
      setEditRefusal(null);
      setAiError(`无法连接到规划服务：${msg}`);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleUpdateParam = (stepId: string, key: string, value: string | number) => {
    setSteps((prev) =>
      prev.map((s) =>
        s.stepId === stepId ? { ...s, params: { ...s.params, [key]: value } } : s
      )
    );
    // K0-2：参数变更不再清空图纸——保留上次提交产物作为改前基线（横幅由 markPlanEdited 提示）
    if (doc.executedStepIds.includes(stepId) || doc.entities.length > 0) {
      markPlanEdited();
    }
  };

  const handleToggleStepEnabled = (stepId: string) => {
    setSteps((prev) =>
      prev.map((s) => (s.stepId === stepId ? { ...s, enabled: !s.enabled } : s))
    );
    markPlanEdited();
  };

  const handleMoveStep = (stepId: string, direction: 'up' | 'down') => {
    setSteps((prev) => {
      const idx = prev.findIndex((s) => s.stepId === stepId);
      if (idx < 0) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
    markPlanEdited();
  };

  const handleRemoveStep = (stepId: string) => {
    setSteps((prev) => prev.filter((s) => s.stepId !== stepId));
    markPlanEdited();
  };

  const handleAddModule = (moduleId: CadModuleId) => {
    const newStep = createPlanStepFromModule(
      moduleId,
      `manual_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      undefined,
      undefined,
      catalog
    );
    setSteps((prev) => [...prev, newStep]);
    setExecutionBanner({
      tone: 'neutral',
      text: `已追加模块 ${moduleId} 至执行计划末尾。`,
    });
  };

  const handleExecuteAll = () => {
    const now = new Date().toISOString();
    const baseDoc = createInitialDocumentState();
    const snapshotBefore = cloneDocumentState(doc);
    const result = executeFullPlan(baseDoc, steps, rules, now);

    if (result.blockedStepId) {
      const blockedStep = steps.find((s) => s.stepId === result.blockedStepId);
      const record: ExecutionAuditRecord = {
        id: `audit_${Date.now()}`,
        timestamp: now,
        mode: 'batch',
        executedModules: [],
        ruleBlocks: validation.totalBlocks,
        ruleWarnings: validation.totalWarnings,
        entityCountAfter: doc.entities.length,
        status: 'rejected',
        summary: `在步骤 ${blockedStep?.moduleId || ''} 触发确定性规则拦截，已中止提交`,
        snapshotBefore,
        rulesDigest,
        objects: planObjects,
      };
      setAuditLog((prev) => [record, ...prev]);
      setExecutionBanner({
        tone: 'error',
        text: `确定性门禁拦截：步骤 ${blockedStep?.moduleId} 未通过规则校验，请修正红色标记参数后再执行。`,
      });
      return;
    }

    setDoc(result.nextDoc);
    setPlanDirty(false);
    const record: ExecutionAuditRecord = {
      id: `audit_${Date.now()}`,
      timestamp: now,
      mode: 'batch',
      executedModules: steps.filter((s) => s.enabled).map((s) => s.moduleId),
      ruleBlocks: 0,
      ruleWarnings: validation.totalWarnings,
      entityCountAfter: result.nextDoc.entities.length,
      status: 'committed',
      summary: `全量确定性执行 ${result.executedStepIds.length} 步，生成 ${result.nextDoc.entities.length} 个几何实体`,
      snapshotBefore,
      rulesDigest,
      objects: planObjects,
    };
    setAuditLog((prev) => [record, ...prev]);
    setExecutionBanner({
      tone: 'success',
      text: `全量执行成功：已确定性提交 ${result.executedStepIds.length} 个模块，共生成 ${result.nextDoc.entities.length} 个 CAD 实体。`,
    });
  };

  const handleExecuteNextStep = () => {
    const nextStep = steps.find(
      (s) => s.enabled && !doc.executedStepIds.includes(s.stepId)
    );
    if (!nextStep) {
      setExecutionBanner({
        tone: 'neutral',
        text: '所有已启用的计划步骤均已完成执行。',
      });
      return;
    }

    const now = new Date().toISOString();
    // K0-2：计划脏时从空图重建（避免把新计划第一步叠进保留的旧图）；改前基线 = 屏幕上的旧图，如实入账
    const baseDoc = planDirty ? createInitialDocumentState() : doc;
    const snapshotBefore = cloneDocumentState(doc);
    const res = executePlanStep(baseDoc, nextStep, rules, now);

    if (!res.executed) {
      const blockMsg = res.checks.find((c) => c.severity === 'block')?.message || '参数未通过校验';
      setAuditLog((prev) => [
        {
          id: `audit_${Date.now()}`,
          timestamp: now,
          mode: 'single',
          executedModules: [],
          ruleBlocks: 1,
          ruleWarnings: 0,
          entityCountAfter: doc.entities.length,
          status: 'rejected',
          summary: `单步执行 ${nextStep.moduleId} 被规则拦截：${blockMsg}`,
          snapshotBefore,
          rulesDigest,
          objects: planObjects,
        },
        ...prev,
      ]);
      setExecutionBanner({
        tone: 'error',
        text: `单步拦截 (${nextStep.moduleId})：${blockMsg}`,
      });
      return;
    }

    setDoc(res.nextDoc);
    setPlanDirty(false);
    setAuditLog((prev) => [
      {
        id: `audit_${Date.now()}`,
        timestamp: now,
        mode: 'single',
        executedModules: [nextStep.moduleId],
        ruleBlocks: 0,
        ruleWarnings: res.checks.filter((c) => c.severity === 'warn').length,
        entityCountAfter: res.nextDoc.entities.length,
        status: 'committed',
        summary: `单步执行 ${nextStep.moduleId} 成功`,
        snapshotBefore,
        rulesDigest,
        objects: planObjects,
      },
      ...prev,
    ]);
    setExecutionBanner({
      tone: 'success',
      text: `已单步执行 ${nextStep.moduleId}，当前图纸累计 ${res.nextDoc.entities.length} 个实体。`,
    });
  };

  const handleResetCanvas = () => {
    setDoc(createInitialDocumentState());
    setExecutionBanner({
      tone: 'neutral',
      text: '已清空 CAD 视口实体与指令日志（保留当前执行计划）。',
    });
  };

  const handleToggleLayer = (layerName: string) => {
    setDoc((prev) => ({
      ...prev,
      layers: prev.layers.map((l) =>
        l.name === layerName ? { ...l, visible: !l.visible } : l
      ),
    }));
  };

  const handleUpdateCatalogDefault = (
    moduleId: CadModuleId,
    paramKey: string,
    value: string | number
  ) => {
    setCatalog((prev) =>
      prev.map((m) =>
        m.id === moduleId
          ? {
              ...m,
              parameters: m.parameters.map((p) =>
                p.key === paramKey ? { ...p, defaultValue: value } : p
              ),
            }
          : m
      )
    );
  };

  const handleRollbackToRecord = (recordId: string) => {
    const target = auditLog.find((r) => r.id === recordId);
    if (!target) return;
    setDoc(cloneDocumentState(target.snapshotBefore));
    setActiveTab('console');
    setExecutionBanner({
      tone: 'neutral',
      text: `已回滚图纸状态至审计节点（${target.timestamp.slice(11, 19)} 执行前快照）。`,
    });
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onExportClick={() => setActiveTab('audit')}
        hasExecutedEntities={doc.entities.length > 0}
      />

      {/* Mobile Tab Bar */}
      <div className="md:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2 overflow-x-auto">
        {(
          [
            { id: 'console', label: '编排控制台' },
            { id: 'modules', label: '能力模块库' },
            { id: 'rules', label: '确定性规则' },
            { id: 'audit', label: '审计导出' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              activeTab === item.id
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <main className="flex-1">
        {activeTab === 'console' && (
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-5 flex flex-col gap-5">
            {/* Deterministic Execution Control Toolbar */}
            <div className={`${CARD} px-4 py-3 flex flex-wrap items-center justify-between gap-4`}>
              <div className="flex flex-wrap items-center gap-3 min-w-0">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <ShieldCheck
                    className={`w-4 h-4 ${
                      validation.totalBlocks > 0 ? 'text-red-600' : 'text-emerald-600'
                    }`}
                  />
                  确定性规则门禁：
                  {validation.totalBlocks > 0
                    ? `${validation.totalBlocks} 项阻断`
                    : '全部校验通过'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".dxf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleLoadDxfFile(f);
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isLoadingDxf}
                  className={`${BTN_GHOST} disabled:opacity-40`}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  {isLoadingDxf ? '装载中…' : '装载 DXF'}
                </button>
                <button type="button" onClick={handleResetCanvas} className={BTN_GHOST}>
                  <Trash2 className="w-3.5 h-3.5" />
                  清空画布
                </button>
                <button
                  type="button"
                  onClick={handleResetSession}
                  title="清空持久会话并恢复初始演示方案（刷新页面）"
                  className={BTN_GHOST}
                >
                  <Eraser className="w-3.5 h-3.5" />
                  重置会话
                </button>
                <button
                  type="button"
                  onClick={handleExecuteNextStep}
                  disabled={steps.filter((s) => s.enabled).length === 0}
                  className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 border border-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  单步执行
                </button>
                <button
                  type="button"
                  onClick={handleExecuteAll}
                  disabled={steps.filter((s) => s.enabled).length === 0}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                >
                  <Play className="w-3.5 h-3.5" />
                  全量确定性执行
                </button>
              </div>
            </div>

            {/* A1-1：出图链路流程条（输入→计划→门禁→执行→图纸→导出，全派生量） */}
            <FlowStrip
              prompt={prompt}
              stepCount={steps.length}
              enabledStepCount={steps.filter((s) => s.enabled).length}
              totalBlocks={validation.totalBlocks}
              totalWarnings={validation.totalWarnings}
              executedStepCount={doc.executedStepIds.length}
              entityCount={doc.entities.length}
              layerCount={doc.layers.length}
              planDirty={planDirty}
            />

            {rulesNote && (
              <div
                role="status"
                className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-600 flex flex-wrap items-center justify-between gap-3"
              >
                <span className="font-mono">{rulesNote}</span>
                <button
                  type="button"
                  onClick={() => setRulesNote(null)}
                  className="text-xs underline text-slate-500"
                >
                  关闭
                </button>
              </div>
            )}

            {executionBanner && (
              <div
                role={executionBanner.tone === 'error' ? 'alert' : 'status'}
                className={`px-4 py-2.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-3 ${
                  executionBanner.tone === 'error'
                    ? 'bg-red-50 border-red-200 text-red-800'
                    : executionBanner.tone === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-slate-100 border-slate-200 text-slate-700'
                }`}
              >
                <span>{executionBanner.text}</span>
                <div className="flex items-center gap-3 shrink-0">
                  {executionBanner.tone === 'error' && (
                    <button
                      type="button"
                      onClick={() => {
                        const blockedId = Object.entries(validation.stepStatuses).find(
                          ([, st]) => st === 'blocked'
                        )?.[0];
                        if (blockedId) {
                          document
                            .getElementById(`plan-step-el-${blockedId}`)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                      }}
                      className="text-xs font-semibold underline"
                    >
                      定位受阻步骤
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExecutionBanner(null)}
                    className="text-xs underline"
                  >
                    关闭提示
                  </button>
                </div>
              </div>
            )}

            {/* Two-Column Workbench: Left Planner + Right Deterministic CAD Viewport */}
            <div className="flex flex-col lg:flex-row gap-5 items-start">
              <PlanBuilderPanel
                prompt={prompt}
                onPromptChange={setPrompt}
                intentSummary={intentSummary}
                skeletonMiss={skeletonMiss}
                isGenerating={isGenerating}
                aiError={aiError}
                onGeneratePlan={handleGeneratePlan}
                onLoadPreset={handleLoadPreset}
                steps={steps}
                catalog={catalog}
                stepStatuses={validation.stepStatuses}
                checksByStep={validation.checksByStep}
                executedStepIds={doc.executedStepIds}
                totalBlocks={validation.totalBlocks}
                totalWarnings={validation.totalWarnings}
                onUpdateParam={handleUpdateParam}
                onToggleStepEnabled={handleToggleStepEnabled}
                onMoveStep={handleMoveStep}
                onRemoveStep={handleRemoveStep}
                onAddModule={handleAddModule}
                editRefusal={editRefusal}
                onDismissEditRefusal={() => setEditRefusal(null)}
                highlightStepIds={highlightStepIds}
                planSource={planSource}
              />

              {/* A2-3：右栏随左栏滚动吸顶（视口是视觉主体）；超高时内部滚动，保证指令流不被截断 */}
              <div className="flex-1 min-w-0 w-full flex flex-col gap-5 lg:sticky lg:top-14 lg:self-start lg:max-h-[calc(100vh-3.5rem)] lg:overflow-y-auto">
                <CadViewport
                  doc={doc}
                  onToggleLayer={handleToggleLayer}
                  baselineStale={planDirty}
                />

                {/* Deterministic Command Output Preview */}
                <section className={`${CARD} overflow-hidden`}>
                  <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
                    <h2 className={SECTION_HEAD}>确定性 CAD 指令输出流</h2>
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-slate-500 tabular-nums">
                        已编译 {doc.commandLog.length} 条指令
                      </span>
                      {auditLog.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleRollbackToRecord(auditLog[0].id)}
                          className="text-xs font-medium text-blue-600 hover:text-blue-800 inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <RotateCcw className="w-3 h-3" />
                          撤销上次执行
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowCommands((prev) => !prev)}
                        aria-expanded={showCommands}
                        className="text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                      >
                        {showCommands ? '收起' : '展开'}
                      </button>
                    </div>
                  </div>
                  {!showCommands ? null : doc.commandLog.length === 0 ? (
                    <div className="p-4 text-xs text-slate-500">
                      尚无已编译指令。当计划通过确定性规则校验并执行后，将在此输出标准 AutoLISP 指令流。
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-100 max-h-40 overflow-y-auto">
                      {doc.commandLog.map((cmd, idx) => (
                        <li
                          key={cmd.id}
                          className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono tabular-nums text-slate-400 shrink-0">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <span className="font-medium text-slate-900 shrink-0">
                              {cmd.summary}
                            </span>
                          </div>
                          <code className="font-mono text-[11px] text-slate-600 truncate max-w-xl">
                            {cmd.lispCommand}
                          </code>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'modules' && (
          <ModuleCatalogView
            catalog={catalog}
            onUpdateDefaultParam={handleUpdateCatalogDefault}
            onInsertModuleToPlan={(moduleId) => {
              handleAddModule(moduleId);
              setActiveTab('console');
            }}
          />
        )}

        {activeTab === 'rules' && (
          <RulesEngineView
            rules={rules}
            totalBlocks={validation.totalBlocks}
            totalWarnings={validation.totalWarnings}
            planStepCount={steps.length}
            onToggleRule={(ruleId) =>
              setRules((prev) =>
                prev.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r))
              )
            }
            onUpdateRuleSeverity={(ruleId, severity: RuleSeverity) =>
              setRules((prev) =>
                prev.map((r) => (r.id === ruleId ? { ...r, severity } : r))
              )
            }
            onUpdateRuleThreshold={(ruleId, value: number) =>
              setRules((prev) =>
                prev.map((r) => (r.id === ruleId ? { ...r, thresholdValue: value } : r))
              )
            }
            onResetRules={() => setRules(INITIAL_DETERMINISTIC_RULES)}
          />
        )}

        {activeTab === 'audit' && (
          <AuditExportView
            doc={doc}
            auditLog={auditLog}
            rulesDigest={rulesDigest}
            onRollbackToRecord={handleRollbackToRecord}
          />
        )}
      </main>
    </div>
  );
}
