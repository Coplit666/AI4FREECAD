from dxfrt.reconcile import compare


def rec(handle, type_, layer, sig=None, centroid=None, xdata=()):
    return {"handle": handle, "type": type_, "layer": layer, "sig": sig,
            "centroid": centroid, "xdata": xdata}


def inv(containers):
    return {"dxfversion": "AC1032", "containers": containers,
            "total_entities": sum(len(v) for v in containers.values()),
            "tables": {}, "header": {}, "rootdict": []}


def test_loss_detected():
    a = inv({"*M": [rec("A1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0)),
                    rec("A2", "CIRCLE", "0", ("CIRCLE", 5, 5, 1), (5, 5))]})
    b = inv({"*M": [rec("A1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0))]})
    d = compare(a, b)
    assert not d.identical
    assert len(d.removed) == 1 and d.removed[0]["handle"] == "A2"


def test_appeared_detected():
    a = inv({"*M": []})
    b = inv({"*M": [rec("B1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0))]})
    d = compare(a, b)
    assert len(d.added) == 1


def test_handle_reassigned_not_loss():
    a = inv({"*M": [rec("H1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0.0, 0.5))]})
    b = inv({"*M": [rec("H2", "LINE", "0", ("LINE", 0, 0, 1, 0), (0.0, 0.5))]})
    d = compare(a, b)
    assert d.identical
    assert len(d.handle_reassigned) == 1
    assert d.blind_spots()


def test_no_handle_signature_path():
    a = inv({"*M": [rec(None, "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0)),
                    rec(None, "LINE", "0", ("LINE", 5, 0, 6, 0), (5, 0))]})
    b = inv({"*M": [rec(None, "LINE", "0", ("LINE", 5, 0, 6, 0), (5, 0)),
                    rec(None, "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0))]})
    d = compare(a, b)
    assert d.identical and d.unchanged == 2


def test_modified_reason_human_readable():
    a = inv({"*M": [rec("H1", "LINE", "0", ("LINE", 0, 0, 10, 0), (5, 0))]})
    b = inv({"*M": [rec("H1", "LINE", "0", ("LINE", 0, 0, 12, 0), (6, 0))]})
    d = compare(a, b)
    assert len(d.modified) == 1 and "长度" in d.modified[0]["reason"]


def test_xdata_drift_red():
    a = inv({"*M": [rec("H1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0), ("AI4CAD",))]})
    b = inv({"*M": [rec("H1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0))]})
    d = compare(a, b)
    assert len(d.modified) == 1 and "XDATA" in d.modified[0]["reason"]


def test_structure_only_counted_not_silent():
    a = inv({"*M": [rec("H1", "SPLINE", "0", None, None)]})
    b = inv({"*M": [rec("H1", "SPLINE", "0", None, None)]})
    d = compare(a, b)
    assert d.identical and d.structure_only == 1
    assert d.blind_spots()


def test_type_change_red():
    a = inv({"*M": [rec("H1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0))]})
    b = inv({"*M": [rec("H1", "POLYLINE", "0", None, (0, 0))]})
    d = compare(a, b)
    assert any("类型" in m["reason"] for m in d.modified)


def test_layer_change_red():
    a = inv({"*M": [rec("H1", "LINE", "A", ("LINE", 0, 0, 1, 0), (0, 0))]})
    b = inv({"*M": [rec("H1", "LINE", "B", ("LINE", 0, 0, 1, 0), (0, 0))]})
    d = compare(a, b)
    assert any("图层" in m["reason"] for m in d.modified)


def test_container_scoped_pairing():
    a = inv({"*Model_Space": [rec("H1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0))],
             "BLK": []})
    b = inv({"*Model_Space": [],
             "BLK": [rec("H1", "LINE", "0", ("LINE", 0, 0, 1, 0), (0, 0))]})
    d = compare(a, b)
    assert not d.identical
    assert len(d.removed) == 1 and len(d.added) == 1
