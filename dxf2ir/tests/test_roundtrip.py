"""往返不变量：装载→(ir2dxf)导出→再装载 逐实体签名零差异（dxf2ir 的核心判据）。"""
from __future__ import annotations

import copy

import ir2dxf.build as build
import ir2dxf.ir as ir_mod

from dxf2ir.extract import extract


def _sig(e: dict) -> tuple:
    """几何签名（装载元数据 id/role/label/sourceStepId 不参与）。"""
    if e["kind"] == "plate":
        return ("plate", e["layer"], round(e["x"], 6), round(e["y"], 6),
                round(e["width"], 6), round(e["height"], 6), round(e["cornerRadius"], 6))
    if e["kind"] == "circle":
        return ("circle", e["layer"], round(e["cx"], 6), round(e["cy"], 6), round(e["diameter"], 6))
    if e["kind"] == "slot":
        return ("slot", e["layer"], round(e["cx"], 6), round(e["cy"], 6),
                round(e["length"], 6), round(e["width"], 6), e["orientation"])
    if e["kind"] == "pocket":
        return ("pocket", e["layer"], round(e["x"], 6), round(e["y"], 6),
                round(e["width"], 6), round(e["height"], 6))
    if e["kind"] == "centerline":
        p = sorted([(round(e["x1"], 6), round(e["y1"], 6)), (round(e["x2"], 6), round(e["y2"], 6))])
        return ("centerline", e["layer"], p[0], p[1])
    if e["kind"] == "line":
        p = sorted([(round(e["x1"], 6), round(e["y1"], 6)), (round(e["x2"], 6), round(e["y2"], 6))])
        return ("line", e["layer"], p[0], p[1])
    if e["kind"] == "text":
        return ("text", e["layer"], round(e["x"], 6), round(e["y"], 6),
                round(e["height"], 6), e["content"])
    m = abs(e["x2"] - e["x1"]) if e["axis"] == "horizontal" else abs(e["y2"] - e["y1"])
    return ("dimension", e["layer"], e["axis"], round(m, 3))


def _to_dxf(ir: dict, path) -> None:
    doc, _ = build.build(ir_mod.parse(copy.deepcopy(ir)))
    build.save(doc, path)


def test_roundtrip_ir_dxf_ir_zero_diff(servo_ir: dict, tmp_path) -> None:
    """servo IR → DXF → 装载 → IR'：逐实体签名 + 图层逐字段零差异。"""
    dxf = tmp_path / "r1.dxf"
    _to_dxf(servo_ir, dxf)
    ir2, report = extract(__import__("ezdxf").readfile(str(dxf)))
    assert report["unrecognized"] == []
    assert ir2["layers"] == servo_ir["layers"]
    assert sorted(map(_sig, ir2["entities"])) == sorted(map(_sig, servo_ir["entities"]))


def test_roundtrip_is_idempotent(servo_ir: dict, tmp_path) -> None:
    """再装载一轮（IR'→DXF'→IR''）仍零差异——不变量对任意轮次成立。"""
    dxf1 = tmp_path / "r1.dxf"
    _to_dxf(servo_ir, dxf1)
    ir2, _ = extract(__import__("ezdxf").readfile(str(dxf1)))

    dxf2 = tmp_path / "r2.dxf"
    _to_dxf(ir2, dxf2)
    ir3, report = extract(__import__("ezdxf").readfile(str(dxf2)))
    assert report["unrecognized"] == []
    assert ir3["layers"] == ir2["layers"]
    assert sorted(map(_sig, ir3["entities"])) == sorted(map(_sig, ir2["entities"]))


def test_loaded_ir_passes_ir2dxf_schema_gate(servo_ir: dict, tmp_path) -> None:
    """装载出的 IR 必须能过 ir2dxf 自己的 IR 校验（schema/字段/几何约束）。"""
    import json

    dxf = tmp_path / "g.dxf"
    _to_dxf(servo_ir, dxf)
    ir2, _ = extract(__import__("ezdxf").readfile(str(dxf)))
    # parse 会做全量校验并附 census；坏 IR 在这里就炸
    parsed = ir_mod.parse(json.loads(json.dumps(ir2)))
    assert parsed["census"] == {"centerline": 2, "circle": 5, "dimension": 2, "plate": 1}


def test_text_and_line_roundtrip_zero_diff(servo_ir: dict, tmp_path) -> None:
    """含 text/line 的 IR 往返：装载→导出→再装载逐实体签名零差异（M-I/I1 判据）。"""
    ir = copy.deepcopy(servo_ir)
    ir["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    ir["entities"].append({
        "id": "note_1", "kind": "text", "layer": "CAD_DIM",
        "x": 100, "y": 200, "height": 300, "content": "COD ≤ 80",
    })
    ir["entities"].append({
        "id": "pipe_1", "kind": "line", "layer": "CAD_PIPE",
        "x1": 0, "y1": 0, "x2": 4000, "y2": 0,
    })
    dxf = tmp_path / "t.dxf"
    _to_dxf(ir, dxf)
    ir2, report = extract(__import__("ezdxf").readfile(str(dxf)))
    assert report["unrecognized"] == []
    assert sorted(map(_sig, ir2["entities"])) == sorted(map(_sig, ir["entities"]))


def test_pocket_roundtrip_zero_diff(servo_ir: dict, tmp_path) -> None:
    """含口袋腔的 IR 往返：装载→导出→再装载逐实体签名零差异（M-H/H2 判据）。"""
    import json

    ir = copy.deepcopy(servo_ir)
    ir["entities"].append({
        "id": "pocket_1", "kind": "pocket", "layer": "CAD_SLOTS",
        "x": -40, "y": -30, "width": 80, "height": 60,
    })
    dxf = tmp_path / "p.dxf"
    _to_dxf(ir, dxf)
    ir2, report = extract(__import__("ezdxf").readfile(str(dxf)))
    assert report["unrecognized"] == []
    assert ir2["layers"] == ir["layers"]
    assert sorted(map(_sig, ir2["entities"])) == sorted(map(_sig, ir["entities"]))
    # 再装载一轮幂等
    dxf2 = tmp_path / "p2.dxf"
    _to_dxf(ir2, dxf2)
    ir3, report2 = extract(__import__("ezdxf").readfile(str(dxf2)))
    assert report2["unrecognized"] == []
    assert sorted(map(_sig, ir3["entities"])) == sorted(map(_sig, ir2["entities"]))
    parsed = ir_mod.parse(json.loads(json.dumps(ir3)))
    assert parsed["census"]["pocket"] == 1
