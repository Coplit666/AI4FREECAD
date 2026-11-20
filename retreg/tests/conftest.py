"""合成夹具：stages 取主仓 stages.yaml 的真实形状（含 1 个 to 项 + 4 个 from 项）；
返资源件刻意摆出 B7 的形状——同一串 10kV 既在工作范围句也在真正的供电条件里。"""
import pytest

STAGES = """
stages:
  scheme:
    label: 方案深化档
    required: [geometry]
    declarable: []
    reported: []
items:
  geometry:
    to: 土建/结构
    direction: to
    content: 池体平面尺寸
  voltage:
    to: 电气
    direction: from
    content: 电压等级与供电回路数
  start_method:
    to: 电气
    direction: from
    content: 启动方式（直启/软启/变频）
  grounding:
    to: 电气
    direction: from
    content: 接地要求
  cable_route:
    to: 电气
    direction: from
    content: 电缆走向与桥架路径
  explosion_proof:
    to: 电气
    direction: from
    content: 防爆等级与区域划分
  float_level_return:
    to: 土建/结构
    direction: from
    content: 抗浮设防水位（勘察/结构回给工艺）
"""

SOURCE = (
    "一、工作范围\n"
    "本标段含 10kV 变电所一座，负责全厂路灯供电。\n"
    "二、供电条件\n"
    "电压等级：10kV，双回路进线。\n"
    "接地要求：TN-S 系统，接地电阻不大于 4 欧姆。\n"
    "三、其他\n"
    "勘察报告：雨季地下水位 2.0m。\n"
)


@pytest.fixture
def stages_yaml(tmp_path):
    p = tmp_path / "stages.yaml"
    p.write_text(STAGES, encoding="utf-8", newline="\n")
    return p


@pytest.fixture
def source_txt(tmp_path):
    p = tmp_path / "开工报告.txt"
    p.write_text(SOURCE, encoding="utf-8", newline="\n")
    return p
