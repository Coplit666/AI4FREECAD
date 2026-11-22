@echo off
rem AI4CAD Command Center dev server launcher (detached console, port 3008)
rem NOTE: keep this file ASCII-only (UTF-8 comments break cmd under GBK).
rem Usage: cmd /c start "" "<this file>"  (runs in its own console window)
cd /d D:\AI4freeCAD\command-center
set PORT=3008
echo [AI4CAD] dev server starting on http://localhost:3008 ...
npx tsx server.ts
pause
