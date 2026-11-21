"""digest：跨栈指纹基准向量 + 文件哈希口径。"""
from __future__ import annotations

import json

from ir2dxf.digest import canonical_json, content_sha256, data_sha256, file_sha256


def test_cross_stack_reference_vector() -> None:
    # 与前端 src/core/digest.test.ts 钉的是同一个数：TS/Python canonical JSON 逐字节同构
    obj = {"b": 1, "a": "中文\nx", "n": 0.5, "arr": [{"y": 2, "x": 1}]}
    assert canonical_json(obj) == '{"a":"中文\\nx","arr":[{"x":1,"y":2}],"b":1,"n":0.5}'
    assert content_sha256(obj) == "194f629c040ec9b1a213670c2c26a98a36060736d20eb4e4502141ce9410e537"


def test_lf_normalization_same_fingerprint() -> None:
    assert data_sha256(b"a\r\nb") == data_sha256(b"a\nb")


def test_file_sha256_crlf_checkout(tmp_path) -> None:
    p_lf = tmp_path / "lf.json"
    p_crlf = tmp_path / "crlf.json"
    p_lf.write_text('{"a": 1}\n', encoding="utf-8", newline="\n")
    p_crlf.write_text('{"a": 1}\r\n', encoding="utf-8", newline="")
    assert file_sha256(p_lf) == file_sha256(p_crlf)


def test_cli_report_pins_ir_sha256(servo_ir_file, tmp_path) -> None:
    """指纹链闭环：报告里的 ir.sha256 = 对 IR 原始语义内容独立重算的 canonical 指纹。"""
    import ir2dxf.ir as ir_mod
    from ir2dxf.cli import main

    out = tmp_path / "out.dxf"
    assert main([str(servo_ir_file), "-o", str(out)]) == 0
    report = json.loads(out.with_name("out.report.json").read_text(encoding="utf-8"))

    raw = ir_mod.raw_of(ir_mod.load(servo_ir_file))
    assert report["ir"]["sha256"] == content_sha256(raw)
    assert report["ir"]["file_sha256"] == file_sha256(servo_ir_file)
    assert report["ir"]["sha256"] != report["ir"]["file_sha256"]  # 语义指纹 ≠ 文件指纹
