"""原件指针 sidecar（D18 前置）。

主仓 ROW_FIELDS 是闭名单：指针格塞进 return_data.yaml 会被装载器拒——
所以指针住本工具自己的 sidecar，与登记行按 id 对账。复算公式与状态词表
沿用主仓 config/original_pointers.py（bytes-v1 原样 sha256 / bytes-lf-v1 折 LF；
尺寸维按盘上真实字节数）。默认只点名（D18 的 b 路）；--require-pointers 翻红，
等 D18 拍板后把默认翻过去。
"""
from __future__ import annotations

import hashlib
import re
from pathlib import Path

import yaml

POINTER_SCHEMA = "retreg-return-pointers/1"
POINTER_DOC_KEYS = ("schema", "pointers")
POINTER_FIELDS = ("id", "path", "scheme", "sha256", "bytes")

#: 与主仓 original_pointers.SCHEMES 同形（同一条公式，两处实现以 tests/test_compat.py 互喂对账）
SCHEMES = {
    "bytes-v1": lambda data: hashlib.sha256(data).hexdigest(),
    "bytes-lf-v1": lambda data: hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest(),
}

#: 状态词表沿用主仓十态里 sidecar 用得到的那些
ST_VERIFIED = "verified"
ST_STALE = "stale"
ST_MALFORMED = "malformed"
ST_NO_PATH = "no_path"
ST_ABSENT = "absent"
ST_UNREADABLE = "unreadable"
PROBLEM_STATES = (ST_STALE, ST_MALFORMED)
UNVERIFIED_STATES = (ST_NO_PATH, ST_ABSENT, ST_UNREADABLE)

_HEX64 = re.compile(r"\A[0-9a-f]{64}\Z")


class PointerError(ValueError):
    """sidecar 读不出或形状不对。"""


def fingerprint(path, scheme: str) -> "tuple[str, int]":
    """按指定尺子算 (十六进制摘要, 盘上字节数)。尺子不认就抛——不猜（A58 教训）。"""
    if scheme not in SCHEMES:
        raise PointerError(f"不认的尺子 {scheme!r}——只有 {sorted(SCHEMES)}；"
                           "件里声明哪把就用哪把，本工具不猜")
    data = Path(path).read_bytes()
    return str(SCHEMES[scheme](data)), len(data)


def load_pointers(path) -> "list[dict]":
    p = Path(path)
    if not p.is_file():
        raise PointerError(f"指针 sidecar 不存在：{p.name}")
    try:
        doc = yaml.safe_load(p.read_text(encoding="utf-8"))
    except Exception as ex:
        raise PointerError(f"sidecar 读不出：{p.name}：{ex}") from ex
    if not isinstance(doc, dict):
        raise PointerError("sidecar 顶层不是映射")
    unknown_top = sorted(str(k) for k in doc if str(k) not in POINTER_DOC_KEYS)
    if unknown_top:
        raise PointerError(f"sidecar 顶层有名单外的节 {unknown_top}——合法只有 {list(POINTER_DOC_KEYS)}")
    if str(doc.get("schema") or "") != POINTER_SCHEMA:
        raise PointerError(f"sidecar schema 是 {doc.get('schema')!r}，认的是 {POINTER_SCHEMA!r}")
    rows = doc.get("pointers")
    if rows is None or not isinstance(rows, list):
        raise PointerError("缺 `pointers:` 列表——缺段与空列表是两件事")
    out: "list[dict]" = []
    seen: "set[str]" = set()
    for i, raw in enumerate(rows, start=1):
        if not isinstance(raw, dict):
            raise PointerError(f"sidecar 第 {i} 行不是映射")
        unknown = sorted(str(k) for k in raw if str(k) not in POINTER_FIELDS)
        if unknown:
            raise PointerError(f"sidecar 第 {i} 行有名单外的字段 {unknown}"
                               f"——合法只有 {list(POINTER_FIELDS)}")
        pid = str(raw.get("id") or "").strip()
        if not pid:
            raise PointerError(f"sidecar 第 {i} 行没写 id——指针不知道替哪一行作证")
        if pid in seen:
            raise PointerError(f"sidecar 里 {pid!r} 登记了多行——一份原件指针只许对一个 id")
        seen.add(pid)
        out.append({"id": pid, "path": str(raw.get("path") or ""),
                    "scheme": str(raw.get("scheme") or ""),
                    "sha256": str(raw.get("sha256") or ""), "bytes": raw.get("bytes")})
    return out


def verify_pointer(p: dict) -> "tuple[str, str]":
    """复算一条指针，返回 (状态, 一句话)。状态落在 PROBLEM/UNVERIFIED/verified 之一。"""
    if p["scheme"] not in SCHEMES:
        return ST_MALFORMED, f"scheme {p['scheme']!r} 不在 {sorted(SCHEMES)}"
    if not _HEX64.fullmatch(p["sha256"]):
        return ST_MALFORMED, "sha256 不是 64 位十六进制——半填的登记格比没有更坏"
    if not p["path"]:
        return ST_NO_PATH, "没有路径格——没核"
    fp = Path(p["path"])
    if not fp.is_file():
        return ST_ABSENT, f"原件不在盘上（{fp.name}）——换机器/挪走都不等于「核过且相符」"
    try:
        digest, size = fingerprint(fp, p["scheme"])
    except OSError as ex:
        return ST_UNREADABLE, f"读不出原件字节（{type(ex).__name__}）"
    if digest != p["sha256"]:
        return ST_STALE, "哈希不符——宣称已经在说假话（换了版本/被改过）"
    if p["bytes"] is not None and str(p["bytes"]).strip() and int(p["bytes"]) != size:
        return ST_STALE, f"尺寸不符：宣称 {p['bytes']}，盘上 {size}"
    return ST_VERIFIED, "复算相符"


def write_sidecar(path, rows: "list[dict]") -> None:
    """把指针行写成 sidecar（fingerprint --yaml 的落盘形态）。"""
    lines = [f"schema: {POINTER_SCHEMA}", "pointers:"]
    for r in rows:
        lines += [f"  - id: {r['id']}", f"    path: {r['path']}",
                  f"    scheme: {r['scheme']}", f"    sha256: {r['sha256']}",
                  f"    bytes: {r['bytes']}"]
    Path(path).write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
