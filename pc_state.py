import ctypes
import ctypes.wintypes as wt
import json
import os
import subprocess
import sys

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
psapi = ctypes.windll.psapi

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
MONITOR_DEFAULTTONEAREST = 2
SW_RESTORE = 9
SW_SHOWNOACTIVATE = 4

try:
    user32.SetProcessDPIAware()
except Exception:
    pass


class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.UINT), ("dwTime", wt.DWORD)]


class RECT(ctypes.Structure):
    _fields_ = [("left", wt.LONG), ("top", wt.LONG), ("right", wt.LONG), ("bottom", wt.LONG)]


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("rcMonitor", RECT),
        ("rcWork", RECT),
        ("dwFlags", wt.DWORD),
    ]


def get_idle_seconds():
    try:
        lii = LASTINPUTINFO()
        lii.cbSize = ctypes.sizeof(LASTINPUTINFO)
        if user32.GetLastInputInfo(ctypes.byref(lii)):
            tick = kernel32.GetTickCount64() & 0xFFFFFFFF
            elapsed_ms = (tick - lii.dwTime) & 0xFFFFFFFF
            return round(elapsed_ms / 1000.0, 1)
    except Exception:
        pass
    return 0.0


def get_process_path(pid):
    if not pid:
        return ""
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wt.DWORD(1024)
        if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return buf.value
    except Exception:
        pass
    finally:
        kernel32.CloseHandle(handle)
    return ""


def get_process_name(pid):
    return os.path.basename(get_process_path(pid))


def get_window_text(hwnd):
    if not hwnd:
        return ""
    length = user32.GetWindowTextLengthW(hwnd)
    if length <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    return buf.value.strip()


def get_window_class(hwnd):
    if not hwnd:
        return ""
    buf = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(hwnd, buf, 256)
    return buf.value.strip()


def find_ddlc_pids():
    try:
        out = subprocess.check_output(
            ["tasklist", "/FI", "IMAGENAME eq DDLCDesktop.exe", "/FO", "CSV", "/NH"],
            creationflags=0x08000000,
            timeout=4,
            text=True,
            errors="ignore",
        )
        pids = []
        for line in out.splitlines():
            parts = [p.strip().strip('"') for p in line.split(",")]
            if len(parts) >= 2 and parts[0].lower() == "ddlcdesktop.exe":
                try:
                    pids.append(int(parts[1]))
                except ValueError:
                    pass
        return pids
    except Exception:
        return []


def inspect_state():
    hwnd = user32.GetForegroundWindow()
    title = get_window_text(hwnd)
    cls = get_window_class(hwnd)
    pid = wt.DWORD(0)
    if hwnd:
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    exe_path = get_process_path(pid.value)
    proc_name = os.path.basename(exe_path)

    is_fullscreen = False
    shell_classes = {"Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "DV2ControlHost"}
    ignored_procs = {"explorer.exe", "ddlcdesktop.exe", "searchhost.exe", "shellexperiencehost.exe"}
    if hwnd and cls not in shell_classes and proc_name.lower() not in ignored_procs:
        rect = RECT()
        if user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            mon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
            mi = MONITORINFO()
            mi.cbSize = ctypes.sizeof(MONITORINFO)
            if mon and user32.GetMonitorInfoW(mon, ctypes.byref(mi)):
                mr = mi.rcMonitor
                w = rect.right - rect.left
                h = rect.bottom - rect.top
                mw = mr.right - mr.left
                mh = mr.bottom - mr.top
                if mw > 0 and mh > 0 and w >= mw - 2 and h >= mh - 2 and rect.left <= mr.left + 2 and rect.top <= mr.top + 2:
                    is_fullscreen = True

    ddlc_pids = find_ddlc_pids()
    return {
        "idleSeconds": get_idle_seconds(),
        "isFullscreen": is_fullscreen,
        "activeWindow": title,
        "activeProcess": proc_name,
        "activeExePath": exe_path,
        "ddlcRunning": len(ddlc_pids) > 0,
        "ddlcPids": ddlc_pids,
    }


def focus_pid_window(target_pids):
    found_hwnds = []
    target_set = set(target_pids)

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def enum_cb(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        pid = wt.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value in target_set:
            rect = RECT()
            user32.GetWindowRect(hwnd, ctypes.byref(rect))
            if (rect.right - rect.left) > 50 and (rect.bottom - rect.top) > 50:
                found_hwnds.append(hwnd)
        return True

    user32.EnumWindows(enum_cb, 0)
    if not found_hwnds:
        return False
    return focus_hwnd(found_hwnds[0])


def find_window_by_title(exact_title):
    found = []

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def enum_cb(hwnd, _lparam):
        if user32.IsWindowVisible(hwnd) and get_window_text(hwnd) == exact_title:
            found.append(hwnd)
        return True

    user32.EnumWindows(enum_cb, 0)
    return found[0] if found else None


def focus_hwnd(hwnd):
    try:
        user32.ShowWindow(hwnd, SW_RESTORE)
        fg = user32.GetForegroundWindow()
        fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
        target_tid = user32.GetWindowThreadProcessId(hwnd, None)
        if fg_tid and target_tid and fg_tid != target_tid:
            user32.AttachThreadInput(fg_tid, target_tid, True)
            user32.SetForegroundWindow(hwnd)
            user32.BringWindowToTop(hwnd)
            user32.AttachThreadInput(fg_tid, target_tid, False)
        else:
            user32.SetForegroundWindow(hwnd)
            user32.BringWindowToTop(hwnd)
        return True
    except Exception:
        return False


def open_ddlc(ddlc_dir, focus=True):
    exe_path = os.path.join(ddlc_dir, "DDLCDesktop.exe")
    if not os.path.exists(exe_path):
        return {"ok": False, "error": f"DDLCDesktop.exe not found in {ddlc_dir}"}

    pids = find_ddlc_pids()
    if pids:
        if focus:
            focused = focus_pid_window(pids)
            return {"ok": True, "action": "focused" if focused else "already_running", "pids": pids}
        return {"ok": True, "action": "already_running", "pids": pids}

    si = subprocess.STARTUPINFO()
    if not focus:
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = SW_SHOWNOACTIVATE

    CREATE_NEW_PROCESS_GROUP = 0x00000200
    DETACHED_PROCESS = 0x00000008
    try:
        proc = subprocess.Popen(
            [exe_path],
            cwd=ddlc_dir,
            startupinfo=si,
            creationflags=CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS,
            close_fds=True,
        )
        return {"ok": True, "action": "launched", "pid": proc.pid}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def open_url(url):
    u = str(url or "").strip()
    if not (u.startswith("http://") or u.startswith("https://")):
        return {"ok": False, "error": "Only http/https URLs are allowed."}
    try:
        os.startfile(u)
        return {"ok": True, "url": u}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def list_monitors():
    found = []
    proc_type = ctypes.WINFUNCTYPE(wt.BOOL, wt.HMONITOR, wt.HDC, ctypes.POINTER(RECT), wt.LPARAM)

    def on_monitor(handle, _hdc, _rect, _data):
        info = MONITORINFO()
        info.cbSize = ctypes.sizeof(MONITORINFO)
        if user32.GetMonitorInfoW(handle, ctypes.byref(info)):
            w = info.rcWork
            found.append({"x": w.left, "y": w.top, "w": w.right - w.left, "h": w.bottom - w.top, "primary": bool(info.dwFlags & 1)})
        return True

    user32.EnumDisplayMonitors(None, None, proc_type(on_monitor), 0)
    return {"ok": True, "monitors": found}


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "inspect"
    if cmd == "monitors":
        print(json.dumps(list_monitors()))
    elif cmd == "inspect":
        print(json.dumps(inspect_state()))
    elif cmd == "open_ddlc":
        ddlc_dir = sys.argv[2] if len(sys.argv) > 2 else r"E:\DDLCDesktop"
        focus = (sys.argv[3].lower() != "false") if len(sys.argv) > 3 else True
        print(json.dumps(open_ddlc(ddlc_dir, focus=focus)))
    elif cmd == "open_url":
        target = sys.argv[2] if len(sys.argv) > 2 else ""
        print(json.dumps(open_url(target)))
    elif cmd == "focus_title":
        title = sys.argv[2] if len(sys.argv) > 2 else ""
        hwnd = find_window_by_title(title) if title else None
        print(json.dumps({"ok": bool(hwnd) and focus_hwnd(hwnd), "found": bool(hwnd)}))
    else:
        print(json.dumps({"ok": False, "error": f"Unknown command: {cmd}"}))


if __name__ == "__main__":
    main()
