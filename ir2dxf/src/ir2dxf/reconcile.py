"""DXF 回读 vs IR 逐实体对账。

多重集比对（与 dxfrt 逐实体对账同思路）：期望签名来自 IR 纯函数（geometry.entity_signature），
实际签名从落盘后的 DXF 重新读入——save/load 往返中任何丢层、坐标漂移、实体缺失都会现形。
图层颜色走 true color 精确比对；未知 DXF 实体类型一律记 extra（fail-closed）。
"""
from __future__ import annotations

from collections import Counter

import ezdxf

from .geometry import entity_signature

# DXF 基建图层：ezdxf.new 必有 "0"；"*" 前缀为匿名块内部层；
# "Defpoints" 由 DIMENSION render() 自动创建（定义点层，AutoCAD 惯例）。不算 extra，记 note。
INFRASTRUCTURE_LAYERS = {"0", "Defpoints"}


def _layer_actual_rgb(doc) -> dict:
    out = {}
    for layer in doc.layers:
        rgb = getattr(layer, "rgb", None)
        if rgb is not None:
            out[layer.dxf.name] = (rgb[0], rgb[1], rgb[2])
    return out


def actual_signatures(doc) -> Counter:
    """回读 DXF 实体 → 实际签名多重集。"""
    sigs: Counter = Counter()
    for entity in doc.modelspace():
        layer = entity.dxf.layer
        etype = entity.dxftype()
        if etype == "LWPOLYLINE":
            pts = tuple(
                (round(p[0], 6), round(p[1], 6), round(p[4], 9))
                for p in entity.get_points(format="xyseb")
            )
            sigs[("LWPOLYLINE", layer, bool(entity.closed), pts)] += 1
        elif etype == "CIRCLE":
            sigs[("CIRCLE", layer, round(entity.dxf.center.x, 6), round(entity.dxf.center.y, 6),
                  round(entity.dxf.radius, 6))] += 1
        elif etype == "LINE":
            p1 = (round(entity.dxf.start.x, 6), round(entity.dxf.start.y, 6))
            p2 = (round(entity.dxf.end.x, 6), round(entity.dxf.end.y, 6))
            sigs[("LINE", layer, min(p1, p2), max(p1, p2))] += 1
        elif etype == "DIMENSION":
            measurement = entity.get_measurement()
            sigs[("DIMENSION", layer, round(measurement, 3))] += 1
        elif etype == "TEXT":
            sigs[("TEXT", layer, round(entity.dxf.insert.x, 6), round(entity.dxf.insert.y, 6),
                  round(entity.dxf.height, 6), entity.dxf.text)] += 1
        else:
            sigs[("OTHER", etype, layer)] += 1
    return sigs


def reconcile(dxf_path, ir: dict) -> dict:
    """回读 DXF 与 IR 对账，产出报告 dict（不落盘）。"""
    doc = ezdxf.readfile(str(dxf_path))
    actual = actual_signatures(doc)

    expected: Counter = Counter()
    for entity in ir["entities"]:
        expected[entity_signature(entity)] += 1

    missing = expected - actual  # IR 有、DXF 无 → 转录丢失
    extra = actual - expected    # DXF 有、IR 无 → 凭空多出/几何漂移
    matched = sum((actual & expected).values())

    notes: list[str] = []
    ir_layers = {layer["name"]: layer for layer in ir["layers"]}
    for name in sorted(ir_layers):
        if not doc.layers.has_entry(name):
            notes.append(f"图层缺失：{name}（IR 已定义，DXF 未建层）")
    for layer in sorted(doc.layers, key=lambda l: l.dxf.name):
        lname = layer.dxf.name
        if lname in ir_layers or lname in INFRASTRUCTURE_LAYERS or lname.startswith("*"):
            continue
        notes.append(f"DXF 多出基建层：{lname}")
    actual_rgb = _layer_actual_rgb(doc)
    from .ir import _hex_color

    for name, layer in sorted(ir_layers.items()):
        want = _hex_color(layer["color"], name)
        got = actual_rgb.get(name)
        if got is not None and got != want:
            notes.append(f"图层 {name} 颜色漂移：IR #{want[0]:02X}{want[1]:02X}{want[2]:02X}"
                         f" → DXF #{got[0]:02X}{got[1]:02X}{got[2]:02X}")

    green = len(missing) == 0 and len(extra) == 0 and not any(n.startswith("图层缺失") for n in notes)
    return {
        "status": "green" if green else "red",
        "ir_total": len(ir["entities"]),
        "dxf_total": sum(actual.values()),
        "matched": matched,
        "missing": [_fmt_sig(sig, count) for sig, count in sorted(missing.items(), key=str)],
        "extra": [_fmt_sig(sig, count) for sig, count in sorted(extra.items(), key=str)],
        "notes": notes,
    }


def _fmt_sig(sig: tuple, count: int) -> str:
    return f"×{count} {sig}"
