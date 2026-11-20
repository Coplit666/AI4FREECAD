"""retreg — 回资登记助手（主仓 C8/D18 的配套工具，独立载体）。

主仓入口（config/return_data.py）已落：库外 return_data.yaml，ai4cad-return-data/1，
闭名单装载，坏件 → ReturnDataError → 判定层拒绝 → 零落图。本工具做装载器之前的三件事：
骨架生成、TXT/MD 候选提示（候选≠成员资格，B7）、装载器同规则预检 + 原件指纹 sidecar。
"""
__version__ = "0.1.0"
