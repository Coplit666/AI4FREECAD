import hashlib

import ezdxf

from dxfrt.cli import main


def test_roundtrip_green(rich_dxf, tmp_path):
    rc = main(["roundtrip", str(rich_dxf),
               "-o", str(tmp_path / "out.dxf"), "--report", str(tmp_path / "rep")])
    assert rc == 0
    assert (tmp_path / "out.dxf").is_file()
    assert (tmp_path / "rep" / "roundtrip_report.json").is_file()
    assert (tmp_path / "rep" / "roundtrip_report.md").is_file()


def test_roundtrip_default_out(rich_dxf):
    rc = main(["roundtrip", str(rich_dxf)])
    assert rc == 0
    assert rich_dxf.with_name("in.roundtrip.dxf").is_file()


def test_roundtrip_red_on_entity_loss(rich_dxf, tmp_path, monkeypatch):
    import dxfrt.cli as cli

    orig = cli._write_stage

    def save_minus_one_line(doc, staged):
        msp = doc.modelspace()
        msp.delete_entity(msp.query("LINE").first)
        orig(doc, staged)

    monkeypatch.setattr(cli, "_write_stage", save_minus_one_line)
    out = tmp_path / "out.dxf"
    rc = main(["roundtrip", str(rich_dxf), "-o", str(out), "--report", str(tmp_path / "rep")])
    assert rc == 1
    assert not out.exists()
    assert not (tmp_path / "out.dxf.staging").exists()
    assert (tmp_path / "rep" / "roundtrip_report.json").is_file()


def test_roundtrip_red_on_table_drift(rich_dxf, tmp_path, monkeypatch):
    import dxfrt.cli as cli

    orig = cli._write_stage

    def save_minus_layer(doc, staged):
        doc.layers.remove("UNUSED")
        orig(doc, staged)

    monkeypatch.setattr(cli, "_write_stage", save_minus_layer)
    rc = main(["roundtrip", str(rich_dxf), "-o", str(tmp_path / "out.dxf")])
    assert rc == 1
    assert not (tmp_path / "out.dxf").exists()


def test_inplace_refused(rich_dxf):
    assert main(["roundtrip", str(rich_dxf), "-o", str(rich_dxf)]) == 2


def test_missing_input_is_precondition(tmp_path):
    assert main(["roundtrip", str(tmp_path / "nope.dxf")]) == 2


def test_empty_doc_is_red(tmp_path):
    p = tmp_path / "empty.dxf"
    ezdxf.new("AC1032").saveas(p)
    assert main(["roundtrip", str(p), "-o", str(tmp_path / "o.dxf")]) == 1


def test_no_ezdxf_is_loud_precondition(tmp_path, monkeypatch, capsys):
    import dxfrt.inventory as inv

    monkeypatch.setattr(inv, "_EZDXF_OK", False)
    rc = main(["roundtrip", str(tmp_path / "x.dxf")])
    assert rc == 2
    assert "ezdxf" in capsys.readouterr().err


def test_input_untouched(rich_dxf):
    before = hashlib.sha256(rich_dxf.read_bytes()).hexdigest()
    main(["roundtrip", str(rich_dxf), "-o", str(rich_dxf.parent / "o.dxf")])
    after = hashlib.sha256(rich_dxf.read_bytes()).hexdigest()
    assert before == after


def test_structure_only_yields_notes_rc3(tmp_path):
    doc = ezdxf.new("AC1032", setup=True)
    doc.modelspace().add_spline([(0, 0), (5, 5), (10, 0)])
    p = tmp_path / "spline.dxf"
    doc.saveas(p)
    rc = main(["roundtrip", str(p), "-o", str(tmp_path / "o.dxf"),
               "--report", str(tmp_path / "rep")])
    assert rc == 3
    assert (tmp_path / "o.dxf").is_file()
    md = (tmp_path / "rep" / "roundtrip_report.md").read_text(encoding="utf-8")
    assert "非全绿" in md


def test_census_readonly(rich_dxf, tmp_path):
    before = hashlib.sha256(rich_dxf.read_bytes()).hexdigest()
    rc = main(["census", str(rich_dxf), "--report", str(tmp_path / "rep")])
    assert rc == 0
    assert (tmp_path / "rep" / "census_report.json").is_file()
    assert hashlib.sha256(rich_dxf.read_bytes()).hexdigest() == before


def test_console_output_survives_gbk_console(rich_dxf, tmp_path):
    # GBK 控制台打 ⚠ 曾把进程打成 traceback rc=1（实测）；main 必须先重配置流。
    assert main(["roundtrip", str(rich_dxf), "-o", str(tmp_path / "out.dxf")]) in (0, 3)


def test_console_output_survives_gbk_console_with_symbols(rich_dxf, tmp_path, monkeypatch):
    # 把可控流换成固定 GBK 编码的替身，钉住"打不出的字符不致命"这一条。
    import io

    import dxfrt.cli as cli

    buf = io.TextIOWrapper(io.BytesIO(), encoding="gbk", errors="strict")
    monkeypatch.setattr(cli.sys, "stdout", buf)
    rc = main(["roundtrip", str(rich_dxf), "-o", str(tmp_path / "out.dxf")])
    assert rc in (0, 3)
