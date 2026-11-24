"""构建：IR → DXF 忠实转录（实体数、图层、单位、true color、测量值）。"""
from __future__ import annotations

import ezdxf

from ir2dxf.build import build
from ir2dxf.ir import parse


def test_build_census_and_units(servo_ir: dict) -> None:
    doc, msp = build(parse(servo_ir))
    types = sorted(e.dxftype() for e in msp)
    # 1 plate(LWPOLYLINE) + 5 circle + 2 line + 2 dimension = 10，与前端引擎逐类同构
    assert types == ["CIRCLE"] * 5 + ["DIMENSION"] * 2 + ["LINE"] * 2 + ["LWPOLYLINE"]
    assert doc.header["$INSUNITS"] == 4  # mm
    for layer in ("CAD_OUTLINE", "CAD_HOLES", "CAD_SLOTS", "CAD_CENTER", "CAD_DIM"):
        assert doc.layers.has_entry(layer)


def test_layer_true_color_survives(servo_ir: dict, tmp_path) -> None:
    doc, _ = build(parse(servo_ir))
    path = tmp_path / "out.dxf"
    doc.saveas(str(path))
    doc2 = ezdxf.readfile(str(path))
    assert tuple(doc2.layers.get("CAD_HOLES").rgb) == (0x38, 0xBD, 0xF8)
    assert tuple(doc2.layers.get("CAD_CENTER").rgb) == (0xFB, 0x71, 0x85)
    assert doc2.layers.get("CAD_CENTER").dxf.linetype == "CENTER"


def test_plate_lwpolyline_geometry(servo_ir: dict) -> None:
    _, msp = build(parse(servo_ir))
    plates = [e for e in msp if e.dxftype() == "LWPOLYLINE" and e.dxf.layer == "CAD_OUTLINE"]
    assert len(plates) == 1
    plate = plates[0]
    assert plate.closed is True
    pts = plate.get_points(format="xyseb")
    assert len(pts) == 8  # 倒圆矩形：4 直边切点 + 4 圆弧切点
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    assert min(xs) == -110 and max(xs) == 110  # 220 宽
    assert min(ys) == -80 and max(ys) == 80    # 160 高
    # 四个圆弧段的凸度都等于 tan(22.5°)
    import math

    assert all(abs(p[4] - math.tan(math.pi / 8)) < 1e-9 for p in pts if p[4] != 0)
    assert sum(1 for p in pts if p[4] != 0) == 4


def test_dimension_measurement_is_truth(servo_ir: dict) -> None:
    _, msp = build(parse(servo_ir))
    dims = [e for e in msp if e.dxftype() == "DIMENSION"]
    assert sorted(round(d.get_measurement(), 3) for d in dims) == [160.0, 220.0]


def test_pocket_emits_sharp_rectangle_lwpolyline(servo_ir: dict) -> None:
    """pocket 与 plate 同形：4 顶点零凸度 LWPOLYLINE，左下角直通（M-H/H2）。"""
    ir = parse(servo_ir)
    ir["entities"].append({
        "id": "pocket_1", "kind": "pocket", "layer": "CAD_SLOTS",
        "x": -40, "y": -30, "width": 80, "height": 60,
    })
    _, msp = build(ir)
    pockets = [e for e in msp if e.dxftype() == "LWPOLYLINE" and e.dxf.layer == "CAD_SLOTS"]
    assert len(pockets) == 1
    p = pockets[0]
    assert p.closed is True
    pts = p.get_points(format="xyseb")
    assert len(pts) == 4
    assert all(b == 0 for _, _, _, _, b in pts)  # 锐角矩形零凸度
    xs = [pt[0] for pt in pts]
    ys = [pt[1] for pt in pts]
    assert min(xs) == -40 and max(xs) == 40   # 80 宽
    assert min(ys) == -30 and max(ys) == 30   # 60 高


def test_text_and_line_emission(servo_ir: dict) -> None:
    """text/line 忠实转录：内容/插入点/字高与端点直通（M-I/I1）。"""
    ir = parse(servo_ir)
    ir["layers"].append({"name": "CAD_PIPE", "color": "#22D3EE", "lineType": "CONTINUOUS", "visible": True})
    ir["entities"].append({
        "id": "note_1", "kind": "text", "layer": "CAD_DIM",
        "x": 100, "y": 200, "height": 300, "content": "COD ≤ 80",
    })
    ir["entities"].append({
        "id": "pipe_1", "kind": "line", "layer": "CAD_PIPE",
        "x1": 0, "y1": 0, "x2": 4000, "y2": 0,
    })
    _, msp = build(ir)
    texts = [e for e in msp if e.dxftype() == "TEXT"]
    assert len(texts) == 1
    t = texts[0]
    assert t.dxf.text == "COD ≤ 80"
    assert (round(t.dxf.insert.x, 3), round(t.dxf.insert.y, 3)) == (100, 200)
    assert round(t.dxf.height, 3) == 300
    lines = [e for e in msp if e.dxftype() == "LINE" and e.dxf.layer == "CAD_PIPE"]
    assert len(lines) == 1
    ln = lines[0]
    assert (round(ln.dxf.start.x, 3), round(ln.dxf.start.y, 3)) == (0, 0)
    assert (round(ln.dxf.end.x, 3), round(ln.dxf.end.y, 3)) == (4000, 0)


def test_arrow_emits_closed_triangle_lwpolyline(servo_ir: dict) -> None:
    """arrow 忠实转录：3 顶点闭合零凸度三角，尖端/底边与 arrow_points 同构（M-J/J1）。"""
    ir = parse(servo_ir)
    ir["entities"].append({
        "id": "elev_1", "kind": "arrow", "layer": "CAD_DIM",
        "x": 2000, "y": 4500, "size": 200, "direction": "down",
    })
    _, msp = build(ir)
    tris = [e for e in msp if e.dxftype() == "LWPOLYLINE" and e.dxf.layer == "CAD_DIM"]
    assert len(tris) == 1
    tri = tris[0]
    assert tri.closed is True
    pts = tri.get_points(format="xyseb")
    assert len(pts) == 3
    assert all(b == 0 for _, _, _, _, b in pts)
    xs = sorted(p[0] for p in pts)
    ys = sorted(p[1] for p in pts)
    # 倒三角：尖端 (2000, 4500) 在下，底边在 y=4700，底边长 200
    assert ys[0] == 4500 and ys[-1] == 4700
    assert xs[0] == 1900 and xs[-1] == 2100
