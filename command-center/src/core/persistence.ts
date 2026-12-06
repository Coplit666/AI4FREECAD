/**
 * persistence — 会话持久化（localStorage，fail-safe）。
 *
 * 与产品语义的分工：图纸/审计是产品（门禁与指纹管着它们），会话恢复只是 UI 便利——
 * 所以这里的一切失败（配额、损坏、版本不符）都静默回退到初始状态，绝不阻断。
 * 键带版本号，结构演进时旧会话自然作废。
 */

export const SESSION_KEY = 'ai4cad.session.v1';
// M-I：领域转向环保工艺（模块/规则/预设全置换）后旧机械会话的冻结 catalog/rules 会
// 掩盖新域词汇，bump 让旧会话整体作废重引导（fail-safe 设计内，3 于 2026-11-22 M-I）
// M-J 后续规则深化：旧会话会恢复旧规则快照并跳过登记装载，4 于 2026-11-24 递增。
// M-K/K5：catalog 增标注 target 参数——旧会话的冻结 catalog 会吞掉 target，5 于 2026-12-05 递增。
// M-L：catalog 增圆池模块 DRAW_ROUND_TANK（+ 管线 arrow 参数）——旧会话冻结目录会吞掉新模块，6 递增。
// M-M：规则集增 ENV.LAYOUT.002（管线不穿第三方池体）——旧会话的冻结规则会跳过新门禁，7 递增。
// M-M 场地要素：catalog 增 3 个模块 + 2 个图层 + ENV.SITE.001——旧会话冻结目录会吞掉新模块，8 递增。
export const SESSION_VERSION = 8;

export interface KVStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 可注入存储（测试用内存实现；浏览器默认 localStorage）。 */
let storeOverride: KVStore | null = null;
export function setStoreForTests(store: KVStore | null): void {
  storeOverride = store;
}
function store(): KVStore | null {
  if (storeOverride) return storeOverride;
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

export interface PersistedSession {
  version: number;
  savedAt: string;
  prompt: string;
  intentSummary: string | null;
  steps: unknown;
  doc: unknown;
  auditLog: unknown;
  rules: unknown;
  catalog: unknown;
}

export function saveSession(state: {
  prompt: string;
  intentSummary: string | null;
  steps: unknown;
  doc: unknown;
  auditLog: unknown;
  rules: unknown;
  catalog: unknown;
}): void {
  const s = store();
  if (!s) return;
  try {
    const payload: PersistedSession = {
      version: SESSION_VERSION,
      savedAt: new Date().toISOString(),
      ...state,
    };
    s.setItem(SESSION_KEY, JSON.stringify(payload));
  } catch {
    // 配额满/隐私模式：静默放弃，不打断操作
  }
}

export function loadSession(): PersistedSession | null {
  const s = store();
  if (!s) return null;
  let raw: string | null = null;
  try {
    raw = s.getItem(SESSION_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PersistedSession;
    if (parsed?.version !== SESSION_VERSION || typeof parsed.savedAt !== 'string') return null;
    return parsed;
  } catch {
    return null; // 损坏会话当作不存在
  }
}

export function clearSession(): void {
  const s = store();
  if (!s) return;
  try {
    s.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}
