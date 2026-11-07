"""图元几何签名——两份 DXF 之间"内容是否一字不变"的比对单位。

签名形状对齐主仓 `generation/compare_artifact.py::_geom`（逐型字段顺序一致），
便于将来并入时两把尺子同形；ATTRIB/ATTDEF 是往返对账的扩展（图签属性值只有
逐格比文本才抓得住，ATTRIB_DRIFT 教训）。取不到签名返回 None：调用方必须把
None 记成账（structure_only），不许当作"没有差异"。
"""
from __future__ import annotations

TOL = 1e-4  # 位置判定容差（米）


def _r(v: float) -> float:
    return round(float(v), 6)


def signature(entity) -> tuple | None:
    t = entity.dxftype()
    try:
        if t == "LINE":
            a, b = entity.dxf.start, entity.dxf.end
            return ("LINE", _r(a.x), _r(a.y), _r(b.x), _r(b.y))
        if t == "LWPOLYLINE":
            pts = tuple(c for p in entity.get_points("xy") for c in (_r(p[0]), _r(p[1])))
            return ("LWPOLYLINE", bool(entity.closed), pts)
        if t == "CIRCLE":
            c = entity.dxf.center
            return ("CIRCLE", _r(c.x), _r(c.y), _r(entity.dxf.radius))
        if t == "ARC":
            c = entity.dxf.center
            return ("ARC", _r(c.x), _r(c.y), _r(entity.dxf.radius),
                    _r(entity.dxf.start_angle), _r(entity.dxf.end_angle))
        if t in ("TEXT", "MTEXT"):
            ins = entity.dxf.insert
            content = entity.dxf.text if t == "TEXT" else entity.text
            h = getattr(entity.dxf, "height", getattr(entity.dxf, "char_height", 0.0))
            return (t, str(content), _r(ins.x), _r(ins.y), _r(h))
        if t == "INSERT":
            ins = entity.dxf.insert
            return ("INSERT", str(entity.dxf.name), _r(ins.x), _r(ins.y))
        if t == "DIMENSION":
            pts: tuple[float, ...] = ()
            for code in ("flatpoints_1", "flatpoints_2", "defpoint", "text_midpoint"):
                p = getattr(entity.dxf, code, None)
                if p is not None:
                    pts += (_r(getattr(p, "x", 0.0)), _r(getattr(p, "y", 0.0)))
            return ("DIMENSION", str(getattr(entity.dxf, "text", "")), pts)
        if t in ("ATTRIB", "ATTDEF"):
            ins = entity.dxf.insert
            return (t, str(entity.dxf.tag), str(entity.dxf.text), _r(ins.x), _r(ins.y))
        if t == "POINT":
            loc = entity.dxf.location
            return ("POINT", _r(loc.x), _r(loc.y))
        if t in ("SOLID", "TRACE", "3DFACE"):
            return (t,) + tuple(c for p in (entity.dxf.vtx0, entity.dxf.vtx1,
                                            entity.dxf.vtx2, entity.dxf.vtx3)
                                for c in (_r(p.x), _r(p.y)))
        if t == "ELLIPSE":
            c = entity.dxf.center
            return ("ELLIPSE", _r(c.x), _r(c.y), _r(entity.dxf.ratio),
                    _r(entity.dxf.start_param), _r(entity.dxf.end_param),
                    _r(entity.dxf.major_axis.x), _r(entity.dxf.major_axis.y))
    except Exception:
        return None
    return None


def points_of(sig: tuple) -> "list[tuple[float, float]]":
    """签名里的坐标点。按类型显式取——通配配对会串位（TEXT 配出 xs=[y] 的教训）。"""
    t = sig[0]
    if t == "LINE":
        return [(sig[1], sig[2]), (sig[3], sig[4])]
    if t == "LWPOLYLINE":
        p = sig[2]
        return [(p[i], p[i + 1]) for i in range(0, len(p) - 1, 2)]
    if t in ("CIRCLE", "ARC"):
        return [(sig[1], sig[2])]
    if t in ("TEXT", "MTEXT", "INSERT"):
        return [(sig[2], sig[3])]
    if t in ("ATTRIB", "ATTDEF"):
        return [(sig[3], sig[4])]
    if t == "DIMENSION":
        p = sig[2]
        return [(p[i], p[i + 1]) for i in range(0, len(p) - 1, 2)]
    if t == "POINT":
        return [(sig[1], sig[2])]
    if t in ("SOLID", "TRACE", "3DFACE"):
        return [(sig[i], sig[i + 1]) for i in range(1, len(sig) - 1, 2)]
    if t == "ELLIPSE":
        return [(sig[1], sig[2])]
    return []


def centroid(sig: tuple) -> "tuple[float, float]":
    pts = points_of(sig)
    if not pts:
        return (0.0, 0.0)
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


def _bbox(flat: tuple) -> "tuple[float, float] | None":
    if len(flat) < 4:
        return None
    xs = [flat[i] for i in range(0, len(flat), 2)]
    ys = [flat[i + 1] for i in range(0, len(flat), 2)]
    return (max(xs) - min(xs), max(ys) - min(ys))


def describe(a: tuple, b: tuple) -> str:
    """两个签名的差异，一句工程上读得懂的话（主仓 _describe 主干的移植）。"""
    if a[0] != b[0]:
        return f"{a[0]} → {b[0]}"
    t = a[0]
    if t == "LINE":
        la = ((a[3] - a[1]) ** 2 + (a[4] - a[2]) ** 2) ** 0.5
        lb = ((b[3] - b[1]) ** 2 + (b[4] - b[2]) ** 2) ** 0.5
        dx, dy = _r(b[1] - a[1]), _r(b[2] - a[2])
        moved = abs(dx) > TOL or abs(dy) > TOL
        if abs(lb - la) <= TOL:
            return (f"整体平移 ({dx:g}, {dy:g})——长度 {la:g} 未变" if moved
                    else f"端点变化：{a[1:]} → {b[1:]}")
        return f"长度 {la:g} → {lb:g}（Δ{lb - la:+g}）" + (f"，起点位移 ({dx:g}, {dy:g})" if moved else "")
    if t == "LWPOLYLINE":
        pa, pb = a[2], b[2]
        if len(pa) != len(pb):
            return f"顶点数 {len(pa) // 2} → {len(pb) // 2}"
        moved = [i for i in range(0, len(pa), 2)
                 if abs(pa[i] - pb[i]) > TOL or abs(pa[i + 1] - pb[i + 1]) > TOL]
        if not moved:
            return "闭合标志变了" if a[1] != b[1] else "签名不同（顶点相同）"
        parts: "list[str]" = []
        sa, sb = _bbox(pa), _bbox(pb)
        if sa and sb:
            for lab, x, y in (("外框宽", sa[0], sb[0]), ("外框高", sa[1], sb[1])):
                if abs(x - y) > TOL:
                    parts.append(f"{lab} {x:g} → {y:g}（Δ{y - x:+g}）")
        i = moved[0]
        parts.append(f"{len(moved)} 个顶点位移，首处 "
                     f"({pa[i]:g}, {pa[i + 1]:g}) → ({pb[i]:g}, {pb[i + 1]:g})")
        return "；".join(parts)
    if t in ("CIRCLE", "ARC"):
        if abs(a[3] - b[3]) > TOL:
            return f"半径 {a[3]:g} → {b[3]:g}（Δ{b[3] - a[3]:+g}）"
        out = f"圆心 ({a[1]:g}, {a[2]:g}) → ({b[1]:g}, {b[2]:g})"
        if t == "ARC" and a[4:] != b[4:]:
            out += f"，弧角 {a[4]:g}–{a[5]:g} → {b[4]:g}–{b[5]:g}"
        return out
    if t in ("TEXT", "MTEXT"):
        if str(a[1]) != str(b[1]):
            return f"文字 {a[1]!r} → {b[1]!r}"
        out = f"位置 ({a[2]:g}, {a[3]:g}) → ({b[2]:g}, {b[3]:g})"
        if abs(a[4] - b[4]) > TOL:
            out += f"，字高 {a[4]:g} → {b[4]:g}"
        return out
    if t == "INSERT":
        if str(a[1]) != str(b[1]):
            return f"块引用 {a[1]!r} → {b[1]!r}"
        return f"块引用位置 ({a[2]:g}, {a[3]:g}) → ({b[2]:g}, {b[3]:g})"
    if t == "DIMENSION":
        if str(a[1]) != str(b[1]):
            return f"标注文字 {a[1]!r} → {b[1]!r}"
        return "标注夹点/文字位置变化"
    if t in ("ATTRIB", "ATTDEF"):
        if str(a[1]) != str(b[1]):
            return f"tag {a[1]!r} → {b[1]!r}"
        if str(a[2]) != str(b[2]):
            return f"属性值 {a[2]!r} → {b[2]!r}"
        return f"属性位置 ({a[3]:g}, {a[4]:g}) → ({b[3]:g}, {b[4]:g})"
    if t == "POINT":
        return f"位置 ({a[1]:g}, {a[2]:g}) → ({b[1]:g}, {b[2]:g})"
    if t in ("SOLID", "TRACE", "3DFACE"):
        moved = [i for i in range(1, len(a), 2)
                 if abs(a[i] - b[i]) > TOL or abs(a[i + 1] - b[i + 1]) > TOL]
        if not moved:
            return "顶点变化（未定位于单点）"
        i = moved[0]
        return (f"{len(moved)} 个顶点位移，首处 ({a[i]:g}, {a[i + 1]:g}) → "
                f"({b[i]:g}, {b[i + 1]:g})")
    if t == "ELLIPSE":
        out = f"中心 ({a[1]:g}, {a[2]:g}) → ({b[1]:g}, {b[2]:g})"
        if abs(a[3] - b[3]) > TOL:
            out += f"，比率 {a[3]:g} → {b[3]:g}"
        return out
    return f"{a} → {b}"
