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
    if e["kind"] == "arrow":
        # 流向箭头/标高符号 ▽ 共用原语（M-J/J1 + M-L）：尖端 + 底边长 + 四向
        return ("arrow", e["layer"], round(e["x"], 6), round(e["y"], 6),
                round(e["size"], 6), e["direction"])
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


def test_round_tank_and_flow_arrow_roundtrip_zero_diff(servo_ir: dict, tmp_path) -> None:
    """圆池（CAD_TANK 上的 circle）+ 流向箭头（CAD_PIPE 上的 arrow）往返零差异（M-L 判据）。

    载体行为零改动：只验证既有九类白名单已覆盖这两类形状——CIRCLE 与
    "3 顶点零凸度 + 轴对齐等腰 + 高=底边"三角必须被认回，且 unrecognized 为空。
    """
    ir = copy.deepcopy(servo_ir)
    ir["layers"].append({"name": "CAD_TANK", "color": "#10B981", "lineType": "CONTINUOUS", "visible": True})
    ir["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    ir["entities"].append({
        "id": "roundtank_1", "kind": "circle", "layer": "CAD_TANK",
        "cx": 9000, "cy": 0, "diameter": 12000, "role": "tank", "sourceStepId": "step_1",
    })
    ir["entities"].append({
        "id": "pipe_2", "kind": "line", "layer": "CAD_PIPE",
        "x1": 3000, "y1": 0, "x2": 9000, "y2": 0, "sourceStepId": "step_2",
    })
    ir["entities"].append({
        "id": "pipearrow_2", "kind": "arrow", "layer": "CAD_PIPE",
        "x": 6150, "y": 0, "size": 300, "direction": "right", "sourceStepId": "step_2",
    })

    dxf = tmp_path / "layout.dxf"
    _to_dxf(ir, dxf)
    ir2, report = extract(__import__("ezdxf").readfile(str(dxf)))
    assert report["unrecognized"] == []
    assert sorted(map(_sig, ir2["entities"])) == sorted(map(_sig, ir["entities"]))
    # 幂等轮次
    dxf2 = tmp_path / "layout2.dxf"
    _to_dxf(ir2, dxf2)
    ir3, report2 = extract(__import__("ezdxf").readfile(str(dxf2)))
    assert report2["unrecognized"] == []
    assert sorted(map(_sig, ir3["entities"])) == sorted(map(_sig, ir2["entities"]))


def test_site_features_roundtrip_zero_diff(servo_ir: dict, tmp_path) -> None:
    """场地要素往返零差异（M-M 判据）：CAD_SITE / CAD_ROAD 上的矩形认回 plate、指北针三实体认回。

    载体行为改动：PLATE_LAYERS 扩到场地要素两层（否则 CAD_SITE/CAD_ROAD 上的矩形会被判成
    pocket，语义错）。CIRCLE / 3 顶点三角 / TEXT 本来就无图层限制，指北针零改动。
    """
    ir = copy.deepcopy(servo_ir)
    ir["layers"].append({"name": "CAD_SITE", "color": "#A78BFA", "lineType": "DASHED", "visible": True})
    ir["layers"].append({"name": "CAD_ROAD", "color": "#F59E0B", "lineType": "CONTINUOUS", "visible": True})
    # CAD_DIM（指北针所在层）已在 servo_ir 夹具里
    ir["entities"].append({
        "id": "site_1", "kind": "plate", "layer": "CAD_SITE",
        "x": -10000, "y": -15000, "width": 60000, "height": 40000, "cornerRadius": 0,
        "sourceStepId": "step_1",
    })
    ir["entities"].append({
        "id": "road_1", "kind": "plate", "layer": "CAD_ROAD",
        "x": 0, "y": -11000, "width": 60000, "height": 6000, "cornerRadius": 0,
        "sourceStepId": "step_2",
    })
    ir["entities"].append({
        "id": "northcircle_1", "kind": "circle", "layer": "CAD_DIM",
        "cx": 55000, "cy": 35000, "diameter": 1500, "role": "imported", "sourceStepId": "step_3",
    })
    ir["entities"].append({
        "id": "northtri_1", "kind": "arrow", "layer": "CAD_DIM",
        "x": 55000, "y": 35375, "size": 750, "direction": "up", "sourceStepId": "step_3",
    })
    ir["entities"].append({
        "id": "northtext_1", "kind": "text", "layer": "CAD_DIM",
        "x": 54812.5, "y": 35812.5, "height": 375, "content": "N", "sourceStepId": "step_3",
    })

    dxf = tmp_path / "site.dxf"
    _to_dxf(ir, dxf)
    ir2, report = extract(__import__("ezdxf").readfile(str(dxf)))
    assert report["unrecognized"] == []
    assert sorted(map(_sig, ir2["entities"])) == sorted(map(_sig, ir["entities"]))
    # 场地要素层上的矩形必须认回 plate（不是 pocket）
    site_plates = [e for e in ir2["entities"] if e["kind"] == "plate" and e["layer"] in {"CAD_SITE", "CAD_ROAD"}]
    assert len(site_plates) == 2
    # 幂等轮次
    dxf2 = tmp_path / "site2.dxf"
    _to_dxf(ir2, dxf2)
    ir3, report2 = extract(__import__("ezdxf").readfile(str(dxf2)))
    assert report2["unrecognized"] == []
    assert sorted(map(_sig, ir3["entities"])) == sorted(map(_sig, ir2["entities"]))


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
