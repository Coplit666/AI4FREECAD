"""CLI 端到端：全绿交付 / 判红零落盘 / 前置不满足退出码。"""
from __future__ import annotations

import copy
import json

import pytest

from ir2dxf.cli import main


def test_green_delivery(servo_ir_file, tmp_path) -> None:
    out = tmp_path / "out.dxf"
    rc = main([str(servo_ir_file), "-o", str(out)])
    assert rc == 0
    assert out.exists()
    report = json.loads(out.with_name("out.report.json").read_text(encoding="utf-8"))
    assert report["schema"] == "ir2dxf.report/v1"
    assert report["status"] == "green"
    assert report["delivered"] is True
    assert report["reconcile"]["matched"] == 10
    assert not out.with_name("out.dxf.staging").exists()  # staging 已 replace 走


def test_red_zero_delivery(servo_ir_file, tmp_path, monkeypatch) -> None:
    """判红语义：忠实转录下 CLI 级判红只能来自对账判红或文件损坏，
    对账判断本身已由 test_reconcile 覆盖，这里用 monkeypatch 驱动判红路径。
    """
    import ir2dxf.reconcile as rec_mod

    out = tmp_path / "out.dxf"
    assert main([str(servo_ir_file), "-o", str(out)]) == 0  # 先全绿交付一次

    def fake_reconcile(_path, _ir):
        return {
            "status": "red", "ir_total": 10, "dxf_total": 8, "matched": 8,
            "missing": ["×2 ('CIRCLE', 'CAD_HOLES', ...)"], "extra": [], "notes": [],
        }

    monkeypatch.setattr(rec_mod, "reconcile", fake_reconcile)
    rc = main([str(servo_ir_file), "-o", str(out)])
    assert rc == 1
    report = json.loads(out.with_name("out.report.json").read_text(encoding="utf-8"))
    assert report["status"] == "red" and report["delivered"] is False
    assert report["dxf"]["path"] is None
    assert out.exists()  # 上一轮全绿交付的产物不被判红触碰


def test_fresh_out_zero_delivery_on_red(servo_ir_file, tmp_path, monkeypatch) -> None:
    import ir2dxf.reconcile as rec_mod

    out = tmp_path / "fresh.dxf"

    def fake_reconcile(_path, _ir):
        return {"status": "red", "ir_total": 10, "dxf_total": 0, "matched": 0,
                "missing": [], "extra": ["×10 ('OTHER', ...)"], "notes": []}

    monkeypatch.setattr(rec_mod, "reconcile", fake_reconcile)
    rc = main([str(servo_ir_file), "-o", str(out)])
    assert rc == 1
    assert not out.exists()                                 # 交付位置零落盘
    assert not out.with_name("fresh.dxf.staging").exists()  # staging 已删
    assert out.with_name("fresh.report.json").exists()      # 报告照留


def test_precondition_bad_ir(tmp_path) -> None:
    bad = tmp_path / "broken.json"
    bad.write_text(json.dumps({"schema": "nope/v1"}), encoding="utf-8")
    rc = main([str(bad), "-o", str(tmp_path / "x.dxf")])
    assert rc == 2
    assert not (tmp_path / "x.dxf").exists()


def test_precondition_missing_file(tmp_path) -> None:
    rc = main([str(tmp_path / "nope.json"), "-o", str(tmp_path / "x.dxf")])
    assert rc == 2
