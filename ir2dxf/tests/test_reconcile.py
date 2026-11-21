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
