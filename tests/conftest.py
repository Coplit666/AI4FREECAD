"""合成夹具：覆盖 LINE/LWPOLYLINE/CIRCLE/ARC/TEXT/MTEXT/INSERT+ATTRIB/DIMENSION、
块定义、XDATA、多图层。真实外部图纸的棱角（代理实体/扫描件/R12）由 census 与
真实测量补，夹具只负责把判据钉住。"""
import ezdxf
import pytest


@pytest.fixture
def rich_doc():
    doc = ezdxf.new("AC1032", setup=True)
    doc.appids.add("DXFRT_TEST")
    doc.layers.add("EQUIP", color=3)
    doc.layers.add("PIPE", color=5)
    doc.layers.add("UNUSED", color=8)
    msp = doc.modelspace()
    msp.add_line((0, 0), (10, 0), dxfattribs={"layer": "EQUIP"})
    msp.add_lwpolyline([(0, 0), (4, 0), (4, 3)], close=True, dxfattribs={"layer": "PIPE"})
    msp.add_circle((5, 5), 2, dxfattribs={"layer": "EQUIP"})
    msp.add_arc((0, 0), 3, 0, 90, dxfattribs={"layer": "PIPE"})
    msp.add_text("调节池", dxfattribs={"layer": "EQUIP", "height": 2.5}).set_placement((1, 1))
    msp.add_mtext("MTEXT 内容", dxfattribs={"layer": "PIPE"})
    blk = doc.blocks.new(name="BLK_VALVE")
    blk.add_attdef("TAG", insert=(0, 0), text="V-000", dxfattribs={"layer": "EQUIP"})
    blk.add_line((0, 0), (1, 0), dxfattribs={"layer": "EQUIP"})
    ins = msp.add_blockref("BLK_VALVE", (20, 20), dxfattribs={"layer": "EQUIP"})
    ins.add_attrib("TAG", "V-002", (0.5, 0.5))
    dim = msp.add_linear_dim(base=(0, 5), p1=(0, 0), p2=(10, 0), dimstyle="EZDXF")
    dim.render()
    line = msp.query("LINE").first
    line.set_xdata("DXFRT_TEST", [(1000, "probe")])
    return doc


@pytest.fixture
def rich_dxf(tmp_path, rich_doc):
    p = tmp_path / "in.dxf"
    rich_doc.saveas(p)
    return p
