/**
 * changeSheet — 改图单（M-E 收官）：执行前后图纸状态的结构化 diff。
 *
 * 实体按**几何签名**多重集比对（id/role/label 等装载与执行元数据不参与）：
 * 同几何的实体互抵，剩差即"新增/删除"；参数变更在实体层表现为"删除+新增"一对，
 * 这是几何 diff 的诚实形状（哪个参数变了由该对的两条摘要并排可见）。
 * 图层按名字对账，color/lineType/visible 变化单列。
 *
 * 改后状态的重建（审计链）：auditLog 最新在前；第 i 条记录的"改后" =
 * 第 i-1 条（更新）记录的 snapshotBefore，最新一条的改后 = 当前图纸。
 * successorSnapshot 是这条链的唯一读法。
 */
import { CadDocumentState, CadEntity, CadLayer } from './cadTypes';
import { CC_ENGINE_ID } from './digest';

export const CHANGE_SHEET_SCHEMA = 'ai4cad.change-sheet/v1';

export function entitySignature(e: CadEntity): string {
  const g = (() => {
    switch (e.kind) {
      case 'plate':
        return { x: e.x, y: e.y, w: e.width, h: e.height, r: e.cornerRadius };
      case 'circle':
        return { cx: e.cx, cy: e.cy, d: e.diameter };
      case 'slot':
        return { cx: e.cx, cy: e.cy, len: e.length, w: e.width, o: e.orientation };
      case 'pocket':
        return { x: e.x, y: e.y, w: e.width, h: e.height };
      case 'centerline': {
        const p = [
          [e.x1, e.y1],
          [e.x2, e.y2],
        ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        return { p };
      }
      case 'line': {
        const p = [
          [e.x1, e.y1],
          [e.x2, e.y2],
        ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        return { p };
      }
      case 'text':
        return { x: e.x, y: e.y, h: e.height, c: e.content };
      case 'arrow':
        return { x: e.x, y: e.y, s: e.size, d: e.direction };
      case 'dimension':
        return { axis: e.axis, x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, offset: e.offset };
    }
  })();
  return JSON.stringify({ kind: e.kind, layer: e.layer, g });
}

export function entitySummary(e: CadEntity): string {
  switch (e.kind) {
    case 'plate':
      return `矩形基板 ${e.width}×${e.height} mm · 倒圆 R${e.cornerRadius} mm`;
    case 'circle':
      return `Ø${e.diameter} mm @ (${e.cx}, ${e.cy})`;
    case 'slot':
      return `腰形槽 ${e.length}×${e.width} mm（${e.orientation === 'horizontal' ? '水平' : '垂直'}）@ (${e.cx}, ${e.cy})`;
    case 'pocket':
      return `矩形口袋腔 ${e.width}×${e.height} mm @ 中心 (${e.x + e.width / 2}, ${e.y + e.height / 2})`;
    case 'centerline':
      return `中心线 (${e.x1}, ${e.y1}) → (${e.x2}, ${e.y2})`;
    case 'line':
      return `管线段 (${e.x1}, ${e.y1}) → (${e.x2}, ${e.y2})`;
    case 'text':
      return `文本 "${e.content}" @ (${e.x}, ${e.y})`;
    case 'arrow':
      return `三角箭头 ${e.size} @ (${e.x}, ${e.y}) 朝${e.direction}`;
    case 'dimension':
      return `外廓标注 ${e.label}（${e.axis === 'horizontal' ? '水平' : '垂直'}）`;
  }
}

export interface EntityChange {
  kind: CadEntity['kind'];
  layer: string;
  count: number;
  summary: string;
  sig: string;
}

export interface LayerFieldChange {
  name: string;
  field: 'color' | 'lineType' | 'visible';
  before: string;
  after: string;
}

export interface LayerChange {
  name: string;
  change: 'added' | 'removed';
  layer: CadLayer;
}

export interface DocumentDiff {
  added: EntityChange[];
  removed: EntityChange[];
  layersAdded: CadLayer[];
  layersRemoved: CadLayer[];
  layersChanged: LayerFieldChange[];
  counts: { before: number; after: number; added: number; removed: number; unchanged: number };
}

function multiset(entities: CadEntity[]): Map<string, { count: number; rep: CadEntity }> {
  const m = new Map<string, { count: number; rep: CadEntity }>();
  for (const e of entities) {
    const sig = entitySignature(e);
    const cur = m.get(sig);
    if (cur) cur.count += 1;
    else m.set(sig, { count: 1, rep: e });
  }
  return m;
}

function toChanges(delta: Map<string, { count: number; rep: CadEntity }>): EntityChange[] {
  return [...delta.values()]
    .map(({ count, rep }) => ({ kind: rep.kind, layer: rep.layer, count, summary: entitySummary(rep), sig: entitySignature(rep) }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.layer.localeCompare(b.layer));
}

export function diffDocuments(before: CadDocumentState, after: CadDocumentState): DocumentDiff {
  const b = multiset(before.entities);
  const a = multiset(after.entities);

  const added: Map<string, { count: number; rep: CadEntity }> = new Map();
  const removed: Map<string, { count: number; rep: CadEntity }> = new Map();
  let unchanged = 0;
  for (const [sig, { count, rep }] of a) {
    const bc = b.get(sig)?.count ?? 0;
    if (count > bc) added.set(sig, { count: count - bc, rep });
    unchanged += Math.min(count, bc);
  }
  for (const [sig, { count, rep }] of b) {
    const ac = a.get(sig)?.count ?? 0;
    if (count > ac) removed.set(sig, { count: count - ac, rep });
  }

  const beforeLayers = new Map(before.layers.map((l) => [l.name, l]));
  const afterLayers = new Map(after.layers.map((l) => [l.name, l]));
  const layersAdded = after.layers.filter((l) => !beforeLayers.has(l.name));
  const layersRemoved = before.layers.filter((l) => !afterLayers.has(l.name));
  const layersChanged: LayerFieldChange[] = [];
  for (const [name, al] of afterLayers) {
    const bl = beforeLayers.get(name);
    if (!bl) continue;
    for (const field of ['color', 'lineType', 'visible'] as const) {
      if (bl[field] !== al[field]) {
        layersChanged.push({ name, field, before: String(bl[field]), after: String(al[field]) });
      }
    }
  }

  return {
    added: toChanges(added),
    removed: toChanges(removed),
    layersAdded,
    layersRemoved,
    layersChanged,
    counts: {
      before: before.entities.length,
      after: after.entities.length,
      added: [...added.values()].reduce((n, v) => n + v.count, 0),
      removed: [...removed.values()].reduce((n, v) => n + v.count, 0),
      unchanged,
    },
  };
}

export interface ChangeSheetMeta {
  recordId: string;
  timestamp: string;
  mode: string;
  executedModules: string[];
  status: string;
  summary: string;
  rulesDigest: string;
}

export interface ChangeSheet {
  schema: string;
  engine: string;
  meta: ChangeSheetMeta;
  diff: DocumentDiff;
}

export function buildChangeSheet(
  before: CadDocumentState,
  after: CadDocumentState,
  meta: ChangeSheetMeta
): ChangeSheet {
  return {
    schema: CHANGE_SHEET_SCHEMA,
    engine: CC_ENGINE_ID,
    meta,
    diff: diffDocuments(before, after),
  };
}

export function changeSheetToMarkdown(sheet: ChangeSheet): string {
  const { meta, diff } = sheet;
  const lines: string[] = [
    '# AI4CAD 改图单',
    '',
    `- 记录编号：${meta.recordId}`,
    `- 执行时间：${meta.timestamp}`,
    `- 执行模式：${meta.mode === 'batch' ? '全量执行' : '单步执行'}`,
    `- 涉及模块：${meta.executedModules.length ? meta.executedModules.join(' → ') : '（无）'}`,
    `- 门禁结果：${meta.status === 'committed' ? '已提交' : '规则拦截'}（${meta.summary}）`,
    `- 规则指纹：${meta.rulesDigest}`,
    `- 引擎：${sheet.engine}`,
    '',
    `## 实体变化（改前 ${diff.counts.before} → 改后 ${diff.counts.after}）`,
    '',
  ];

  if (diff.added.length === 0 && diff.removed.length === 0) {
    lines.push(`- 零实体变化（${diff.counts.unchanged} 个实体与改前一致）`);
  } else {
    if (diff.added.length) {
      lines.push(`### 新增实体（${diff.counts.added} 个）`, '', '| 类型 | 图层 | 几何 | 数量 |', '|---|---|---|---|');
      for (const c of diff.added) lines.push(`| ${c.kind} | ${c.layer} | ${c.summary} | ×${c.count} |`);
      lines.push('');
    }
    if (diff.removed.length) {
      lines.push(`### 删除实体（${diff.counts.removed} 个）`, '', '| 类型 | 图层 | 几何 | 数量 |', '|---|---|---|---|');
      for (const c of diff.removed) lines.push(`| ${c.kind} | ${c.layer} | ${c.summary} | ×${c.count} |`);
      lines.push('');
    }
    if (diff.counts.unchanged) lines.push(`- 未变化：${diff.counts.unchanged} 个实体与改前一致`);
  }

  lines.push('', '## 图层变化', '');
  if (diff.layersAdded.length === 0 && diff.layersRemoved.length === 0 && diff.layersChanged.length === 0) {
    lines.push('- 零图层变化');
  } else {
    for (const l of diff.layersAdded) lines.push(`- 新增图层 ${l.name}（${l.lineType}，${l.color}）`);
    for (const l of diff.layersRemoved) lines.push(`- 删除图层 ${l.name}`);
    for (const c of diff.layersChanged) lines.push(`- 图层 ${c.name} ${c.field}：${c.before} → ${c.after}`);
  }

  return lines.join('\n');
}

export interface AuditChainRecord {
  id: string;
  snapshotBefore: CadDocumentState;
}

/** 审计链唯一读法：第 idx 条（最新在前）的改后 = 前一条（更新）的改前快照；最新一条的改后 = 当前图纸。 */
export function successorSnapshot(
  auditLog: AuditChainRecord[],
  recordId: string,
  currentDoc: CadDocumentState
): { before: CadDocumentState; after: CadDocumentState } | null {
  const idx = auditLog.findIndex((r) => r.id === recordId);
  if (idx < 0) return null;
  const after = idx === 0 ? currentDoc : auditLog[idx - 1].snapshotBefore;
  return { before: auditLog[idx].snapshotBefore, after };
}
