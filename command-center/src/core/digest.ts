/**
 * digest — 内容指纹单一真源（口径对齐主仓 ai4cad digest.py）：
 *   · 折 LF 再哈希：CRLF checkout 与 LF 产物必须得到同一指纹（假漂移消灭）；
 *   · 返回完整 64 位十六进制（与主仓 data_sha256 可直接对照），树指纹取前 16 位；
 *   · canonical JSON：键递归排序 + 紧凑分隔 —— 与 Python
 *     json.dumps(sort_keys=True, separators=(',',':'), ensure_ascii=False) 逐字节同构，
 *     跨栈指纹（前端 / ir2dxf）才串得起来。
 *
 * 纯 TS sha256：审计指纹要在浏览器（AuditExportView 导出）与 Node（测试/服务端）
 * 同步算出，WebCrypto 是异步的不合用。正确性由 digest.test.ts 钉着
 * （标准向量 + node:crypto 交叉验证）。
 */

export const CC_ENGINE_ID = 'ai4cad-command-center@0.1.0';

/* ---------- sha256（纯 TS，FIPS 180-4） ---------- */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function sha256_hex(input: string | Uint8Array): string {
  const data = typeof input === 'string' ? utf8Bytes(input) : input;
  const bitLen = data.length * 8;
  // 填充：0x80 + 0x00… + 64 位大端长度
  const paddedLen = ((data.length + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 4, bitLen >>> 0);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000));

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;

  for (let block = 0; block < paddedLen; block += 64) {
    for (let t = 0; t < 16; t++) w[t] = dv.getUint32(block + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] = (H[i] + v) >>> 0));
  }
  return Array.from(H).map((x) => x.toString(16).padStart(8, '0')).join('');
}

/* ---------- 口径函数 ---------- */

/** CRLF → LF（主仓 digest.normalize_lf 同口径）。 */
export function lf_normalize(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** canonical JSON：键递归排序 + 紧凑分隔（与 Python sort_keys 紧凑式逐字节同构）。 */
export function canonical_json(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

/** 内容指纹：canonical JSON（UTF-8）后 sha256，完整 64 位十六进制。
 *  与 ir2dxf.digest.content_sha256（Python sort_keys 紧凑式）逐字节同构。 */
export function content_sha256(value: unknown): string {
  return sha256_hex(utf8Bytes(canonical_json(value)));
}

/** 树指纹口径：取前 16 位（与主仓 rules_tree_sha256 同截断）。 */
export function short16(hex64: string): string {
  return hex64.slice(0, 16);
}
