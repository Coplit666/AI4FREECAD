@echo off
rem AI4CAD Command Center 开发服务器启动器（独立控制台，脱离会话生命周期）
rem 用法：双击本文件，或 cmd /c start "" "<本文件路径>"
cd /d D:\AI4freeCAD\command-center
set PORT=3008
echo [AI4CAD] dev server starting on http://localhost:3008 ...
npx tsx server.ts
pause
