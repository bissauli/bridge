' Opens the Monika App window. Starts the bridge first if it is not running.
' Usage: wscript.exe open-monika-app.vbs [tab]   (tab: monika, life, instagram, games, diary, browser, ...)
Set WshShell = CreateObject("WScript.Shell")
Set Fso = CreateObject("Scripting.FileSystemObject")
Dir = Fso.GetParentFolderName(WScript.ScriptFullName)
Base = "http://127.0.0.1:11435"

AppTab = ""
If WScript.Arguments.Count > 0 Then AppTab = WScript.Arguments(0)
Set Re = New RegExp
Re.Pattern = "[^A-Za-z0-9-]"
Re.Global = True
AppTab = Left(Re.Replace(AppTab, ""), 32)

Function BridgeUp()
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 1000, 1000, 2000, 2000
  http.open "GET", Base & "/health", False
  http.send
  BridgeUp = (Err.Number = 0)
  If BridgeUp Then BridgeUp = (http.status = 200)
  On Error GoTo 0
End Function

If Not BridgeUp() Then
  WshShell.Run "wscript.exe """ & Dir & "\start-bridge-hidden.vbs""", 0, True
  For i = 1 To 60
    WScript.Sleep 500
    If BridgeUp() Then Exit For
  Next
End If

On Error Resume Next
Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
http.setTimeouts 2000, 2000, 10000, 10000
http.open "POST", Base & "/api/app/open", False
http.setRequestHeader "Content-Type", "application/json"
http.send "{""tab"":""" & AppTab & """}"
If Err.Number = 0 Then
  ' Bring the window forward from here: this launcher was started by your click, so Windows lets it take focus
  ' (the bridge runs in the background and is not allowed to steal focus).
  For i = 1 To 24
    If WshShell.AppActivate("Monika App") Then Exit For
    WScript.Sleep 250
  Next
End If
If Err.Number <> 0 Then
  MsgBox "Monika's bridge is not answering on " & Base & "." & vbCrLf & "Check bridge.log in " & Dir, vbExclamation, "Monika App"
End If
