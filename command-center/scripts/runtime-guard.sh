#!/usr/bin/env bash
# LM Studio 运行时护栏（AI4CAD Command Center 环境）
# 背景：LM Studio 0.4.28 启动时会自动升级并选中最新 llama.cpp 运行时；
# vulkan 2.80.1 对 qwen3.5-9b 输出纯乱码（?×N），2.67.0 正常。
# 本脚本幂等钉回 2.67.0；若钉选发生变化则重载模型，使运行中的引擎回到正确版本。
set -u
LMS="$USERPROFILE/.lmstudio/bin/lms.exe"
PIN="llama.cpp-win-x86_64-vulkan-avx2@2.67.0"

SEL=$("$LMS" runtime select "$PIN" 2>&1 | head -1)
echo "guard: $SEL"

case "$SEL" in
  *"Already selected"*)
    exit 0 ;;
  *"Selected"*)
    echo "guard: 运行时被改动，重载模型使引擎回到 2.67.0"
    "$LMS" unload qwen3.5-9b >/dev/null 2>&1
    sleep 2
    "$LMS" load qwen3.5-9b >/dev/null 2>&1
    echo "guard: 模型已重载" ;;
  *)
    echo "guard: 未知输出，人工检查 lms runtime ls" ;;
esac
