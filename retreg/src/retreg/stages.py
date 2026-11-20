"""stages.yaml 最小装载：只消费 items（id → to/direction/content）。

真源是主仓 config/stages.yaml 与它的装载器；本模块只读登记需要的三列，
不复制 required/declarable 判定——那是主仓的门禁，不归登记助手管。
"""
from __future__ import annotations

from pathlib import Path

import yaml


class StagesError(ValueError):
    """stages 读不出或形状不对——登记助手拒绝开工，不猜。"""


def load_items(path) -> "dict[str, dict]":
    p = Path(path)
    if not p.is_file():
        raise StagesError(f"stages 登记件不存在：{p.name}")
    try:
        doc = yaml.safe_load(p.read_text(encoding="utf-8"))
    except Exception as ex:
        raise StagesError(f"stages 读不出：{p.name}：{ex}") from ex
    if not isinstance(doc, dict) or not isinstance(doc.get("items"), dict):
        raise StagesError(f"stages 顶层缺 items 映射：{p.name}")
    items: "dict[str, dict]" = {}
    for iid, raw in doc["items"].items():
        if not isinstance(raw, dict):
            raise StagesError(f"stages 项 {iid} 不是映射")
        direction = str(raw.get("direction") or "")
        if direction not in ("to", "from"):
            raise StagesError(f"stages 项 {iid} 的 direction 不认识：{direction!r}")
        items[str(iid)] = {"to": str(raw.get("to") or ""),
                           "direction": direction,
                           "content": str(raw.get("content") or "")}
    if not items:
        raise StagesError(f"stages items 为空：{p.name}")
    return items


def from_items(items: "dict[str, dict]") -> "dict[str, dict]":
    return {k: v for k, v in items.items() if v["direction"] == "from"}
