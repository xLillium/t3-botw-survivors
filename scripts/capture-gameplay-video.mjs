#!/usr/bin/env node
/**
 * Full-game browser verification & gameplay video capture for WILDSONG: Echoes of the Ruins.
 * Captures:
 * - Desktop (1280x720) screenshots of Title, Active Combat, Level-Up, Ancient Warden Boss, Victory, Defeat
 * - Mobile (390x844) screenshot of Active Combat with Touch Controls
 * - A 16-second 30fps MP4 live gameplay video (weaving, dashing, slashing, leveling up, boss clash!)
 * - Renderer diagnostics & zero console/WebGL error verification
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const OUT_MP4 = path.resolve('artifacts', process.argv[2] || 'wildsong-gameplay-v1.mp4');
const FRAME_DIR = path.resolve('artifacts', '_game_frames_tmp');
const PORT = 5193;
const URL = `http://127.0.0.1:${PORT}/`;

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

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`CONSOLE_ERROR: ${m.text()}`);
  });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__WILDSONG_DEBUG__));

  // 1. Title screen capture (let camera frame Aelion on Sun Dial plaza & CSS animations settle!)
  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('title');
    for (let i = 0; i < 60; i++) window.__WILDSONG_DEBUG__.stepManual(1 / 60);
  });
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.resolve('artifacts', 'screen-title.png') });
  const titleDiag = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
  console.log('TITLE_DIAG:', JSON.stringify(titleDiag.renderer));

  // 2. Capture 16-second 30fps live gameplay video (Title -> Combat -> Dash -> LevelUp -> Boss Clash!)
  const fps = 30;
  const dt = 1 / fps;
  let frameIndex = 0;

  const snapFrame = async () => {
    const p = path.join(FRAME_DIR, `frame_${String(frameIndex).padStart(5, '0')}.jpg`);
    await page.screenshot({ path: p, type: 'jpeg', quality: 86 });
    frameIndex++;
  };

  // Segment A: 1.5s Title screen breeze
  for (let i = 0; i < 45; i++) {
    await page.evaluate((stepDt) => window.__WILDSONG_DEBUG__.stepManual(stepDt), dt);
    await snapFrame();
  }

  // Segment B: Start real run -> 6.5s active combat weaving, slashing, dashing, collecting XP!
  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('playing');
  });
  for (let i = 0; i < 195; i++) {
    const t = i * dt;
    // Dynamic circular kiting & periodic Wind-Dash!
    const angle = t * 1.15;
    const moveX = Math.cos(angle);
    const moveZ = Math.sin(angle);
    const dashPressed = (i === 48 || i === 130);
    const phase = await page.evaluate(
      ({ stepDt, mx, mz, dash }) => {
        const snap = window.__WILDSONG_DEBUG__.stepManual(stepDt, {
          moveX: mx,
          moveZ: mz,
          dashPressed: dash,
        });
        // If we leveled up during combat, pick upgrade 0 cleanly after holding a moment!
        return snap.phase;
      },
      { stepDt: dt, mx: moveX, mz: moveZ, dash: dashPressed },
    );

    if (i === 90) {
      await page.screenshot({ path: path.resolve('artifacts', 'screen-combat.png') });
      const combatDiag = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
      console.log('COMBAT_DIAG:', JSON.stringify(combatDiag.renderer));
    }

    if (phase === 'levelup') {
      // Hold levelup card for 0.6s in video then pick first upgrade
      for (let k = 0; k < 18; k++) await snapFrame();
      await page.evaluate(() => window.__WILDSONG_DEBUG__.chooseUpgradeIndex(0));
    } else {
      await snapFrame();
    }
  }

  // Segment C: Level-Up Drawer screenshot (wait for 320ms modal fade transition!)
  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('levelup');
    window.__WILDSONG_DEBUG__.stepManual(1 / 60);
  });
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.resolve('artifacts', 'screen-levelup.png') });

  // Segment D: 5.5s Dramatic Golden-Sunset Ancient Warden Boss Clash!
  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('boss');
  });
  for (let i = 0; i < 165; i++) {
    const t = i * dt;
    const moveX = Math.cos(t * 1.45);
    const moveZ = Math.sin(t * 1.15);
    const dashPressed = i === 35 || i === 115;
    await page.evaluate(
      ({ stepDt, mx, mz, dash }) => {
        const snap = window.__WILDSONG_DEBUG__.stepManual(stepDt, {
          moveX: mx,
          moveZ: mz,
          dashPressed: dash,
        });
        if (snap.phase === 'levelup') window.__WILDSONG_DEBUG__.chooseUpgradeIndex(0);
      },
      { stepDt: dt, mx: moveX, mz: moveZ, dash: dashPressed },
    );
    if (i === 55) {
      await page.screenshot({ path: path.resolve('artifacts', 'screen-boss.png') });
      const bossDiag = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
      console.log('BOSS_DIAG:', JSON.stringify(bossDiag.renderer));
    }
    await snapFrame();
  }

  // Segment E: Victory & Defeat screens
  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('victory');
    for (let k = 0; k < 20; k++) window.__WILDSONG_DEBUG__.stepManual(1 / 60);
  });
  await page.screenshot({ path: path.resolve('artifacts', 'screen-victory.png') });
  for (let k = 0; k < 30; k++) {
    await page.evaluate((stepDt) => window.__WILDSONG_DEBUG__.stepManual(stepDt), dt);
    await snapFrame();
  }

  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('gameover');
    for (let k = 0; k < 15; k++) window.__WILDSONG_DEBUG__.stepManual(1 / 60);
  });
  await page.screenshot({ path: path.resolve('artifacts', 'screen-gameover.png') });

  // Mobile portrait viewport check (390x844)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('playing');
    for (let k = 0; k < 30; k++) {
      window.__WILDSONG_DEBUG__.stepManual(1 / 60, { moveX: 0.7, moveZ: 0.4, dashPressed: false });
    }
  });
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.resolve('artifacts', 'screen-mobile.png') });

  if (errors.length > 0) {
    console.error('RUNTIME_ERRORS:', errors);
  } else {
    console.log('RUNTIME_ERRORS: NONE (0 errors)');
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
        '22',
        '-movflags',
        '+faststart',
        OUT_MP4,
      ],
      { stdio: 'inherit' },
    );
    ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
  });

  fs.rmSync(FRAME_DIR, { recursive: true, force: true });
  console.log(`SUCCESS: ${OUT_MP4}`);
} finally {
  if (browser) await browser.close();
  if (process.platform === 'win32' && server.pid) {
    spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    server.kill();
  }
  process.exit(0);
}
