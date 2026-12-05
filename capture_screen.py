import base64
import ctypes
import io
import json
import sys
from PIL import Image, ImageGrab


def get_window_info():
    user32 = ctypes.windll.user32
    active_title = ""
    hwnd = user32.GetForegroundWindow()
    if hwnd:
        length = user32.GetWindowTextLengthW(hwnd)
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            active_title = buf.value.strip()

    open_apps = []
    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

    def callback(h, _lparam):
        if user32.IsWindowVisible(h):
            ln = user32.GetWindowTextLengthW(h)
            if ln > 0:
                b = ctypes.create_unicode_buffer(ln + 1)
                user32.GetWindowTextW(h, b, ln + 1)
                t = b.value.strip()
                if t and t != "DDLCDesktop" and t != "DDLC Desktop" and t not in open_apps:
                    open_apps.append(t)
        return True

    user32.EnumWindows(EnumWindowsProc(callback), 0)
    return active_title, open_apps[:12]


def main():
    out_image = sys.argv[1] if len(sys.argv) > 1 else ""
    max_width = int(sys.argv[2]) if len(sys.argv) > 2 else 1280
    quality = int(sys.argv[3]) if len(sys.argv) > 3 else 70

    active_window, open_apps = get_window_info()
    result = {
        "activeWindow": active_window,
        "openApps": open_apps,
        "width": 0,
        "height": 0,
        "imageBase64": "",
        "captureError": "",
    }

    try:
        img = ImageGrab.grab()
        if img.width > max_width:
            ratio = max_width / float(img.width)
            new_height = int(round(img.height * ratio))
            img = img.resize((max_width, new_height), Image.Resampling.LANCZOS)

        img = img.convert("RGB")
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality, optimize=True)
        raw = buf.getvalue()

        if out_image:
            with open(out_image, "wb") as f:
                f.write(raw)

        result["width"] = img.width
        result["height"] = img.height
        result["imageBase64"] = base64.b64encode(raw).decode("ascii")
    except Exception as e:
        result["captureError"] = str(e)

    print(json.dumps(result))


if __name__ == "__main__":
    main()
