import pytest

from retreg.candidates import CandidateError, read_text, scan


def test_scan_finds_hits_but_labels_them_candidates(source_txt, stages_yaml):
    from retreg.stages import from_items, load_items
    text, enc = read_text(source_txt)
    hits, notes = scan(text, from_items(load_items(stages_yaml)))
    assert enc == "utf-8"
    # 电压等级条件那一行在工作范围 10kV 之外——两处都只是候选，不是判定
    assert len(hits["voltage"]) == 2
    assert any("电压等级" in h["text"] for h in hits["voltage"])
    assert any("接地" in h["text"] for h in hits["grounding"])
    assert any("地下水位" in h["text"] for h in hits["float_level_return"])
    assert "start_method" not in hits


def test_pattern_table_must_cover_stages():
    with pytest.raises(CandidateError, match="词表里有 stages 没有"):
        scan("x", {"voltage": {"to": "电气", "direction": "from", "content": ""}})


def test_from_item_without_pattern_is_announced():
    from retreg.candidates import PATTERNS
    items = {k: {"to": "电气", "direction": "from", "content": ""}
             for k in PATTERNS}
    items["mystery_item"] = {"to": "电气", "direction": "from", "content": ""}
    hits, notes = scan("无关键词", items)
    assert hits == {}
    assert any("没有检索词表" in n for n in notes)


def test_only_plain_text(tmp_path):
    p = tmp_path / "report.pdf"
    p.write_bytes(b"%PDF-1.7")
    with pytest.raises(CandidateError, match="只吃纯文本"):
        read_text(p)
    with pytest.raises(CandidateError, match="不存在"):
        read_text(tmp_path / "gone.txt")


def test_gbk_fallback(tmp_path):
    p = tmp_path / "old.txt"
    p.write_bytes("电压等级 10kV".encode("gbk"))
    text, enc = read_text(p)
    assert enc == "gbk" and "电压等级" in text
