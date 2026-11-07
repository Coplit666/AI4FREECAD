from dxfrt.cli import main


def test_report_has_no_absolute_paths(rich_dxf, tmp_path):
    main(["roundtrip", str(rich_dxf), "-o", str(tmp_path / "out.dxf"),
          "--report", str(tmp_path / "rep")])
    md = (tmp_path / "rep" / "roundtrip_report.md").read_text(encoding="utf-8")
    js = (tmp_path / "rep" / "roundtrip_report.json").read_text(encoding="utf-8")
    for text in (md, js):
        assert str(tmp_path) not in text
        assert str(rich_dxf) not in text


def test_report_records_sha256(rich_dxf, tmp_path):
    main(["roundtrip", str(rich_dxf), "-o", str(tmp_path / "out.dxf"),
          "--report", str(tmp_path / "rep")])
    js = (tmp_path / "rep" / "roundtrip_report.json").read_text(encoding="utf-8")
    assert len(js) > 0 and "sha256" in js
