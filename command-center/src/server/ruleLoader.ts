/**
 * ruleLoader — 主仓 ai4cad RuleLoader 口径的 TS 端口（fail-loud）。
 *
 * 逐条对齐 reference/ai4cad/src/cad_automation/rules/loader.py：
 *   · 阈值表达式：操作符须置于开头（>= <= != ≥ ≤ > < =），长前缀在前防 ">=" 被 ">" 截走；
 *     布尔拒绝；空串拒绝；操作符出现在中部判非法（历史漏洞："=5" 被当 EQ+'=5' 恒判违规）。
 *   · severity 词表：ERROR / WARNING / INFO / HINT（来自主仓 core/diagnostics.Severity）。
 *   · 兑现判据：头部 `条文 N → 编译 M` 声明数 ≠ 实际解析数 → 拒载（残缺产物不许当门禁）。
 *   · 文件口径：目录递归 + .yaml/.yml 后缀大小写不敏感 + 排序；0 条规则 → 拒载。
 *   · 树指纹：sha256(排序后 文件名utf8 + 文件字节) 取前 16 位（主仓 rules_tree_sha256 同口径）。
 *
 * 映射（明示降级）：ERROR → 引擎 block；WARNING/INFO/HINT → 引擎 warn。
 * `ui:` 扩展块携带 Command Center 引擎键与 UI 阈值；主仓 loader 容忍未知键，此处同。
 */
import fs from 'node:fs';
import path from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { canonical_json, content_sha256, sha256_hex, short16 } from '../core/digest';
import { DeterministicRule } from '../core/cadTypes';

export const SEVERITY_NAMES = ['ERROR', 'WARNING', 'INFO', 'HINT'] as const;
export type SeverityName = (typeof SEVERITY_NAMES)[number];

export type CheckOp = '<' | '<=' | '>' | '>=' | '=' | '!=';

export interface ThresholdExpr {
  property: string;
  op: CheckOp;
  value: number | string;
}

export interface YamlRule {
  id: string;
  target: string;
  description: string;
  severity: SeverityName;
  category: string;
  conditions: ThresholdExpr[];
  checks: ThresholdExpr[];
  source: string;
  ui?: Record<string, unknown>;
}

export class RuleFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleFileError';
  }
}

// 长前缀在前，避免 ">=4" 被 ">" 截走成 "=4"（与主仓同序）。
const LEADING_OPS: Array<[string, CheckOp]> = [
  ['>=', '>='], ['<=', '<='], ['!=', '!='],
  ['≥', '>='], ['≤', '<='],
  ['>', '>'], ['<', '<'], ['=', '='],
];
const OP_CHARS = '<>=!';
const SUFFIXES = new Set(['.yaml', '.yml']);

export function parse_threshold(prop: string, spec: unknown, where: string): [CheckOp, number | string] {
  if (typeof spec === 'boolean') {
    throw new RuleFileError(`${where}: ${prop} 阈值不能是布尔 ${spec}`);
  }
  if (typeof spec === 'number') return ['=', spec];
  if (typeof spec !== 'string') {
    throw new RuleFileError(`${where}: ${prop} 阈值类型不支持 ${String(spec)}`);
  }
  const text = spec.trim();
  if (!text) throw new RuleFileError(`${where}: ${prop} 阈值为空串（规则永不生效）`);
  for (const [prefix, op] of LEADING_OPS) {
    if (text.startsWith(prefix)) {
      const rest = text.slice(prefix.length).trim();
      const num = Number(rest);
      if (!Number.isFinite(num)) {
        throw new RuleFileError(`${where}: ${prop} 阈值不可解析 ${spec}`);
      }
      return [op, num];
    }
  }
  if (Array.from(text).some((c) => OP_CHARS.includes(c))) {
    throw new RuleFileError(`${where}: ${prop} 约束写法不合法（操作符须置于开头）${spec}`);
  }
  if ('0123456789.+-'.includes(text[0])) {
    const num = Number(text);
    if (!Number.isFinite(num)) throw new RuleFileError(`${where}: ${prop} 阈值不可解析 ${spec}`);
    return ['=', num];
  }
  return ['=', text]; // 字符串等值（如 when: type: "gate"）
}

/** 主仓 provisions_to_rules.declared_compiled 同口径：头部 `条文 N → 编译 M` 的 M。 */
export function declared_compiled(text: string): number | null {
  const m = /条文\s*\d+\s*→\s*编译\s*(\d+)/.exec(text);
  return m ? Number(m[1]) : null;
}

function as_exprs(
  propMap: Record<string, unknown> | undefined,
  where: string,
  kind: 'when' | 'check'
): ThresholdExpr[] {
  if (!propMap) return [];
  return Object.entries(propMap).map(([prop, val]) => {
    const [op, value] = parse_threshold(prop, val, `${where}.${kind}`);
    return { property: prop, op, value };
  });
}

export function parse_rules(data: unknown, where = '<inline>'): YamlRule[] {
  let items: unknown[];
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    if (!('rules' in obj)) throw new RuleFileError(`${where}: 缺少顶层 rules: 键`);
    if (obj.rules === null) {
      throw new RuleFileError(`${where}: 写了 rules: 键但段内为空（0 条规则）`);
    }
    if (!Array.isArray(obj.rules)) {
      throw new RuleFileError(`${where}: rules: 段必须是列表，收到 ${typeof obj.rules}`);
    }
    items = obj.rules;
  } else if (Array.isArray(data)) {
    items = data;
  } else {
    throw new RuleFileError(`${where}: YAML 顶层须为映射或列表`);
  }

  const rules: YamlRule[] = [];
  items.forEach((item, i) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new RuleFileError(`${where}[${i}]: 规则条目须为映射，收到 ${item === null ? 'null' : typeof item}`);
    }
    const rec = item as Record<string, unknown>;
    const rid = String(rec.id ?? '').trim();
    if (!rid) throw new RuleFileError(`${where}[${i}]: 规则缺 id（无法溯源）`);
    const loc = `${where}#${rid}`;
    const target = String(rec.target ?? '').trim();
    if (!target) throw new RuleFileError(`${loc}: 缺 target（无对象可绑定）`);
    const severity = (String(rec.severity ?? 'ERROR')).trim().toUpperCase();
    if (!SEVERITY_NAMES.includes(severity as SeverityName)) {
      throw new RuleFileError(
        `${loc}: severity ${String(rec.severity)} 不认识（可用 ${SEVERITY_NAMES.join(', ')}）——降级会绕过出图门禁`
      );
    }
    const checks = as_exprs(rec.check as Record<string, unknown> | undefined, loc, 'check');
    if (checks.length === 0) {
      throw new RuleFileError(`${loc}: 无 check 条目——该规则永远不会生效（空转）`);
    }
    rules.push({
      id: rid,
      target,
      description: typeof rec.description === 'string' ? rec.description : '',
      severity: severity as SeverityName,
      category: typeof rec.category === 'string' ? rec.category : '',
      conditions: as_exprs(rec.when as Record<string, unknown> | undefined, loc, 'when'),
      checks,
      source: typeof rec.source === 'string' ? rec.source : '',
      ui: (rec.ui && typeof rec.ui === 'object' && !Array.isArray(rec.ui))
        ? (rec.ui as Record<string, unknown>)
        : undefined,
    });
  });
  return rules;
}

export function rule_files(dirPath: string): string[] {
  const root = path.resolve(dirPath);
  if (fs.existsSync(root) && fs.statSync(root).isFile()) {
    throw new RuleFileError(`期望规则**目录**，却给了一个文件：${root}`);
  }
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new RuleFileError(`规则目录不存在：${root}`);
  }
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (SUFFIXES.has(path.extname(entry.name).toLowerCase())) out.push(full);
    }
  };
  walk(root);
  return out.sort();
}

function num_or_undef(ui: Record<string, unknown>, key: string): number | undefined {
  const v = ui[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** YAML 规则 → 引擎规则（ERROR→block，其余→warn 明示降级）。 */
export function to_deterministic_rule(r: YamlRule): DeterministicRule {
  const ui = r.ui ?? {};
  const out: DeterministicRule = {
    id: typeof ui.engine === 'string' && ui.engine ? ui.engine : r.id,
    name: typeof ui.name === 'string' && ui.name ? ui.name : r.id,
    description: r.description,
    category: r.category,
    enabled: ui.enabled !== false,
    severity: r.severity === 'ERROR' ? 'block' : 'warn',
    source: r.source,
  };
  if (num_or_undef(ui, 'thresholdValue') !== undefined) {
    out.thresholdValue = ui.thresholdValue as number;
    if (typeof ui.thresholdLabel === 'string') out.thresholdLabel = ui.thresholdLabel;
    if (typeof ui.thresholdUnit === 'string') out.thresholdUnit = ui.thresholdUnit;
    const min = num_or_undef(ui, 'thresholdMin');
    const max = num_or_undef(ui, 'thresholdMax');
    const step = num_or_undef(ui, 'thresholdStep');
    if (min !== undefined) out.thresholdMin = min;
    if (max !== undefined) out.thresholdMax = max;
    if (step !== undefined) out.thresholdStep = step;
  }
  if (typeof ui.stringPrefix === 'string' && ui.stringPrefix) out.stringPrefix = ui.stringPrefix;
  return out;
}

export interface LoadedRules {
  rules: DeterministicRule[];
  yamlRules: YamlRule[];
  files: string[];
  /** 树指纹（16 位）：sha256(排序后 文件名+原始字节)，主仓 rules_tree_sha256 同口径 */
  treeDigest: string;
  /** 生效规则集内容指纹（canonical JSON，64 位完整指纹） */
  contentDigest: string;
}

export function load_rules_dir(dirPath: string): LoadedRules {
  const files = rule_files(dirPath);
  const yamlRules: YamlRule[] = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const parsed = parse_rules(loadYaml(text) as unknown, file);
    const declared = declared_compiled(text);
    if (declared !== null && declared !== parsed.length) {
      throw new RuleFileError(
        `${file}: 头部声明 编译 ${declared} 条，实际解析出 ${parsed.length} 条——` +
          '机器产物残缺（半截写入 / 被手改 / 被截断），不许当门禁使用'
      );
    }
    if (parsed.length === 0) {
      throw new RuleFileError(`${file}: 0 条规则（rules: 为空或条目被整片注释——规则文件空转）`);
    }
    yamlRules.push(...parsed);
  }
  if (yamlRules.length === 0) {
    throw new RuleFileError(
      `规则目录无任何可读规则（${files.length} 个 yaml 文件解析出 0 条）：${dirPath}`
    );
  }
  // 树指纹：拼接 文件名utf8 + 文件原始字节（原始字节口径，不折 LF——与主仓一致）
  const parts: Uint8Array[] = [];
  for (const f of files) {
    parts.push(new TextEncoder().encode(path.basename(f)));
    parts.push(new Uint8Array(fs.readFileSync(f)));
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  const treeDigest = short16(sha256_hex(all));

  const rules = yamlRules.map(to_deterministic_rule);
  return {
    rules,
    yamlRules,
    files,
    treeDigest,
    contentDigest: content_sha256(canonical_json(rules)),
  };
}

/** 主仓 evaluator 口径的最小求值（数值优先转 float，否则原样比较）——口径互证测试用。 */
export function evaluate_expr(expr: ThresholdExpr, props: Record<string, unknown>): boolean {
  if (!(expr.property in props)) return false;
  const value = props[expr.property];
  const ref = expr.value;
  const numeric =
    (typeof value === 'number' ||
      (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))) &&
    (typeof ref === 'number' ||
      (typeof ref === 'string' && ref.trim() !== '' && Number.isFinite(Number(ref))));
  const a: number | string = numeric ? Number(value) : String(value);
  const b: number | string = numeric ? Number(ref) : String(ref);
  const lt = typeof a === 'number' && typeof b === 'number' ? a < b : String(a) < String(b);
  const eq = a === b;
  switch (expr.op) {
    case '<': return lt;
    case '<=': return lt || eq;
    case '>': return !lt && !eq;
    case '>=': return !lt;
    case '=': return eq;
    case '!=': return !eq;
  }
}
