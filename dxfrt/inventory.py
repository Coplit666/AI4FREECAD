"""装载与清点。

recover 而不是 readfile：外部/手改图常带小伤，严格读法直接抛，等于把"读不动"
当成"没有差异"——那比误报更危险（主仓 compare_artifact 同一选择）。清点按容器
（模型空间/纸空间/每个块定义）逐实体记账，块内几何不在主空间，只扫主空间会得到
假的 0（A40 教训）。
"""
from __future__ import annotations

from pathlib import Path

from dxfrt.geometry import centroid, signature

try:
    from ezdxf import recover as _recover
    _EZDXF_OK = True
    _EZDXF_ERR = ""
except Exception as _ex:  # pragma: no cover
    _recover = None
    _EZDXF_OK = False
    _EZDXF_ERR = str(_ex)

TABLES = ("LAYER", "LINETYPE", "STYLE", "DIMSTYLE", "APPID", "BLOCK_RECORD")
_TABLE_ATTRS = {"LAYER": "layers", "LINETYPE": "linetypes", "STYLE": "styles",
                "DIMSTYLE": "dimstyles", "APPID": "appids", "BLOCK_RECORD": "block_records"}
HEADER_VARS = ("$ACADVER", "$INSUNITS", "$MEASUREMENT", "$EXTMIN", "$EXTMAX")


class InventoryError(ValueError):
    """装载或清点无法进行——不许把"没法读"报成"没有差异"。"""


def load(path):
    if not _EZDXF_OK:
        raise InventoryError(
            f"本环境没有 ezdxf，对账根本没跑（按前置失败处理）：{_EZDXF_ERR}。装法：pip install ezdxf")
    p = Path(path)
    if not p.is_file():
        raise InventoryError(f"待对账的 DXF 不存在：{p.name}")
    try:
        return _recover.readfile(str(p))
    except Exception as ex:
        raise InventoryError(f"DXF 读不进来：{p.name}：{type(ex).__name__}: {ex}") from ex


def _xdata_apps(entity) -> tuple:
    try:
        xd = entity.xdata
    except Exception:
        return ("<unreadable>",)
    if xd is None:
        return ()
    try:
        return tuple(sorted(str(k) for k in xd.data.keys()))
    except Exception:
        return ("<unreadable>",)


def _rootdict_keys(doc) -> tuple:
    rd = doc.rootdict
    try:
        return tuple(sorted(str(k) for k in rd.keys()))
    except Exception:
        try:
            return tuple(sorted(str(k) for k in rd.dict.keys()))
        except Exception:
            return ("<unreadable>",)


def _table_names(doc, table: str) -> "list[str]":
    section = getattr(doc, _TABLE_ATTRS[table])
    return sorted(str(e.dxf.name) for e in section)


def census(doc) -> dict:
    """全文件清点：容器 → 逐实体记录；表条目；头变量；rootdict 键。"""
    containers: "dict[str, list[dict]]" = {}
    total = 0
    for layout in doc.blocks:
        recs: "list[dict]" = []
        for e in layout:
            total += 1
            sig = signature(e)
            recs.append({
                "handle": str(getattr(e.dxf, "handle", "") or "") or None,
                "type": e.dxftype(),
                "layer": str(getattr(e.dxf, "layer", "")),
                "sig": sig,
                "centroid": centroid(sig) if sig is not None else None,
                "xdata": _xdata_apps(e),
            })
        containers[str(layout.name)] = recs
    header: "dict" = {}
    for var in HEADER_VARS:
        try:
            v = doc.header.get(var)
        except Exception:
            v = "<unreadable>"
        if hasattr(v, "x"):
            v = (round(float(v.x), 6), round(float(v.y), 6), round(float(v.z), 6))
        elif isinstance(v, tuple):
            v = tuple(round(float(x), 6) for x in v)
        header[var] = v
    return {
        "dxfversion": str(doc.dxfversion),
        "containers": containers,
        "total_entities": total,
        "tables": {t: _table_names(doc, t) for t in TABLES},
        "header": header,
        "rootdict": list(_rootdict_keys(doc)),
    }
