"""dxf2ir CLI：DXF → 受控 IR JSON + 装载报告。

退出码：0 装载成功（未识别项只进报告，不判红——装载本来就是"带账目收进来"）；
2 前置不满足（文件不可读 / 无可用图层 / ezdxf 缺失）。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import __version__, extract
from .extract import ExtractError

RC_OK, RC_PRECONDITION = 0, 2

REPORT_SCHEMA = "dxf2ir.report/v1"


def write_report(path: Path, payload: dict) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def summary_md(payload: dict) -> str:
    lines = [
        f"# dxf2ir 装载报告",
        f"- 导入图层 {payload['layers_imported']} 个 / 实体 {payload['entities_imported']} 个",
    ]
    for agg in payload["unrecognized"]:
        lines.append(
            f"- 未识别：{agg['type']} @ {agg['layer']} × {agg['count']}（{agg['reason']}）"
        )
    for note in payload["notes"]:
        lines.append(f"- note：{note}")
    return "\n".join(lines)


def run(dxf_path: Path, out_path: Path, report_path: Path | None) -> int:
    try:
        doc = __import__("ezdxf").readfile(str(dxf_path))
    except OSError as exc:
        raise ExtractError(f"DXF 文件不可读 {dxf_path}：{exc}") from exc
    except Exception as exc:
        raise ExtractError(f"DXF 解析失败 {dxf_path}：{exc}") from exc

    ir, report = extract.extract(doc)
    if not ir["layers"]:
        raise ExtractError(f"无可装载图层（{dxf_path} 的全部图层都是基建层）")

    report_path = report_path or out_path.with_name(f"{out_path.stem}.report.json")
    payload = {
        "schema": REPORT_SCHEMA,
        "status": "loaded",
        "ir": {"path": str(dxf_path), "entities": ir["entities"].__len__(), "layers": len(ir["layers"])},
        "dxf": {"path": str(out_path)},
        **report,
    }
    out_path.write_text(json.dumps(ir, ensure_ascii=False, indent=2), encoding="utf-8")
    write_report(report_path, payload)
    print(summary_md(payload))
    if payload["unrecognized"]:
        print(f"未识别 {sum(a['count'] for a in payload['unrecognized'])} 个实体已如实入账（不静默丢弃）", file=sys.stderr)
    return RC_OK


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="dxf2ir", description="DXF → 受控 IR fail-closed 装载")
    parser.add_argument("dxf", type=Path, help="输入 DXF 文件")
    parser.add_argument("-o", "--out", type=Path, required=True, help="输出 IR JSON 路径")
    parser.add_argument("--report", type=Path, default=None, help="装载报告路径（默认 <out>.report.json）")
    parser.add_argument("--version", action="version", version=f"dxf2ir {__version__}")
    args = parser.parse_args(argv)

    try:
        return run(args.dxf, args.out, args.report)
    except ExtractError as exc:
        print(f"前置不满足：{exc}", file=sys.stderr)
        return RC_PRECONDITION
    except Exception as exc:  # 兜底：不产出半成品
        print(f"未预期错误：{exc}", file=sys.stderr)
        return RC_PRECONDITION


if __name__ == "__main__":
    sys.exit(main())
