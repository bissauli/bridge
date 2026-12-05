import asyncio
import os
import re
import subprocess
import sys
import tempfile

VOICE_MAP = {
    "auto-en": "en-US-JennyNeural",
    "auto-es": "es-AR-ElenaNeural",
    "Jenny (EN-US Neural)": "en-US-JennyNeural",
    "Aria (EN-US Neural)": "en-US-AriaNeural",
    "Elena (ES-AR Neural)": "es-AR-ElenaNeural",
    "Dalia (ES-MX Neural)": "es-MX-DaliaNeural",
}


def clean_text(text: str) -> str:
    # Strip markdown symbols and Unicode emojis/dingbats/clocks so neural TTS never reads emoji names aloud
    t = re.sub(r"[*_~`]+", " ", text)
    t = re.sub(r"[\U00010000-\U0010ffff\u2300-\u23ff\u2600-\u27bf\ufe0f]+", " ", t)
    t = re.sub(r"\s+", " ", t).strip()
    return t


def pick_voice(text: str, requested: str) -> str:
    if requested in VOICE_MAP:
        return VOICE_MAP[requested]
    if requested and "Neural" in requested:
        return requested
    is_spanish = bool(
        re.search(r"[áéíóúñÁÉÍÓÚÑ¿¡]", text)
        or re.search(
            r"\b(hola|que|qué|como|cómo|estás|estas|gracias|bueno|bien|quiero|puedo|pantalla|porque|también|pero|para|con|todo|nada|sí|muy|amor)\b",
            text,
            re.I,
        )
    )
    return VOICE_MAP["auto-es"] if is_spanish else VOICE_MAP["auto-en"]


def play_mp3_windows(mp3_path: str, volume: int = 100):
    # Use Windows PresentationCore MediaPlayer via PowerShell (built-in, silent, supports MP3)
    vol = max(0.0, min(1.0, volume / 100.0))
    ps = (
        "Add-Type -AssemblyName presentationCore; "
        "$p = New-Object System.Windows.Media.MediaPlayer; "
        f"$p.Volume = {vol:.2f}; "
        f"$p.Open([Uri]::new('{mp3_path.replace(chr(39), chr(39)*2)}')); "
        "$p.Play(); "
        "$w = 0; while (-not $p.NaturalDuration.HasTimeSpan -and $w -lt 50) { Start-Sleep -Milliseconds 100; $w++ }; "
        "if ($p.NaturalDuration.HasTimeSpan) { Start-Sleep -Milliseconds ([int]$p.NaturalDuration.TimeSpan.TotalMilliseconds + 250) } else { Start-Sleep -Seconds 3 }; "
        "$p.Stop(); $p.Close()"
    )
    subprocess.run(
        ["powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps],
        check=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


async def generate_and_play(text: str, voice: str, rate: int, volume: int):
    import edge_tts

    rate_pct = int(rate) * 6
    rate_str = f"{rate_pct:+d}%"
    out_path = os.path.join(tempfile.gettempdir(), f"monika_tts_{os.getpid()}.mp3")
    try:
        comm = edge_tts.Communicate(text, voice=voice, rate=rate_str)
        await comm.save(out_path)
        play_mp3_windows(out_path, volume=volume)
    finally:
        if os.path.exists(out_path):
            try:
                os.remove(out_path)
            except OSError:
                pass


def main():
    if len(sys.argv) < 2:
        return
    text_file = sys.argv[1]
    requested_voice = sys.argv[2] if len(sys.argv) > 2 else "auto"
    rate = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    volume = int(sys.argv[4]) if len(sys.argv) > 4 else 100

    if not os.path.exists(text_file):
        return
    with open(text_file, "r", encoding="utf-8-sig") as f:
        text = clean_text(f.read())
    if not text:
        return

    voice = pick_voice(text, requested_voice)
    asyncio.run(generate_and_play(text, voice, rate, volume))


if __name__ == "__main__":
    main()
