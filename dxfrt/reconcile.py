"""逐实体对账：A 读 vs B 读。

handle 主配（同一文件内稳定）；handle 缺失或落空时按 (类型, 图层) 分组、组内按
质心排序逐位配对——与主仓 compare_artifact 同款，已知局限同样如实声明（同一对象
内图元重排会被判成多条修改而不是一条移动）。配不上的全部单独立账：消失/新增
不许并进"未变"凑数；两侧对称地少掉同一个图元时多重集仍然"一致"，所以取不到
签名、handle 重配这类"少比一项"必须可见。
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from dxfrt.geometry import describe

METHOD = ("handle 主配；落空者按 (类型, 图层) 分组、组内按质心排序逐位配对；"
          "同一对象内图元重排会被判成多条修改而不是一条移动")

#: 读者自身的局限，与逐案盲区分开记：这一条永远成立，不参与降档判定。
READER_LIMIT = ("两侧都读不到的图元（装载期就丢了）在这一账里不可见——"
                "recover 的 fixes/errors 计数是仅有的信号，真 CAD 打不开的文件 "
                "ezdxf 可能读得进（A59 的教训）")


@dataclass
class Diff:
    removed: list = field(default_factory=list)
    added: list = field(default_factory=list)
    modified: list = field(default_factory=list)
    unchanged: int = 0
    structure_only: int = 0
    handle_reassigned: list = field(default_factory=list)
    unmeasurable: list = field(default_factory=list)
    method: str = METHOD

    @property
    def identical(self) -> bool:
        return not (self.removed or self.added or self.modified)

    def blind_spots(self) -> "list[str]":
        out: "list[str]" = []
        if self.unmeasurable:
            out.append(f"{len(self.unmeasurable)} 个图元取不到几何签名，只比了"
                       f"（handle, 类型, 图层, XDATA），几何内容漂移看不到"
                       f"（前 5：{self.unmeasurable[:5]}）")
        if self.structure_only:
            out.append(f"{self.structure_only} 个图元两侧都无签名（结构级比对通过）")
        if self.handle_reassigned:
            out.append(f"{len(self.handle_reassigned)} 个图元 handle 变了但内容对上了"
                       "——按 handle 引用它的对象（组/排序表）可能悬空")
        return out

    def counts(self) -> dict:
        return {"removed": len(self.removed), "added": len(self.added),
                "modified": len(self.modified), "unchanged": self.unchanged,
                "structure_only": self.structure_only,
                "handle_reassigned": len(self.handle_reassigned),
                "unmeasurable": len(self.unmeasurable)}

    def to_dict(self) -> dict:
        return {"counts": self.counts(), "removed": self.removed, "added": self.added,
                "modified": self.modified, "handle_reassigned": self.handle_reassigned,
                "blind_spots": self.blind_spots(), "method": self.method}


def _pair(a_recs: list, b_recs: list):
    """返回 (matched[(ra, rb, via)], a_left, b_left)；via ∈ {handle, signature}。"""
    matched: "list[tuple]" = []
    b_handles: "dict[str, dict]" = {}
    dup: "set[str]" = set()
    for r in b_recs:
        h = r["handle"]
        if h:
            if h in b_handles:
                dup.add(h)
            else:
                b_handles[h] = r
    consumed: "set[int]" = set()
    a_rest: "list[dict]" = []
    for ra in a_recs:
        h = ra["handle"]
        rb = b_handles.get(h) if (h and h not in dup) else None
        if rb is not None and id(rb) not in consumed:
            consumed.add(id(rb))
            matched.append((ra, rb, "handle"))
        else:
            a_rest.append(ra)
    b_rest = [r for r in b_recs if id(r) not in consumed]
    groups_a: "dict[tuple, list]" = defaultdict(list)
    groups_b: "dict[tuple, list]" = defaultdict(list)
    for r in a_rest:
        groups_a[(r["type"], r["layer"])].append(r)
    for r in b_rest:
        groups_b[(r["type"], r["layer"])].append(r)
    a_left: "list[dict]" = []
    b_left: "list[dict]" = []
    for k in set(groups_a) | set(groups_b):
        xs = sorted(groups_a.get(k, []), key=lambda r: r["centroid"] or (0.0, 0.0))
        ys = sorted(groups_b.get(k, []), key=lambda r: r["centroid"] or (0.0, 0.0))
        n = min(len(xs), len(ys))
        for i in range(n):
            matched.append((xs[i], ys[i], "signature"))
        a_left.extend(xs[n:])
        b_left.extend(ys[n:])
    return matched, a_left, b_left


def compare(inv_a: dict, inv_b: dict) -> Diff:
    d = Diff()
    ca, cb = inv_a["containers"], inv_b["containers"]
    for name in sorted(set(ca) | set(cb)):
        matched, a_left, b_left = _pair(ca.get(name, []), cb.get(name, []))
        for r in a_left:
            d.removed.append({"container": name, "handle": r["handle"],
                              "type": r["type"], "layer": r["layer"]})
        for r in b_left:
            d.added.append({"container": name, "handle": r["handle"],
                            "type": r["type"], "layer": r["layer"]})
        for ra, rb, via in matched:
            if via == "signature" and (ra["handle"] or rb["handle"]):
                d.handle_reassigned.append({"container": name,
                                            "a_handle": ra["handle"],
                                            "b_handle": rb["handle"],
                                            "type": ra["type"], "layer": ra["layer"]})
            rec = {"container": name, "handle": rb["handle"] or ra["handle"],
                   "type": ra["type"], "layer": ra["layer"]}
            if ra["type"] != rb["type"]:
                d.modified.append({**rec, "reason": f"类型 {ra['type']} → {rb['type']}"})
                continue
            if ra["layer"] != rb["layer"]:
                d.modified.append({**rec, "reason": f"图层 {ra['layer']!r} → {rb['layer']!r}"})
                continue
            sa, sb = ra["sig"], rb["sig"]
            if sa is not None and sb is not None:
                if sa != sb:
                    d.modified.append({**rec, "reason": describe(sa, sb)})
                elif ra["xdata"] != rb["xdata"]:
                    d.modified.append({**rec, "reason": f"XDATA {ra['xdata']} → {rb['xdata']}"})
                else:
                    d.unchanged += 1
            elif sa is None and sb is None:
                if ra["xdata"] != rb["xdata"]:
                    d.modified.append({**rec, "reason": f"XDATA {ra['xdata']} → {rb['xdata']}"})
                else:
                    d.structure_only += 1
                    d.unmeasurable.append(f"{name}:{rb['type']}@{rb['layer']}")
            else:
                d.modified.append({**rec, "reason": "签名可量性变化（一侧量得出、一侧量不出）"})
    return d
