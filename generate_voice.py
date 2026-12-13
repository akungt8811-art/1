import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path
import edge_tts

INPUT = sys.argv[1] if len(sys.argv) > 1 else "scenes_voice.json"
OUT = Path("voice_clips")
OUT.mkdir(exist_ok=True)

# Variasi kecepatan/nada membedakan karakter tanpa menambahkan efek bunyi.
VOICE = {
    "Dimas": ("id-ID-ArdiNeural", "+0%", "+0Hz"),
    "Raka": ("id-ID-ArdiNeural", "+8%", "+8Hz"),
    "Reza": ("id-ID-ArdiNeural", "-8%", "-8Hz"),
    "Nisa": ("id-ID-GadisNeural", "+2%", "+0Hz"),
    "Bu Guru": ("id-ID-GadisNeural", "-12%", "-8Hz"),
    "Bu Kantin": ("id-ID-GadisNeural", "+8%", "+5Hz"),
    "Narator": ("id-ID-ArdiNeural", "-5%", "+0Hz"),
}

def probe_duration(file):
    result = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(file)
    ], text=True).strip()
    return float(result)

async def make_clip(scene):
    idx = scene["index"]
    text = (scene.get("text") or "").strip()
    speaker = (scene.get("speaker") or "").strip()
    if not text or speaker.lower() in ("", "none", "null"):
        return idx, None, 0.0

    voice, rate, pitch = VOICE.get(speaker, ("id-ID-ArdiNeural", "+0%", "+0Hz"))
    mp3 = OUT / f"scene_{idx:03d}.mp3"
    communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
    await communicate.save(str(mp3))
    duration = probe_duration(mp3)
    return idx, str(mp3), duration

async def main():
    scenes = json.loads(Path(INPUT).read_text(encoding="utf-8"))
    semaphore = asyncio.Semaphore(3)

    async def limited(scene):
        async with semaphore:
            for attempt in range(3):
                try:
                    return await make_clip(scene)
                except Exception as exc:
                    if attempt == 2:
                        print(f"Gagal membuat suara adegan {scene['index']}: {exc}", file=sys.stderr)
                        return scene["index"], None, 0.0
                    await asyncio.sleep(2 * (attempt + 1))

    results = await asyncio.gather(*(limited(s) for s in scenes))
    metadata = {}
    for idx, file, duration in results:
        metadata[str(idx)] = {"file": file, "duration": duration}
    Path("voice_metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    success = sum(1 for x in metadata.values() if x["file"])
    print(f"Voice-over berhasil dibuat: {success}/{len(scenes)} adegan")

asyncio.run(main())
