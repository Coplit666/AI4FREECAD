import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, FileDown, RotateCcw, ShieldCheck, ShieldX } from 'lucide-react';
import { CadDocumentState, ExecutionAuditRecord } from '../core/cadTypes';
import { generateAutoLispScript } from '../core/deterministicEngine';
import { CC_ENGINE_ID, canonical_json, content_sha256 } from '../core/digest';
import { buildChangeSheet, changeSheetToMarkdown, successorSnapshot } from '../core/changeSheet';

interface AuditExportViewProps {
  doc: CadDocumentState;
  auditLog: ExecutionAuditRecord[];
  /** 当前生效规则集内容指纹（App 计算，导出嵌入追溯链） */
  rulesDigest: string;
  onRollbackToRecord: (recordId: string) => void;
}

type ExportFormat = 'sheet' | 'autolisp' | 'json' | 'commands';

interface DxfReport {
  status?: string;
  ir?: {
    content_sha256?: string;
    file_sha256?: string;
    entities?: number;
    layers?: number;
    census?: Record<string, number>;
  };
  dxf?: { path?: string | null };
  reconcile?: {
    ir_total?: number;
    dxf_total?: number;
    matched?: number;
    missing?: string[];
    extra?: string[];
    notes?: string[];
  };
  /** 服务端从报告透传的 IR 内容指纹（canonical，64 位），用于前端追溯链对照 */
  ir_sha256?: string;
}

interface DxfResult {
  status: 'idle' | 'busy' | 'ok' | 'red' | 'error';
  message?: string;
  dxfUrl?: string;
  reportUrl?: string;
  report?: DxfReport | null;
}

export const AuditExportView: React.FC<AuditExportViewProps> = ({
  doc,
  auditLog,
  rulesDigest,
  onRollbackToRecord,
}) => {
  const [format, setFormat] = useState<ExportFormat>('sheet');
  const [sheetRecordId, setSheetRecordId] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [dxf, setDxf] = useState<DxfResult>({ status: 'idle' });

  // M-E：已提交记录（改图单的 diff 对象）；auditLog 最新在前
  const committedRecords = useMemo(() => auditLog.filter((r) => r.status === 'committed'), [auditLog]);
  const effectiveSheetRecord =
    committedRecords.find((r) => r.id === sheetRecordId) ?? committedRecords[0] ?? null;

  const exportContent = useMemo(() => {
    if (format === 'sheet') {
      if (!effectiveSheetRecord) {
        return '尚无已提交的执行——改图单需要至少一次已通过确定性门禁的执行记录。';
      }
      const snaps = successorSnapshot(auditLog, effectiveSheetRecord.id, doc);
      if (!snaps) return '无法重建改前/改后状态（审计链断裂）。';
      const sheet = buildChangeSheet(snaps.before, snaps.after, {
        recordId: effectiveSheetRecord.id,
        timestamp: effectiveSheetRecord.timestamp,
        mode: effectiveSheetRecord.mode,
        executedModules: effectiveSheetRecord.executedModules,
        status: effectiveSheetRecord.status,
        summary: effectiveSheetRecord.summary,
        rulesDigest,
        // K4：老记录没有 objects → 改图单退回纯几何明细（如实）
        objects: effectiveSheetRecord.objects,
      });
      return changeSheetToMarkdown(sheet);
    }
    if (format === 'autolisp') {
      return generateAutoLispScript(doc);
    }
    if (format === 'json') {
      // M-D② 追溯链：ir_sha256 覆盖不含 digest 块的 canonical IR；
      // 与 ir2dxf 报告的 ir.content_sha256（Python 同口径 canonical）可逐字节对照。
      const irPayload = {
        schema: 'ai4cad.deterministic.ir/v1',
        layers: doc.layers,
        entities: doc.entities,
        commandCount: doc.commandLog.length,
      };
      return JSON.stringify(
        {
          ...irPayload,
          digest: {
            covers: 'ir-without-digest',
            ir_sha256: content_sha256(canonical_json(irPayload)),
            rules_sha256: rulesDigest,
            engine: CC_ENGINE_ID,
            created: new Date().toISOString(),
          },
        },
        null,
        2
      );
    }
    return doc.commandLog.length === 0
      ? '; 尚无已执行的确定性 CAD 指令'
      : doc.commandLog
          .map(
            (c, i) =>
              `[${String(i + 1).padStart(2, '0')}] ${c.moduleId} | ${c.summary}\n    ${c.lispCommand}`
          )
          .join('\n\n');
  }, [doc, auditLog, format, rulesDigest, effectiveSheetRecord]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(exportContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored cleanly in non-HTTPS contexts
    }
  };

  const handleDownload = () => {
    const ext = format === 'sheet' ? 'md' : format === 'autolisp' ? 'lsp' : format === 'json' ? 'json' : 'txt';
    const filename =
      format === 'sheet'
        ? `ai4cad-change-sheet-${effectiveSheetRecord?.id ?? 'none'}.${ext}`
        : `ai4cad-deterministic-build.${ext}`;
    const blob = new Blob([exportContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleCompileDxf = async () => {
    setDxf({ status: 'busy', message: '正在忠实转录 IR 并逐实体回读对账…' });
    try {
      const res = await fetch('/api/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ir: {
            schema: 'ai4cad.deterministic.ir/v1',
            layers: doc.layers,
            entities: doc.entities,
            commandCount: doc.commandLog.length,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 422) {
          setDxf({
            status: 'red',
            message: data?.error || '确定性对账判红：staging 已删、产物零落盘，报告照留。',
            report: data?.report ?? null,
          });
        } else {
          setDxf({ status: 'error', message: data?.error || 'DXF 编译请求失败。' });
        }
        return;
      }
      setDxf({
        status: 'ok',
        message: '产物对账全绿：逐实体零差异，DXF 已交付。',
        dxfUrl: data?.dxfUrl,
        reportUrl: data?.reportUrl,
        report: data?.report ?? null,
      });
    } catch (err: unknown) {
      setDxf({
        status: 'error',
        message: err instanceof Error ? err.message : '无法连接编译服务。',
      });
    }
  };

  const rec = dxf.report?.reconcile;

  return (
    <div className="max-w-[1380px] mx-auto px-6 py-6 flex flex-col gap-6">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
          确定性执行审计与 CAD 脚本导出
        </h1>
        <p className="mt-1 text-sm text-slate-600 max-w-3xl">
          每次执行均经过规则引擎鉴权并记录状态快照，支持一键回滚至任意历史节点，并将确定性几何实体编译为可直接在 AutoCAD / 中望CAD / BricsCAD 中运行的 AutoLISP 脚本或结构化 IR。
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Audit History Table */}
        <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              执行审计记录
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              共 {auditLog.length} 条记录
            </span>
          </div>

          {auditLog.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              尚未触发任何执行操作。请在编排控制台运行全量或单步确定性执行。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-3 font-medium">时间</th>
                    <th className="py-2.5 px-3 font-medium">模式</th>
                    <th className="py-2.5 px-3 font-medium">结果摘要</th>
                    <th className="py-2.5 px-3 font-medium text-right">实体数</th>
                    <th className="py-2.5 px-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLog.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {rec.timestamp.slice(11, 19)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-slate-700">
                        {rec.mode === 'batch' ? '全量执行' : '单步执行'}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`font-medium ${
                            rec.status === 'committed' ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {rec.status === 'committed' ? '已提交' : '规则拦截'}
                        </span>
                        <span className="mx-1.5 text-slate-300">·</span>
                        <span className="text-slate-700">{rec.summary}</span>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-right text-slate-800">
                        {rec.entityCountAfter}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onRollbackToRecord(rec.id)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-800"
                        >
                          <RotateCcw className="w-3 h-3" />
                          回滚至此
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Deterministic Script Export */}
        <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div
              role="group"
              aria-label="选择导出脚本格式"
              className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
            >
              <button
                type="button"
                onClick={() => setFormat('sheet')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  format === 'sheet'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                改图单
              </button>
              <button
                type="button"
                onClick={() => setFormat('autolisp')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  format === 'autolisp'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                AutoLISP (.lsp)
              </button>
              <button
                type="button"
                onClick={() => setFormat('json')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  format === 'json'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                结构化 IR (JSON)
              </button>
              <button
                type="button"
                onClick={() => setFormat('commands')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  format === 'commands'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                指令流清单
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? '已复制' : '复制内容'}
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                下载文件
              </button>
            </div>
          </div>

          {format === 'sheet' && (
            <div className="px-4 py-2 border-b border-slate-100 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-500 shrink-0">选择记录：</span>
              {committedRecords.length === 0 ? (
                <span className="text-slate-400">（尚无已提交的执行记录）</span>
              ) : (
                <select
                  value={effectiveSheetRecord?.id ?? ''}
                  onChange={(e) => setSheetRecordId(e.target.value)}
                  className="px-2 py-1 border border-slate-300 rounded-md bg-white text-slate-700 max-w-[460px]"
                >
                  {committedRecords.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.timestamp.slice(11, 19)} {r.mode === 'batch' ? '全量' : '单步'} · {r.summary.slice(0, 26)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <pre className="p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto max-h-[520px] tabular-nums">
            <code>{exportContent}</code>
          </pre>
        </section>

        {/* DXF 真产物编译（ir2dxf 载体，M-C） */}
        <section className="xl:col-span-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                DXF 真产物编译（ir2dxf 载体）
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                将当前图纸状态（受控 IR）忠实转录为真实 DXF 文件；落盘前逐实体回读对账，判红即零落盘。
              </p>
            </div>
            <button
              type="button"
              onClick={handleCompileDxf}
              disabled={doc.entities.length === 0 || dxf.status === 'busy'}
              title={doc.entities.length === 0 ? '当前图纸无实体，无可编译产物' : undefined}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <FileDown className="w-3.5 h-3.5" />
              {dxf.status === 'busy' ? '编译中对账中…' : '编译 DXF 产物'}
            </button>
          </div>

          <div className="p-4 flex flex-col gap-2">
            {doc.entities.length === 0 ? (
              <p className="text-xs text-slate-500">
                尚无已执行实体。请先在编排控制台通过确定性执行生成几何，再回到本页编译 DXF 产物。
              </p>
            ) : dxf.status === 'idle' ? (
              <p className="text-xs text-slate-500">
                点击「编译 DXF 产物」启动后端 ir2dxf 载体：IR → ezdxf 忠实转录 → 回读逐实体对账（{doc.entities.length} 实体 / {doc.layers.length} 图层）。
              </p>
            ) : dxf.status === 'busy' ? (
              <p className="text-xs text-slate-600">{dxf.message}</p>
            ) : dxf.status === 'ok' ? (
              <div className="flex flex-col gap-2">
                <div className="px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs flex flex-wrap items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span className="font-semibold">{dxf.message}</span>
                  <span className="text-emerald-700 tabular-nums">
                    逐实体匹配 {rec?.matched ?? '—'} / {rec?.ir_total ?? '—'} · missing {rec?.missing?.length ?? 0} · extra {rec?.extra?.length ?? 0}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {dxf.dxfUrl && (
                    <a
                      href={dxf.dxfUrl}
                      download
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载 DXF
                    </a>
                  )}
                  {dxf.reportUrl && (
                    <a
                      href={dxf.reportUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-medium text-blue-600 hover:text-blue-800 underline"
                    >
                      查看对账报告（JSON）
                    </a>
                  )}
                </div>
                {/* M-D② 追溯链：DXF → 报告 → IR 指纹 → 规则指纹 */}
                {dxf.report?.ir_sha256 && (
                  <p className="text-[11px] text-slate-500 font-mono break-all leading-relaxed">
                    追溯链：ir_sha256 {dxf.report.ir_sha256.slice(0, 16)}…（报告/导出两侧同口径）·
                    rules_sha256 {rulesDigest.slice(0, 16)}…
                  </p>
                )}
                {(rec?.notes?.length ?? 0) > 0 && (
                  <ul className="text-xs text-slate-500 list-disc pl-5">
                    {rec?.notes?.map((n) => <li key={n}>{n}</li>)}
                  </ul>
                )}
              </div>
            ) : dxf.status === 'red' ? (
              <div className="px-3 py-2 rounded-lg border border-red-200 bg-red-50 text-red-800 text-xs flex flex-col gap-1.5">
                <span className="font-semibold inline-flex items-center gap-1.5">
                  <ShieldX className="w-4 h-4 text-red-600" />
                  {dxf.message}
                </span>
                {rec && (
                  <span className="tabular-nums">
                    逐实体匹配 {rec.matched ?? 0} / {rec.ir_total ?? 0} · missing {rec.missing?.length ?? 0} · extra {rec.extra?.length ?? 0}
                  </span>
                )}
              </div>
            ) : (
              <div className="px-3 py-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs">
                {dxf.message}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
