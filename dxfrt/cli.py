"""dxfrt CLI。

退出码与主仓三态同构：
- 0 全绿：逐实体对账零差异、自证三条件全过、无可见账目
- 1 判红：暂存件已删、交付位置零落盘（判红即无产物），报告照留
- 2 前置不满足：缺 ezdxf / 文件不在 / 就地覆盖被拒
- 3 已发布但带可见账目（非全绿）：少比一项、handle 重配、表条目新增等
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
from collections import Counter
from pathlib import Path

from dxfrt import __version__, inventory, reconcile
from dxfrt.inventory import InventoryError
from dxfrt.report import census_md, redact, roundtrip_md, write_report

RC_GREEN, RC_RED, RC_PRECONDITION, RC_NOTES = 0, 1, 2, 3


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _same_target(a: Path, b: Path) -> bool:
    try:
        if a.exists() and b.exists() and os.path.samefile(a, b):
            return True
    except OSError:
        pass
    return a.resolve() == b.resolve()


def _write_stage(doc, staged: Path) -> None:
    doc.saveas(str(staged))


def _audit_counts(auditor) -> dict:
    return {"errors": len(getattr(auditor, "errors", []) or []),
            "fixes": len(getattr(auditor, "fixes", []) or [])}


def _selfcheck(inv_a: dict, inv_b: dict, audit_a: dict, audit_b: dict,
               hash_a: str, hash_b: str) -> "tuple[dict, list, list]":
    """自证三条件：实体多重集在对账里判；这里管表条目/头变量/rootdict/版本/audit/输入零改动。"""
    reds: "list[str]" = []
    warns: "list[str]" = []
    t_dis: "list[str]" = []
    t_app: "list[str]" = []
    for t, names_a in inv_a["tables"].items():
        ca = Counter(names_a)
        cb = Counter(inv_b["tables"].get(t, []))
        t_dis += [f"{t}:{name}×{k}" for name, k in sorted((ca - cb).items())]
        t_app += [f"{t}:{name}×{k}" for name, k in sorted((cb - ca).items())]
    if t_dis:
        reds.append(f"表条目消失：{t_dis[:8]}")
    if t_app:
        warns.append(f"表条目新增（装载器补齐属正常，但必须看得见）：{t_app[:8]}")
    drift = [f"{k}: {inv_a['header'].get(k)!r} → {inv_b['header'].get(k)!r}"
             for k in inv_a["header"] if inv_a["header"].get(k) != inv_b["header"].get(k)]
    if drift:
        reds.append(f"头变量漂移：{drift[:6]}")
    ka, kb = set(inv_a["rootdict"]), set(inv_b["rootdict"])
    if "<unreadable>" in ka or "<unreadable>" in kb:
        warns.append("rootdict 键读不出来——这一维没核（不是核过且干净）")
    else:
        if ka - kb:
            reds.append(f"rootdict 键消失：{sorted(ka - kb)[:8]}")
        if kb - ka:
            warns.append(f"rootdict 键新增：{sorted(kb - ka)[:8]}")
    if inv_a["dxfversion"] != inv_b["dxfversion"]:
        reds.append(f"DXF 版本变了：{inv_a['dxfversion']} → {inv_b['dxfversion']}")
    if audit_b["errors"] > audit_a["errors"]:
        reds.append(f"audit 错误变多：{audit_a['errors']} → {audit_b['errors']}")
    if audit_a["fixes"] or audit_b["fixes"]:
        warns.append(f"recover 修复 A {audit_a['fixes']} 处 / B {audit_b['fixes']} 处")
    if hash_a != hash_b:
        reds.append("输入文件在对账中途被改动（sha256 变了）")
    sc = {"tables_disappeared": t_dis, "tables_appeared": t_app,
          "header_drift": drift, "audit": {"a": audit_a, "b": audit_b},
          "input_untouched": hash_a == hash_b,
          "rootdict": {"a": sorted(inv_a["rootdict"]), "b": sorted(inv_b["rootdict"]),
                       "disappeared": sorted(ka - kb), "appeared": sorted(kb - ka)}}
    return sc, reds, warns


def _container_kinds(inv: dict) -> dict:
    kinds: "dict[str, dict]" = {}
    for name, recs in inv["containers"].items():
        c = Counter(r["type"] for r in recs)
        if c:
            kinds[name] = dict(c)
    return kinds


def _roundtrip(args) -> int:
    in_path = Path(args.input)
    out_path = (Path(args.out) if args.out
                else in_path.with_name(in_path.stem + ".roundtrip.dxf"))
    if _same_target(in_path, out_path):
        print("就地覆盖被拒绝：交付件写到旁边，输入永不覆盖（purge 通道同一条口径）",
              file=sys.stderr)
        return RC_PRECONDITION
    report_dir = Path(args.report_dir) if args.report_dir else out_path.parent
    try:
        doc, auditor = inventory.load(in_path)
    except InventoryError as ex:
        print(f"✗ {ex}", file=sys.stderr)
        return RC_PRECONDITION
    audit_a = _audit_counts(auditor)
    inv_a = inventory.census(doc)
    base = {"tool": "dxfrt", "version": __version__, "mode": "roundtrip",
            "input": {"name": redact(in_path), "sha256": ""},
            "method": reconcile.METHOD, "reader_limit": reconcile.READER_LIMIT}
    if inv_a["total_entities"] == 0:
        payload = {**base, "verdict": "red", "exit_code": RC_RED,
                   "reds": ["无可比对的图元（空文档）——往返不变量不成立"],
                   "diff": None, "selfcheck": None}
        write_report(report_dir / "roundtrip_report.md", payload, roundtrip_md(payload))
        print("✗ 判红：空文档，往返不变量不成立——交付件未发布", file=sys.stderr)
        return RC_RED
    hash_a = _sha256(in_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    staged = out_path.with_name(out_path.name + ".staging")
    _write_stage(doc, staged)
    try:
        doc_b, auditor_b = inventory.load(staged)
    except InventoryError as ex:
        staged.unlink(missing_ok=True)
        payload = {**base, "verdict": "red", "exit_code": RC_RED,
                   "input": {"name": redact(in_path), "sha256": hash_a},
                   "reds": [f"暂存件读不回来（交付件未发布）：{ex}"],
                   "diff": None, "selfcheck": None}
        write_report(report_dir / "roundtrip_report.md", payload, roundtrip_md(payload))
        print(f"✗ 判红：暂存件读不回来——已删除，交付位置未落盘", file=sys.stderr)
        return RC_RED
    audit_b = _audit_counts(auditor_b)
    inv_b = inventory.census(doc_b)
    hash_b = _sha256(in_path)
    diff = reconcile.compare(inv_a, inv_b)
    sc, reds, warns = _selfcheck(inv_a, inv_b, audit_a, audit_b, hash_a, hash_b)
    if not diff.identical:
        reds.insert(0, f"实体对账不符：消失 {len(diff.removed)} / 新增 {len(diff.added)}"
                       f" / 改动 {len(diff.modified)}")
    payload = {**base, "input": {"name": redact(in_path), "sha256": hash_a},
               "output": {"name": redact(out_path)},
               "total_entities": inv_a["total_entities"],
               "containers": len(inv_a["containers"]),
               "diff": diff.to_dict(), "selfcheck": sc, "reds": reds, "notes": warns}
    if reds:
        staged.unlink(missing_ok=True)
        payload["verdict"] = "red"
        payload["exit_code"] = RC_RED
        write_report(report_dir / "roundtrip_report.md", payload, roundtrip_md(payload))
        print(f"✗ 判红：{reds[0]}——暂存件已删，交付位置未落盘（报告已留）")
        for r in reds[1:6]:
            print(f"  - {r}")
        return RC_RED
    staged.replace(out_path)
    notes = warns + diff.blind_spots()
    payload["notes"] = notes
    if notes:
        payload["verdict"] = "green_with_notes"
        payload["exit_code"] = RC_NOTES
        write_report(report_dir / "roundtrip_report.md", payload, roundtrip_md(payload))
        print(f"⚠ 已发布 {redact(out_path)}，但非全绿（{len(notes)} 条可见账目）：")
        for n in notes[:6]:
            print(f"  - {n}")
        return RC_NOTES
    payload["verdict"] = "green"
    payload["exit_code"] = RC_GREEN
    write_report(report_dir / "roundtrip_report.md", payload, roundtrip_md(payload))
    print(f"全绿：{inv_a['total_entities']} 个图元逐实体对账零差异，交付件 {redact(out_path)}")
    return RC_GREEN


def _census(args) -> int:
    report_dir = Path(args.report_dir) if args.report_dir else Path(args.input).parent
    try:
        doc, auditor = inventory.load(Path(args.input))
    except InventoryError as ex:
        print(f"✗ {ex}", file=sys.stderr)
        return RC_PRECONDITION
    inv = inventory.census(doc)
    payload = {"tool": "dxfrt", "version": __version__, "mode": "census",
               "input": {"name": redact(args.input), "sha256": _sha256(Path(args.input))},
               "dxfversion": inv["dxfversion"], "audit": _audit_counts(auditor),
               "total_entities": inv["total_entities"], "containers": inv["containers"],
               "container_kinds": _container_kinds(inv), "tables": inv["tables"],
               "header": inv["header"], "rootdict": inv["rootdict"],
               "reader_limit": reconcile.READER_LIMIT}
    write_report(report_dir / "census_report.md", payload, census_md(payload))
    print(f"清点完成：{inv['total_entities']} 个图元、{len(inv['containers'])} 个容器、"
          f"audit 错误 {payload['audit']['errors']}")
    for name, kinds in sorted(_container_kinds(inv).items()):
        print(f"  {name}: {dict(sorted(kinds.items()))}")
    return RC_GREEN


def main(argv=None) -> int:
    # Windows 控制台默认 GBK：⚠/✗ 直接 UnicodeEncodeError，进程带 traceback 死掉，
    # 退出码语义被破坏（实测）。UTF-8 + replace 让输出永不致命；没有 reconfigure
    # 的流（pytest capsys 等）跳过。
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if reconf:
            reconf(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(
        prog="dxfrt",
        description="外部 DXF 装载与逐实体往返对账（ai4cad M6 独立载体）")
    parser.add_argument("--version", action="version", version=f"dxfrt {__version__}")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_rt = sub.add_parser("roundtrip", help="装载→清点→存回→逐实体对账（先证后发布）")
    p_rt.add_argument("input", help="输入 DXF（永不覆盖）")
    p_rt.add_argument("-o", "--out", help="交付件路径（默认 <input>.roundtrip.dxf）")
    p_rt.add_argument("--report", dest="report_dir", help="报告目录（默认交付件同目录）")
    p_ce = sub.add_parser("census", help="只读清点：容器/类型/表/头变量普查，零写入")
    p_ce.add_argument("input", help="输入 DXF")
    p_ce.add_argument("--report", dest="report_dir", help="报告目录（默认输入同目录）")
    args = parser.parse_args(argv)
    if args.cmd == "roundtrip":
        return _roundtrip(args)
    return _census(args)
