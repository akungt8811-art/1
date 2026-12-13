import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const FPS = 30, SR = 44100;
const html = existsSync('index.html') ? 'index.html' : readdirSync('.').find((f) => f.endsWith('.html'));
if (!html) throw new Error('Tidak ada file .html di root repo');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 720, height: 1280 } });
await page.addInitScript((blur) => {
  window.requestAnimationFrame = () => 0; // matikan loop bawaan, frame diatur skrip
  if (!blur) Object.defineProperty(CanvasRenderingContext2D.prototype, 'filter', { set() {}, get() { return 'none'; } });
}, process.env.BLUR === '1');
page.on('pageerror', (e) => console.error('PAGE ERROR:', e.message));
await page.goto('file://' + path.resolve(html));
await page.waitForFunction(() => window.renderAt, null, { timeout: 60000 });
const info = await page.evaluate(() => ({ TOT, ST, who: BE.map((b) => b[7]), fx: BE.map((b) => b[9]) }));
const { TOT, ST } = info;
console.log(`Durasi ${TOT}s`);

/* ---------- Audio: meniru efek suara di halaman ---------- */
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
  const c = chords[Math.floor(s / 4) % 4];
  tone(s, c[[0, 1, 2, 1][k % 4]] * 2, 0.8, 'sine', 0.045, 1);
}
const pcm = Buffer.alloc(44 + N * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + N * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16);
pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2, 28);
pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(N * 2, 40);
for (let i = 0; i < N; i++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, a[i])) * 32767), 44 + i * 2);
writeFileSync('audio.wav', pcm);
console.log('audio.wav siap');

/* ---------- Video: ambil tiap frame lalu gabung dengan audio ---------- */
const frames = Math.ceil(TOT * FPS);
const ff = spawn('ffmpeg', [
  '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-i', 'audio.wav',
  '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart', '-profile:v', 'high', '-level', '4.0',
  '-af', 'volume=2', '-c:a', 'aac', '-b:a', '160k', '-shortest', 'out.mp4',
], { stdio: ['pipe', 'inherit', 'inherit'] });
ff.stdin.on('error', (e) => console.error('ffmpeg stdin:', e.message));
const done = new Promise((res) => ff.on('close', res));
for (let i = 0; i <= frames; i++) {
  const data = await page.evaluate((s) => { window.renderAt(s); return document.getElementById('c').toDataURL('image/jpeg', 0.95); }, i / FPS);
  const buf = Buffer.from(data.split(',')[1], 'base64');
  if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % 300 === 0) console.log(`frame ${i}/${frames}`);
}
ff.stdin.end();
const code = await done;
await browser.close();
console.log('Selesai: out.mp4, kode ffmpeg', code);
if (code !== 0) process.exit(1);
