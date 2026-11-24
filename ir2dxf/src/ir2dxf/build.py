"""IR → ezdxf Document 忠实转录。

零计算重贴：坐标/半径/顶点全部来自 IR 与 geometry.py 纯函数；
图层颜色走 DXF true color（无损），线型随层（CAD_CENTER 层自带 CENTER 线型）。
模型空间单位固定 mm（$INSUNITS=4）。
pocket 与 plate 同形（rounded_rect_points r=0 的 LWPOLYLINE），仅图层/语义不同。
"""
from __future__ import annotations

import ezdxf

from .geometry import arrow_points, capsule_points, rounded_rect_points
from .ir import IrError, _hex_color

DXF_VERSION = "R2013"
INSUNITS_MM = 4


def build(ir: dict):
    """IR → ezdxf Drawing。返回 (doc, msp)。IR 须先过 ir.parse 校验。"""
    doc = ezdxf.new(DXF_VERSION, setup=True)
    doc.header["$INSUNITS"] = INSUNITS_MM
    doc.header["$MEASUREMENT"] = 1  # 公制
    msp = doc.modelspace()

    for layer in ir["layers"]:
        rgb = _hex_color(layer["color"], layer["name"])
        entry = doc.layers.add(layer["name"], color=7, linetype=layer["lineType"])
        entry.rgb = rgb  # true color 无损存储，回读可精确比对

    for entity in ir["entities"]:
        kind = entity["kind"]
        dxfattribs = {"layer": entity["layer"]}
        if kind == "plate":
            pts = rounded_rect_points(entity["x"], entity["y"], entity["width"], entity["height"], entity["cornerRadius"])
            msp.add_lwpolyline(pts, format="xyb", close=True, dxfattribs=dxfattribs)
        elif kind == "circle":
            msp.add_circle((entity["cx"], entity["cy"]), entity["diameter"] / 2, dxfattribs=dxfattribs)
        elif kind == "slot":
            pts = capsule_points(entity["cx"], entity["cy"], entity["length"], entity["width"], entity["orientation"])
            msp.add_lwpolyline(pts, format="xyb", close=True, dxfattribs=dxfattribs)
        elif kind == "pocket":
            # 口袋腔与 plate 同形（x/y=左下角、r=0 锐角矩形）
            pts = rounded_rect_points(entity["x"], entity["y"], entity["width"], entity["height"], 0)
            msp.add_lwpolyline(pts, format="xyb", close=True, dxfattribs=dxfattribs)
        elif kind == "centerline":
            msp.add_line((entity["x1"], entity["y1"]), (entity["x2"], entity["y2"]), dxfattribs=dxfattribs)
        elif kind == "line":
            msp.add_line((entity["x1"], entity["y1"]), (entity["x2"], entity["y2"]), dxfattribs=dxfattribs)
        elif kind == "text":
            # 单行文本：insert=基线左端（与 IR x/y 同口径），字高为图形单位绝对值
            msp.add_text(
                entity["content"],
                dxfattribs={**dxfattribs, "height": entity["height"], "insert": (entity["x"], entity["y"])},
            )
        elif kind == "arrow":
            # 实心三角：3 顶点闭合 LWPOLYLINE（流向箭头/标高符号 ▽ 共用原语）
            pts = arrow_points(entity["x"], entity["y"], entity["size"], entity["direction"])
            msp.add_lwpolyline(pts, format="xyb", close=True, dxfattribs=dxfattribs)
        elif kind == "dimension":
            horizontal = entity["axis"] == "horizontal"
            if horizontal:
                base = (entity["x1"], entity["y1"] - entity["offset"])
                angle = 0.0
            else:
                base = (entity["x1"] + entity["offset"], entity["y1"])
                angle = 90.0
            dim = msp.add_linear_dim(
                base=base,
                p1=(entity["x1"], entity["y1"]),
                p2=(entity["x2"], entity["y2"]),
                angle=angle,
                dimstyle="EZDXF",
                override={"dimdec": 0},
                dxfattribs=dxfattribs,
            )
            dim.render()
        else:  # ir.parse 已挡，这里守一道
            raise IrError(f"实体 {entity.get('id', '?')} kind {kind!r} 不在受控九类之内")

    return doc, msp


def save(doc, path) -> None:
    try:
        doc.saveas(str(path))
    except OSError as exc:
        raise IrError(f"DXF 产物不可写 {path}：{exc}") from exc
