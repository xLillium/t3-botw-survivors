#!/usr/bin/env node
/**
 * Captures a crisp 30fps MP4 video of Aelion's full rigged animation suite
 * using Playwright + Vite dev server + ffmpeg, so we can watch the actual
 * rendered video frames and fix any anatomical, clipping, or motion issues.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const OUT_NAME = process.argv[2] || 'hero-showcase-v1.mp4';
const OUT_MP4 = path.resolve('artifacts', OUT_NAME);
const FRAME_DIR = path.resolve('artifacts', '_hero_frames_tmp');
const PORT = 5192;
const URL = `http://127.0.0.1:${PORT}/?showcase=hero`;

fs.mkdirSync(FRAME_DIR, { recursive: true });
for (const f of fs.readdirSync(FRAME_DIR)) {
  fs.unlinkSync(path.join(FRAME_DIR, f));
}

async function waitForServer(url, timeoutMs = 20000) {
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

const server = spawn(
  process.platform === 'win32' ? 'cmd.exe' : 'npx',
  process.platform === 'win32'
    ? ['/c', 'npx', 'vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort']
    : ['vite', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { stdio: 'pipe' },
);

let browser;
try {
  await waitForServer(URL);
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__HERO_SHOWCASE__));

  // Capture every signature clip with deterministic 30fps stepping & varied heroic camera angles!
  const segments = [
    { clip: 'idle', seconds: 2.0, yawStart: -0.45, yawEnd: 0.65, elev: 1.48, dist: 3.6 },
    { clip: 'walk', seconds: 1.6, yawStart: 0.85, yawEnd: 1.35, elev: 1.32, dist: 4.1 },
    { clip: 'run', seconds: 1.8, yawStart: 0.65, yawEnd: 1.35, elev: 1.32, dist: 4.1 },
    { clip: 'sprint_turn', seconds: 1.8, yawStart: 0.25, yawEnd: 0.55, elev: 1.45, dist: 4.1 },
    { clip: 'dash', seconds: 1.6, yawStart: 0.95, yawEnd: 1.15, elev: 1.35, dist: 4.2 },
    { clip: 'slash_left', seconds: 1.4, yawStart: 0.35, yawEnd: 0.55, elev: 1.45, dist: 4.2 },
    { clip: 'slash_right', seconds: 1.4, yawStart: -0.35, yawEnd: -0.15, elev: 1.45, dist: 4.2 },
    { clip: 'spin_attack', seconds: 1.8, yawStart: 0.4, yawEnd: 0.9, elev: 1.75, dist: 4.4 },
    { clip: 'cast', seconds: 1.4, yawStart: 0.3, yawEnd: 0.5, elev: 1.45, dist: 3.9 },
    { clip: 'hurt', seconds: 1.0, yawStart: 0.35, yawEnd: 0.45, elev: 1.42, dist: 3.9 },
    { clip: 'levelup', seconds: 1.4, yawStart: -0.25, yawEnd: 0.35, elev: 1.48, dist: 4.1 },
    { clip: 'victory', seconds: 1.6, yawStart: -0.3, yawEnd: 0.4, elev: 1.48, dist: 3.7 },
    { clip: 'defeat', seconds: 1.2, yawStart: 0.45, yawEnd: 0.65, elev: 1.25, dist: 3.7 },
  ];

  const fps = 30;
  const dt = 1 / fps;
  let frameIndex = 0;

  for (const seg of segments) {
    const totalFrames = Math.round(seg.seconds * fps);
    await page.evaluate(
      ({ clip, yaw, elev, dist }) => {
        window.__HERO_SHOWCASE__.setClip(clip, 0);
        window.__HERO_SHOWCASE__.setCameraAngle(yaw, elev, dist);
        // Settle initial blend slightly
        for (let k = 0; k < 4; k++) window.__HERO_SHOWCASE__.step(1 / 60);
      },
      { clip: seg.clip, yaw: seg.yawStart, elev: seg.elev, dist: seg.dist },
    );

    for (let f = 0; f < totalFrames; f++) {
      const t = totalFrames > 1 ? f / (totalFrames - 1) : 0;
      const yaw = seg.yawStart + (seg.yawEnd - seg.yawStart) * t;
      await page.evaluate(
        ({ yawVal, elev, dist, stepDt }) => {
          window.__HERO_SHOWCASE__.setCameraAngle(yawVal, elev, dist);
          window.__HERO_SHOWCASE__.step(stepDt);
        },
        { yawVal: yaw, elev: seg.elev, dist: seg.dist, stepDt: dt },
      );

      const framePath = path.join(FRAME_DIR, `frame_${String(frameIndex).padStart(5, '0')}.jpg`);
      await page.screenshot({ path: framePath, type: 'jpeg', quality: 88 });
      frameIndex++;
    }
  }

  // Also capture 3 high-res close-up turnaround stills (front 3/4, side, back) for pixel inspection!
  const stills = [
    { name: 'hero-front-34.png', yaw: 0.32, elev: 1.45, dist: 3.15 },
    { name: 'hero-side.png', yaw: Math.PI * 0.5, elev: 1.38, dist: 3.25 },
    { name: 'hero-back.png', yaw: Math.PI - 0.25, elev: 1.45, dist: 3.25 },
  ];
  await page.evaluate(() => {
    window.__HERO_SHOWCASE__.setClip('idle', 0.4);
    for (let k = 0; k < 12; k++) window.__HERO_SHOWCASE__.step(1 / 60);
  });
  for (const st of stills) {
    await page.evaluate(
      ({ yaw, elev, dist }) => {
        window.__HERO_SHOWCASE__.setCameraAngle(yaw, elev, dist);
        window.__HERO_SHOWCASE__.step(1 / 60);
      },
      st,
    );
    await page.screenshot({ path: path.resolve('artifacts', st.name) });
  }

  // Portrait-preset stills (UI hidden) share the framing used by capture-hero-portraits.mjs.
  await page.evaluate(() => window.__HERO_SHOWCASE__.setUiVisible(false));
  for (const preset of ['face', 'bust', 'full']) {
    await page.evaluate((p) => {
      window.__HERO_SHOWCASE__.setCameraPreset(p);
      window.__HERO_SHOWCASE__.step(1 / 60);
    }, preset);
    await page.screenshot({ path: path.resolve('artifacts', `hero-preset-${preset}.png`) });
  }
  await page.evaluate(() => window.__HERO_SHOWCASE__.setUiVisible(true));

  if (errors.length > 0) {
    console.error('CONSOLE_ERRORS:', errors);
  }

  console.log(`Captured ${frameIndex} frames. Encoding ${OUT_MP4}...`);

  await new Promise((resolve, reject) => {
    const ff = spawn(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        String(fps),
        '-i',
        path.join(FRAME_DIR, 'frame_%05d.jpg'),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '21',
        '-movflags',
        '+faststart',
        OUT_MP4,
      ],
      { stdio: 'inherit' },
    );
    ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
  });

  // Clean temporary frame JPEGs
  fs.rmSync(FRAME_DIR, { recursive: true, force: true });
  console.log(`SUCCESS: ${OUT_MP4}`);
} finally {
  if (browser) await browser.close();
  if (process.platform === 'win32' && server.pid) {
    await new Promise((resolve) => {
      const k = spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      k.on('exit', () => resolve());
      k.on('error', () => resolve());
    });
  } else {
    server.kill();
  }
  process.exit(0);
}
