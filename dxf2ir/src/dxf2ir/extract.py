"""DXF → 受控 IR 提取（模板约束识别，fail-closed）。

识别范围刻意收窄：只认 IR 九类受控实体的确定性形状。
- CIRCLE → circle
- 闭合 LWPOLYLINE：矩形（4 顶点无凸度）→ 按图层分流——外轮廓层（PLATE_LAYERS）上
  是 plate，其余层是减料口袋腔 pocket（M-H/H2 模板约定）；倒圆矩形（8 顶点 4 个
  tan22.5° 凸度）→ plate；胶囊槽（4 顶点 2 个 ±1 凸度）→ slot；轴对齐是硬前置；其余形状一律不认
- LINE → 按图层分流：线型为 CENTER（线型随层的登记惯例）→ centerline；
  管线层（PIPE_LAYERS：CAD_PIPE 工艺管线 / CAD_ELEV 标高线，M-I/M-J 模板约定）→ line；其余图层不认
- 闭合 LWPOLYLINE 三角（3 顶点零凸度）→ arrow（尖端/底边/方向几何反推，M-J/J1）
- TEXT → 单行水平文本 text（rotation≈0、内容非空）；旋转文本/空文本不认
- DIMENSION 线性（dimtype&7==0，角度 0/90）→ dimension；其余类型/角度不认
- 认不出的实体按 (类型×图层) 聚合进报告，附 handle——一条不丢，明说不猜（主仓 M6 口径）
- 图层：基建层（0/Defpoints/* 前缀）不进 IR；其上的实体也按不识别处理；
  线型超出 IR 三种枚举 → 降级 CONTINUOUS 并在 notes 明记（外观损失明说）
"""
from __future__ import annotations

import math

import ezdxf
from ezdxf.colors import aci2rgb

IR_SCHEMA = "ai4cad.deterministic.ir/v1"
SOURCE = "dxf2ir"

LINE_TYPES = ("CONTINUOUS", "CENTER", "DASHED")
INFRASTRUCTURE_LAYERS = {"0", "Defpoints"}
# 外轮廓/构筑物层清单（模板约定）：这些层上的锐角矩形 = plate，其余层 = pocket 口袋腔
# （CAD_TANK 为 M-I 环保工艺域的构筑物层，池体框语义与基板同为外轮廓；
#   CAD_SITE / CAD_ROAD 为 M-M 场地要素层：用地边界与道路同样是外轮廓矩形）
PLATE_LAYERS = {"CAD_OUTLINE", "CAD_TANK", "CAD_SITE", "CAD_ROAD"}
# 管线层清单（M-I/I1 模板约定）：这些层上的直线 = 工艺管线段 line（与 CENTER 线型→centerline 正交）
PIPE_LAYERS = {"CAD_PIPE", "CAD_ELEV"}

BULGE_90 = math.tan(math.pi / 8)  # 90° 圆弧凸度（倒圆矩形的角弧）
COORD_TOL = 1e-6


def _arrow_direction_from_points(pts: list[tuple[float, float]]) -> tuple[float, float, float, str] | None:
    """固定四向三角模板 → (尖端 x, 尖端 y, 底边长, direction)；异形三角返回 None。

    与 ir2dxf.geometry.arrow_points 互逆：底边=高=size、轴对齐、等腰。任意三角按主轴
    方向近似会被回写成另一种几何——那不是装载，是猜测（主仓 M6：认不出就明说）。
    """
    tip_idx = 0
    best = -1.0
    for i in range(3):
        a = pts[(i + 1) % 3]
        b = pts[(i + 2) % 3]
        base = math.hypot(b[0] - a[0], b[1] - a[1])
        if base <= COORD_TOL:
            continue
        area2 = abs((b[0] - a[0]) * (pts[i][1] - a[1]) - (b[1] - a[1]) * (pts[i][0] - a[0]))
        height = area2 / base
        if height > best:
            best = height
            tip_idx = i
    if best <= COORD_TOL:
        return None
    tip = pts[tip_idx]
    base_pts = [pts[(tip_idx + 1) % 3], pts[(tip_idx + 2) % 3]]
    size = math.hypot(base_pts[1][0] - base_pts[0][0], base_pts[1][1] - base_pts[0][1])
    if size <= COORD_TOL or abs(best - size) > COORD_TOL:
        return None
    mid_x = (base_pts[0][0] + base_pts[1][0]) / 2
    mid_y = (base_pts[0][1] + base_pts[1][1]) / 2
    dx, dy = tip[0] - mid_x, tip[1] - mid_y
    if abs(dy) >= abs(dx):
        if abs(base_pts[0][1] - base_pts[1][1]) > COORD_TOL or abs(tip[0] - mid_x) > COORD_TOL:
            return None
        direction = "down" if dy < 0 else "up"
    else:
        if abs(base_pts[0][0] - base_pts[1][0]) > COORD_TOL or abs(tip[1] - mid_y) > COORD_TOL:
            return None
        direction = "right" if dx > 0 else "left"
    return tip[0], tip[1], size, direction


class ExtractError(Exception):
    """前置不满足（文件不可读等），映射 CLI 退出码 2。"""


def _fmt_xy(v) -> tuple[float, float]:
    return (round(v.x, 6), round(v.y, 6))


def _hex_rgb(rgb: tuple[int, int, int]) -> str:
    return f"#{rgb[0]:02X}{rgb[1]:02X}{rgb[2]:02X}"


def _layer_color(layer) -> tuple[str, list[str]]:
    """DXF 图层颜色 → IR #RRGGBB。true color 精确；纯 ACI 按标准调色板映射。"""
    notes: list[str] = []
    rgb = getattr(layer, "rgb", None)
    if rgb is not None:
        return _hex_rgb((rgb[0], rgb[1], rgb[2])), notes
    rgb = aci2rgb(layer.dxf.color)
    notes.append(f"图层 {layer.dxf.name} 颜色由 ACI {layer.dxf.color} 按标准调色板映射")
    return _hex_rgb(rgb), notes


def extract_layers(doc) -> tuple[list[dict], list[str]]:
    layers: list[dict] = []
    notes: list[str] = []
    for layer in doc.layers:
        name = layer.dxf.name
        if name in INFRASTRUCTURE_LAYERS or name.startswith("*"):
            continue
        lt = (layer.dxf.linetype or "CONTINUOUS").upper()
        if lt not in LINE_TYPES:
            notes.append(f"图层 {name} 线型 {lt} 超出 IR 枚举，降级为 CONTINUOUS")
            lt = "CONTINUOUS"
        color, color_notes = _layer_color(layer)
        notes.extend(color_notes)
        visible = not (layer.is_off() or layer.is_frozen())
        layers.append({"name": name, "color": color, "lineType": lt, "visible": visible})
    return layers, notes


def _bbox(pts: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def _axis_aligned(pts: list[tuple[float, float]], bulges: list[float]) -> bool:
    """所有直线段水平/垂直，圆弧段允许任意（其端点连线按弦判会误伤，单独看直线段）。"""
    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        if abs(bulges[i]) < COORD_TOL:  # 直线段
            dx = abs(pts[j][0] - pts[i][0])
            dy = abs(pts[j][1] - pts[i][1])
            if dx > COORD_TOL and dy > COORD_TOL:
                return False
    return True


def _poly_id(kind_hint: str, handle: str) -> str:
    return f"dxf_{handle}"


def extract_lwpolyline(entity, handle: str) -> tuple[dict | None, str | None]:
    """闭合 LWPOLYLINE → plate/pocket/slot/arrow，或 None+不识别原因。"""
    if not entity.closed:
        return None, "未闭合的多段线"
    pts_raw = entity.get_points(format="xyseb")
    pts = [(round(p[0], 6), round(p[1], 6)) for p in pts_raw]
    bulges = [p[4] for p in pts_raw]
    n = len(pts)

    # 实心三角箭头（M-J/J1）：3 顶点闭合零凸度 → arrow（先于轴对齐检查：三角必含斜边）；
    # 方向/尖端/底边由几何反推（与 ir2dxf arrow_points 互逆）
    if n == 3 and all(abs(b) < COORD_TOL for b in bulges):
        arrow = _arrow_direction_from_points([(p[0], p[1]) for p in pts])
        if arrow is None:
            return None, "三角不认：非四向固定模板（须轴对齐+等腰+高=底边），不猜主轴方向"
        tip_x, tip_y, size, direction = arrow
        return (
            {
                "id": _poly_id("arrow", handle),
                "kind": "arrow",
                "layer": entity.dxf.layer,
                "x": round(tip_x, 6),
                "y": round(tip_y, 6),
                "size": round(size, 6),
                "direction": direction,
                "sourceStepId": SOURCE,
            },
            None,
        )

    if not _axis_aligned(pts, bulges):
        return None, "非轴对齐多段线"

    x0, y0, x1, y1 = _bbox(pts)
    w, h = x1 - x0, y1 - y0
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2

    nonzero = [(i, b) for i, b in enumerate(bulges) if abs(b) > COORD_TOL]

    # 胶囊槽：4 顶点，恰好 2 个 |凸度|≈1 的半圆端
    # 注意：半圆端超出顶点包围盒（顶点只到切点），长宽必须从弦长反推——
    # 凸度段弦长 = W（槽宽），直段长度 = L - W，L = 直段 + W。顶点 bbox 直接当 L 会少算 W。
    if n == 4 and len(nonzero) == 2 and all(abs(abs(b) - 1.0) < COORD_TOL for _, b in nonzero):
        chords = []
        for i, _ in nonzero:
            a, b2 = pts[i], pts[(i + 1) % n]
            chords.append((abs(b2[0] - a[0]), abs(b2[1] - a[1])))  # (dx, dy)
        straight_len = max(
            math.dist(pts[i], pts[(i + 1) % n]) for i, b in enumerate(bulges) if abs(b) <= COORD_TOL
        )
        if all(dx < COORD_TOL for dx, _ in chords):
            width, orientation = round(chords[0][1], 6), "horizontal"  # 凸度弦竖直 → 槽沿 X
        elif all(dy < COORD_TOL for _, dy in chords):
            width, orientation = round(chords[0][0], 6), "vertical"  # 凸度弦水平 → 槽沿 Y
        else:
            return None, "胶囊两端弦方向不一致，不是正胶囊"
        length = round(straight_len + width, 6)
        return (
            {
                "id": _poly_id("slot", handle),
                "kind": "slot",
                "layer": entity.dxf.layer,
                "cx": cx,
                "cy": cy,
                "length": length,
                "width": width,
                "orientation": orientation,
                "sourceStepId": SOURCE,
            },
            None,
        )

    # 矩形：4 顶点无凸度 → 按图层分流（M-H/H2 模板约定）：
    # 外轮廓层（PLATE_LAYERS）上的矩形 = 基板 plate；其余层上的矩形 = 减料口袋腔 pocket。
    # 图层清单是模板约定的一部分，显式常量、不静默猜。
    if n == 4 and not nonzero:
        if entity.dxf.layer in PLATE_LAYERS:
            return (
                {
                    "id": _poly_id("plate", handle),
                    "kind": "plate",
                    "layer": entity.dxf.layer,
                    "x": x0,
                    "y": y0,
                    "width": w,
                    "height": h,
                    "cornerRadius": 0,
                    "sourceStepId": SOURCE,
                },
                None,
            )
        return (
            {
                "id": _poly_id("pocket", handle),
                "kind": "pocket",
                "layer": entity.dxf.layer,
                "x": x0,
                "y": y0,
                "width": w,
                "height": h,
                "sourceStepId": SOURCE,
            },
            None,
        )

    # 倒圆矩形：8 顶点，恰 4 个 tan22.5° 角弧
    if n == 8 and len(nonzero) == 4 and all(
        abs(abs(b) - BULGE_90) < 1e-6 for _, b in nonzero
    ):
        xs = sorted({p[0] for p in pts})
        ys = sorted({p[1] for p in pts})
        r = min(xs[1] - xs[0], ys[1] - ys[0])
        return (
            {
                "id": _poly_id("plate", handle),
                "kind": "plate",
                "layer": entity.dxf.layer,
                "x": x0,
                "y": y0,
                "width": w,
                "height": h,
                "cornerRadius": round(r, 6),
                "sourceStepId": SOURCE,
            },
            None,
        )

    return None, f"{n} 顶点多段线（凸度 {len(nonzero)} 处），形状不在受控清单"


def extract_dimension(entity, handle: str) -> tuple[dict | None, str | None]:
    """线性标注（角度 0/90）→ dimension；其余不认。"""
    if entity.dxf.dimtype & 7 != 0:
        return None, f"非线性标注（dimtype {entity.dxf.dimtype & 7}）"
    angle = float(entity.dxf.get("angle", 0.0) or 0.0)
    base = _fmt_xy(entity.dxf.defpoint)
    p1 = _fmt_xy(entity.dxf.defpoint2)
    p2 = _fmt_xy(entity.dxf.defpoint3)
    measurement = round(entity.get_measurement(), 3)

    if abs(angle) < COORD_TOL:
        axis = "horizontal"
        offset = round(p1[1] - base[1], 6)
    elif abs(abs(angle) - 90.0) < COORD_TOL:
        axis = "vertical"
        offset = round(base[0] - p1[0], 6)
    else:
        return None, f"斜置线性标注（angle={angle}）"

    text = (entity.dxf.text or "").strip()
    label = text if text and text != "<>" else f"{measurement:g} mm"
    return (
        {
            "id": _poly_id("dim", handle),
            "kind": "dimension",
            "layer": entity.dxf.layer,
            "axis": axis,
            "x1": p1[0],
            "y1": p1[1],
            "x2": p2[0],
            "y2": p2[1],
            "offset": offset,
            "label": label,
            "sourceStepId": SOURCE,
        },
        None,
    )


def extract_entity(entity, layer_linetypes: dict[str, str]) -> tuple[dict | None, str | None]:
    etype = entity.dxftype()
    handle = entity.dxf.handle
    layer = entity.dxf.layer

    if etype == "CIRCLE":
        return (
            {
                "id": _poly_id("circle", handle),
                "kind": "circle",
                "layer": layer,
                "cx": round(entity.dxf.center.x, 6),
                "cy": round(entity.dxf.center.y, 6),
                "diameter": round(entity.dxf.radius * 2, 6),
                "role": "imported",
                "sourceStepId": SOURCE,
            },
            None,
        )
    if etype == "LWPOLYLINE":
        return extract_lwpolyline(entity, handle)
    if etype == "LINE":
        if layer_linetypes.get(layer) == "CENTER":
            s, e = _fmt_xy(entity.dxf.start), _fmt_xy(entity.dxf.end)
            return (
                {
                    "id": _poly_id("cl", handle),
                    "kind": "centerline",
                    "layer": layer,
                    "x1": s[0],
                    "y1": s[1],
                    "x2": e[0],
                    "y2": e[1],
                    "sourceStepId": SOURCE,
                },
                None,
            )
        if layer in PIPE_LAYERS:
            # 管线层上的直线 = 工艺管线段 line（M-I/I1 模板约定，与 CENTER→centerline 正交）
            s, e = _fmt_xy(entity.dxf.start), _fmt_xy(entity.dxf.end)
            return (
                {
                    "id": _poly_id("pipe", handle),
                    "kind": "line",
                    "layer": layer,
                    "x1": s[0],
                    "y1": s[1],
                    "x2": e[0],
                    "y2": e[1],
                    "sourceStepId": SOURCE,
                },
                None,
            )
        return None, "非 CENTER/管线图层上的直线（可能是轮廓/构造线，不猜）"
    if etype == "TEXT":
        # 单行水平文本 → text（旋转非零/空内容不认，如实列账）
        content = (entity.dxf.text or "").strip()
        rotation = entity.dxf.rotation
        if not content:
            return None, "空文本"
        if abs(rotation % 360) > COORD_TOL and abs(rotation % 360 - 360) > COORD_TOL:
            return None, f"旋转文本（rotation={round(rotation, 3)}°）不在受控清单"
        ins = entity.dxf.insert
        return (
            {
                "id": _poly_id("text", handle),
                "kind": "text",
                "layer": layer,
                "x": round(ins.x, 6),
                "y": round(ins.y, 6),
                "height": round(entity.dxf.height, 6),
                "content": content,
                "sourceStepId": SOURCE,
            },
            None,
        )
    if etype == "DIMENSION":
        return extract_dimension(entity, handle)
    return None, f"IR 无此类型的受控形状"


def extract(doc) -> tuple[dict, dict]:
    """DXF Document → (IR, report)。fail-closed：认不出的一条不丢，列进报告。"""
    ir_layers, notes = extract_layers(doc)
    layer_linetypes = {l["name"]: l["lineType"] for l in ir_layers}
    layer_names = {l["name"] for l in ir_layers}

    entities: list[dict] = []
    unrecognized: dict[tuple[str, str], dict] = {}
    for entity in doc.modelspace():
        layer = entity.dxf.layer
        etype = entity.dxftype()
        if layer not in layer_names:
            key = (etype, layer)
            agg = unrecognized.setdefault(
                key, {"type": etype, "layer": layer, "count": 0, "reason": "实体落在基建/未导入图层", "handles": []}
            )
            agg["count"] += 1
            agg["handles"].append(entity.dxf.handle)
            continue
        ir_entity, reason = extract_entity(entity, layer_linetypes)
        if ir_entity is None:
            key = (etype, layer)
            agg = unrecognized.setdefault(
                key, {"type": etype, "layer": layer, "count": 0, "reason": reason or "不在受控清单", "handles": []}
            )
            agg["count"] += 1
            if len(agg["handles"]) < 8:
                agg["handles"].append(entity.dxf.handle)
            continue
        entities.append(ir_entity)

    for agg in unrecognized.values():
        agg["handles"] = agg["handles"][:8]

    ir = {
        "schema": IR_SCHEMA,
        "layers": ir_layers,
        "entities": entities,
        "commandCount": 0,
    }
    report = {
        "unrecognized": [
            {**agg, "handles": agg["handles"]}
            for (_, _), agg in sorted(unrecognized.items(), key=str)
        ],
        "notes": notes,
        "layers_imported": len(ir_layers),
        "entities_imported": len(entities),
    }
    return ir, report
