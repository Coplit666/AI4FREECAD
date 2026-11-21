"""digest — 内容指纹单一真源（口径与主仓 ai4cad digest.py 及 Command Center 前端逐字对齐）。

两条口径写死在这里，别在调用方各写一遍：
  · **折 LF 再哈希**：CRLF checkout 与 LF 产物必须得到同一指纹（假漂移消灭）；
  · **canonical JSON**：sort_keys + 紧凑分隔 + ensure_ascii=False —— 与前端
    src/core/digest.ts 的 canonical_json 逐字节同构，跨栈指纹才串得起来
    （基准向量：{"a":"中文\\nx","arr":[{"x":1,"y":2}],"b":1,"n":0.5}
     → 194f629c040ec9b1a213670c2c26a98a36060736d20eb4e4502141ce9410e537，两侧测试钉着）。
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path


def normalize_lf(data: bytes) -> bytes:
    """CRLF → LF。用 bytes([13,10]) 写字面量，避开源码里的转义歧义（主仓同款）。"""
    return data.replace(bytes([13, 10]), bytes([10]))


def canonical_json(data: object) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def data_sha256(data: bytes) -> str:
    return hashlib.sha256(normalize_lf(data)).hexdigest()


def file_sha256(path: str | Path) -> str:
    return data_sha256(Path(path).read_bytes())


def content_sha256(data: object) -> str:
    """IR 内容指纹：canonical JSON（UTF-8）折 LF 后 sha256，完整 64 位十六进制。"""
    return hashlib.sha256(canonical_json(data).encode("utf-8")).hexdigest()
