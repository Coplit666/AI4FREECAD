import pytest
import yaml

from retreg.registration import (
    SOURCE_AUTHORITATIVE,
    RegistrationError,
    check_document,
    skeleton,
)

VALID_DOC = {
    "meta": {"schema": "ai4cad-return-data/1", "project_no": "471", "notes": "t"},
    "returns": [
        {"id": "voltage", "value": "10kV，双回路", "from": "电气",
         "received_on": "2026-11-07", "source": "开工报告 §4.2", "source_class": "本专业回资"},
        {"id": "grounding", "value": "TN-S", "from": "电气",
         "source": "会议纪要", "source_class": "业主汇报或纪要"},
    ],
}


def _items():
    return {"geometry": {"to": "土建/结构", "direction": "to", "content": ""},
            "voltage": {"to": "电气", "direction": "from", "content": ""},
            "grounding": {"to": "电气", "direction": "from", "content": ""}}


def test_valid_document_counts():
    r = check_document(VALID_DOC, _items())
    assert r["counts"] == {"registered": 2, "credited": 1, "candidate": 1, "without_date": 1}
    assert r["credited_ids"] == ["voltage"]
    assert any("没有收到日期" in p for p in r["problems"])


def test_empty_returns_is_legal_but_not_all_answered():
    r = check_document({"meta": {"schema": "ai4cad-return-data/1"}, "returns": []}, _items())
    assert r["counts"]["registered"] == 0


@pytest.mark.parametrize("mutation,fragment", [
    (lambda d: d["returns"][0].update(extra="x"), "名单外的字段"),
    (lambda d: d["returns"][0].update(id="nope"), "目录里没有的项"),
    (lambda d: d["returns"][0].update(id="geometry"), "方向是 `to`"),
    (lambda d: d["returns"][0].pop("from"), "没写 `from`"),
    (lambda d: d["returns"][0].update(value={"a": 1}), "映射或列表"),
    (lambda d: d["returns"][0].update(value=""), "值是空的"),
    (lambda d: d["returns"][0].pop("source"), "没写 `source`"),
    (lambda d: d["returns"][0].pop("source_class"), "没写 `source_class`"),
    (lambda d: d["returns"][0].update(source_class="自己编的"), "不在闭枚举"),
    (lambda d: d["returns"][0].update(received_on="2026/11/07"), "YYYY-MM-DD"),
    (lambda d: d["returns"].append(dict(d["returns"][0])), "登记了多行"),
    (lambda d: d.update(extra_section={}), "名单外的节"),
    (lambda d: d.update(meta=None), "缺 `meta:`"),
    (lambda d: d["meta"].update(schema="ai4cad-return-data/2"), "装载器认的是"),
    (lambda d: d.update(returns=None), "没有 `returns:` 段"),
    (lambda d: d.update(returns={"id": "voltage"}), "不是列表"),
])
def test_every_rejection_mirrors_the_loader(mutation, fragment):
    import copy
    doc = copy.deepcopy(VALID_DOC)
    mutation(doc)
    with pytest.raises(RegistrationError, match=fragment):
        check_document(doc, _items())


def test_row_not_a_mapping():
    with pytest.raises(RegistrationError, match="不是映射"):
        check_document({"meta": {"schema": "ai4cad-return-data/1"}, "returns": ["x"]}, _items())


def test_skeleton_is_loadable_and_empty():
    text = skeleton(_items(), project_no="471")
    doc = yaml.safe_load(text)
    r = check_document(doc, _items())
    assert r["counts"]["registered"] == 0
    assert doc["meta"]["schema"] == "ai4cad-return-data/1"
    assert doc["returns"] == []


def test_skeleton_lists_all_from_items():
    text = skeleton(_items())
    for iid in ("voltage", "grounding"):
        assert iid in text
    assert SOURCE_AUTHORITATIVE in text
