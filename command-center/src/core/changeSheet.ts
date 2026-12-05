/**
 * changeSheet — 改图单（M-E 收官 + M-K/K4 对象级配对）：执行前后图纸状态的结构化 diff。
 *
 * 实体按**几何签名**多重集比对（id/role/label 等装载与执行元数据不参与）：
 * 同几何的实体互抵，剩差即"新增/删除"；参数变更在实体层表现为"删除+新增"一对，
 * 这是几何 diff 的诚实形状（哪个参数变了由该对的两条摘要并排可见）。
 * 图层按名字对账，color/lineType/visible 变化单列。
 *
 * K4 对象级配对：审计记录带 objects（stepId → 对象名，由 planLinks.objectNamesOfPlan 记）
 * 时，改前/改后按（对象名, kind）**唯一**配对 → modified[] 并给 Δ（矩形分"整体平移"与
 * "宽 W1→W2（Δ）"；池框改了而名称文本只是跟随移动时并成一行）。配不上的仍走新增/删除表：
 * 有对象名的进"新增/删除对象"，无对象名的（老记录）退回纯几何明细——如实，不假装认识。
 *
 * 改后状态的重建（审计链）：auditLog 最新在前；第 i 条记录的"改后" =
 * 第 i-1 条（更新）记录的 snapshotBefore，最新一条的改后 = 当前图纸。
 * successorSnapshot 是这条链的唯一读法。
 */
import { CadDocumentState, CadEntity, CadLayer } from './cadTypes';
import { describeEntity } from './entityDescribe';
import { CC_ENGINE_ID } from './digest';

export const CHANGE_SHEET_SCHEMA = 'ai4cad.change-sheet/v2';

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
  // K0-5：与视口检查器共用唯一真源（图层即语义的领域化措辞）
  return describeEntity(e);
}

export interface EntityChange {
  kind: CadEntity['kind'];
  layer: string;
  count: number;
  summary: string;
  sig: string;
  /** K4：对象名（有 objects 映射时） */
  object?: string;
}

/** K4：按对象名唯一配对的修改（Δ 为人话） */
export interface ObjectModification {
  object: string;
  kind: CadEntity['kind'];
  layer: string;
  before: string;
  after: string;
  delta: string;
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
  /** K4：对象级修改（唯一配对成功且几何有变） */
  modified: ObjectModification[];
  /** K4：有对象名但配不上的对象级新增/删除 */
  addedObjects: EntityChange[];
  removedObjects: EntityChange[];
  layersAdded: CadLayer[];
  layersRemoved: CadLayer[];
  layersChanged: LayerFieldChange[];
  counts: {
    before: number;
    after: number;
    added: number;
    removed: number;
    unchanged: number;
    modified: number;
    addedObjects: number;
    removedObjects: number;
  };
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

function toChanges(
  delta: Map<string, { count: number; rep: CadEntity }>,
  objects?: Record<string, string>
): EntityChange[] {
  return [...delta.values()]
    .map(({ count, rep }) => ({
      kind: rep.kind,
      layer: rep.layer,
      count,
      summary: entitySummary(rep),
      sig: entitySignature(rep),
      ...(objects?.[rep.sourceStepId] ? { object: objects[rep.sourceStepId] } : {}),
    }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.layer.localeCompare(b.layer));
}

function fmt(n: number): string {
  return String(Number(n.toFixed(2)));
}

function signed(n: number): string {
  return `${n >= 0 ? '+' : ''}${fmt(n)}`;
}

/** K4：改前→改后的人话 Δ（按实体类型；无差时返回空串）。 */
export function entityDelta(b: CadEntity, a: CadEntity): string {
  const parts: string[] = [];
  switch (b.kind) {
    case 'plate': {
      if (a.kind !== 'plate') return '实体类型变化';
      if (b.width !== a.width) parts.push(`宽 ${b.width}→${a.width}（Δ${signed(a.width - b.width)}）`);
      if (b.height !== a.height) parts.push(`高 ${b.height}→${a.height}（Δ${signed(a.height - b.height)}）`);
      const bcx = b.x + b.width / 2;
      const bcy = b.y + b.height / 2;
      const acx = a.x + a.width / 2;
      const acy = a.y + a.height / 2;
      if (bcx !== acx || bcy !== acy) {
        parts.push(
          parts.length === 0
            ? `整体平移（尺寸未变）：池心 (${fmt(bcx)}, ${fmt(bcy)}) → (${fmt(acx)}, ${fmt(acy)})`
            : `池心 (${fmt(bcx)}, ${fmt(bcy)}) → (${fmt(acx)}, ${fmt(acy)})`
        );
      }
      if (b.cornerRadius !== a.cornerRadius) parts.push(`倒圆 R${b.cornerRadius}→R${a.cornerRadius}`);
      break;
    }
    case 'circle': {
      if (a.kind !== 'circle') return '实体类型变化';
      if (b.diameter !== a.diameter) parts.push(`Ø${b.diameter}→Ø${a.diameter}（Δ${signed(a.diameter - b.diameter)}）`);
      if (b.cx !== a.cx || b.cy !== a.cy) parts.push(`圆心 (${fmt(b.cx)}, ${fmt(b.cy)}) → (${fmt(a.cx)}, ${fmt(a.cy)})`);
      break;
    }
    case 'slot': {
      if (a.kind !== 'slot') return '实体类型变化';
      if (b.length !== a.length) parts.push(`长 ${b.length}→${a.length}`);
      if (b.width !== a.width) parts.push(`宽 ${b.width}→${a.width}`);
      if (b.cx !== a.cx || b.cy !== a.cy) parts.push(`中心 (${fmt(b.cx)}, ${fmt(b.cy)}) → (${fmt(a.cx)}, ${fmt(a.cy)})`);
      if (b.orientation !== a.orientation) parts.push(`朝向 ${b.orientation}→${a.orientation}`);
      break;
    }
    case 'pocket': {
      if (a.kind !== 'pocket') return '实体类型变化';
      if (b.width !== a.width) parts.push(`宽 ${b.width}→${a.width}（Δ${signed(a.width - b.width)}）`);
      if (b.height !== a.height) parts.push(`高 ${b.height}→${a.height}（Δ${signed(a.height - b.height)}）`);
      if (b.x !== a.x || b.y !== a.y) parts.push(`左下角 (${fmt(b.x)}, ${fmt(b.y)}) → (${fmt(a.x)}, ${fmt(a.y)})`);
      break;
    }
    case 'centerline':
    case 'line': {
      if (a.kind !== 'centerline' && a.kind !== 'line') return '实体类型变化';
      if (b.x1 !== a.x1 || b.y1 !== a.y1 || b.x2 !== a.x2 || b.y2 !== a.y2) {
        parts.push(
          `端点 (${fmt(b.x1)}, ${fmt(b.y1)}) → (${fmt(b.x2)}, ${fmt(b.y2)}) 改为 (${fmt(a.x1)}, ${fmt(a.y1)}) → (${fmt(a.x2)}, ${fmt(a.y2)})`
        );
      }
      break;
    }
    case 'text': {
      if (a.kind !== 'text') return '实体类型变化';
      if (b.content !== a.content) parts.push(`内容 "${b.content}" → "${a.content}"`);
      if (b.x !== a.x || b.y !== a.y) parts.push(`位置 (${fmt(b.x)}, ${fmt(b.y)}) → (${fmt(a.x)}, ${fmt(a.y)})`);
      if (b.height !== a.height) parts.push(`字高 ${b.height}→${a.height}`);
      break;
    }
    case 'arrow': {
      if (a.kind !== 'arrow') return '实体类型变化';
      if (b.x !== a.x || b.y !== a.y) parts.push(`尖端 (${fmt(b.x)}, ${fmt(b.y)}) → (${fmt(a.x)}, ${fmt(a.y)})`);
      if (b.size !== a.size) parts.push(`尺寸 ${b.size}→${a.size}`);
      if (b.direction !== a.direction) parts.push(`朝向 ${b.direction}→${a.direction}`);
      break;
    }
    case 'dimension': {
      if (a.kind !== 'dimension') return '实体类型变化';
      if (b.label !== a.label) parts.push(`标注值 ${b.label} → ${a.label}`);
      if (b.offset !== a.offset) parts.push(`引出距 ${b.offset}→${a.offset}`);
      if (b.axis !== a.axis) parts.push(`轴向 ${b.axis}→${a.axis}`);
      if (b.x1 !== a.x1 || b.y1 !== a.y1 || b.x2 !== a.x2 || b.y2 !== a.y2) {
        parts.push(`端点 (${fmt(b.x1)}, ${fmt(b.y1)}) → (${fmt(b.x2)}, ${fmt(b.y2)}) 改为 (${fmt(a.x1)}, ${fmt(a.y1)}) → (${fmt(a.x2)}, ${fmt(a.y2)})`);
      }
      break;
    }
  }
  return parts.join('；');
}

/** 同一对象的多个 kind 配对 → 修改行；池框改了而名称文本只是跟随移动时并成一行。 */
function buildModifications(
  name: string,
  pairs: Array<{ b: CadEntity; a: CadEntity }>
): ObjectModification[] {
  const rows: ObjectModification[] = pairs.map(({ b, a }) => ({
    object: name,
    kind: b.kind,
    layer: a.layer,
    before: entitySummary(b),
    after: entitySummary(a),
    delta: entityDelta(b, a) || '几何参数变化',
  }));
  // 池体（矩形池 plate / 圆池 circle）改了而名称文本只是跟随移动时并成一行
  const shapeIdx = rows.findIndex((r) => r.kind === 'plate' || r.kind === 'circle');
  const textIdx = rows.findIndex((r) => r.kind === 'text');
  if (shapeIdx >= 0 && textIdx >= 0) {
    const textPair = pairs[textIdx];
    if (textPair.b.kind === 'text' && textPair.a.kind === 'text' && textPair.b.content === textPair.a.content) {
      rows[shapeIdx].delta = `${rows[shapeIdx].delta}；名称文本跟随移动（内容未变）`;
      rows.splice(textIdx, 1);
    }
  }
  return rows;
}

export function diffDocuments(
  before: CadDocumentState,
  after: CadDocumentState,
  objects?: Record<string, string>
): DocumentDiff {
  // ---- K4 对象级配对：按（对象名, kind）唯一配对 ----
  const pairedBefore = new Set<CadEntity>();
  const pairedAfter = new Set<CadEntity>();
  const modified: ObjectModification[] = [];
  let unchanged = 0;

  if (objects) {
    const group = (doc: CadDocumentState) => {
      const byName = new Map<string, Map<string, CadEntity[]>>();
      for (const e of doc.entities) {
        const name = objects[e.sourceStepId];
        if (!name) continue;
        const byKind = byName.get(name) ?? new Map<string, CadEntity[]>();
        const list = byKind.get(e.kind) ?? [];
        list.push(e);
        byKind.set(e.kind, list);
        byName.set(name, byKind);
      }
      return byName;
    };
    const bm = group(before);
    const am = group(after);
    for (const [name, bKinds] of bm) {
      const aKinds = am.get(name);
      if (!aKinds) continue;
      const pairs: Array<{ b: CadEntity; a: CadEntity }> = [];
      let pairable = true;
      for (const [kind, bList] of bKinds) {
        const aList = aKinds.get(kind);
        if (!aList || bList.length !== 1 || aList.length !== 1) {
          pairable = false;
          break;
        }
        pairs.push({ b: bList[0], a: aList[0] });
      }
      if (!pairable) continue; // 重名/多件：不猜，交给对象级新增/删除
      for (const { b, a } of pairs) {
        pairedBefore.add(b);
        pairedAfter.add(a);
      }
      const changed = pairs.filter(({ b, a }) => entitySignature(b) !== entitySignature(a));
      unchanged += pairs.length - changed.length;
      if (changed.length > 0) modified.push(...buildModifications(name, changed));
    }
  }

  const nameOf = (e: CadEntity) => objects?.[e.sourceStepId];
  const restBefore = before.entities.filter((e) => !pairedBefore.has(e));
  const restAfter = after.entities.filter((e) => !pairedAfter.has(e));
  const anonBefore = restBefore.filter((e) => !nameOf(e));
  const anonAfter = restAfter.filter((e) => !nameOf(e));

  // ---- 未配对明细：纯几何多重集比对（匿名实体）----
  const b = multiset(anonBefore);
  const a = multiset(anonAfter);

  const added: Map<string, { count: number; rep: CadEntity }> = new Map();
  const removed: Map<string, { count: number; rep: CadEntity }> = new Map();
  for (const [sig, { count, rep }] of a) {
    const bc = b.get(sig)?.count ?? 0;
    if (count > bc) added.set(sig, { count: count - bc, rep });
    unchanged += Math.min(count, bc);
  }
  for (const [sig, { count, rep }] of b) {
    const ac = a.get(sig)?.count ?? 0;
    if (count > ac) removed.set(sig, { count: count - ac, rep });
  }

  // ---- 对象级新增/删除（有对象名但配不上）----
  const addedObjects = toChanges(multiset(restAfter.filter((e) => !!nameOf(e))), objects);
  const removedObjects = toChanges(multiset(restBefore.filter((e) => !!nameOf(e))), objects);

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

  const sum = (m: Map<string, { count: number }>) => [...m.values()].reduce((n, v) => n + v.count, 0);

  return {
    added: toChanges(added),
    removed: toChanges(removed),
    modified,
    addedObjects,
    removedObjects,
    layersAdded,
    layersRemoved,
    layersChanged,
    counts: {
      before: before.entities.length,
      after: after.entities.length,
      added: sum(added),
      removed: sum(removed),
      unchanged,
      modified: modified.length,
      addedObjects: addedObjects.reduce((n, v) => n + v.count, 0),
      removedObjects: removedObjects.reduce((n, v) => n + v.count, 0),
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
  /** K4：执行时记录的对象名映射（stepId → 对象名）；缺省则退回纯几何明细 */
  objects?: Record<string, string>;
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
    diff: diffDocuments(before, after, meta.objects),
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

  const hasObjectLevel =
    diff.modified.length > 0 || diff.addedObjects.length > 0 || diff.removedObjects.length > 0;
  const hasDetail = diff.added.length > 0 || diff.removed.length > 0;

  if (!hasObjectLevel && !hasDetail) {
    lines.push(`- 零实体变化（${diff.counts.unchanged} 个实体与改前一致）`);
  } else {
    if (diff.modified.length) {
      lines.push(
        `### 修改（按对象）（${diff.modified.length} 个）`,
        '',
        '| 对象 | 类型 | 改前 | 改后 | Δ |',
        '|---|---|---|---|---|'
      );
      for (const m of diff.modified) {
        lines.push(`| ${m.object} | ${m.kind} | ${m.before} | ${m.after} | ${m.delta} |`);
      }
      lines.push('');
    }
    if (diff.removedObjects.length) {
      lines.push(
        `### 删除对象（${diff.counts.removedObjects} 个）`,
        '',
        '| 对象 | 类型 | 图层 | 几何 | 数量 |',
        '|---|---|---|---|---|'
      );
      for (const c of diff.removedObjects) {
        lines.push(`| ${c.object ?? '—'} | ${c.kind} | ${c.layer} | ${c.summary} | ×${c.count} |`);
      }
      lines.push('');
    }
    if (diff.addedObjects.length) {
      lines.push(
        `### 新增对象（${diff.counts.addedObjects} 个）`,
        '',
        '| 对象 | 类型 | 图层 | 几何 | 数量 |',
        '|---|---|---|---|---|'
      );
      for (const c of diff.addedObjects) {
        lines.push(`| ${c.object ?? '—'} | ${c.kind} | ${c.layer} | ${c.summary} | ×${c.count} |`);
      }
      lines.push('');
    }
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
