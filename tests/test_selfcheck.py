from dxfrt.cli import _selfcheck

AUD0 = {"errors": 0, "fixes": 0}


def _inv(tables=None, header=None, rootdict=(), version="AC1032"):
    return {"tables": tables or {}, "header": header or {},
            "rootdict": list(rootdict), "dxfversion": version}


def test_table_disappeared_is_red():
    a = _inv({"LAYER": ["0", "PIPE"]})
    b = _inv({"LAYER": ["0"]})
    _, reds, _ = _selfcheck(a, b, AUD0, AUD0, "x", "x")
    assert any("表条目消失" in r for r in reds)


def test_table_appeared_is_visible_not_green():
    a = _inv({"LAYER": ["0"]})
    b = _inv({"LAYER": ["0", "Defpoints"]})
    _, _, warns = _selfcheck(a, b, AUD0, AUD0, "x", "x")
    assert any("表条目新增" in w for w in warns)


def test_header_drift_is_red():
    a = _inv({}, {"$INSUNITS": 6})
    b = _inv({}, {"$INSUNITS": 4})
    _, reds, _ = _selfcheck(a, b, AUD0, AUD0, "x", "x")
    assert any("头变量" in r for r in reds)


def test_audit_worse_is_red():
    _, reds, _ = _selfcheck(_inv(), _inv(), AUD0, {"errors": 2, "fixes": 0}, "x", "x")
    assert any("audit" in r for r in reds)


def test_input_tampered_is_red():
    _, reds, _ = _selfcheck(_inv(), _inv(), AUD0, AUD0, "x", "y")
    assert any("改动" in r for r in reds)


def test_version_change_is_red():
    _, reds, _ = _selfcheck(_inv(), _inv(version="AC1027"), AUD0, AUD0, "x", "x")
    assert any("版本" in r for r in reds)


def test_rootdict_loss_is_red():
    a = _inv(rootdict=("AI4CAD_MANIFEST",))
    b = _inv()
    _, reds, _ = _selfcheck(a, b, AUD0, AUD0, "x", "x")
    assert any("rootdict" in r for r in reds)
