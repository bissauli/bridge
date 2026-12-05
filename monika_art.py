"""Monika's own image maker: composes cards and collages with Pillow (no AI image generation).

Usage: py monika_art.py spec.json
spec: {"out": path, "size": "post"|"story", "title": str, "text": str, "images": [paths]}
0 images -> gradient card, 1 -> photo with a soft overlay, 2-4 -> collage.
"""
import json
import os
import random
import re
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

SIZES = {"post": (1080, 1350), "story": (1080, 1920)}
FONTS = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")
EMOJI = re.compile("[\U00010000-\U0010ffff\u2600-\u27bf\ufe0f]")


def font(names, size):
    for name in names:
        path = os.path.join(FONTS, name)
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size)


def gradient(size):
    w, h = size
    top, bottom = random.choice([
        ((255, 214, 232), (214, 196, 255)),
        ((255, 227, 214), (255, 183, 214)),
        ((206, 233, 255), (255, 214, 240)),
        ((226, 246, 222), (255, 226, 238)),
    ])
    strip = Image.new("RGB", (1, h))
    for y in range(h):
        t = y / max(1, h - 1)
        strip.putpixel((0, y), tuple(int(a + (b - a) * t) for a, b in zip(top, bottom)))
    img = strip.resize((w, h))
    glow = Image.new("RGBA", size, (255, 255, 255, 0))  # white, so blurring cannot leave dark rings
    draw = ImageDraw.Draw(glow)
    for _ in range(18):
        r = random.randint(30, 170)
        x, y = random.randint(0, w), random.randint(0, h)
        draw.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, random.randint(25, 70)))
    return Image.alpha_composite(img.convert("RGBA"), glow.filter(ImageFilter.GaussianBlur(14)))


def load(path):
    return ImageOps.exif_transpose(Image.open(path)).convert("RGB")


def wrap(draw, text, fnt, max_width):
    lines = []
    for paragraph in text.split("\n"):
        line = ""
        for word in paragraph.split():
            attempt = (line + " " + word).strip()
            if draw.textlength(attempt, font=fnt) <= max_width or not line:
                line = attempt
            else:
                lines.append(line)
                line = word
        lines.append(line)
    return lines


def fit_text(draw, title, text, width, height):
    """Largest body size at which title + text + signature fit the box."""
    for size in range(60, 22, -2):
        body_font = font(["georgia.ttf", "segoeui.ttf", "arial.ttf"], size)
        title_font = font(["segoeprb.ttf", "georgiab.ttf", "arialbd.ttf"], int(size * 1.35))
        sign_font = font(["segoepr.ttf", "georgiai.ttf", "arial.ttf"], int(size * 0.85))
        rows = []
        if title:
            rows += [(l, title_font, int(size * 2.0)) for l in wrap(draw, title, title_font, width)]
            rows.append(("", body_font, int(size * 0.6)))
        if text:
            rows += [(l, body_font, int(size * 1.5)) for l in wrap(draw, text, body_font, width)]
        rows.append(("", body_font, size))
        rows.append(("— Monika", sign_font, int(size * 1.6)))
        fits_width = all(draw.textlength(l, font=f) <= width for l, f, _ in rows)
        if fits_width and sum(r[2] for r in rows) <= height:
            return rows
    return rows


def panel_text(img, title, text, box):
    x0, y0, x1, y1 = box
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    rows = fit_text(draw, title, text, x1 - x0 - 100, y1 - y0 - 80)
    needed = sum(r[2] for r in rows) + 80
    top = y0 + max(0, (y1 - y0 - needed) // 2)
    draw.rounded_rectangle((x0, top, x1, min(y1, top + needed)), radius=44, fill=(255, 250, 253, 225))
    y = top + 40
    for line, fnt, advance in rows:
        if line:
            colour = (150, 45, 105) if fnt.size >= rows[0][1].size and title else (62, 30, 52)
            draw.text(((x0 + x1) / 2, y), line, font=fnt, fill=colour, anchor="ma")
        y += advance
    return Image.alpha_composite(img, layer)


def collage(size, paths, has_text):
    w, h = size
    img = gradient(size)
    area_h = int(h * 0.68) if has_text else h - 100
    n = len(paths)
    cols = 1 if n == 2 else 2
    rows = 2
    gap, margin = 26, 50
    cw = (w - 2 * margin - (cols - 1) * gap) // cols
    ch = (area_h - (rows - 1) * gap) // rows
    for i, path in enumerate(paths):
        col, row = (0, i) if n == 2 else (i % 2, i // 2)
        width = w - 2 * margin if (n == 3 and i == 2) else cw
        tile = ImageOps.fit(load(path), (width - 20, ch - 20), Image.Resampling.LANCZOS)
        framed = ImageOps.expand(tile, border=10, fill="white").convert("RGBA")
        img.paste(framed, (margin + col * (cw + gap), margin + row * (ch + gap)))
    return img


def build(spec):
    size = SIZES.get(spec.get("size"), SIZES["post"])
    w, h = size
    title = EMOJI.sub("", str(spec.get("title") or "")).strip()[:80]
    text = EMOJI.sub("", str(spec.get("text") or "")).strip()[:600]
    paths = [p for p in (spec.get("images") or []) if os.path.isfile(p)][:4]
    has_text = bool(title or text)
    if len(paths) >= 2:
        img = collage(size, paths, has_text)
        if has_text:
            img = panel_text(img, title, text, (50, int(h * 0.68) + 80, w - 50, h - 40))
    elif paths:
        photo = ImageOps.fit(load(paths[0]), size, Image.Resampling.LANCZOS).convert("RGBA")
        img = photo
        if has_text:
            img = panel_text(photo, title, text, (60, int(h * 0.52), w - 60, h - 70))
    else:
        img = panel_text(gradient(size), title, text or "...", (70, 120, w - 70, h - 120))
    out = spec["out"]
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img.convert("RGB").save(out, "JPEG", quality=92)
    return out


if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as handle:
        print(json.dumps({"ok": True, "out": build(json.load(handle))}))
