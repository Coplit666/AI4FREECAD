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
