import hashlib

import pytest
import yaml

from retreg.cli import main
from retreg.pointers import fingerprint


@pytest.fixture
def registration(tmp_path):
    p = tmp_path / "return_data.yaml"
    p.write_text(
        "meta:\n  schema: ai4cad-return-data/1\n  project_no: 471\nreturns:\n"
        "  - id: voltage\n    value: 10kV，双回路\n    from: 电气\n"
        "    received_on: 2026-11-07\n    source: 开工报告 §4.2\n    source_class: 本专业回资\n"
        "  - id: grounding\n    value: TN-S\n    from: 电气\n"
        "    source: 会议纪要\n    source_class: 业主汇报或纪要\n",
        encoding="utf-8", newline="\n")
    return p


def test_init_skeleton(stages_yaml, tmp_path):
    out = tmp_path / "return_data.yaml"
    assert main(["init", "--stages", str(stages_yaml), "-o", str(out),
                 "--project-no", "471"]) == 0
    doc = yaml.safe_load(out.read_text(encoding="utf-8"))
    assert doc["returns"] == [] and doc["meta"]["schema"] == "ai4cad-return-data/1"
    assert main(["init", "--stages", str(stages_yaml), "-o", str(out)]) == 2


def test_candidates_labeled_not_answers(source_txt, stages_yaml, tmp_path):
    out = tmp_path / "cand.yaml"
    assert main(["candidates", str(source_txt), "--stages", str(stages_yaml),
                 "-o", str(out)]) == 0
    text = out.read_text(encoding="utf-8")
    assert "候选≠成员资格" in text and "line_no" in text
    assert main(["candidates", str(source_txt), "--stages", str(stages_yaml),
                 "-o", str(out)]) == 2


def test_candidates_refuses_pdf(source_txt, tmp_path, stages_yaml):
    p = tmp_path / "r.pdf"
    p.write_bytes(b"%PDF")
    assert main(["candidates", str(p), "--stages", str(stages_yaml)]) == 2


def test_fingerprint_formats(source_txt):
    rc_out = main(["fingerprint", str(source_txt)])
    assert rc_out == 0
    assert main(["fingerprint", str(source_txt), "--scheme", "sha256-v9"]) == 2
    assert main(["fingerprint", str(source_txt.parent / "gone.txt")]) == 1
    digest = hashlib.sha256(source_txt.read_bytes()).hexdigest()
    assert digest  # 与 pointers.fingerprint 同源，专测见 test_pointers


def test_check_valid(registration, stages_yaml):
    assert main(["check", str(registration), "--stages", str(stages_yaml)]) == 0


def test_check_bad_row_is_rc1(registration, stages_yaml):
    doc = yaml.safe_load(registration.read_text(encoding="utf-8"))
    doc["returns"][0]["source_class"] = "自己编的"
    registration.write_text(yaml.safe_dump(doc, allow_unicode=True),
                            encoding="utf-8", newline="\n")
    assert main(["check", str(registration), "--stages", str(stages_yaml)]) == 1


def test_check_missing_registration(stages_yaml, tmp_path):
    assert main(["check", str(tmp_path / "nope.yaml"), "--stages", str(stages_yaml)]) == 2


def test_check_missing_stages(tmp_path):
    assert main(["check", "x.yaml", "--stages", str(tmp_path / "s.yaml")]) == 2


def test_check_with_pointers(registration, stages_yaml, tmp_path):
    src = tmp_path / "开工报告.txt"
    src.write_text("电压等级：10kV", encoding="utf-8")
    digest, size = fingerprint(src, "bytes-v1")
    sp = tmp_path / "pointers.yaml"
    sp.write_text(
        "schema: retreg-return-pointers/1\npointers:\n"
        f"  - id: voltage\n    path: {src}\n    scheme: bytes-v1\n"
        f"    sha256: {digest}\n    bytes: {size}\n", encoding="utf-8", newline="\n")
    base = ["check", str(registration), "--stages", str(stages_yaml), "--pointers", str(sp)]
    # grounding 是候选行，不要求指针；voltage 有指针且复算相符
    assert main(base) == 0
    assert main(base + ["--require-pointers"]) == 0

    # 指针判 stale（换了原件）→ rc=1
    src.write_text("电压等级：0.4kV", encoding="utf-8")
    assert main(base) == 1
    src.write_text("电压等级：10kV", encoding="utf-8")

    # 候选行升级成"本专业回资"但没指针 → 默认点名 rc=0，--require-pointers 翻红
    doc = yaml.safe_load(registration.read_text(encoding="utf-8"))
    doc["returns"][1]["source_class"] = "本专业回资"
    registration.write_text(yaml.safe_dump(doc, allow_unicode=True),
                            encoding="utf-8", newline="\n")
    assert main(base) == 0
    assert main(base + ["--require-pointers"]) == 1

    # sidecar 里多出登记件没有的 id → rc=1
    sp.write_text(sp.read_text(encoding="utf-8") +
                  "  - id: mystery\n    path: x\n    scheme: bytes-v1\n"
                  "    sha256: " + "a" * 64 + "\n", encoding="utf-8", newline="\n")
    assert main(base) == 1
