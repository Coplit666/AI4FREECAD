"""对账报告：JSON（机器账）+ Markdown（人读）。

绝对路径不进交付面（主仓 A93 同一条纪律）：报告里只出 basename；文件写入一律
UTF-8 + LF（行尾自伤的教训）。
"""
from __future__ import annotations

import json
from pathlib import Path


def redact(p) -> str:
    return Path(p).name


def write_report(path: Path, payload: dict, md: str) -> "list[Path]":
    path.parent.mkdir(parents=True, exist_ok=True)
    j = path.with_suffix(".json")
    j.write_text(json.dumps(payload, ensure_ascii=False, indent=2, default=list),
                 encoding="utf-8", newline="\n")
    path.write_text(md, encoding="utf-8", newline="\n")
    return [j, path]


def _bucket_lines(items: "list[dict]", cap: int = 20) -> "list[str]":
    out = []
    for it in items[:cap]:
        out.append(f"- [{it.get('container', '')}] {it.get('handle') or '（无 handle）'} "
                   f"{it.get('type', '')}@{it.get('layer', '')}"
                   + (f" —— {it['reason']}" if it.get("reason") else ""))
    if len(items) > cap:
        out.append(f"- …另有 {len(items) - cap} 条，见 json")
    return out


def roundtrip_md(payload: dict) -> str:
    diff = payload.get("diff")
    lines = [f"# DXF 往返对账报告：{payload['input']['name']}", ""]
    lines += [f"- 输入：{payload['input']['name']}"
              f"（sha256 {payload['input']['sha256'][:12]}…）",
              f"- 交付件：{payload['output']['name'] if payload.get('output') else '**未发布**'}",
              f"- 图元总数 {payload.get('total_entities', '?')}（容器 {payload.get('containers', '?')} 个）",
              "- 不变量：**打开再存回，不得静默丢图元**", ""]
    verdict = payload["verdict"]
    if verdict == "green":
        lines += ["**判定：全绿——逐实体对账零差异，自证三条件全过。**", ""]
    elif verdict == "green_with_notes":
        lines += ["**判定：已发布，但下列事项可见（非全绿）。**", ""]
    else:
        lines += ["**判定：判红——暂存件已删除，交付位置未落任何文件（报告照留）。**", ""]
        for r in payload.get("reds", []):
            lines.append(f"- 判红：{r}")
        lines.append("")
    if diff is not None:
        c = diff["counts"]
        lines += [f"## 计数（消失 {c['removed']} / 新增 {c['added']} / 改动 {c['modified']} / "
                  f"未变 {c['unchanged']} / 结构级 {c['structure_only']} / "
                  f"handle 重配 {c['handle_reassigned']}）", ""]
        for title, key in (("消失", "removed"), ("新增", "added"), ("改动", "modified")):
            items = diff.get(key) or []
            if items:
                lines += [f"## {title}（{len(items)}）", ""]
                lines += _bucket_lines(items)
                lines.append("")
        blind = diff.get("blind_spots") or []
        if blind:
            lines += ["## 本次对账的盲区（不参与降档，但必须一起看）", ""]
            lines += [f"- {b}" for b in blind]
            lines.append("")
    sc = payload.get("selfcheck") or {}
    if sc:
        lines += ["## 自证账目", ""]
        lines.append(f"- 输入零改动：{'是' if sc.get('input_untouched') else '**否**'}")
        lines.append(f"- audit 错误 A {sc.get('audit', {}).get('a', {}).get('errors', '?')} → "
                     f"B {sc.get('audit', {}).get('b', {}).get('errors', '?')}（不许变多）")
        for t in sc.get("tables_disappeared") or []:
            lines.append(f"- 表条目消失：{t}")
        for t in sc.get("tables_appeared") or []:
            lines.append(f"- 表条目新增：{t}")
        for t in sc.get("header_drift") or []:
            lines.append(f"- 头变量漂移：{t}")
        for t in (sc.get("rootdict") or {}).get("disappeared", []):
            lines.append(f"- rootdict 键消失：{t}")
        lines.append("")
    lines += ["## 方法与读者局限", "", f"- 配对方法：{payload.get('method', '')}",
              f"- {payload.get('reader_limit', '')}", ""]
    return "\n".join(lines)


def census_md(payload: dict) -> str:
    lines = [f"# DXF 清点报告：{payload['input']['name']}", ""]
    lines += [f"- sha256 {payload['input']['sha256'][:12]}…｜DXF 版本 {payload.get('dxfversion', '?')}",
              f"- 图元总数 {payload.get('total_entities', '?')}，容器 {len(payload.get('containers') or {})} 个",
              f"- audit：错误 {payload.get('audit', {}).get('errors', '?')}，"
              f"recover 修复 {payload.get('audit', {}).get('fixes', '?')} 处", ""]
    lines += ["## 逐容器类型计数", ""]
    for name, kinds in sorted((payload.get("container_kinds") or {}).items()):
        lines.append(f"- {name}：{dict(sorted(kinds.items()))}")
    lines += ["", "## 表条目", ""]
    for t, names in sorted((payload.get("tables") or {}).items()):
        lines.append(f"- {t}：{len(names)} 条")
    lines += ["", "## 头变量", ""]
    for k, v in sorted((payload.get("header") or {}).items()):
        lines.append(f"- {k} = {v!r}")
    lines += ["", f"- rootdict 键 {len(payload.get('rootdict') or [])} 个",
              f"- {payload.get('reader_limit', '')}", ""]
    return "\n".join(lines)
