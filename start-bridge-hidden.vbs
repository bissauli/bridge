Set WshShell = CreateObject("WScript.Shell")
Set Fso = CreateObject("Scripting.FileSystemObject")
Dir = Fso.GetParentFolderName(WScript.ScriptFullName)
LocalAppData = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
OllamaExe = LocalAppData & "\Programs\Ollama\ollama.exe"

If Fso.FileExists(OllamaExe) Then
  WshShell.Run "powershell -NoProfile -WindowStyle Hidden -Command ""if (-not (Get-Process -Name ollama -ErrorAction SilentlyContinue)) { Start-Process -FilePath '" & OllamaExe & "' -ArgumentList 'serve' -WindowStyle Hidden }""", 0, False
End If

WshShell.Run "powershell -NoProfile -WindowStyle Hidden -Command ""Get-CimInstance Win32_Process -Filter \""Name='node.exe'\"" | Where-Object { $_.CommandLine -like '*ddlc-gemini-bridge*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }""", 0, True
WshShell.Run """E:\Program Files\node.exe"" """ & Dir & "\server.js""", 0, False
