"""与主仓真装载器的双向兼容验证。

不靠"我照抄了"自证：直接 import reference 快照里主仓的 return_data/stages/original_pointers，
我们的生成件要被它读通，我们的坏件要被它拒绝，我们的指纹要和它算得逐位相同。
reference/ 在 .gitignore 里——快照缺席时本文件整体 skip（那是本仓的已知边界，不是伪装通过）。
"""
import hashlib
import sys
from pathlib import Path

import pytest
import yaml

from retreg.registration import RegistrationError, check_document, skeleton

ROOT = Path(__file__).resolve().parents[2]
REF = ROOT / "reference" / "ai4cad"
pytestmark = pytest.mark.skipif(not (REF / "src").is_dir(),
                                reason="reference/ai4cad 快照不在位（兼容验证只在带快照的机器上跑）")


@pytest.fixture
def their(tmp_path, monkeypatch):
    src = str(REF / "src")
    if src not in sys.path:
        sys.path.insert(0, src)
    monkeypatch.setenv("AI4CAD_CONFIG", str(REF / "config"))
    from cad_automation.config import original_pointers as op
    from cad_automation.config import return_data as rd
    from cad_automation.config import stages as st
    return {"rd": rd, "stages": st.load_stages(), "op": op}


def _items_real():
    """与主仓 stages.yaml 相同的 from 项子集（id 与 to 逐字一致）。"""
    return {
        "voltage": {"to": "电气", "direction": "from", "content": "电压等级与供电回路数"},
        "grounding": {"to": "电气", "direction": "from", "content": "接地要求"},
        "geometry": {"to": "土建/结构", "direction": "to", "content": ""},
    }


def test_their_loader_accepts_our_skeleton(their):
    doc = yaml.safe_load(skeleton(_items_real(), project_no="471"))
    r = their["rd"].parse_returns(doc, their["stages"], src="skeleton")
    assert r.present is True and len(r.entries) == 0


def test_both_sides_agree_on_credit(their):
    doc = {"meta": {"schema": "ai4cad-return-data/1"},
           "returns": [
               {"id": "voltage", "value": "10kV，双回路", "from": "电气",
                "received_on": "2026-11-07", "source": "开工报告 §4.2",
                "source_class": "本专业回资"},
               {"id": "grounding", "value": "TN-S", "from": "电气",
                "source": "纪要", "source_class": "业主汇报或纪要"}]}
    ours = check_document(doc, _items_real())
    theirs = their["rd"].parse_returns(doc, their["stages"], src="valid")
    assert ours["credited_ids"] == sorted(theirs.credited_by_id())
    assert ours["candidate_ids"] == sorted(theirs.candidates_by_id())


def test_both_sides_reject_the_same_bad_files(their):
    base = {"meta": {"schema": "ai4cad-return-data/1"}, "returns": [
        {"id": "voltage", "value": "10kV", "from": "电气",
         "source": "s", "source_class": "本专业回资"}]}
    bads = [
        lambda d: d["returns"][0].update(extra=1),
        lambda d: d["returns"][0].update(id="geometry"),
        lambda d: d["returns"][0].update(source_class="自己编的"),
        lambda d: d["returns"][0].update(value={"a": 1}),
        lambda d: d.update(returns={"id": "voltage"}),
    ]
    for mutate in bads:
        import copy
        doc = copy.deepcopy(base)
        mutate(doc)
        with pytest.raises(their["rd"].ReturnDataError):
            their["rd"].parse_returns(doc, their["stages"], src="bad")
        with pytest.raises(RegistrationError):
            check_document(doc, _items_real())


def test_fingerprints_agree_bitwise(their, tmp_path):
    p = tmp_path / "orig.txt"
    p.write_bytes("10kV\r\n双回路\r\n".encode("utf-8"))
    from retreg.pointers import fingerprint
    for scheme in ("bytes-v1", "bytes-lf-v1"):
        ours, size = fingerprint(p, scheme)
        assert ours == str(their["op"].SCHEMES[scheme](p.read_bytes()))
        assert size == p.stat().st_size
    assert hashlib.sha256  # noqa: F401（保持 hashlib 引用，防误删导入）
