"""ir2dxf — Command Center 受控 IR → DXF 忠实转录与逐实体回读对账（M-C 载体）。

前端确定性引擎产出的图纸状态（IR JSON，schema `ai4cad.deterministic.ir/v1`）是唯一真源。
本载体做三件事，全部 fail-closed：
1. IR 校验（ir.py）：字段、枚举、几何约束，坏 IR → IrError → 前置不满足；
2. 忠实转录（build.py）：IR → ezdxf 实体，零计算重贴（坐标/半径/顶点全部来自 IR）；
3. 回读对账（reconcile.py）：DXF 重新读入 vs IR 逐实体多重集比对，
   判红即无产物（staging 删除，交付位置零落盘，报告照留）——与 dxfrt 同款交付语义。

退出码：0 全绿交付；1 判红（无产物）；2 前置不满足（IR 坏 / 路径不可写 / 缺 ezdxf）。
"""

__version__ = "0.2.0"
