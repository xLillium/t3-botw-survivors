#!/usr/bin/env node
/**
 * Fast portrait (and optional per-clip) capture of Aelion in the Hero Showcase.
 *
 *   node scripts/capture-hero-portraits.mjs [tag] [--clips]
 *
 * - Default tag: `current`. Output: artifacts/hero-portraits/ (git-ignored).
 * - Always captures six UI-hidden 900x900 idle portraits:
 *   <tag>-face.png, <tag>-face-front.png, <tag>-face-side.png,
 *   <tag>-bust.png, <tag>-full.png, <tag>-back.png
 * - `--clips` also captures one mid-action frame per showcase clip into
 *   artifacts/hero-portraits/<tag>-clips/<clip>.png for visual clipping/stretch audits.
 * - Prints a JSON summary (rendererInfo, saved files, errors); exits non-zero on any
 *   console error or page error.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const args = process.argv.slice(2);
const withClips = args.includes('--clips');
const tag = args.find((a) => !a.startsWith('--')) || 'current';
const OUT_DIR = path.resolve('artifacts', 'hero-portraits');
const CLIPS_DIR = path.join(OUT_DIR, `${tag}-clips`);
const PORT = 5193;
const URL = `http://127.0.0.1:${PORT}/?showcase=hero`;
const SIZE = 900;

const PORTRAITS = [
  { preset: 'face', file: `${tag}-face.png` },
  { preset: 'face_front', file: `${tag}-face-front.png` },
  { preset: 'face_side', file: `${tag}-face-side.png` },
  { preset: 'bust', file: `${tag}-bust.png` },
  { preset: 'full', file: `${tag}-full.png` },
  { preset: 'back', file: `${tag}-back.png` },
];

// Representative peak-action time (seconds into each clip) so every clip can be audited.
const CLIP_PEAK_TIMES = {
  idle: 1.2,
  walk: 0.55,
  run: 0.45,
  sprint_turn: 0.65,
  dash: 0.35,
  slash_left: 0.28,
  slash_right: 0.28,
  spin_attack: 0.4,
  cast: 0.36,
  hurt: 0.16,
  levelup: 0.55,
  victory: 1.2,
  defeat: 1.5,
};
// Wider 3/4 full-body look that keeps lunges, spins and jumps inside the frame.
const CLIP_LOOK = { yaw: 0.45, elev: 1.4, dist: 4.7, targetY: 1.05, fov: 36 };

async function waitForServer(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Dev server did not respond at ${url}`);
}

function killServer(server) {
  return new Promise((resolve) => {
    if (!server.pid || server.exitCode !== null) return resolve();
    if (process.platform === 'win32') {
      const k = spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      k.on('exit', () => resolve());
      k.on('error', () => resolve());
    } else {
      server.once('exit', () => resolve());
      server.kill();
      setTimeout(resolve, 2000);
    }
  });
}

fs.mkdirSync(OUT_DIR, { recursive: true });
if (withClips) fs.mkdirSync(CLIPS_DIR, { recursive: true });

const server = spawn(
  process.platform === 'win32' ? 'cmd.exe' : 'npx',
  process.platform === 'win32'
    ? ['/c', 'npx', 'vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort']
    : ['vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { stdio: 'pipe' },
);

const errors = [];
const saved = [];
let rendererInfo = null;
let fatal = null;
let browser;
try {
  await waitForServer(URL);
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__HERO_SHOWCASE__));

  // --- Idle portraits -------------------------------------------------------------------
  await page.evaluate(() => {
    const h = window.__HERO_SHOWCASE__;
    h.setClip('idle', 0.35);
    for (let k = 0; k < 10; k++) h.step(1 / 60);
    h.setUiVisible(false);
  });
  for (const p of PORTRAITS) {
    await page.evaluate((preset) => {
      const h = window.__HERO_SHOWCASE__;
      h.setCameraPreset(preset);
      h.step(1 / 60);
      h.step(1 / 60);
    }, p.preset);
    const file = path.join(OUT_DIR, p.file);
    await page.screenshot({ path: file });
    saved.push(file);
  }
  rendererInfo = await page.evaluate(() => window.__HERO_SHOWCASE__.getRendererInfo());

  // --- Per-clip mid-action frames -------------------------------------------------------
  if (withClips) {
    const clips = await page.evaluate(() => window.__HERO_SHOWCASE__.getClips().map((c) => c.id));
    for (const clip of clips) {
      const peak = CLIP_PEAK_TIMES[clip] ?? 0.5;
      await page.evaluate(
        ({ clip: id, peakTime, look }) => {
          const h = window.__HERO_SHOWCASE__;
          h.setClip(id, 0);
          h.setCameraLook(look.yaw, look.elev, look.dist, look.targetY, look.fov);
          const steps = Math.max(1, Math.round(peakTime * 60));
          for (let k = 0; k < steps; k++) h.step(1 / 60);
        },
        { clip, peakTime: peak, look: CLIP_LOOK },
      );
      const file = path.join(CLIPS_DIR, `${clip}.png`);
      await page.screenshot({ path: file });
      saved.push(file);
    }
  }
} catch (err) {
  fatal = String(err?.stack ?? err);
} finally {
  if (browser) await browser.close().catch(() => {});
  await killServer(server);
}

const summary = { tag, withClips, rendererInfo, saved, errors, fatal };
console.log(JSON.stringify(summary, null, 2));
process.exit(fatal || errors.length > 0 ? 1 : 0);
