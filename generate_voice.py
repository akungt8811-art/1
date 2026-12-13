import asyncio, json, os, subprocess, sys
from pathlib import Path
import edge_tts

SR = 44100
OUT = Path('voice')
OUT.mkdir(exist_ok=True)
VOICES = {
    'Dimas': ('id-ID-ArdiNeural', '+0Hz', '+0%'),
    'Raka': ('id-ID-ArdiNeural', '+12Hz', '+12%'),
    'Reza': ('id-ID-ArdiNeural', '-18Hz', '-8%'),
    'Nisa': ('id-ID-GadisNeural', '+0Hz', '+2%'),
    'Bu Guru': ('id-ID-GadisNeural', '-8Hz', '-8%'),
    'Bu Kantin': ('id-ID-GadisNeural', '+8Hz', '+8%'),
    'Narator': ('id-ID-ArdiNeural', '-5Hz', '-5%'),
}

async def main():
    scenes = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    sem = asyncio.Semaphore(3)
    results = [None] * len(scenes)
    async def make(i, scene):
        text = (scene.get('text') or '').strip()
        speaker = scene.get('speaker') or ''
        if not text or not speaker:
            results[i] = {'index': i, 'duration': 0, 'file': None}
            return
        voice, pitch, rate = VOICES.get(speaker, VOICES['Narator'])
        path = OUT / f'{i:03d}.mp3'
        async with sem:
            last = None
            for attempt in range(3):
                try:
                    communicate = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
                    await communicate.save(str(path))
                    last = None
                    break
                except Exception as e:
                    last = e
                    await asyncio.sleep(2 * (attempt + 1))
            if last:
                raise RuntimeError(f'Gagal membuat suara adegan {i+1} ({speaker}): {last}')
        probe = subprocess.check_output([
            'ffprobe', '-v', 'error', '-show_entries', 'format=duration',
            '-of', 'default=noprint_wrappers=1:nokey=1', str(path)
        ], text=True).strip()
        results[i] = {'index': i, 'duration': float(probe), 'file': str(path)}
    await asyncio.gather(*(make(i, s) for i, s in enumerate(scenes)))
    Path('voice_manifest.json').write_text(json.dumps(results, ensure_ascii=False), encoding='utf-8')
    print(json.dumps(results, ensure_ascii=False))

asyncio.run(main())
