"""IR 装载与校验（fail-closed）。

IR schema `ai4cad.deterministic.ir/v1` 由前端 AuditExportView 导出：
{"schema", "layers": [{name,color,lineType,visible}], "entities": [...], "commandCount"}
实体九类：plate / circle / slot / pocket / centerline / line / text / arrow / dimension，
字段与前端 cadTypes.ts 一一对应。
未知 kind、缺字段、非有限数值、越界几何一律 IrError——宁可拒收，不可带病出图。
"""
from __future__ import annotations

import json
import math
from pathlib import Path

IR_SCHEMA_PREFIX = "ai4cad.deterministic.ir/"

LINE_TYPES = ("CONTINUOUS", "CENTER", "DASHED")
ORIENTATIONS = ("horizontal", "vertical")
ARROW_DIRECTIONS = ("up", "down", "left", "right")
ENTITY_KINDS = ("plate", "circle", "slot", "pocket", "centerline", "line", "text", "arrow", "dimension")


class IrError(Exception):
    """IR 前置不满足（映射 CLI 退出码 2）。"""


def _num(entity: dict, key: str, kind: str) -> float:
    v = entity.get(key)
    if not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v):
        raise IrError(f"{kind}[{entity.get('id', '?')}].{key} 必须为有限数值，实得 {v!r}")
    return float(v)


def _str(entity: dict, key: str, kind: str) -> str:
    v = entity.get(key)
    if not isinstance(v, str) or not v.strip():
        raise IrError(f"{kind}[{entity.get('id', '?')}].{key} 必须为非空字符串，实得 {v!r}")
    return v


def _hex_color(color: str, layer_name: str) -> tuple[int, int, int]:
    raw = color.strip()
    if not raw.startswith("#") or len(raw) != 7:
        raise IrError(f"图层 {layer_name} 颜色 {color!r} 须为 #RRGGBB 六位十六进制")
    try:
        return tuple(int(raw[i : i + 2], 16) for i in (1, 3, 5))  # type: ignore[return-value]
    except ValueError as exc:
        raise IrError(f"图层 {layer_name} 颜色 {color!r} 非法十六进制：{exc}") from exc


def parse(data: object) -> dict:
    """校验内存中的 IR dict，通过则原样返回（含 census）。"""
    if not isinstance(data, dict):
        raise IrError("IR 顶层必须为 JSON 对象")
    schema = data.get("schema")
    if not isinstance(schema, str) or not schema.startswith(IR_SCHEMA_PREFIX):
        raise IrError(f"IR schema {schema!r} 不被认识（须以 {IR_SCHEMA_PREFIX} 开头）")

    layers = data.get("layers")
    if not isinstance(layers, list) or not layers:
        raise IrError("IR.layers 必须为非空数组")
    layer_names: set[str] = set()
    for layer in layers:
        if not isinstance(layer, dict):
            raise IrError("IR.layers 元素必须为对象")
        name = _str(layer, "name", "layer")
        if name in layer_names:
            raise IrError(f"图层 {name} 重复定义")
        layer_names.add(name)
        _hex_color(_str(layer, "color", "layer"), name)
        if layer.get("lineType") not in LINE_TYPES:
            raise IrError(f"图层 {name} lineType {layer.get('lineType')!r} 须为 {'/'.join(LINE_TYPES)}")
        if not isinstance(layer.get("visible"), bool):
            raise IrError(f"图层 {name} visible 必须为布尔值")

    entities = data.get("entities")
    if not isinstance(entities, list):
        raise IrError("IR.entities 必须为数组")
    for entity in entities:
        if not isinstance(entity, dict):
            raise IrError("IR.entities 元素必须为对象")
        kind = entity.get("kind")
        if kind not in ENTITY_KINDS:
            raise IrError(f"实体 {entity.get('id', '?')} kind {kind!r} 不在受控九类之内")
        layer = _str(entity, "layer", kind)
        if layer not in layer_names:
            raise IrError(f"实体 {entity.get('id', '?')} 引用未定义图层 {layer!r}")
        if kind == "plate":
            w, h, r = (_num(entity, k, kind) for k in ("width", "height", "cornerRadius"))
            if w <= 0 or h <= 0:
                raise IrError(f"基板 {entity.get('id')} 宽高必须 > 0")
            if r < 0 or r >= min(w, h) / 2:
                raise IrError(f"基板 {entity.get('id')} 倒圆 R{r} 必须位于 [0, 最短边之半) 内")
        elif kind == "circle":
            if _num(entity, "diameter", kind) <= 0:
                raise IrError(f"圆 {entity.get('id')} 直径必须 > 0")
        elif kind == "slot":
            length = _num(entity, "length", kind)
            width = _num(entity, "width", kind)
            if width <= 0 or length < width:
                raise IrError(f"腰形槽 {entity.get('id')} 须满足 length >= width > 0（槽端圆弧半径=宽之半）")
            if entity.get("orientation") not in ORIENTATIONS:
                raise IrError(f"腰形槽 {entity.get('id')} orientation 须为 {'/'.join(ORIENTATIONS)}")
        elif kind == "pocket":
            w = _num(entity, "width", kind)
            h = _num(entity, "height", kind)
            if w <= 0 or h <= 0:
                raise IrError(f"口袋腔 {entity.get('id')} 宽高必须 > 0")
        elif kind == "line":
            for k in ("x1", "y1", "x2", "y2"):
                _num(entity, k, kind)
        elif kind == "text":
            _num(entity, "x", kind)
            _num(entity, "y", kind)
            if _num(entity, "height", kind) <= 0:
                raise IrError(f"文本 {entity.get('id')} 字高必须 > 0")
            _str(entity, "content", kind)
        elif kind == "arrow":
            _num(entity, "x", kind)
            _num(entity, "y", kind)
            if _num(entity, "size", kind) <= 0:
                raise IrError(f"箭头 {entity.get('id')} size 必须为正")
            if entity.get("direction") not in ARROW_DIRECTIONS:
                raise IrError(f"箭头 {entity.get('id')} direction 须为 {'/'.join(ARROW_DIRECTIONS)}")
        elif kind == "centerline":
            for k in ("x1", "y1", "x2", "y2"):
                _num(entity, k, kind)
        elif kind == "dimension":
            if entity.get("axis") not in ORIENTATIONS:
                raise IrError(f"标注 {entity.get('id')} axis 须为 {'/'.join(ORIENTATIONS)}")
            for k in ("x1", "y1", "x2", "y2", "offset"):
                _num(entity, k, kind)
            _str(entity, "label", kind)

    data["census"] = census(entities)
    return data


def load(path: Path) -> dict:
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise IrError(f"IR 文件不可读 {path}：{exc}") from exc
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise IrError(f"IR 文件不是合法 JSON：{exc}") from exc
    return parse(data)


def raw_of(data: dict) -> dict:
    """去掉 parse 附加的 census，还原装载时的原始 IR 形状（内容指纹覆盖原始语义）。"""
    return {k: v for k, v in data.items() if k != "census"}


def census(entities: list) -> dict:
    counts: dict[str, int] = {}
    for entity in entities:
        kind = entity.get("kind", "?")
        counts[kind] = counts.get(kind, 0) + 1
    return dict(sorted(counts.items()))
