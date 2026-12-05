import { DeterministicRule, PlanStep, RuleCheckResult } from './cadTypes';
import { isTankStep } from './planLinks';

export interface WaterQualityIndicator {
  code: string;
  aliases: string[];
}

/** 受控水质词表：只校术语登记，不校数值、限值或规范适用性。 */
export const WATER_QUALITY_INDICATORS: WaterQualityIndicator[] = [
  { code: 'CODcr', aliases: ['COD', 'CODCr', '化学需氧量'] },
  { code: 'CODMn', aliases: ['CODMn', '高锰酸盐指数'] },
  { code: 'BOD5', aliases: ['BOD5', '五日生化需氧量'] },
  { code: 'SS', aliases: ['SS', '悬浮物'] },
  { code: 'NH3-N', aliases: ['NH3-N', '氨氮'] },
  { code: 'TN', aliases: ['TN', '总氮'] },
  { code: 'TP', aliases: ['TP', '总磷'] },
  { code: 'pH', aliases: ['pH'] },
];

const WQ_CONTEXT = /进水|出水|原水|水质|指标|mg\s*\/\s*l|ntu/i;
const ASCII_TOKEN = /[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*/g;
const NON_INDICATOR_TOKENS = new Set([
  'MG', 'ML', 'NTU', 'US', 'CM', 'MM', 'KV', 'KPA', 'MPA', 'PPM', 'KW', 'KWH',
  'EL', 'CAD', 'AI4CAD', 'PLC', 'DCS', 'SCADA',
]);

function normalizeToken(token: string): string {
  return token.toUpperCase().replace(/[_\s-]/g, '');
}

const ALIAS_TO_CODE = new Map<string, string>();
for (const indicator of WATER_QUALITY_INDICATORS) {
  for (const alias of indicator.aliases) {
    ALIAS_TO_CODE.set(normalizeToken(alias), indicator.code);
  }
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function nearestCode(token: string): string | null {
  const normalized = normalizeToken(token);
  let best: string | null = null;
  for (const alias of ALIAS_TO_CODE.keys()) {
    if (editDistanceAtMostOne(normalized, alias)) {
      best = ALIAS_TO_CODE.get(alias) ?? best;
      break;
    }
  }
  return best;
}

export function waterQualityVocabularyOk(content: string): boolean {
  return inspectWaterQualityText(content).length === 0;
}

export function inspectWaterQualityText(content: string): { token: string; suggestion?: string }[] {
  const text = String(content ?? '');
  const tokenMatches = [...text.matchAll(ASCII_TOKEN)];
  const hasKnown = tokenMatches.some((m) => ALIAS_TO_CODE.has(normalizeToken(m[0])))
    || WATER_QUALITY_INDICATORS.some((i) => i.aliases.some((a) => text.includes(a)));
  if (!WQ_CONTEXT.test(text) && !hasKnown) return [];
  const unknown: { token: string; suggestion?: string }[] = [];
  const seen = new Set<string>();
  for (const match of tokenMatches) {
    const token = match[0];
    if (token.length < 2) continue;
    const offset = match.index ?? 0;
    const before = text.slice(Math.max(0, offset - 16), offset);
    const after = text.slice(offset + token.length, offset + token.length + 24);
    const nearContext = /(?:进水|出水|原水|水质|指标)\s*[：:]?\s*$/.test(before);
    const nearValue = /^\s*(?:[≥≤><=约]\s*)?\d/.test(after);
    if (!nearContext && !nearValue) continue;
    const normalized = normalizeToken(token);
    if (ALIAS_TO_CODE.has(normalized) || NON_INDICATOR_TOKENS.has(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    const suggestion = nearestCode(token) ?? undefined;
    unknown.push({ token, ...(suggestion ? { suggestion } : {}) });
  }
  return unknown;
}

export function validateWaterQualityText(
  content: string,
  stepId: string,
  rules: DeterministicRule[]
): RuleCheckResult[] {
  const rule = rules.find((r) => r.id === 'RULE_WATER_QUALITY_VOCAB');
  if (!rule?.enabled) return [];
  const unknown = inspectWaterQualityText(content);
  if (unknown.length === 0) return [];
  const detail = unknown.map((u) => `${u.token}${u.suggestion ? `（是否想写 ${u.suggestion}？）` : ''}`).join('、');
  return [{
    stepId,
    ruleId: rule.id,
    ruleName: rule.name,
    severity: rule.severity,
    field: 'content',
    message: `水质文本含未登记指标词：${detail}。词表只认已登记术语；新增指标请先登记并复核。`,
  }];
}

export interface ProcessNode {
  id: string;
  aliases: string[];
}

/** 节点词表是化工废水常见单元的保守子集；未登记节点不参与合法性裁决。 */
export const PROCESS_NODES: ProcessNode[] = [
  { id: 'screening', aliases: ['粗格栅', '细格栅', '格栅'] },
  { id: 'aerated_grit', aliases: ['曝气沉砂池', '沉砂池'] },
  { id: 'equalization', aliases: ['调节池', '均质池'] },
  { id: 'neutralization', aliases: ['中和反应池', '中和池'] },
  { id: 'coagulation', aliases: ['混凝沉淀池', '混凝池', '沉淀池'] },
  { id: 'hydrolysis', aliases: ['水解酸化池'] },
  { id: 'contact_oxidation', aliases: ['接触氧化池', '生物接触氧化池'] },
  { id: 'secondary_clarifier', aliases: ['二沉池', '二次沉淀池'] },
  { id: 'mbr', aliases: ['膜生物反应池', 'MBR'] },
  { id: 'membrane', aliases: ['膜处理系统', '膜系统'] },
  { id: 'evaporation', aliases: ['蒸发结晶系统', '蒸发结晶'] },
  { id: 'outfall', aliases: ['排放口', '排水口'] },
];

const NODE_ALIAS = new Map<string, string>();
for (const node of PROCESS_NODES) {
  for (const alias of node.aliases) NODE_ALIAS.set(normalizeNodeLabel(alias), node.id);
}

function normalizeNodeLabel(label: string): string {
  return String(label ?? '')
    .replace(/^\s*(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d+[.、]?)\s*/, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

export function processNodeOf(label: string): string | null {
  return NODE_ALIAS.get(normalizeNodeLabel(label)) ?? null;
}

export const ALLOWED_TRANSITIONS: ReadonlySet<string> = new Set([
  'screening>aerated_grit', 'screening>equalization',
  'aerated_grit>equalization', 'aerated_grit>neutralization',
  'equalization>neutralization', 'equalization>hydrolysis', 'equalization>contact_oxidation',
  'neutralization>coagulation', 'neutralization>hydrolysis',
  'coagulation>hydrolysis', 'coagulation>contact_oxidation', 'coagulation>secondary_clarifier',
  'hydrolysis>contact_oxidation', 'hydrolysis>mbr',
  'contact_oxidation>secondary_clarifier', 'contact_oxidation>mbr',
  'secondary_clarifier>outfall', 'secondary_clarifier>membrane', 'secondary_clarifier>evaporation',
  'mbr>outfall', 'mbr>membrane', 'mbr>evaporation',
  'membrane>outfall', 'membrane>evaporation',
]);

/** 只登记高置信反向/末端倒流；未登记迁移是“待确认”，不是非法。 */
export const FORBIDDEN_TRANSITIONS: ReadonlySet<string> = new Set([
  'outfall>screening', 'outfall>aerated_grit', 'outfall>equalization', 'outfall>neutralization',
  'outfall>coagulation', 'outfall>hydrolysis', 'outfall>contact_oxidation',
  'outfall>secondary_clarifier', 'outfall>mbr', 'outfall>membrane', 'outfall>evaporation',
  'secondary_clarifier>screening', 'secondary_clarifier>aerated_grit', 'secondary_clarifier>equalization',
  'secondary_clarifier>neutralization', 'secondary_clarifier>coagulation',
  'secondary_clarifier>hydrolysis', 'secondary_clarifier>contact_oxidation',
  'contact_oxidation>screening', 'contact_oxidation>aerated_grit', 'contact_oxidation>equalization',
  'contact_oxidation>neutralization', 'contact_oxidation>coagulation', 'contact_oxidation>hydrolysis',
  'hydrolysis>screening', 'hydrolysis>aerated_grit', 'hydrolysis>equalization',
  'coagulation>screening', 'coagulation>aerated_grit', 'coagulation>equalization',
  'neutralization>screening', 'neutralization>aerated_grit', 'neutralization>equalization',
  'membrane>screening', 'membrane>aerated_grit', 'membrane>equalization', 'membrane>neutralization',
  'membrane>coagulation', 'membrane>hydrolysis', 'membrane>contact_oxidation', 'membrane>secondary_clarifier',
  'evaporation>screening', 'evaporation>aerated_grit', 'evaporation>equalization', 'evaporation>neutralization',
  'evaporation>coagulation', 'evaporation>hydrolysis', 'evaporation>contact_oxidation',
  'evaporation>secondary_clarifier', 'evaporation>mbr', 'evaporation>membrane',
]);

export function processSequenceLegal(labels: string[]): boolean {
  const nodes = labels.map(processNodeOf);
  for (let i = 1; i < nodes.length; i += 1) {
    const a = nodes[i - 1];
    const b = nodes[i];
    if (a && b && FORBIDDEN_TRANSITIONS.has(`${a}>${b}`)) return false;
  }
  return true;
}

export function processSequenceFullyRegistered(labels: string[]): boolean {
  const nodes = labels.map(processNodeOf);
  if (nodes.some((n) => n === null)) return false;
  for (let i = 1; i < nodes.length; i += 1) {
    if (!ALLOWED_TRANSITIONS.has(`${nodes[i - 1]}>${nodes[i]}`)) return false;
  }
  return true;
}

export function validateProcessSequence(steps: PlanStep[], rules: DeterministicRule[]): RuleCheckResult[] {
  const blockRule = rules.find((r) => r.id === 'RULE_PROCESS_SEQUENCE');
  const reviewRule = rules.find((r) => r.id === 'RULE_PROCESS_SEQUENCE_REVIEW');
  if (!blockRule?.enabled && !reviewRule?.enabled) return [];
  // 圆池（M-L）同样是构筑物：漏掉它会让序列门禁既漏判非法迁移、又误报"跳池"未登记迁移
  const tanks = steps.filter((s) => s.enabled && isTankStep(s));
  if (tanks.length < 2) return [];
  const labels = tanks.map((s) => String(s.params.label ?? '').trim());
  const nodes = labels.map(processNodeOf);
  const results: RuleCheckResult[] = [];
  for (let i = 0; i < tanks.length; i += 1) {
    if (!nodes[i] && reviewRule?.enabled) {
      results.push({
        stepId: tanks[i].stepId,
        ruleId: reviewRule.id,
        ruleName: reviewRule.name,
        severity: reviewRule.severity,
        field: 'label',
        message: `构筑物「${labels[i]}」未登记节点词表，无法参与工艺序列合法性裁决。`,
      });
      continue;
    }
    if (i === 0) continue;
    const a = nodes[i - 1];
    const b = nodes[i];
    if (!a || !b) continue;
    const edge = `${a}>${b}`;
    if (FORBIDDEN_TRANSITIONS.has(edge) && blockRule?.enabled) {
      results.push({
        stepId: tanks[i].stepId,
        ruleId: blockRule.id,
        ruleName: blockRule.name,
        severity: blockRule.severity,
        field: 'label',
        message: `非法工艺迁移：${labels[i - 1]} → ${labels[i]}（${edge}）。末端倒流/返回上游不属于本串行工艺链。`,
      });
    } else if (!ALLOWED_TRANSITIONS.has(edge) && reviewRule?.enabled) {
      results.push({
        stepId: tanks[i].stepId,
        ruleId: reviewRule.id,
        ruleName: reviewRule.name,
        severity: reviewRule.severity,
        field: 'label',
        message: `未登记工艺迁移：${labels[i - 1]} → ${labels[i]}（${edge}），需人工确认；本规则不替工艺专业裁决。`,
      });
    }
  }
  return results;
}
