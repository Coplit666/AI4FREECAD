"""TXT/MD 返资原件的检索提示。

B7 纪律：**候选≠成员资格**——同一份开工报告里 10kV 出现 38 次全是工作范围句，
正则命中从来不是"这一行答上了哪一项"的证据。本模块只产出带行号的检索提示，
谁登记谁签字。词表按项 id 组织，与 stages 的 from 项双向对账：表外 id 拒绝，
from 项没词表如实点名。
"""
from __future__ import annotations

from pathlib import Path

PATTERNS: "dict[str, list[str]]" = {
    "voltage": ["电压等级", "供电回路", "回路数", "kV", "KV", "千伏"],
    "start_method": ["启动方式", "直接启动", "软启动", "软启", "变频", "星三角"],
    "cable_route": ["电缆走向", "电缆路径", "电缆敷设", "桥架", "电缆沟"],
    "explosion_proof": ["防爆", "危险区域", "爆炸危险"],
    "grounding": ["接地", "等电位", "跨接"],
    "float_level_return": ["抗浮", "设防水位", "地下水位", "勘察"],
}

ALLOWED_SUFFIXES = (".txt", ".md")


class CandidateError(ValueError):
    """源件读不了或词表对不上——提示拒发，不猜。"""


def read_text(path) -> "tuple[str, str]":
    p = Path(path)
    if not p.is_file():
        raise CandidateError(f"返资原件不存在：{p.name}")
    if p.suffix.lower() not in ALLOWED_SUFFIXES:
        raise CandidateError(f"本版只吃纯文本 {list(ALLOWED_SUFFIXES)}；{p.suffix or '(无后缀)'} "
                             "请先另存为 TXT/MD——PDF/DOCX 的版面解析不归本工具猜")
    data = p.read_bytes()
    for enc in ("utf-8", "gbk"):
        try:
            return data.decode(enc), enc
        except UnicodeDecodeError:
            continue
    raise CandidateError(f"源件既不是 UTF-8 也不是 GBK，读不了：{p.name}")


def scan(text: str, from_items: "dict[str, dict]") -> "tuple[dict, list[str]]":
    """返回 ({item_id: [{line_no, text}...]}, notes)。词表与 from 项双向对账。"""
    unknown = sorted(set(PATTERNS) - set(from_items))
    if unknown:
        raise CandidateError(f"词表里有 stages 没有 from 项：{unknown}——"
                             "stages 换代后词表没跟上，先对齐再跑")
    notes = [f"△ from 项 {k} 没有检索词表——这一维本工具提示不了，登记全靠人读"
             for k in sorted(set(from_items) - set(PATTERNS))]
    lines = text.splitlines()
    hits: "dict[str, list]" = {}
    for iid, words in PATTERNS.items():
        found = []
        for no, line in enumerate(lines, start=1):
            if any(w in line for w in words):
                found.append({"line_no": no, "text": line.strip()[:120]})
        if found:
            hits[iid] = found
    return hits, notes
