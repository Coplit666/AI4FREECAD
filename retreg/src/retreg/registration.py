"""return_data.yaml 的骨架生成与预检。

规则逐条镜像主仓 config/return_data.py 的 parse_returns/_row
（schema ai4cad-return-data/1、两张闭名单、只答 from、值单值非空、
source_class 闭枚举、日期形状、重复行拒绝）。镜像的意义：坏件在内网机器上
读到的是"判定层拒绝、rc=1、零落图"——登记这边先把它拦下。
兼容性不靠"我照抄了"自证：tests/test_compat.py 拿主仓真装载器双向验证。
"""
from __future__ import annotations

import re
from datetime import date

RETURN_SCHEMA = "ai4cad-return-data/1"
DOC_KEYS = ("meta", "returns")
META_FIELDS = ("schema", "project_no", "notes")
ROW_FIELDS = ("id", "value", "from", "received_on", "source", "source_class")
SOURCE_CLASSES = ("本专业回资", "设备制造商资料", "业主汇报或纪要")
SOURCE_AUTHORITATIVE = SOURCE_CLASSES[0]
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


class RegistrationError(ValueError):
    """预检判定本件不可装载——与主仓 ReturnDataError 同一档。"""


def _scalar(raw):
    """值那一格要单值。None 表示不是标量（映射/列表另说）——镜像主仓 _scalar。"""
    if isinstance(raw, (dict, list, tuple)):
        return None
    if raw is None:
        return ""
    return str(raw).strip()


def check_row(raw, i: int, items: "dict[str, dict]") -> "tuple[dict | None, list[str]]":
    """镜像主仓 _row 的全部拒绝条件；返回 (entry, problems)。errors 计入 problems（带 ✗）。"""
    where = f"第 {i} 行"
    problems: "list[str]" = []
    if not isinstance(raw, dict):
        raise RegistrationError(
            f"{where} 不是映射（实得 {type(raw).__name__}）——一行回资说不清自己答的是哪一问")
    unknown = sorted(str(k) for k in raw if str(k) not in ROW_FIELDS)
    if unknown:
        raise RegistrationError(
            f"{where} 有名单外的字段 {unknown}——合法字段只有 {list(ROW_FIELDS)}；"
            "拼错的字段会被 YAML 装载器丢掉，那一格永远没有值而报告照样说『登记了 1 条』")
    item_id = str(raw.get("id") or "").strip()
    if not item_id:
        raise RegistrationError(f"{where} 没写 `id`——不知道答的是哪一问的登记，等于没有登记")
    item = items.get(item_id)
    if item is None:
        raise RegistrationError(
            f"{where} 登记了目录里没有的项 {item_id!r}——拼错的 id 永远答不上任何一项")
    if item["direction"] != "from":
        raise RegistrationError(
            f"{where} 把 {item_id!r} 当回资登记，而目录说它的方向是 `to`（工艺给{item['to']}的）"
            "——手打的登记值不许把门禁缺项洗成「已答」")
    discipline = str(raw.get("from") or "").strip()
    if not discipline:
        raise RegistrationError(f"{where}（{item_id}）没写 `from`——"
                                "说不出是哪个专业回的登记，与没登记没有区别")
    value = _scalar(raw.get("value"))
    if value is None:
        raise RegistrationError(f"{where}（{item_id}）的值那一格是映射或列表——"
                                "登记件收单值；多值的维要走抽取件")
    if not value:
        raise RegistrationError(f"{where}（{item_id}）的值是空的——"
                                "「回了个空」不等于「回了」；真没回就把这一行删掉")
    source = str(raw.get("source") or "").strip()
    if not source:
        raise RegistrationError(f"{where}（{item_id}）没写 `source`（来历）——"
                                "没有来历的登记值与拍脑袋填的数没有区别")
    source_class = str(raw.get("source_class") or "").strip()
    if not source_class:
        raise RegistrationError(f"{where}（{item_id}）没写 `source_class`——"
                                f"合法类别只有 {list(SOURCE_CLASSES)}")
    if source_class not in SOURCE_CLASSES:
        raise RegistrationError(f"{where}（{item_id}）的 `source_class` 是 {source_class!r}，"
                                f"不在闭枚举 {list(SOURCE_CLASSES)} 里——不许在件里自造名字")
    received_on = str(raw.get("received_on") or "").strip()
    if received_on and not DATE_RE.fullmatch(received_on):
        raise RegistrationError(f"{where}（{item_id}）的 `received_on` 是 {received_on!r}，"
                                "不是 `YYYY-MM-DD`——闭环时间线要靠它排序")
    if not received_on:
        problems.append(f"△ {where}（{item_id}）没有收到日期——这项算答上了，"
                        "但「什么时候收回来的」这一维今天没账")
    if discipline != item["to"]:
        problems.append(f"△ {where}（{item_id}）记的来处与目录不一致：目录里这一项写的是 "
                        f"{item['to']!r}——只点名，不改判定（值照样算收到）")
    return {"id": item_id, "from": discipline, "value": value,
            "received_on": received_on, "source": source,
            "source_class": source_class, "row": i}, problems


def check_document(doc, items: "dict[str, dict]") -> dict:
    """整件预检。返回 {entries, problems, counts}；raise 即"装载器必拒"的形状。"""
    if not isinstance(doc, dict):
        raise RegistrationError(f"顶层不是映射（空文件或写错层级）")
    unknown_top = sorted(str(k) for k in doc if str(k) not in DOC_KEYS)
    if unknown_top:
        raise RegistrationError(f"顶层有名单外的节 {unknown_top}——合法的只有 {list(DOC_KEYS)}；"
                                "多出来的一节今天没人读，会在下一次改名时变成「什么都没登记」")
    meta = doc.get("meta")
    if not isinstance(meta, dict):
        raise RegistrationError("缺 `meta:` 段或它不是映射——"
                                "没有 schema 一格的件没法判断是不是这一版装载器读得懂的")
    unknown_meta = sorted(str(k) for k in meta if str(k) not in META_FIELDS)
    if unknown_meta:
        raise RegistrationError(f"`meta` 有名单外的字段 {unknown_meta}——合法只有 {list(META_FIELDS)}")
    schema = str(meta.get("schema") or "")
    if schema != RETURN_SCHEMA:
        raise RegistrationError(f"schema 是 {schema!r}，装载器认的是 {RETURN_SCHEMA!r}"
                                "——形状改了要两边一起改，不许装载器猜")
    raw_rows = doc.get("returns")
    if raw_rows is None:
        raise RegistrationError("没有 `returns:` 段——缺这一段与「这段是空列表」是两件事，前者是件坏了")
    if not isinstance(raw_rows, list):
        raise RegistrationError(f"`returns` 不是列表（实得 {type(raw_rows).__name__}）："
                                "写成映射时同名键会被 YAML 静默折叠，两份回值以谁为准没有依据")
    problems: "list[str]" = []
    entries: "list[dict]" = []
    for i, raw in enumerate(raw_rows, start=1):
        entry, row_problems = check_row(raw, i, items)
        entries.append(entry)
        problems.extend(row_problems)
    seen: "dict[str, int]" = {}
    for e in entries:
        seen[e["id"]] = seen.get(e["id"], 0) + 1
    dup = sorted(k for k, n in seen.items() if n > 1)
    if dup:
        raise RegistrationError(f"这些项登记了多行 {dup}——同一个条件两份回值，"
                                "以谁为准没有依据；要么合并成一行，要么把先前那份作废")
    credited = sum(1 for e in entries if e["source_class"] == SOURCE_AUTHORITATIVE)
    return {"entries": entries, "problems": problems,
            "counts": {"registered": len(entries), "credited": credited,
                       "candidate": len(entries) - credited,
                       "without_date": sum(1 for e in entries if not e["received_on"])},
            "credited_ids": sorted(e["id"] for e in entries
                                   if e["source_class"] == SOURCE_AUTHORITATIVE),
            "candidate_ids": sorted(e["id"] for e in entries
                                    if e["source_class"] != SOURCE_AUTHORITATIVE)}


def skeleton(items: "dict[str, dict]", project_no: str = "", notes: str = "") -> str:
    """生成装载器读得懂的骨架：0 行合法（在位而一行没填 ≠ 全收齐，主仓 A27 那一族）。"""
    froms = {k: v for k, v in items.items() if v["direction"] == "from"}
    lines = ["# 回资登记件（retreg 骨架）——住库外项目资料那一棵；逐行由人登记",
             "meta:",
             f"  schema: {RETURN_SCHEMA}"]
    if project_no:
        lines.append(f"  project_no: {project_no}")
    lines.append("  notes: " + (notes or "骨架由 retreg init 生成；每行登记前补齐 received_on/source/source_class"))
    lines += ["returns: []", "",
              "# ── 待回资项（direction: from；只答 from，to 项进件会被装载器拒）──"]
    for iid in sorted(froms):
        it = froms[iid]
        lines.append(f"# {iid:<20} → {it['to']:<6} {it['content']}")
    lines += ["",
              "# 行样例（填好一行就加一行；id 必须是上面列过的项）：",
              "# - id: voltage",
              "#   value: 10kV，双回路",
              "#   from: 电气",
              "#   received_on: " + date.today().isoformat(),
              "#   source: 返资原件的页码/章节（登记的人自己写清到哪一页去核）",
              "#   source_class: 本专业回资"]
    return "\n".join(lines) + "\n"
