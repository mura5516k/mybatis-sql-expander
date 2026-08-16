@echo off
chcp 65001 >nul
setlocal

set "TARGET=%~dp0MyBatis SQL展開ツール.html"

if not exist "%TARGET%" (
  echo File not found: %TARGET%
  echo Run "node build.mjs" first, then try again.
  pause
  exit /b 1
)

set "EDGE1=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
set "EDGE2=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if exist "%EDGE1%" (
  start "" "%EDGE1%" "%TARGET%"
  goto :eof
)
if exist "%EDGE2%" (
  start "" "%EDGE2%" "%TARGET%"
  goto :eof
)

start "" "%TARGET%"
