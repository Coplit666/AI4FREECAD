import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  canonical_json,
  content_sha256,
  lf_normalize,
  sha256_hex,
  short16,
} from './digest';

test('sha256: FIPS 标准向量', () => {
  assert.equal(
    sha256_hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  assert.equal(
    sha256_hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  // 跨 64 字节块边界（55/56/63 字节 UTF-8 输入）
  assert.equal(sha256_hex('a'.repeat(55)), createHash('sha256').update('a'.repeat(55)).digest('hex'));
  assert.equal(sha256_hex('a'.repeat(56)), createHash('sha256').update('a'.repeat(56)).digest('hex'));
  assert.equal(sha256_hex('a'.repeat(63)), createHash('sha256').update('a'.repeat(63)).digest('hex'));
});

test('sha256: 与 node:crypto 交叉验证（含中文与多块输入）', () => {
  for (const s of ['中文指纹', 'x'.repeat(200), '中文' + 'y'.repeat(100)]) {
    assert.equal(sha256_hex(s), createHash('sha256').update(s, 'utf8').digest('hex'));
  }
});

test('lf_normalize: CRLF 折 LF（同内容同指纹）', () => {
  assert.equal(lf_normalize('a\r\nb'), 'a\nb');
  assert.equal(sha256_hex(lf_normalize('a\r\nb')), sha256_hex('a\nb'));
});

test('canonical_json: 递归排序 + 紧凑（Python sort_keys 紧凑式逐字节同构）', () => {
  const obj = { b: 1, a: '中文\nx', n: 0.5, arr: [{ y: 2, x: 1 }] };
  assert.equal(canonical_json(obj), '{"a":"中文\\nx","arr":[{"x":1,"y":2}],"b":1,"n":0.5}');
});

test('跨栈基准向量：与 ir2dxf.digest.content_sha256（Python）同一指纹', () => {
  const obj = { b: 1, a: '中文\nx', n: 0.5, arr: [{ y: 2, x: 1 }] };
  // Python 侧基准：json.dumps(obj, sort_keys=True, separators=(',',':'), ensure_ascii=False)
  assert.equal(
    content_sha256(obj),
    '194f629c040ec9b1a213670c2c26a98a36060736d20eb4e4502141ce9410e537'
  );
});

test('short16: 树指纹取前 16 位', () => {
  assert.equal(short16('0123456789abcdef0123456789abcdef'), '0123456789abcdef');
});
