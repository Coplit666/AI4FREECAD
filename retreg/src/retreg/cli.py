"""retreg CLI。

退出码：0 合格／完成；1 预检不符（件会被主仓装载器拒，或指针判 stale/malformed）；
2 前置不满足（文件不在、stages 不合、就地覆盖被拒、格式不支持）。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import yaml

from retreg import __version__, candidates, pointers, registration
from retreg.stages import StagesError, from_items, load_items

RC_OK, RC_BAD, RC_PRECONDITION = 0, 1, 2


def _console() -> None:
    # Windows 控制台 GBK 打 ✗/⚠ 会 UnicodeEncodeError 致死（dxfrt 同一轮实测教训）
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if reconf:
            reconf(encoding="utf-8", errors="replace")


def _load_registration(path):
    p = Path(path)
    if not p.is_file():
        raise RegistrationMissing(f"登记件不存在：{p.name}")
    try:
        return yaml.safe_load(p.read_text(encoding="utf-8"))
    except Exception as ex:
        raise RegistrationMissing(f"登记件读不出：{p.name}：{ex}") from ex


class RegistrationMissing(ValueError):
    pass


def _cmd_init(args) -> int:
    items = load_items(args.stages)
    out = Path(args.out)
    if out.exists():
        print(f"✗ 就地覆盖被拒绝：{out.name} 已在——登记件是人填的，本工具永不覆盖",
              file=sys.stderr)
        return RC_PRECONDITION
    text = registration.skeleton(items, project_no=args.project_no or "")
    out.write_text(text, encoding="utf-8", newline="\n")
    result = registration.check_document(yaml.safe_load(out.read_text(encoding="utf-8")), items)
    if result["counts"]["registered"] != 0:
        print("✗ 骨架自证失败：生成的 0 行件没通过自己的预检", file=sys.stderr)
        return RC_BAD
    print(f"骨架已写 {out.name}（自证：0 行合法）。待回资项 "
          f"{len(from_items(items))} 项，见文件尾注释；逐行由人登记。")
    return RC_OK


def _cmd_candidates(args) -> int:
    items = from_items(load_items(args.stages))
    text, enc = candidates.read_text(args.source)
    hits, notes = candidates.scan(text, items)
    out = Path(args.out) if args.out else Path(args.source).with_suffix(
        Path(args.source).suffix + ".candidates.yaml")
    if out.exists():
        print(f"✗ 就地覆盖被拒绝：{out.name} 已在", file=sys.stderr)
        return RC_PRECONDITION
    data = Path(args.source).read_bytes()
    import hashlib
    lines = ["# 检索提示（retreg candidates）——候选≠成员资格：谁登记谁签字（B7）",
             f"# 源件：{Path(args.source).name}（{enc}，sha256 "
             f"{hashlib.sha256(data).hexdigest()[:12]}…）",
             "schema: retreg-candidates/1", "source_name: " + Path(args.source).name,
             "hits:"]
    total = 0
    for iid in sorted(hits):
        lines.append(f"  {iid}:")
        for h in hits[iid]:
            total += 1
            safe = h["text"].replace("\\", "\\\\").replace('"', "'")
            lines.append(f"    - line_no: {h['line_no']}")
            lines.append(f'      text: "{safe}"')
    if not hits:
        lines.append("  {}")
    out.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"提示已写 {out.name}：{total} 条命中，覆盖 {len(hits)}/{len(items)} 项")
    for n in notes:
        print(n)
    print("注意：命中只是检索提示，不是「这项答上了」——登记与 source_class 由人打格。")
    return RC_OK


def _cmd_fingerprint(args) -> int:
    if args.scheme is not None and args.scheme not in pointers.SCHEMES:
        print(f"✗ 不认的尺子 {args.scheme!r}——只有 {sorted(pointers.SCHEMES)}；"
              "件里声明哪把就用哪把，本工具不猜", file=sys.stderr)
        return RC_PRECONDITION
    p = Path(args.original)
    if not p.is_file():
        print(f"✗ 原件不在盘上或不是文件：{p.name}——本工具不搜盘、不猜位置", file=sys.stderr)
        return RC_BAD
    schemes = [args.scheme] if args.scheme else sorted(pointers.SCHEMES)
    try:
        for scheme in schemes:
            digest, size = pointers.fingerprint(p, scheme)
            if args.yaml:
                print(f"# --- {scheme} ---")
                print(f"path: {p}")
                print(f"sha256: {digest}")
                print(f"bytes: {size}")
            else:
                print(f"{scheme}\t{digest}\t{size}")
    except pointers.PointerError as ex:
        print(f"✗ {ex}", file=sys.stderr)
        return RC_BAD
    return RC_OK


def _cmd_check(args) -> int:
    try:
        items = load_items(args.stages)
    except StagesError as ex:
        print(f"✗ {ex}", file=sys.stderr)
        return RC_PRECONDITION
    try:
        doc = _load_registration(args.registration)
        result = registration.check_document(doc, items)
    except RegistrationMissing as ex:
        print(f"✗ {ex}", file=sys.stderr)
        return RC_PRECONDITION
    except registration.RegistrationError as ex:
        print(f"✗ 不可装载（主仓装载器会拒绝，整条出图链 rc=1）：{ex}")
        return RC_BAD
    c = result["counts"]
    print(f"预检通过：登记 {c['registered']} 条（本专业回资 {c['credited']} 条算答上、"
          f"候选 {c['candidate']} 条不计入答复；缺收到日期 {c['without_date']} 条）")
    pointer_problems: "list[str]" = []
    pointer_unverified: "list[str]" = []
    ptr_rows = None
    if args.pointers:
        try:
            ptr_rows = pointers.load_pointers(args.pointers)
        except pointers.PointerError as ex:
            print(f"✗ {ex}", file=sys.stderr)
            return RC_PRECONDITION
        row_ids = {e["id"] for e in result["entries"]}
        by_id = {p["id"]: p for p in ptr_rows}
        for pid in sorted(set(by_id) - row_ids):
            pointer_problems.append(f"sidecar 里的 {pid!r} 在登记件中没有对应行——"
                                    "没人作证的指针是装饰")
        for e in result["entries"]:
            if e["source_class"] != registration.SOURCE_AUTHORITATIVE:
                continue
            p = by_id.get(e["id"])
            if p is None:
                msg = f"第{e['row']}行 {e['id']} 是本专业回资，但没有原件指针——「凭什么算回资」没核"
                (pointer_problems if args.require_pointers else pointer_unverified).append(msg)
                continue
            state, detail = pointers.verify_pointer(p)
            if state in pointers.PROBLEM_STATES:
                pointer_problems.append(f"{e['id']}: {state}——{detail}")
            elif state in pointers.UNVERIFIED_STATES:
                pointer_unverified.append(f"{e['id']}: {state}——{detail}")
    verified = ptr_rows is not None and len(ptr_rows) > 0 and not pointer_problems
    if pointer_problems:
        print("✗ 指针账不符：")
        for m in pointer_problems[:8]:
            print(f"  - {m}")
        return RC_BAD
    for m in pointer_unverified[:8]:
        print(f"⚠ {m}")
    if args.pointers and verified and not pointer_unverified:
        print("指针：全部本专业回资行都有原件指针且复算相符。")
    return RC_OK


def main(argv=None) -> int:
    _console()
    parser = argparse.ArgumentParser(
        prog="retreg", description="回资登记助手（主仓 C8/D18 配套，独立载体）")
    parser.add_argument("--version", action="version", version=f"retreg {__version__}")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("init", help="生成 return_data.yaml 骨架（0 行合法；永不覆盖既有件）")
    p.add_argument("--stages", required=True, help="主仓 config/stages.yaml")
    p.add_argument("-o", "--out", required=True)
    p.add_argument("--project-no", default="")
    p.set_defaults(func=_cmd_init)

    p = sub.add_parser("candidates", help="TXT/MD 原件的检索提示（候选≠成员资格）")
    p.add_argument("source")
    p.add_argument("--stages", required=True)
    p.add_argument("-o", "--out", default=None)
    p.set_defaults(func=_cmd_candidates)

    p = sub.add_parser("fingerprint", help="原件指纹（两把尺子同型主仓 original_pointers）")
    p.add_argument("original")
    p.add_argument("--scheme", default=None, help="只算一把（默认两把都打）")
    p.add_argument("--yaml", action="store_true", help="打印 sidecar 可照抄格式")
    p.set_defaults(func=_cmd_fingerprint)

    p = sub.add_parser("check", help="装载器同规则预检 + 指针核验")
    p.add_argument("registration")
    p.add_argument("--stages", required=True)
    p.add_argument("--pointers", default=None, help="原件指针 sidecar")
    p.add_argument("--require-pointers", action="store_true",
                   help="本专业回资行缺指针或没核 ⇒ rc=1（默认只点名；D18 拍板后翻默认）")
    p.set_defaults(func=_cmd_check)

    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except (StagesError, candidates.CandidateError,
            RegistrationMissing) as ex:
        print(f"✗ {ex}", file=sys.stderr)
        return RC_PRECONDITION
