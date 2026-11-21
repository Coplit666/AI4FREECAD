"""共用夹具：伺服法兰 IR（与 ir2dxf 测试同构）+ 由它经 ir2dxf 构建的 DXF。"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parent.parent / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))
# ir2dxf 已 pip install -e 进 venv（跨载体夹具：用它的 build 造 DXF、用它的 ir 做校验）

LAYERS = [
    {"name": "CAD_OUTLINE", "color": "#F8FAFC", "lineType": "CONTINUOUS", "visible": True},
    {"name": "CAD_HOLES", "color": "#38BDF8", "lineType": "CONTINUOUS", "visible": True},
    {"name": "CAD_SLOTS", "color": "#2DD4BF", "lineType": "CONTINUOUS", "visible": True},
    {"name": "CAD_CENTER", "color": "#FB7185", "lineType": "CENTER", "visible": True},
    {"name": "CAD_DIM", "color": "#FBBF24", "lineType": "CONTINUOUS", "visible": True},
]

W, H, R = 220, 160, 12
HOLE_MARGIN, HOLE_D = 22, 12


def servo_flange_ir() -> dict:
    hx, hy = W / 2 - HOLE_MARGIN, H / 2 - HOLE_MARGIN
    entities = [
        {
            "id": "plate_step_1", "kind": "plate", "layer": "CAD_OUTLINE",
            "x": -W / 2, "y": -H / 2, "width": W, "height": H, "cornerRadius": R,
            "sourceStepId": "step_1",
        },
        {
            "id": "bore_step_2", "kind": "circle", "layer": "CAD_HOLES",
            "cx": 0, "cy": 0, "diameter": 56, "role": "center_bore", "sourceStepId": "step_2",
        },
        {
            "id": "cl_h_step_3", "kind": "centerline", "layer": "CAD_CENTER",
            "x1": -(W / 2 + 12), "y1": 0, "x2": W / 2 + 12, "y2": 0, "sourceStepId": "step_3",
        },
        {
            "id": "cl_v_step_3", "kind": "centerline", "layer": "CAD_CENTER",
            "x1": 0, "y1": -(H / 2 + 12), "x2": 0, "y2": H / 2 + 12, "sourceStepId": "step_3",
        },
        {
            "id": "dim_h_step_4", "kind": "dimension", "layer": "CAD_DIM", "axis": "horizontal",
            "x1": -W / 2, "y1": -H / 2, "x2": W / 2, "y2": -H / 2, "offset": 24,
            "label": "220 mm", "sourceStepId": "step_4",
        },
        {
            "id": "dim_v_step_4", "kind": "dimension", "layer": "CAD_DIM", "axis": "vertical",
            "x1": W / 2, "y1": -H / 2, "x2": W / 2, "y2": H / 2, "offset": 24,
            "label": "160 mm", "sourceStepId": "step_4",
        },
    ]
    for i, (sx, sy) in enumerate([(-1, -1), (1, -1), (1, 1), (-1, 1)]):
        entities.insert(
            2 + i,
            {
                "id": f"hole_step_2_{i}", "kind": "circle", "layer": "CAD_HOLES",
                "cx": sx * hx, "cy": sy * hy, "diameter": HOLE_D,
                "role": "mounting_hole", "sourceStepId": "step_2",
            },
        )
    return {
        "schema": "ai4cad.deterministic.ir/v1",
        "layers": copy.deepcopy(LAYERS),
        "entities": entities,
        "commandCount": 6,
    }


@pytest.fixture()
def servo_ir() -> dict:
    return servo_flange_ir()


@pytest.fixture()
def servo_dxf(tmp_path: Path, servo_ir: dict) -> Path:
    """伺服法兰 IR → ir2dxf 构建 → 真实 DXF（dxf2ir 的标准输入）。"""
    import ir2dxf.build as build
    import ir2dxf.ir as ir_mod

    doc, _ = build.build(ir_mod.parse(copy.deepcopy(servo_ir)))
    p = tmp_path / "servo.dxf"
    build.save(doc, p)
    return p


__all__ = ["servo_flange_ir", "LAYERS", "W", "H", "R", "HOLE_D"]
