import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const FPS = 30, SR = 44100;
const html = existsSync('index.html') ? 'index.html' : readdirSync('.').find((f) => f.endsWith('.html'));
if (!html) throw new Error('Tidak ada file .html di root repo');
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 720, height: 1280 } });
await page.addInitScript((blur) => {
  window.requestAnimationFrame = () => 0;
  if (!blur) Object.defineProperty(CanvasRenderingContext2D.prototype, 'filter', { set() {}, get() { return 'none'; } });
}, process.env.BLUR === '1');
page.on('pageerror', (e) => console.error('PAGE ERROR:', e.message));
await page.goto('file://' + path.resolve(html));
await page.waitForFunction(() => window.renderAt, null, { timeout: 60000 });

// Ambil dialog dari data adegan HTML, lalu buat voice-over per adegan.
const scenes = await page.evaluate(() => BE.map((b) => ({ duration: b[0], speaker: b[7], text: b[8] || '' })));
writeFileSync('scenes.json', JSON.stringify(scenes, null, 2));
console.log(`Membuat voice-over untuk ${scenes.filter(s => s.text && s.speaker).length} dialog...`);
execFileSync('python', ['generate_voice.py', 'scenes.json'], { stdio: 'inherit' });
const manifest = JSON.parse(readFileSync('voice_manifest.json', 'utf8'));

// Panjangkan adegan bila dialog lebih panjang dari durasi awal agar tidak terpotong.
const durations = scenes.map((s, i) => Math.max(s.duration, (manifest[i]?.duration || 0) + (manifest[i]?.duration ? 0.45 : 0)));
await page.evaluate((ds) => {
  for (let i = 0; i < BE.length; i++) BE[i][0] = ds[i];
  ST.length = 0; TOT = 0;
  BE.forEach(b => { ST.push(TOT); TOT += b[0]; });
  window.TOT_ = TOT;
}, durations);
const info = await page.evaluate(() => ({ TOT, ST, who: BE.map(b => b[7]), fx: BE.map(b => b[9]) }));
const { TOT, ST } = info;
console.log(`Durasi akhir ${TOT.toFixed(1)} detik`);

// Buat musik dan efek suara dasar.
const N = Math.ceil((TOT + 1) * SR), a = new Float32Array(N);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function tone(t0, f, d, type, v, ratio = 0.6) {
  const s0 = Math.floor(t0 * SR), n = Math.floor(d * SR); let ph = 0;
  for (let i = 0; i < n && s0 + i < N; i++) {
    const x = i / n; ph += (f * Math.pow(ratio, x)) / SR; const p = ph % 1;
    const w = type === 'square' ? (p < 0.5 ? 1 : -1) : type === 'sawtooth' ? 2 * p - 1 : type === 'triangle' ? 4 * Math.abs(p - 0.5) - 1 : Math.sin(2 * Math.PI * p);
    a[s0 + i] += w * v * Math.pow(0.001 / v, x);
  }
}
const beatAt = (s) => { let i = 0; while (i < ST.length - 1 && s >= ST[i + 1]) i++; return i; };
info.fx.forEach((f, i) => {
  const t0 = ST[i], end = i + 1 < ST.length ? ST[i + 1] : TOT;
  if (f.includes('broken') && !f.includes('broken2')) tone(t0, 300, 0.25, 'sawtooth', 0.18);
  if (f.includes('boom')) tone(t0, 70, 0.5, 'sawtooth', 0.3);
  if (f.includes('stamp')) tone(t0 + 0.3, 160, 0.2, 'square', 0.12);
  if (f.includes('heart')) tone(t0, 90, 0.15, 'sine', 0.3);
  if (f.includes('sadtone')) [330, 311, 294, 220].forEach((q, j) => tone(t0 + j * 0.35, q, j > 2 ? 0.6 : 0.3, 'sawtooth', 0.1));
  if (f.includes('rain')) for (let s = Math.floor(t0 * SR); s < Math.min(N, end * SR); s++) a[s] += (rnd() * 2 - 1) * 0.03;
});
for (let s = 0.3; s < TOT; s += 0.13) {
  const w = info.who[beatAt(s)];
  if (w && w !== 'Narator') tone(s, 200 + rnd() * 220, 0.05, 'square', 0.03);
}
const chords = [[261.6, 329.6, 392], [196, 246.9, 392], [220, 261.6, 329.6], [174.6, 220, 349.2]];
for (let s = 0, k = 0; s < TOT; s += 0.5, k++) {
  const c = chords[Math.floor(s / 4) % 4]; tone(s, c[[0, 1, 2, 1][k % 4]] * 2, 0.8, 'sine', 0.045, 1);
}
const pcm = Buffer.alloc(44 + N * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + N * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16);
pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2, 28);
pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(N * 2, 40);
for (let i = 0; i < N; i++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, a[i])) * 32767), 44 + i * 2);
writeFileSync('audio.wav', pcm);

// Campur semua dialog ke audio dasar dengan posisi sesuai awal adegan.
const voiced = manifest.filter(x => x.file && x.duration > 0);
const mixArgs = ['-y', '-i', 'audio.wav'];
for (const v of voiced) mixArgs.push('-i', v.file);
const filters = [];
const labels = ['[0:a]'];
voiced.forEach((v, j) => {
  const delay = Math.round(ST[v.index] * 1000);
  filters.push(`[${j + 1}:a]aresample=${SR},adelay=${delay}|${delay},volume=1.35[v${j}]`);
  labels.push(`[v${j}]`);
});
filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[out]`);
mixArgs.push('-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', 'final_audio.wav');
execFileSync('ffmpeg', mixArgs, { stdio: 'inherit' });

// Render frame animasi dan gabungkan dengan audio final.
const frames = Math.ceil(TOT * FPS);
const ff = spawn('ffmpeg', ['-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-i', 'final_audio.wav',
  '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '18',
  '-movflags', '+faststart', '-profile:v', 'high', '-level', '4.0', '-c:a', 'aac', '-b:a', '192k', '-shortest', 'out.mp4'],
  { stdio: ['pipe', 'inherit', 'inherit'] });
ff.stdin.on('error', (e) => console.error('ffmpeg stdin:', e.message));
const done = new Promise((res) => ff.on('close', res));
for (let i = 0; i <= frames; i++) {
  const data = await page.evaluate((s) => { window.renderAt(s); return document.getElementById('c').toDataURL('image/jpeg', 0.95); }, i / FPS);
  const buf = Buffer.from(data.split(',')[1], 'base64');
  if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % 300 === 0) console.log(`frame ${i}/${frames}`);
}
ff.stdin.end();
const code = await done; await browser.close();
console.log('Selesai: out.mp4, kode ffmpeg', code);
if (code !== 0) process.exit(1);
