"""提取：六类受控形状识别 + fail-closed 不识别清单 + 图层账目。"""
from __future__ import annotations

import copy

import ezdxf
import pytest

from dxf2ir.extract import extract

import ir2dxf.build as build
import ir2dxf.ir as ir_mod


def _extract_dxf(servo_ir: dict, extra=None) -> tuple[dict, dict]:
    doc, msp = build.build(ir_mod.parse(copy.deepcopy(servo_ir)))
    if extra:
        extra(msp, doc)
    return extract(doc)


def test_servo_roundtrip_full_recognition(servo_ir: dict) -> None:
    ir, report = _extract_dxf(servo_ir)
    assert ir["schema"] == "ai4cad.deterministic.ir/v1"
    assert report["unrecognized"] == []  # 五类全认出，零不识别
    assert report["entities_imported"] == 10
    assert report["layers_imported"] == 5
    # 图层逐字段相等（true color 回读精确，线型随层）
    assert ir["layers"] == servo_ir["layers"]


def test_geometry_survives_load(servo_ir: dict) -> None:
    """按几何签名对比（id/role/label/sourceStepId 是装载元数据，不要求相等）。"""
    ir, _ = _extract_dxf(servo_ir)

    def sig(e: dict) -> tuple:
        if e["kind"] == "plate":
            return ("plate", e["layer"], e["x"], e["y"], e["width"], e["height"], e["cornerRadius"])
        if e["kind"] == "circle":
            return ("circle", e["layer"], e["cx"], e["cy"], e["diameter"])
        if e["kind"] == "centerline":
            p = sorted([(e["x1"], e["y1"]), (e["x2"], e["y2"])])
            return ("centerline", e["layer"], p[0], p[1])
        if e["kind"] == "dimension":
            m = abs(e["x2"] - e["x1"]) if e["axis"] == "horizontal" else abs(e["y2"] - e["y1"])
            return ("dimension", e["layer"], e["axis"], round(m, 3))
        return (e["kind"],)

    orig = sorted(sig(e) for e in servo_ir["entities"])
    loaded = sorted(sig(e) for e in ir["entities"])
    assert loaded == orig
    # 标注数值经图数通道还原（label 从测量值重生成）
    labels = sorted(e["label"] for e in ir["entities"] if e["kind"] == "dimension")
    assert labels == ["160 mm", "220 mm"]


def test_plain_rect_plate_and_vertical_capsule(tmp_path) -> None:
    doc = ezdxf.new("R2013", setup=True)
    doc.layers.add("CAD_OUTLINE", color=7)
    doc.layers.add("CAD_SLOTS", color=7)
    msp = doc.modelspace()
    msp.add_lwpolyline([(0, 0), (100, 0), (100, 50), (0, 50)], close=True, dxfattribs={"layer": "CAD_OUTLINE"})
    # 垂直胶囊：60 长 × 14 宽，中心 (50, 100)
    cx, cy, hw, hl = 50, 100, 7, 30
    msp.add_lwpolyline(
        [(cx + hw, cy - hl + hw), (cx + hw, cy + hl - hw), (cx - hw, cy + hl - hw), (cx - hw, cy - hl + hw)],
        format="xyseb",
        close=True,
        dxfattribs={"layer": "CAD_SLOTS"},
    )
    # 给竖胶囊的两个半圆端填凸度（bulge=±1）
    pts = msp[-1].get_points("xyseb")
    msp[-1].set_points([(p[0], p[1], 0, 0, 1.0 if i in (1, 3) else 0.0) for i, p in enumerate(pts)], format="xyseb")

    ir, report = extract(doc)
    kinds = {e["kind"] for e in ir["entities"]}
    assert kinds == {"plate", "slot"}
    slot = next(e for e in ir["entities"] if e["kind"] == "slot")
    assert (slot["length"], slot["width"], slot["orientation"]) == (60, 14, "vertical")
    assert (round(slot["cx"], 3), round(slot["cy"], 3)) == (50, 100)
    plate = next(e for e in ir["entities"] if e["kind"] == "plate")
    assert (plate["width"], plate["height"], plate["cornerRadius"]) == (100, 50, 0)
    assert report["unrecognized"] == []


def test_text_and_pipe_line_recognition(servo_ir: dict) -> None:
    """M-I/I1：单行水平文本 → text；CAD_PIPE 层直线 → line；旋转文本如实列账。"""
    def extra(msp, doc) -> None:
        doc.layers.add("CAD_PIPE", color=7)
        msp.add_text("COD ≤ 80", dxfattribs={"layer": "CAD_DIM", "height": 300, "insert": (100, 200)})
        msp.add_line((0, 0), (4000, 0), dxfattribs={"layer": "CAD_PIPE"})
        msp.add_text("旋转文本", dxfattribs={"layer": "CAD_DIM", "height": 300, "insert": (0, 0), "rotation": 30})

    ir, report = _extract_dxf(servo_ir, extra)
    assert report["entities_imported"] == 12  # 原 10 + text + line
    texts = [e for e in ir["entities"] if e["kind"] == "text"]
    assert len(texts) == 1
    assert texts[0]["content"] == "COD ≤ 80"
    assert (texts[0]["x"], texts[0]["y"], texts[0]["height"]) == (100, 200, 300)
    pipes = [e for e in ir["entities"] if e["kind"] == "line"]
    assert len(pipes) == 1 and pipes[0]["layer"] == "CAD_PIPE"
    assert (pipes[0]["x1"], pipes[0]["y1"], pipes[0]["x2"], pipes[0]["y2"]) == (0, 0, 4000, 0)
    un = {(u["type"], u["layer"]): u for u in report["unrecognized"]}
    assert un[("TEXT", "CAD_DIM")]["count"] == 1  # 旋转文本如实入账
    assert "旋转" in un[("TEXT", "CAD_DIM")]["reason"]


def test_plain_line_on_non_pipe_layer_not_recognized(servo_ir: dict) -> None:
    """非管线层且非 CENTER 线型的直线依旧不猜（fail-closed 回归）。"""
    def extra(msp, doc) -> None:
        doc.layers.add("CAD_OTHER", color=7)
        msp.add_line((0, 0), (10, 0), dxfattribs={"layer": "CAD_OTHER"})

    ir, report = _extract_dxf(servo_ir, extra)
    assert report["entities_imported"] == 10
    un = {(u["type"], u["layer"]): u for u in report["unrecognized"]}
    assert un[("LINE", "CAD_OTHER")]["count"] == 1


def test_rect_layer_split_plate_vs_pocket(tmp_path) -> None:
    """M-H/H2 模板约定：锐角矩形按图层分流——CAD_OUTLINE 上是 plate，其余层是 pocket。"""
    doc = ezdxf.new("R2013", setup=True)
    doc.layers.add("CAD_OUTLINE", color=7)
    doc.layers.add("CAD_SLOTS", color=7)
    doc.layers.add("CAD_TANK", color=7)
    doc.layers.add("CAD_CUSTOM_JIG", color=7)
    msp = doc.modelspace()
    # 外轮廓层矩形 → plate
    msp.add_lwpolyline([(0, 0), (100, 0), (100, 60), (0, 60)], close=True, dxfattribs={"layer": "CAD_OUTLINE"})
    # 构筑物层矩形 → plate（M-I：池体框语义同外轮廓）
    msp.add_lwpolyline([(200, 0), (260, 0), (260, 40), (200, 40)], close=True, dxfattribs={"layer": "CAD_TANK"})
    # 铣削特征层矩形 → pocket
    msp.add_lwpolyline([(20, 10), (60, 10), (60, 40), (20, 40)], close=True, dxfattribs={"layer": "CAD_SLOTS"})
    # 自定义层矩形 → pocket（非外轮廓层即减料语义）
    msp.add_lwpolyline([(70, 20), (90, 20), (90, 35), (70, 35)], close=True, dxfattribs={"layer": "CAD_CUSTOM_JIG"})

    ir, report = extract(doc)
    assert report["unrecognized"] == []
    plates = [e for e in ir["entities"] if e["kind"] == "plate"]
    pockets = [e for e in ir["entities"] if e["kind"] == "pocket"]
    assert len(plates) == 2
    assert {p["layer"] for p in plates} == {"CAD_OUTLINE", "CAD_TANK"}
    assert len(pockets) == 2
    slot_layer = next(e for e in pockets if e["layer"] == "CAD_SLOTS")
    assert (slot_layer["x"], slot_layer["y"], slot_layer["width"], slot_layer["height"]) == (20, 10, 40, 30)
    custom = next(e for e in pockets if e["layer"] == "CAD_CUSTOM_JIG")
    assert (custom["width"], custom["height"]) == (20, 15)


def test_unrecognized_entities_are_listed_not_dropped(servo_ir: dict) -> None:
    def extra(msp, doc) -> None:
        msp.add_arc((0, 0), 20, 0, 90, dxfattribs={"layer": "CAD_HOLES"})       # 圆弧不认
        msp.add_text("注释", dxfattribs={"layer": "CAD_DIM"})                     # 水平单行文本：M-I/I1 起受控
        msp.add_line((0, 0), (10, 10), dxfattribs={"layer": "CAD_HOLES"})        # 非 CENTER/管线层直线不猜
        msp.add_lwpolyline([(0, 0), (30, 10), (10, 30)], close=True, dxfattribs={"layer": "CAD_OUTLINE"})  # 非轴对齐

    ir, report = _extract_dxf(servo_ir, extra)
    # 原有 10 实体 + 水平文本（新受控）照常识别，其余 3 个全部如实入账
    assert report["entities_imported"] == 11
    un = {(u["type"], u["layer"]): u for u in report["unrecognized"]}
    assert un[("ARC", "CAD_HOLES")]["count"] == 1
    assert "不猜" in un[("LINE", "CAD_HOLES")]["reason"]
    assert un[("LWPOLYLINE", "CAD_OUTLINE")]["count"] == 1
    assert ("TEXT", "CAD_DIM") not in un  # 文本已被识别，不再列账
    assert sum(1 for e in ir["entities"] if e["kind"] == "text") == 1
    assert len(ir["entities"]) == 11  # 识别面没被污染


def test_non_center_linetype_degraded_with_note(servo_ir: dict) -> None:
    def extra(msp, doc) -> None:
        doc.layers.add("CAD_PHANTOM", color=7, linetype="PHANTOR_5" if False else "DASHDOT")
        msp.add_line((0, 0), (5, 0), dxfattribs={"layer": "CAD_PHANTOM"})

    ir, report = _extract_dxf(servo_ir, extra)
    layer = next(l for l in ir["layers"] if l["name"] == "CAD_PHANTOM")
    assert layer["lineType"] == "CONTINUOUS"  # DASHDOT 超出枚举 → 降级
    assert any("DASHDOT" in n and "降级" in n for n in report["notes"])


def test_aci_color_layer_mapped_with_note(servo_ir: dict) -> None:
    def extra(msp, doc) -> None:
        # 纯 ACI（无 true color）图层
        doc.layers.add("CAD_ACI_ONLY", color=1)  # 红
        msp.add_circle((0, 0), 5, dxfattribs={"layer": "CAD_ACI_ONLY"})

    ir, report = _extract_dxf(servo_ir, extra)
    layer = next(l for l in ir["layers"] if l["name"] == "CAD_ACI_ONLY")
    assert layer["color"] == "#FF0000"  # ACI 1 标准红
    assert any("ACI" in n and "CAD_ACI_ONLY" in n for n in report["notes"])


def test_entities_on_infrastructure_layer_listed(servo_ir: dict) -> None:
    def extra(msp, doc) -> None:
        msp.add_circle((0, 0), 3, dxfattribs={"layer": "0"})  # 基建层上的实体

    ir, report = _extract_dxf(servo_ir, extra)
    assert report["entities_imported"] == 10
    un = {(u["type"], u["layer"]): u for u in report["unrecognized"]}
    assert un[("CIRCLE", "0")]["count"] == 1
    assert "基建" in un[("CIRCLE", "0")]["reason"]


def test_infra_layers_not_imported(servo_ir: dict) -> None:
    ir, _ = _extract_dxf(servo_ir)
    names = {l["name"] for l in ir["layers"]}
    assert "0" not in names and "Defpoints" not in names
    assert all(not n.startswith("*") for n in names)
