import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearSession,
  loadSession,
  saveSession,
  setStoreForTests,
  SESSION_KEY,
  SESSION_VERSION,
} from './persistence';

/** 内存 KV 存储（模拟 localStorage） */
function memoryStore(): Map<string, string> {
  return new Map();
}

function makeStore(map: Map<string, string>) {
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => map.set(k, v),
    removeItem: (k: string) => map.delete(k),
  };
}

const SAMPLE = {
  prompt: '设计一块基板',
  intentSummary: '已完成拆解',
  steps: [{ stepId: 's1' }],
  doc: { layers: [], entities: [{ kind: 'plate', width: 10 }] },
  auditLog: [{ id: 'a1', rulesDigest: 'deadbeef' }],
  rules: [{ id: 'RULE_LAYER_CONVENTION', enabled: true }],
  catalog: [{ id: 'DRAW_BASE_PLATE' }],
};

test('save/load 往返相等', () => {
  const map = memoryStore();
  setStoreForTests(makeStore(map));
  saveSession(SAMPLE);
  const loaded = loadSession();
  assert.ok(loaded);
  assert.equal(loaded.version, SESSION_VERSION);
  assert.equal(loaded.prompt, SAMPLE.prompt);
  assert.deepEqual(loaded.doc, SAMPLE.doc);
  assert.deepEqual(loaded.auditLog, SAMPLE.auditLog);
  assert.match(loaded.savedAt, /^\d{4}-/);
});

test('无会话 → null', () => {
  setStoreForTests(makeStore(memoryStore()));
  assert.equal(loadSession(), null);
});

test('损坏 JSON → null（不当异常抛出）', () => {
  const map = memoryStore();
  map.set(SESSION_KEY, '{corrupted!!!');
  setStoreForTests(makeStore(map));
  assert.equal(loadSession(), null);
});

test('版本不符 → null（旧结构自然作废）', () => {
  const map = memoryStore();
  map.set(SESSION_KEY, JSON.stringify({ ...SAMPLE, version: 999, savedAt: '2026-01-01' }));
  setStoreForTests(makeStore(map));
  assert.equal(loadSession(), null);
});

test('M-J 前 v3 会话必须作废，不能恢复旧规则快照', () => {
  const map = memoryStore();
  map.set(SESSION_KEY, JSON.stringify({ ...SAMPLE, version: 3, savedAt: '2026-11-22' }));
  setStoreForTests(makeStore(map));
  assert.equal(loadSession(), null);
});

test('clearSession → null', () => {
  setStoreForTests(makeStore(memoryStore()));
  saveSession(SAMPLE);
  clearSession();
  assert.equal(loadSession(), null);
});

test('存储抛错静默吞掉（配额/隐私模式不阻断）', () => {
  const throwing = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceeded');
    },
    removeItem: () => {},
  };
  setStoreForTests(throwing);
  assert.doesNotThrow(() => saveSession(SAMPLE));
  assert.equal(loadSession(), null);
});

test('回退到全局存储路径不抛错（node:test 可能带/不带 localStorage）', () => {
  setStoreForTests(null);
  assert.doesNotThrow(() => saveSession(SAMPLE));
  assert.doesNotThrow(() => loadSession());
  assert.doesNotThrow(() => clearSession());
});
