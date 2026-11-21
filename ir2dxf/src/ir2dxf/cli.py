"""ir2dxf CLI。

交付语义与 dxfrt 同款：先写 staging，回读对账全绿才 os.replace 落到目标位置；
判红即无产物（staging 删除，交付位置零落盘），报告照留。

退出码：
- 0 全绿：逐实体对账零差异，DXF 已交付
- 1 判红：对账有 missing/extra 或图层缺失，DXF 零落盘，报告照留
- 2 前置不满足：IR 坏 / 路径不可写 / ezdxf 缺失
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import __version__, build, ir, reconcile
from .digest import content_sha256, file_sha256
from .ir import IrError

RC_GREEN, RC_RED, RC_PRECONDITION = 0, 1, 2

REPORT_SCHEMA = "ir2dxf.report/v1"


def report_path_for(out_path: Path) -> Path:
    return out_path.with_name(f"{out_path.stem}.report.json")


def write_report(path: Path, payload: dict) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def summary_md(payload: dict) -> str:
    rec = payload["reconcile"]
    lines = [
        f"# ir2dxf 对账报告（{payload['status']}）",
        f"- IR 实体 {rec['ir_total']} 个（{payload['ir']['census']}）",
        f"- DXF 回读 {rec['dxf_total']} 个，逐实体匹配 {rec['matched']} 个",
    ]
    for item in rec["missing"]:
        lines.append(f"- missing：{item}")
    for item in rec["extra"]:
        lines.append(f"- extra：{item}")
    for note in rec["notes"]:
        lines.append(f"- note：{note}")
    lines.append(f"- 产物：{payload['dxf']['path']}" if payload.get("delivered") else "- 产物：未交付（判红零落盘）")
    return "\n".join(lines)


def run(ir_path: Path, out_path: Path, report_path: Path | None) -> int:
    data = ir.load(ir_path)
    # 指纹链（M-D②）：content = canonical JSON 语义指纹（与前端 digest.ir_sha256 同口径可对照）；
    # file = 原始文件字节折 LF（主仓 data_sha256 口径）。两者都由本载体自算，不信调用方报数。
    ir_content_sha256 = content_sha256(ir.raw_of(data))
    ir_file_sha256 = file_sha256(ir_path)

    staging = out_path.with_name(out_path.name + ".staging")
    doc, _msp = build.build(data)
    build.save(doc, staging)

    result = reconcile.reconcile(staging, data)

    report = report_path or report_path_for(out_path)
    payload = {
        "schema": REPORT_SCHEMA,
        "status": result["status"],
        "delivered": result["status"] == "green",
        "ir": {
            "path": str(ir_path),
            "sha256": ir_content_sha256,
            "file_sha256": ir_file_sha256,
            "layers": len(data["layers"]),
            "entities": len(data["entities"]),
            "census": data.get("census", {}),
        },
        "dxf": {
            "path": str(out_path) if result["status"] == "green" else None,
            "staging": str(staging),
        },
        "reconcile": result,
    }

    if result["status"] != "green":
        staging.unlink(missing_ok=True)  # 判红即无产物
        write_report(report, payload)
        print(summary_md(payload))
        print(f"对账判红：staging 已删、交付位置零落盘，报告照留 → {report}", file=sys.stderr)
        return RC_RED

    os.replace(staging, out_path)  # 全绿才落盘
    payload["dxf"]["entities"] = result["dxf_total"]
    write_report(report, payload)
    print(summary_md(payload))
    return RC_GREEN


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="ir2dxf", description="Command Center 受控 IR → DXF 编译与逐实体对账")
    parser.add_argument("ir", type=Path, help="IR JSON 文件（schema ai4cad.deterministic.ir/v1）")
    parser.add_argument("-o", "--out", type=Path, required=True, help="DXF 产物路径（全绿才落盘）")
    parser.add_argument("--report", type=Path, default=None, help="对账报告路径（默认 <out>.report.json）")
    parser.add_argument("--version", action="version", version=f"ir2dxf {__version__}")
    args = parser.parse_args(argv)

    try:
        return run(args.ir, args.out, args.report)
    except IrError as exc:
        print(f"前置不满足：{exc}", file=sys.stderr)
        return RC_PRECONDITION
    except Exception as exc:  # 兜底：未知异常也按前置不满足处理，不产出半成品
        print(f"未预期错误：{exc}", file=sys.stderr)
        return RC_PRECONDITION


if __name__ == "__main__":
    sys.exit(main())
