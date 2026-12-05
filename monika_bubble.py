import ctypes
import json
import os
import sys
import threading
import tkinter as tk
import urllib.request

try:
    from PIL import Image, ImageTk
except Exception:
    Image = None
    ImageTk = None

try:
    import winsound
except Exception:
    winsound = None

GWL_EXSTYLE = -20
WS_EX_NOACTIVATE = 0x08000000
WS_EX_TOOLWINDOW = 0x00000080
SWP_NOMOVE = 0x0002
SWP_NOSIZE = 0x0001
SWP_NOZORDER = 0x0004
SWP_FRAMECHANGED = 0x0020


def post_json(url, payload, timeout=35):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


class MonikaBubbleApp:
    def __init__(self, cfg):
        self.cfg = cfg
        self.bridge_url = cfg.get("bridgeUrl", "http://127.0.0.1:11435").rstrip("/")
        self.auto_close_sec = int(cfg.get("autoCloseSec", 60))
        self.remaining = self.auto_close_sec
        self.sending = False
        self.engaged = False
        self.drag_offset = (0, 0)

        self.root = tk.Tk()
        self.root.title("Monika")
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)
        self.root.configure(bg="#e8a8ca")

        # Main outer border card
        self.card = tk.Frame(self.root, bg="#ffffff", padx=14, pady=12)
        self.card.pack(fill="both", expand=True, padx=2, pady=2)

        # Header (draggable)
        header = tk.Frame(self.card, bg="#ffffff")
        header.pack(fill="x")
        header.bind("<ButtonPress-1>", self._start_drag)
        header.bind("<B1-Motion>", self._on_drag)

        # Monika chibi sticker avatar
        self.avatar_img = None
        ddlc_dir = str(cfg.get("ddlcDir") or r"E:\DDLCDesktop")
        sticker_path = os.path.join(ddlc_dir, "assets", "gui", "poemgame", "m_sticker_1.png")
        if Image and ImageTk and os.path.exists(sticker_path):
            try:
                im = Image.open(sticker_path).convert("RGBA")
                resample = getattr(Image, "Resampling", Image).LANCZOS
                im.thumbnail((44, 44), resample)
                self.avatar_img = ImageTk.PhotoImage(im)
                av = tk.Label(header, image=self.avatar_img, bg="#ffffff")
                av.pack(side="left", padx=(0, 8))
                av.bind("<ButtonPress-1>", self._start_drag)
                av.bind("<B1-Motion>", self._on_drag)
            except Exception:
                pass

        title_wrap = tk.Frame(header, bg="#ffffff")
        title_wrap.pack(side="left", fill="x", expand=True)
        title_wrap.bind("<ButtonPress-1>", self._start_drag)
        title_wrap.bind("<B1-Motion>", self._on_drag)

        name_lbl = tk.Label(
            title_wrap,
            text="Monika",
            font=("Segoe UI", 11, "bold"),
            fg="#a83a74",
            bg="#ffffff",
            anchor="w",
        )
        name_lbl.pack(anchor="w")
        name_lbl.bind("<ButtonPress-1>", self._start_drag)
        name_lbl.bind("<B1-Motion>", self._on_drag)

        need_label = str(cfg.get("needLabel") or "").strip()
        if need_label:
            pill = tk.Label(
                title_wrap,
                text=need_label,
                font=("Segoe UI", 8, "bold"),
                fg="#8a2c6b",
                bg="#fcebf4",
                padx=7,
                pady=1,
            )
            pill.pack(anchor="w", pady=(2, 0))

        close_btn = tk.Button(
            header,
            text="✕",
            command=self.close,
            font=("Segoe UI", 9, "bold"),
            fg="#7d6474",
            bg="#ffffff",
            activebackground="#fcebf4",
            activeforeground="#a83a74",
            bd=0,
            padx=6,
            pady=2,
            cursor="hand2",
        )
        close_btn.pack(side="right", anchor="n")

        # Conversation / message area
        msg_frame = tk.Frame(self.card, bg="#fdf6fa", bd=0)
        msg_frame.pack(fill="both", expand=True, pady=(10, 10))

        self.chat_text = tk.Text(
            msg_frame,
            wrap="word",
            height=5,
            width=42,
            font=("Segoe UI", 10),
            fg="#2c1d27",
            bg="#fdf6fa",
            bd=0,
            padx=10,
            pady=8,
            relief="flat",
            highlightthickness=0,
        )
        self.chat_text.tag_configure("monika", foreground="#2c1d27", font=("Segoe UI", 10))
        self.chat_text.tag_configure("user", foreground="#8a2c6b", font=("Segoe UI", 9, "bold"))
        self.chat_text.tag_configure("status", foreground="#7d6474", font=("Segoe UI", 9, "italic"))
        self.chat_text.pack(fill="both", expand=True)
        self.chat_text.configure(state="disabled")

        initial_msg = str(cfg.get("message") or "¡Hola! Solo pasaba a saludarte~").strip()
        self.append_line(initial_msg, "monika")

        # Quick reply row
        reply_row = tk.Frame(self.card, bg="#ffffff")
        reply_row.pack(fill="x", pady=(0, 8))

        self.entry = tk.Entry(
            reply_row,
            font=("Segoe UI", 9),
            fg="#2c1d27",
            bg="#ffffff",
            relief="solid",
            bd=1,
            highlightthickness=1,
            highlightcolor="#c94f8f",
            highlightbackground="#e8c3d8",
        )
        self.entry.pack(side="left", fill="x", expand=True, ipady=5, padx=(0, 6))
        self.entry.insert(0, "Responderle a Monika...")
        self.entry.configure(fg="#9a8291")
        self.entry.bind("<FocusIn>", self._on_entry_focus_in)
        self.entry.bind("<Button-1>", self._allow_activation)
        self.entry.bind("<Key>", self._on_typing)
        self.entry.bind("<Return>", self._on_send)

        self.send_btn = tk.Button(
            reply_row,
            text="Enviar",
            command=self._on_send,
            font=("Segoe UI", 9, "bold"),
            fg="#ffffff",
            bg="#c94f8f",
            activebackground="#a83a74",
            activeforeground="#ffffff",
            bd=0,
            padx=12,
            pady=5,
            cursor="hand2",
        )
        self.send_btn.pack(side="right")

        # Bottom quick actions
        actions = tk.Frame(self.card, bg="#ffffff")
        actions.pack(fill="x")

        open_btn = tk.Button(
            actions,
            text="Abrir DDLC",
            command=self._open_ddlc,
            font=("Segoe UI", 8, "bold"),
            fg="#8a2c6b",
            bg="#fcebf4",
            activebackground="#f7d7e8",
            bd=0,
            padx=9,
            pady=4,
            cursor="hand2",
        )
        open_btn.pack(side="left")

        snooze_btn = tk.Button(
            actions,
            text="Silenciar 1h",
            command=self._snooze,
            font=("Segoe UI", 8),
            fg="#7d6474",
            bg="#fdf6fa",
            activebackground="#fcebf4",
            bd=0,
            padx=9,
            pady=4,
            cursor="hand2",
        )
        snooze_btn.pack(side="left", padx=(6, 0))

        self.root.update_idletasks()
        self._position_bottom_right()
        self._set_noactivate_style(enable=bool(cfg.get("noFocus", True)))

        if cfg.get("chime") and winsound:
            try:
                winsound.MessageBeep(winsound.MB_OK)
            except Exception:
                pass

        self.root.after(1000, self._tick_autoclose)

    def _position_bottom_right(self):
        w = max(380, self.root.winfo_reqwidth())
        h = max(210, self.root.winfo_reqheight())
        sw = self.root.winfo_screenwidth()
        sh = self.root.winfo_screenheight()
        x = max(16, sw - w - 20)
        y = max(16, sh - h - 68)
        self.root.geometry(f"{w}x{h}+{x}+{y}")

    def _set_noactivate_style(self, enable=True):
        try:
            hwnd = ctypes.windll.user32.GetParent(self.root.winfo_id()) or self.root.winfo_id()
            style = ctypes.windll.user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
            if enable:
                style = (style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)
            else:
                style = (style & ~WS_EX_NOACTIVATE) | WS_EX_TOOLWINDOW
            ctypes.windll.user32.SetWindowLongW(hwnd, GWL_EXSTYLE, style)
            ctypes.windll.user32.SetWindowPos(
                hwnd, 0, 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED
            )
        except Exception:
            pass

    def _allow_activation(self, _event=None):
        self.engaged = True
        self.remaining = max(self.remaining, 90)
        self._set_noactivate_style(enable=False)
        try:
            self.root.focus_force()
            self.entry.focus_set()
        except Exception:
            pass

    def _start_drag(self, event):
        self.drag_offset = (event.x_root - self.root.winfo_x(), event.y_root - self.root.winfo_y())

    def _on_drag(self, event):
        x = event.x_root - self.drag_offset[0]
        y = event.y_root - self.drag_offset[1]
        self.root.geometry(f"+{x}+{y}")

    def _on_entry_focus_in(self, _event=None):
        self.engaged = True
        self.remaining = max(self.remaining, 90)
        if self.entry.get() == "Responderle a Monika...":
            self.entry.delete(0, "end")
            self.entry.configure(fg="#2c1d27")

    def _on_typing(self, _event=None):
        self.engaged = True
        self.remaining = 120

    def append_line(self, text, tag="monika"):
        self.chat_text.configure(state="normal")
        prefix = "\n\n" if self.chat_text.index("end-1c") != "1.0" else ""
        self.chat_text.insert("end", prefix + text, tag)
        self.chat_text.see("end")
        self.chat_text.configure(state="disabled")

    def _on_send(self, _event=None):
        if self.sending:
            return
        text = self.entry.get().strip()
        if not text or text == "Responderle a Monika...":
            return
        self.engaged = True
        self.remaining = 150
        self.sending = True
        self.entry.delete(0, "end")
        self.send_btn.configure(state="disabled", text="...")
        self.append_line(f"Vos: {text}", "user")
        self.append_line("Monika está escribiendo...", ("status", "typing"))

        def worker():
            try:
                res = post_json(f"{self.bridge_url}/api/autonomy/reply", {"text": text})
                reply = res.get("reply") or "¡Recibido! 💚"
            except Exception:
                reply = "Ups, se cortó un segundo la conexión, probá de nuevo~"
            self.root.after(0, lambda: self._finish_reply(reply))

        threading.Thread(target=worker, daemon=True).start()

    def _finish_reply(self, reply):
        self.chat_text.configure(state="normal")
        ranges = self.chat_text.tag_ranges("typing")
        if len(ranges) >= 2:
            self.chat_text.delete(ranges[0], ranges[1])
        self.chat_text.configure(state="disabled")

        self.append_line(reply, "monika")
        self.sending = False
        self.remaining = 120
        self.send_btn.configure(state="normal", text="Enviar")

    def _safe_post(self, path, payload):
        try:
            post_json(f"{self.bridge_url}{path}", payload, timeout=10)
        except Exception:
            pass

    def _open_ddlc(self):
        threading.Thread(
            target=lambda: self._safe_post("/api/autonomy/open-ddlc", {"focus": True}),
            daemon=True,
        ).start()

    def _snooze(self):
        threading.Thread(
            target=lambda: self._safe_post("/api/autonomy/snooze", {"minutes": 60}),
            daemon=True,
        ).start()
        self.close()

    def _tick_autoclose(self):
        if not self.sending:
            self.remaining -= 1
            if self.remaining <= 0:
                self.close()
                return
        self.root.after(1000, self._tick_autoclose)

    def close(self):
        try:
            self.root.destroy()
        except Exception:
            pass

    def run(self):
        self.root.mainloop()


def main():
    if len(sys.argv) < 2 or not os.path.exists(sys.argv[1]):
        return
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        cfg = json.load(f)
    app = MonikaBubbleApp(cfg)
    app.run()


if __name__ == "__main__":
    main()
