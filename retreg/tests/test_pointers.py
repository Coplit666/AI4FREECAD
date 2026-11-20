import hashlib

import pytest

from retreg.pointers import (
    PointerError,
    fingerprint,
    load_pointers,
    verify_pointer,
    write_sidecar,
)


def test_schemes_match_their_formulas(tmp_path):
    p = tmp_path / "orig.bin"
    p.write_bytes(b"a\r\nb\r\n")
    data = p.read_bytes()
    assert fingerprint(p, "bytes-v1") == (hashlib.sha256(data).hexdigest(), len(data))
    assert fingerprint(p, "bytes-lf-v1") == (
        hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest(), len(data))
    assert fingerprint(p, "bytes-v1")[0] != fingerprint(p, "bytes-lf-v1")[0]


def test_unknown_scheme_refused(tmp_path):
    with pytest.raises(PointerError, match="不猜"):
        fingerprint(tmp_path / "x", "sha256-v9")


def _ptr(**kw):
    base = {"id": "voltage", "path": "", "scheme": "bytes-v1",
            "sha256": "a" * 64, "bytes": None}
    base.update(kw)
    return base


def test_verify_states(tmp_path):
    p = tmp_path / "orig.txt"
    p.write_text("10kV", encoding="utf-8")
    digest, size = fingerprint(p, "bytes-v1")
    assert verify_pointer(_ptr(path=p, sha256=digest, bytes=size))[0] == "verified"
    assert verify_pointer(_ptr(path=p, sha256="b" * 64, bytes=size))[0] == "stale"
    assert verify_pointer(_ptr(path=p, sha256=digest, bytes=size + 1))[0] == "stale"
    assert verify_pointer(_ptr(path=tmp_path / "gone.txt"))[0] == "absent"
    assert verify_pointer(_ptr(path=""))[0] == "no_path"
    assert verify_pointer(_ptr(path=p, sha256="xyz"))[0] == "malformed"
    assert verify_pointer(_ptr(path=p, scheme="sha256-v9"))[0] == "malformed"


def test_sidecar_closure(tmp_path):
    sp = tmp_path / "p.yaml"
    sp.write_text("schema: retreg-return-pointers/1\npointers:\n"
                  "  - id: voltage\n    path: a.txt\n    scheme: bytes-v1\n"
                  "    sha256: " + "a" * 64 + "\n    bytes: 3\n", encoding="utf-8")
    rows = load_pointers(sp)
    assert rows[0]["id"] == "voltage"

    def broken(text, frag):
        bad = tmp_path / "bad.yaml"
        bad.write_text(text, encoding="utf-8")
        with pytest.raises(PointerError, match=frag):
            load_pointers(bad)

    broken("schema: retreg-return-pointers/1\npointers: []\nextra: 1\n", "名单外的节")
    broken("schema: wrong\npointers: []\n", "认的是")
    broken("schema: retreg-return-pointers/1\n", "缺 `pointers:`")
    broken("schema: retreg-return-pointers/1\npointers:\n  - id: v\n    nope: 1\n", "名单外的字段")
    broken("schema: retreg-return-pointers/1\npointers:\n  - id: v\n  - id: v\n", "登记了多行")
    broken("schema: retreg-return-pointers/1\npointers:\n  - path: a\n", "没写 id")


def test_sidecar_roundtrip(tmp_path):
    p = tmp_path / "orig.txt"
    p.write_text("10kV", encoding="utf-8")
    digest, size = fingerprint(p, "bytes-v1")
    sp = tmp_path / "p.yaml"
    write_sidecar(sp, [{"id": "voltage", "path": str(p), "scheme": "bytes-v1",
                        "sha256": digest, "bytes": size}])
    rows = load_pointers(sp)
    assert verify_pointer(rows[0])[0] == "verified"
