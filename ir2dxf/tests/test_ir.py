"""IR 校验：好 IR 放行，坏 IR 逐条拒收（fail-closed）。"""
from __future__ import annotations

import copy

import pytest

from ir2dxf.ir import IrError, census, parse


def test_good_ir_passes(servo_ir: dict) -> None:
    ir = parse(servo_ir)
    assert ir["census"] == {"centerline": 2, "circle": 5, "dimension": 2, "plate": 1}
    assert census(ir["entities"]) == ir["census"]


def test_bad_schema_prefix_rejected() -> None:
    with pytest.raises(IrError, match="schema"):
        parse({"schema": "someone.else/v9", "layers": [], "entities": []})


def test_unknown_entity_kind_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"].append({"id": "x", "kind": "freehand_spline", "layer": "CAD_OUTLINE"})
    with pytest.raises(IrError, match="受控九类"):
        parse(bad)


def test_pocket_entity_accepted(servo_ir: dict) -> None:
    ir = copy.deepcopy(servo_ir)
    ir["entities"].append({
        "id": "pocket_1", "kind": "pocket", "layer": "CAD_SLOTS",
        "x": -40, "y": -30, "width": 80, "height": 60,
    })
    parsed = parse(ir)
    assert parsed["census"]["pocket"] == 1


def test_pocket_non_positive_size_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"].append({
        "id": "pocket_bad", "kind": "pocket", "layer": "CAD_SLOTS",
        "x": -40, "y": -30, "width": 0, "height": 60,
    })
    with pytest.raises(IrError, match="口袋腔"):
        parse(bad)


def test_pocket_undefined_layer_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"].append({
        "id": "pocket_ghost", "kind": "pocket", "layer": "CAD_POCKET",
        "x": -40, "y": -30, "width": 80, "height": 60,
    })
    with pytest.raises(IrError, match="未定义图层"):
        parse(bad)


def test_text_entity_accepted(servo_ir: dict) -> None:
    ir = copy.deepcopy(servo_ir)
    ir["entities"].append({
        "id": "note_1", "kind": "text", "layer": "CAD_DIM",
        "x": 0, "y": 120, "height": 300, "content": "COD ≤ 80 mg/L",
    })
    parsed = parse(ir)
    assert parsed["census"]["text"] == 1


def test_text_empty_content_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"].append({
        "id": "note_empty", "kind": "text", "layer": "CAD_DIM",
        "x": 0, "y": 120, "height": 300, "content": "   ",
    })
    with pytest.raises(IrError, match="非空字符串"):
        parse(bad)


def test_text_zero_height_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"].append({
        "id": "note_zh", "kind": "text", "layer": "CAD_DIM",
        "x": 0, "y": 120, "height": 0, "content": "标注",
    })
    with pytest.raises(IrError, match="字高"):
        parse(bad)


def test_arrow_entity_accepted(servo_ir: dict) -> None:
    ir = copy.deepcopy(servo_ir)
    ir["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    ir["entities"].append({
        "id": "arrow_1", "kind": "arrow", "layer": "CAD_PIPE",
        "x": 1000, "y": 0, "size": 200, "direction": "right",
    })
    parsed = parse(ir)
    assert parsed["census"]["arrow"] == 1


def test_arrow_bad_direction_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    bad["entities"].append({
        "id": "arrow_bad", "kind": "arrow", "layer": "CAD_PIPE",
        "x": 0, "y": 0, "size": 200, "direction": "northeast",
    })
    with pytest.raises(IrError, match="direction"):
        parse(bad)


def test_arrow_zero_size_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    bad["entities"].append({
        "id": "arrow_zero", "kind": "arrow", "layer": "CAD_PIPE",
        "x": 0, "y": 0, "size": 0, "direction": "down",
    })
    with pytest.raises(IrError, match="size 必须为正"):
        parse(bad)


def test_line_entity_accepted(servo_ir: dict) -> None:
    ir = copy.deepcopy(servo_ir)
    ir["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    ir["entities"].append({
        "id": "pipe_1", "kind": "line", "layer": "CAD_PIPE",
        "x1": 0, "y1": 0, "x2": 4000, "y2": 0,
    })
    parsed = parse(ir)
    assert parsed["census"]["line"] == 1


def test_undefined_layer_reference_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"][0]["layer"] = "CAD_GHOST"
    with pytest.raises(IrError, match="未定义图层"):
        parse(bad)


def test_non_finite_number_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"][0]["width"] = float("nan")
    with pytest.raises(IrError, match="有限数值"):
        parse(bad)


def test_fillet_half_of_short_side_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"][0]["cornerRadius"] = 80  # == min(220,160)/2 → 自相交
    with pytest.raises(IrError, match="最短边之半"):
        parse(bad)


def test_slot_geometry_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["entities"].append({
        "id": "slot_bad", "kind": "slot", "layer": "CAD_SLOTS",
        "cx": 0, "cy": 0, "length": 30, "width": 40, "orientation": "horizontal",
    })
    with pytest.raises(IrError, match="length >= width"):
        parse(bad)


def test_bad_hex_color_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["layers"][0]["color"] = "#12G34Z"
    with pytest.raises(IrError, match="十六进制"):
        parse(bad)


def test_bad_line_type_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["layers"][1]["lineType"] = "PHANTOM_38"
    with pytest.raises(IrError, match="lineType"):
        parse(bad)


def test_duplicate_layer_rejected(servo_ir: dict) -> None:
    bad = copy.deepcopy(servo_ir)
    bad["layers"].append(copy.deepcopy(bad["layers"][0]))
    with pytest.raises(IrError, match="重复定义"):
        parse(bad)
