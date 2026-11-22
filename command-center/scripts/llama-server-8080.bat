@echo off
rem AI4CAD llama-server launcher (official llama.cpp b12606, pure CPU stable mode)
rem NOTE: keep this file ASCII-only. UTF-8 Chinese comments break cmd parsing
rem under the GBK codepage (this exact bug cost us an hour).
rem --jinja is REQUIRED: chat_template_kwargs won't work without it.
rem Usage: cmd /c start "" "<this file>"  (runs in its own console window)
rem Output is tee-d to llama-server.log next to this bat for crash diagnosis.
cd /d D:\lmstudio-mcp\official-llamacpp
echo [AI4CAD] llama-server starting on http://127.0.0.1:8080 ...
llama-server.exe -m "C:\Users\15185\.lmstudio\models\unsloth\Qwen3.5-9B-GGUF\Qwen3.5-9B-UD-Q4_K_XL.gguf" --port 8080 --host 127.0.0.1 -c 8192 --jinja > "%~dp0llama-server.log" 2>&1
echo [AI4CAD] llama-server exited (code %ERRORLEVEL%), see llama-server.log
pause
