@echo off
rem AI4CAD llama-server 启动器（官方 llama.cpp b12606，纯 CPU 稳定模式）
rem --jinja 必带：不带则 GGUF 模板不加载，chat_template_kwargs 失效（120s 不返回）
rem 用法：cmd /c start "" "<本文件路径>" —— 独立控制台运行，关闭窗口即停止服务
rem 输出同时落盘 llama-server.log（与 bat 同目录），崩溃可查
cd /d D:\lmstudio-mcp\official-llamacpp
echo [AI4CAD] llama-server starting on http://127.0.0.1:8080 (CPU, --jinja) ...
echo [AI4CAD] 日志同步写入 %~dp0llama-server.log
llama-server.exe -m "C:\Users\15185\.lmstudio\models\unsloth\Qwen3.5-9B-GGUF\Qwen3.5-9B-UD-Q4_K_XL.gguf" --port 8080 --host 127.0.0.1 -c 8192 --jinja > "%~dp0llama-server.log" 2>&1
echo [AI4CAD] llama-server 已退出（退出码 %ERRORLEVEL%），详见 llama-server.log
pause
