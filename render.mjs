import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import { readdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const FPS = 30;
const html = existsSync('index.html') ? 'index.html' : readdirSync('.').find(f => f.endsWith('.html'));
if (!html) throw new Error('Tidak ada file HTML di root repository.');

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...options });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 720, height: 1280 } });

await page.addInitScript(() => {
  window.requestAnimationFrame = () => 0;
});
page.on('pageerror', e => console.error('PAGE ERROR:', e.message));
await page.goto('file://' + path.resolve(html));
await page.waitForFunction(() => window.renderAt && Array.isArray(window.BE), null, { timeout: 60000 });

const scenes = await page.evaluate(() =>
  BE.map((b, i) => ({
    index: i,
    duration: Number(b[0]) || 0,
    speaker: String(b[7] || ''),
    text: String(b[8] || '')
  }))
);
writeFileSync('scenes_voice.json', JSON.stringify(scenes, null, 2));

console.log('Membuat voice-over dialog...');
run('python', ['generate_voice.py', 'scenes_voice.json']);

const voiceInfo = JSON.parse(readFileSync('voice_metadata.json', 'utf8'));
// Perpanjang adegan bila dialog lebih panjang dari durasi adegan asli.
const durations = scenes.map((s, i) => Math.max(s.duration, (voiceInfo[i]?.duration || 0) + 0.35));
await page.evaluate(durs => {
  for (let i = 0; i < BE.length; i++) BE[i][0] = durs[i];
  ST.length = 0;
  let total = 0;
  for (const b of BE) {
    ST.push(total);
    total += Number(b[0]) || 0;
  }
  TOT = total;
  window.TOT_ = total;
}, durations);

const timeline = await page.evaluate(() => ({ ST: [...ST], TOT }));
console.log(`Durasi video setelah dialog disesuaikan: ${timeline.TOT.toFixed(2)} detik`);

// Buat satu track suara murni: hanya dialog, tanpa musik dan SFX.
const voiceFiles = scenes
  .map((s, i) => ({ i, file: voiceInfo[i]?.file, start: timeline.ST[i] }))
  .filter(x => x.file && existsSync(x.file));

if (voiceFiles.length) {
  const args = ['-y'];
  for (const v of voiceFiles) args.push('-i', v.file);
  const filters = voiceFiles.map((v, n) =>
    `[${n}:a]aresample=44100,adelay=${Math.round(v.start * 1000)}|${Math.round(v.start * 1000)}[a${n}]`
  );
  const mixInputs = voiceFiles.map((_, n) => `[a${n}]`).join('');
  filters.push(`${mixInputs}amix=inputs=${voiceFiles.length}:duration=longest:normalize=0,alimiter=limit=0.95[aout]`);
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', '[aout]', '-t', String(timeline.TOT),
    '-ac', '2', '-ar', '44100', '-c:a', 'aac', '-b:a', '160k',
    'voice_only.m4a'
  );
  run('ffmpeg', args);
} else {
  throw new Error('Tidak ada dialog yang berhasil dibuat. Periksa teks dialog dan layanan Edge TTS.');
}

const frames = Math.ceil(timeline.TOT * FPS);
const ff = spawn('ffmpeg', [
  '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-',
  '-i', 'voice_only.m4a',
  '-map', '0:v:0', '-map', '1:a:0',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '18',
  '-movflags', '+faststart', '-profile:v', 'high', '-level', '4.0',
  '-c:a', 'aac', '-b:a', '160k', '-shortest', 'out.mp4'
], { stdio: ['pipe', 'inherit', 'inherit'] });

ff.stdin.on('error', e => console.error('FFmpeg stdin:', e.message));
const done = new Promise(resolve => ff.on('close', resolve));

for (let i = 0; i <= frames; i++) {
  const data = await page.evaluate(s => {
    window.renderAt(s);
    return document.getElementById('c').toDataURL('image/jpeg', 0.95);
  }, i / FPS);
  const buf = Buffer.from(data.split(',')[1], 'base64');
  if (!ff.stdin.write(buf)) await new Promise(resolve => ff.stdin.once('drain', resolve));
  if (i % 300 === 0) console.log(`Frame ${i}/${frames}`);
}
ff.stdin.end();

const code = await done;
await browser.close();
if (code !== 0) throw new Error(`FFmpeg gagal dengan kode ${code}`);
console.log('Selesai: out.mp4 (dialog saja, tanpa musik/SFX).');
