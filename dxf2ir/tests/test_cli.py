"""CLI 端到端：装载交付 / 前置不满足。"""
from __future__ import annotations

import json

import pytest

from dxf2ir.cli import main

import ir2dxf.build as build
import ir2dxf.ir as ir_mod


@pytest.fixture()
def servo_dxf_file(tmp_path, servo_ir: dict):
    doc, _ = build.build(ir_mod.parse(servo_ir))
    p = tmp_path / "servo.dxf"
    build.save(doc, p)
    return p


def test_load_delivery(servo_dxf_file, tmp_path) -> None:
    out = tmp_path / "out.ir.json"
    rc = main([str(servo_dxf_file), "-o", str(out)])
    assert rc == 0
    ir = json.loads(out.read_text(encoding="utf-8"))
    assert ir["schema"] == "ai4cad.deterministic.ir/v1"
    assert len(ir["entities"]) == 10
    report = json.loads(out.with_name("out.ir.report.json").read_text(encoding="utf-8"))
    assert report["schema"] == "dxf2ir.report/v1"
    assert report["status"] == "loaded"
    assert report["unrecognized"] == []


def test_precondition_missing_file(tmp_path) -> None:
    rc = main([str(tmp_path / "nope.dxf"), "-o", str(tmp_path / "x.ir.json")])
    assert rc == 2
    assert not (tmp_path / "x.ir.json").exists()


def test_precondition_not_a_dxf(tmp_path) -> None:
    junk = tmp_path / "junk.dxf"
    junk.write_text("这不是 DXF 内容", encoding="utf-8")
    rc = main([str(junk), "-o", str(tmp_path / "x.ir.json")])
    assert rc == 2
    assert not (tmp_path / "x.ir.json").exists()
