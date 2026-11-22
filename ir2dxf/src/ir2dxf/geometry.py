"""IR → DXF 几何纯函数（build 与 reconcile 共用，保证两边算的是同一套）。

坐标口径：与前端确定性引擎一致——X 向右、Y 向上、单位 mm；
多段线顶点用 (x, y, bulge) 表示，bulge = tan(θ/4)，θ 为该段圆弧圆心角（CCW 为正）。
"""
from __future__ import annotations

import math

from .ir import IrError

# 顶点坐标/圆弧凸度在对账签名里的舍入位数（mm 整数量级，1e-6 足够）
COORD_DIGITS = 6
BULGE_DIGITS = 9


def rounded_rect_points(x: float, y: float, w: float, h: float, r: float) -> list[tuple[float, float, float]]:
    """四角倒圆矩形的闭合 LWPOLYLINE 顶点序列（CCW）。

    r=0 → 4 顶点普通矩形；0<r<min(w,h)/2 → 8 顶点，四个 90° 圆弧（bulge=tan22.5°）。
    倒圆>=最短边之半会自相交，ir.py 已拒收，这里再守一道。
    """
    if w <= 0 or h <= 0:
        raise IrError(f"矩形宽高必须为正，实得 {w}×{h}")
    if r < 0 or r >= min(w, h) / 2:
        raise IrError(f"倒圆 R{r} 必须位于 [0, 最短边之半) 内（{min(w, h)}/2）")
    if r == 0:
        return [(x, y, 0.0), (x + w, y, 0.0), (x + w, y + h, 0.0), (x, y + h, 0.0)]
    bulge90 = math.tan(math.pi / 8)  # 90° 圆弧：bulge = tan(90°/4)
    return [
        (x + r, y, 0.0),
        (x + w - r, y, bulge90),  # 右下角
        (x + w, y + r, 0.0),
        (x + w, y + h - r, bulge90),  # 右上角
        (x + w - r, y + h, 0.0),
        (x + r, y + h, bulge90),  # 左上角
        (x, y + h - r, 0.0),
        (x, y + r, bulge90),  # 左下角
    ]


def capsule_points(cx: float, cy: float, length: float, width: float, orientation: str) -> list[tuple[float, float, float]]:
    """腰形槽（胶囊形）的闭合 LWPOLYLINE 顶点序列（CCW）：两条半圆端 + 两条直边。

    槽端圆弧半径严格等于槽宽之半（180° 圆弧 bulge=1.0）——槽的确定性保证。
    """
    if width <= 0 or length < width:
        raise IrError(f"腰形槽须满足 length >= width > 0，实得 {length}×{width}")
    hl = length / 2
    hw = width / 2
    if orientation == "horizontal":
        return [
            (cx + hl - hw, cy - hw, 0.0),
            (cx - hl + hw, cy - hw, 1.0),  # 左端半圆
            (cx - hl + hw, cy + hw, 0.0),
            (cx + hl - hw, cy + hw, 1.0),  # 右端半圆
        ]
    return [
        (cx + hw, cy - hl + hw, 0.0),
        (cx + hw, cy + hl - hw, 1.0),  # 上端半圆
        (cx - hw, cy + hl - hw, 0.0),
        (cx - hw, cy - hl + hw, 1.0),  # 下端半圆
    ]


def _round_point(points: list[tuple[float, float, float]]) -> tuple[tuple[float, float, float], ...]:
    return tuple(
        (round(px, COORD_DIGITS), round(py, COORD_DIGITS), round(b, BULGE_DIGITS)) for px, py, b in points
    )


def lwpolyline_signature(layer: str, points: list[tuple[float, float, float]], closed: bool) -> tuple:
    """LWPOLYLINE 对账签名（plate 与 slot 共用此形态，靠顶点自然区分）。"""
    return ("LWPOLYLINE", layer, closed, _round_point(points))


def circle_signature(layer: str, cx: float, cy: float, diameter: float) -> tuple:
    return ("CIRCLE", layer, round(cx, COORD_DIGITS), round(cy, COORD_DIGITS), round(diameter / 2, COORD_DIGITS))


def line_signature(layer: str, x1: float, y1: float, x2: float, y2: float) -> tuple:
    """LINE 对账签名：端点按字典序归一（方向无关），线型随层不进签名。"""
    p1, p2 = sorted([(round(x1, COORD_DIGITS), round(y1, COORD_DIGITS)),
                     (round(x2, COORD_DIGITS), round(y2, COORD_DIGITS))])
    return ("LINE", layer, p1, p2)


def dimension_signature(layer: str, axis: str, x1: float, y1: float, x2: float, y2: float) -> tuple:
    """DIMENSION 对账签名：只比图数（测量值）——图数一致即 transcription 一致。"""
    measurement = abs(x2 - x1) if axis == "horizontal" else abs(y2 - y1)
    return ("DIMENSION", layer, round(measurement, 3))


def entity_signature(entity: dict) -> tuple:
    """IR 实体 → 期望签名（与 build.py 落进 DXF 的实体一一对应）。"""
    kind = entity["kind"]
    layer = entity["layer"]
    if kind == "plate":
        pts = rounded_rect_points(entity["x"], entity["y"], entity["width"], entity["height"], entity["cornerRadius"])
        return lwpolyline_signature(layer, pts, True)
    if kind == "circle":
        return circle_signature(layer, entity["cx"], entity["cy"], entity["diameter"])
    if kind == "slot":
        pts = capsule_points(entity["cx"], entity["cy"], entity["length"], entity["width"], entity["orientation"])
        return lwpolyline_signature(layer, pts, True)
    if kind == "pocket":
        # 口袋腔 = 锐角矩形（r=0），与 plate 同形态（x/y=左下角）、靠图层/语义区分
        pts = rounded_rect_points(entity["x"], entity["y"], entity["width"], entity["height"], 0)
        return lwpolyline_signature(layer, pts, True)
    if kind == "centerline":
        return line_signature(layer, entity["x1"], entity["y1"], entity["x2"], entity["y2"])
    if kind == "line":
        return line_signature(layer, entity["x1"], entity["y1"], entity["x2"], entity["y2"])
    if kind == "text":
        # 文本签名钉内容+插入点+字高（内容即图数，一字之差即判红）
        return ("TEXT", layer, round(entity["x"], COORD_DIGITS), round(entity["y"], COORD_DIGITS),
                round(entity["height"], COORD_DIGITS), entity["content"])
    if kind == "dimension":
        return dimension_signature(layer, entity["axis"], entity["x1"], entity["y1"], entity["x2"], entity["y2"])
    raise IrError(f"实体 {entity.get('id', '?')} kind {kind!r} 不在受控八类之内")
