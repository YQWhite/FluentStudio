@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-online.ps1" %*
if errorlevel 1 (
  echo.
  echo 构建失败，请查看错误信息。已有可用客户端不会被构建失败覆盖。
) else (
  echo.
  echo 构建完成，输出位于 build-open-source\studio\releases。
)
pause
