"""回读对账：全绿 / 逐实体判红 / 图层账目。"""
from __future__ import annotations

import copy

from ir2dxf.build import build, save
from ir2dxf.ir import parse
from ir2dxf.reconcile import reconcile


def _build_to_file(ir: dict, path) -> None:
    doc, _ = build(parse(ir))
    save(doc, path)


def test_full_reconcile_green(servo_ir: dict, tmp_path) -> None:
    dxf = tmp_path / "g.dxf"
    _build_to_file(servo_ir, dxf)
    result = reconcile(dxf, parse(servo_ir))
    assert result["status"] == "green"
    assert result["matched"] == 10
    assert result["missing"] == [] and result["extra"] == []
    assert result["notes"] == []  # 5 图层全在，颜色零漂移，无多出基建层
    assert result["ir_total"] == result["dxf_total"] == 10


def test_moved_hole_detected(servo_ir: dict, tmp_path) -> None:
    dxf = tmp_path / "h.dxf"
    _build_to_file(servo_ir, dxf)
    tampered = copy.deepcopy(servo_ir)
    hole = next(e for e in tampered["entities"] if e["id"] == "hole_step_2_0")
    hole["cx"] += 5  # 孔心漂移 5mm
    result = reconcile(dxf, parse(tampered))
    assert result["status"] == "red"
    assert len(result["missing"]) == 1 and len(result["extra"]) == 1
    assert result["matched"] == 9


def test_dropped_entity_detected(servo_ir: dict, tmp_path) -> None:
    dxf = tmp_path / "d.dxf"
    _build_to_file(servo_ir, dxf)
    tampered = copy.deepcopy(servo_ir)
    tampered["entities"] = [e for e in tampered["entities"] if e["id"] != "bore_step_2"]
    result = reconcile(dxf, parse(tampered))
    assert result["status"] == "red"
    # IR 少报 → DXF 凭空多出（extra），不是 missing
    assert len(result["extra"]) == 1 and "CIRCLE" in result["extra"][0]
    assert result["missing"] == []


def test_missing_layer_is_red_with_note(servo_ir: dict, tmp_path) -> None:
    doc, _ = build(parse(servo_ir))
    doc.layers.remove("CAD_DIM")  # 裁掉标注层（其上 2 个 DIMENSION 实体随层消失）
    dxf = tmp_path / "l.dxf"
    doc.saveas(str(dxf))
    tampered = copy.deepcopy(servo_ir)
    tampered["entities"] = [e for e in tampered["entities"] if e["kind"] != "dimension"]
    result = reconcile(dxf, parse(tampered))
    assert result["status"] == "red"
    assert any(n.startswith("图层缺失") and "CAD_DIM" in n for n in result["notes"])


def test_color_drift_is_note_not_red(servo_ir: dict, tmp_path) -> None:
    doc, _ = build(parse(servo_ir))
    doc.layers.get("CAD_HOLES").rgb = (255, 255, 255)
    dxf = tmp_path / "c.dxf"
    doc.saveas(str(dxf))
    result = reconcile(dxf, parse(servo_ir))
    # 几何全对，仅颜色漂移 → green + note（颜色是显示属性，不是图数）
    assert result["status"] == "green"
    assert any("颜色漂移" in n and "CAD_HOLES" in n for n in result["notes"])


def test_pocket_roundtrip_green(servo_ir: dict, tmp_path) -> None:
    """含口袋腔的 IR → DXF → 回读对账全绿（M-H/H2：pocket 与 plate 同形态签名）。"""
    ir = copy.deepcopy(servo_ir)
    ir["entities"].append({
        "id": "pocket_1", "kind": "pocket", "layer": "CAD_SLOTS",
        "x": -40, "y": -30, "width": 80, "height": 60,
    })
    dxf = tmp_path / "p.dxf"
    _build_to_file(ir, dxf)
    result = reconcile(dxf, parse(ir))
    assert result["status"] == "green"
    assert result["matched"] == 11
    assert result["missing"] == [] and result["extra"] == []


def test_pocket_geometry_drift_detected(servo_ir: dict, tmp_path) -> None:
    ir = copy.deepcopy(servo_ir)
    ir["entities"].append({
        "id": "pocket_1", "kind": "pocket", "layer": "CAD_SLOTS",
        "x": -40, "y": -30, "width": 80, "height": 60,
    })
    dxf = tmp_path / "pd.dxf"
    _build_to_file(ir, dxf)
    tampered = copy.deepcopy(ir)
    pk = next(e for e in tampered["entities"] if e["id"] == "pocket_1")
    pk["width"] = 90  # 腔宽漂移
    result = reconcile(dxf, parse(tampered))
    assert result["status"] == "red"
    assert len(result["missing"]) == 1 and len(result["extra"]) == 1


def test_text_and_line_roundtrip_green(servo_ir: dict, tmp_path) -> None:
    """含 text/line 的 IR → DXF → 回读对账全绿（M-I/I1）。"""
    ir = copy.deepcopy(servo_ir)
    ir["entities"].append({
        "id": "note_1", "kind": "text", "layer": "CAD_DIM",
        "x": 100, "y": 200, "height": 300, "content": "COD ≤ 80",
    })
    ir["entities"].append({
        "id": "pipe_1", "kind": "line", "layer": "CAD_SLOTS",
        "x1": 0, "y1": 0, "x2": 4000, "y2": 0,
    })
    dxf = tmp_path / "t.dxf"
    _build_to_file(ir, dxf)
    result = reconcile(dxf, parse(ir))
    assert result["status"] == "green"
    assert result["matched"] == 12
    assert result["missing"] == [] and result["extra"] == []


def test_arrow_roundtrip_green(servo_ir: dict, tmp_path) -> None:
    """含箭头的 IR → DXF → 回读对账全绿（M-J/J1：三角签名与 arrow_points 同构）。"""
    ir = copy.deepcopy(servo_ir)
    ir["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    ir["entities"].append({
        "id": "arrow_1", "kind": "arrow", "layer": "CAD_PIPE",
        "x": 3000, "y": 0, "size": 200, "direction": "right",
    })
    dxf = tmp_path / "a.dxf"
    _build_to_file(ir, dxf)
    result = reconcile(dxf, parse(ir))
    assert result["status"] == "green"
    assert result["matched"] == 11
    assert result["missing"] == [] and result["extra"] == []


def test_text_content_drift_detected(servo_ir: dict, tmp_path) -> None:
    """文本内容漂移即判红——内容即图数。"""
    ir = copy.deepcopy(servo_ir)
    ir["entities"].append({
        "id": "note_1", "kind": "text", "layer": "CAD_DIM",
        "x": 100, "y": 200, "height": 300, "content": "COD ≤ 80",
    })
    dxf = tmp_path / "td.dxf"
    _build_to_file(ir, dxf)
    tampered = copy.deepcopy(ir)
    note = next(e for e in tampered["entities"] if e["id"] == "note_1")
    note["content"] = "COD ≤ 60"  # 指标篡改
    result = reconcile(dxf, parse(tampered))
    assert result["status"] == "red"
    assert len(result["missing"]) == 1 and len(result["extra"]) == 1
