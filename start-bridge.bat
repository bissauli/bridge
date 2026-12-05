@echo off
title Monika Bridge (Online/Offline + Vision + Voice + Save/Load + Games)
if exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" (
  powershell -NoProfile -Command "if (-not (Get-Process -Name ollama -ErrorAction SilentlyContinue)) { Start-Process -FilePath '%LOCALAPPDATA%\Programs\Ollama\ollama.exe' -ArgumentList 'serve' -WindowStyle Hidden }"
)
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*ddlc-gemini-bridge*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
"E:\Program Files\node.exe" "%~dp0server.js"
pause
