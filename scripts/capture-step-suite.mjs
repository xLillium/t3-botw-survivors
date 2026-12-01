#!/usr/bin/env node
/**
 * Deterministic scene + video capture suite for WILDSONG: Echoes of the Ruins.
 * Usage:
 *   node scripts/capture-step-suite.mjs <outSubdir> [--seed=1464421444] [--quality=high|low] [--skip-video]
 *
 * Captures 1280x720 (desktop) and 390x844 (mobile) screenshots for all 8 canonical scenes:
 *   title, early-fight, levelup, swarm-4type, stalker, warden, victory, gameover
 * Plus a 10s 24fps gameplay clip (gameplay-10s.mp4) and metrics.json.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const args = process.argv.slice(2);
const outSubdir = args.find((a) => !a.startsWith('--')) || 'baseline';
const seedArg = args.find((a) => a.startsWith('--seed='));
const SEED = seedArg ? Number(seedArg.split('=')[1]) : 0x57494c44;
const qualityArg = args.find((a) => a.startsWith('--quality='));
const QUALITY = qualityArg ? qualityArg.split('=')[1] : 'high';
const SKIP_VIDEO = args.includes('--skip-video');

const OUT_DIR = path.resolve('artifacts', outSubdir);
const FRAME_DIR = path.join(OUT_DIR, '_frames_tmp');
const PORT = 5194;
const URL = `http://127.0.0.1:${PORT}/`;

fs.mkdirSync(OUT_DIR, { recursive: true });
if (!SKIP_VIDEO) {
  fs.mkdirSync(FRAME_DIR, { recursive: true });
  for (const f of fs.readdirSync(FRAME_DIR)) fs.unlinkSync(path.join(FRAME_DIR, f));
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
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Dev server did not respond at ${url}`);
}

/**
 * Simple deterministic survival steering evaluated inside the page.
 * Keeps Aelion alive through 0:10, 4-type swarm (~1:25), and Stalker (~1:48).
 */
async function advanceDeterministicPlay(page, targetElapsed, stepDt = 1 / 30) {
  return await page.evaluate(
    ({ target, dt }) => {
      const dbg = window.__WILDSONG_DEBUG__;
      let snap = dbg.getSnapshot();
      let safety = 0;
      while (snap.elapsed < target && safety++ < 8000) {
        if (snap.phase === 'levelup') {
          dbg.chooseUpgradeIndex(0);
          snap = dbg.getSnapshot();
          continue;
        }
        if (snap.phase !== 'playing') break;

        const p = snap.player;
        // Repel from nearby enemies + pull gently toward active shrine or origin ring
        let rx = 0;
        let rz = 0;
        let threatDist = 999;
        for (const e of snap.enemies) {
          const dx = p.x - e.x;
          const dz = p.z - e.z;
          const d = Math.hypot(dx, dz) || 0.001;
          if (d < threatDist) threatDist = d;
          if (d < 8.5) {
            const w = (1 / (d * d)) * (e.isBoss ? 5.5 : e.kind === 'lizal' ? 2.2 : 1.0);
            rx += (dx / d) * w;
            rz += (dz / d) * w;
          }
        }
        // Orbit gently around center at radius ~11m so Aelion stays in open meadow
        const distCenter = Math.hypot(p.x, p.z);
        const orbitAngle = Math.atan2(p.z, p.x) + 0.35;
        const tx = Math.cos(orbitAngle) * 11 - p.x;
        const tz = Math.sin(orbitAngle) * 11 - p.z;
        const tLen = Math.hypot(tx, tz) || 1;
        let mx = rx * 2.4 + (tx / tLen) * (distCenter > 16 ? 1.8 : 0.75);
        let mz = rz * 2.4 + (tz / tLen) * (distCenter > 16 ? 1.8 : 0.75);
        const mLen = Math.hypot(mx, mz) || 1;
        mx /= mLen;
        mz /= mLen;

        const dashPressed = threatDist < 2.3 && p.stamina >= 35;
        snap = dbg.stepManual(dt, { moveX: mx, moveZ: mz, dashPressed });
      }
      return {
        elapsed: snap.elapsed,
        phase: snap.phase,
        hp: snap.player.hp,
        level: snap.player.level,
        kills: snap.player.kills,
        enemyCount: snap.enemies.length,
        enemyKinds: [...new Set(snap.enemies.map((e) => e.kind))].sort(),
        activeBoss: snap.activeBoss ? snap.activeBoss.kind : null,
      };
    },
    { target: targetElapsed, dt: stepDt },
  );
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
  try {
    browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
    });
  } catch {
    browser = await chromium.launch({
      channel: 'chromium',
      headless: true,
      args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
    });
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`CONSOLE_ERROR: ${m.text()}`);
  });

  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__WILDSONG_DEBUG__ && window.__THREE_GAME_TEST_HOOKS__));

  // Optional quality level hook if available (Step 2+)
  await page.evaluate((q) => {
    if (window.__WILDSONG_DEBUG__?.setQuality) window.__WILDSONG_DEBUG__.setQuality(q);
  }, QUALITY);

  const metrics = {
    step: outSubdir,
    seed: SEED,
    quality: QUALITY,
    errors: [],
    scenes: {},
  };

  async function captureBothViewports(sceneName, setupFn) {
    const entry = {};
    for (const vp of [
      { key: 'desktop', width: 1280, height: 720 },
      { key: 'mobile', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate((s) => {
        window.__THREE_GAME_TEST_HOOKS__.setPausedForScreenshot(false);
        window.__THREE_GAME_TEST_HOOKS__.hideDebugUi(false);
        window.__THREE_GAME_TEST_HOOKS__.seed(s);
      }, SEED);

      const stateInfo = await setupFn(page);

      // Pause cleanly for deterministic screenshot & let CSS transitions settle
      await page.evaluate(() => {
        window.__THREE_GAME_TEST_HOOKS__.setPausedForScreenshot(true);
      });
      await page.waitForTimeout(380);

      const fileName = `${sceneName}-${vp.key}.png`;
      await page.screenshot({ path: path.join(OUT_DIR, fileName) });

      const diag = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
      entry[vp.key] = {
        file: fileName,
        state: stateInfo,
        heroScreenHeightPx: diag.player.screenHeightPx,
        calls: diag.renderer.calls,
        triangles: diag.renderer.triangles,
        geometries: diag.renderer.geometries,
        textures: diag.renderer.textures,
        seed: diag.seed,
        quality: diag.quality,
      };
      console.log(
        `[${sceneName}][${vp.key}] calls=${diag.renderer.calls} tris=${diag.renderer.triangles} heroH=${diag.player.screenHeightPx}px`,
        stateInfo ? JSON.stringify(stateInfo) : '',
      );
    }
    metrics.scenes[sceneName] = entry;
  }

  // 1. Title
  await captureBothViewports('title', async (p) => {
    return await p.evaluate(() => {
      window.__WILDSONG_DEBUG__.forceState('title');
      for (let i = 0; i < 45; i++) window.__WILDSONG_DEBUG__.stepManual(1 / 60);
      return { phase: window.__WILDSONG_DEBUG__.getSnapshot().phase };
    });
  });

  // 2. Early fight (0:10)
  await captureBothViewports('early-fight', async (p) => {
    await p.evaluate(() => window.__WILDSONG_DEBUG__.forceState('playing'));
    return await advanceDeterministicPlay(p, 10.0, 1 / 30);
  });

  // 3. Level-up cards
  await captureBothViewports('levelup', async (p) => {
    return await p.evaluate(() => {
      window.__WILDSONG_DEBUG__.forceState('levelup');
      window.__WILDSONG_DEBUG__.stepManual(1 / 60);
      return {
        phase: window.__WILDSONG_DEBUG__.getSnapshot().phase,
        choices: window.__WILDSONG_DEBUG__.getSnapshot().upgradeChoices.length,
      };
    });
  });

  // 4. 4-type swarm (chuchu, boko, keese, lizal — wait until all 4 exist around t=82..98s)
  await captureBothViewports('swarm-4type', async (p) => {
    await p.evaluate(() => window.__WILDSONG_DEBUG__.forceState('playing'));
    let info = await advanceDeterministicPlay(p, 82.0, 1 / 30);
    // If any of the 4 types isn't currently alive on screen, advance a few seconds until all 4 appear
    let target = 84.0;
    while (
      info.phase === 'playing' &&
      target <= 103.0 &&
      !['chuchu', 'boko', 'keese', 'lizal'].every((k) => info.enemyKinds.includes(k))
    ) {
      info = await advanceDeterministicPlay(p, target, 1 / 30);
      target += 2.0;
    }
    return info;
  });

  // 5. Ancient Stalker (spawns at t=105s)
  await captureBothViewports('stalker', async (p) => {
    await p.evaluate(() => window.__WILDSONG_DEBUG__.forceState('playing'));
    return await advanceDeterministicPlay(p, 108.5, 1 / 30);
  });

  // 6. Ancient Warden at sunset
  await captureBothViewports('warden', async (p) => {
    await p.evaluate(() => window.__WILDSONG_DEBUG__.forceState('boss'));
    return await p.evaluate(() => {
      const dbg = window.__WILDSONG_DEBUG__;
      let snap = dbg.getSnapshot();
      for (let i = 0; i < 65; i++) {
        const t = i / 30;
        snap = dbg.stepManual(1 / 30, {
          moveX: Math.cos(t * 1.4),
          moveZ: Math.sin(t * 1.1),
          dashPressed: i === 25,
        });
        if (snap.phase === 'levelup') dbg.chooseUpgradeIndex(0);
      }
      return {
        elapsed: snap.elapsed,
        phase: snap.phase,
        enemyCount: snap.enemies.length,
        activeBoss: snap.activeBoss?.kind ?? null,
        sunWarmth: snap.sunWarmth,
      };
    });
  });

  // 7. Victory
  await captureBothViewports('victory', async (p) => {
    return await p.evaluate(() => {
      window.__WILDSONG_DEBUG__.forceState('victory');
      for (let i = 0; i < 20; i++) window.__WILDSONG_DEBUG__.stepManual(1 / 60);
      return { phase: window.__WILDSONG_DEBUG__.getSnapshot().phase };
    });
  });

  // 8. Defeat (gameover)
  await captureBothViewports('gameover', async (p) => {
    return await p.evaluate(() => {
      window.__WILDSONG_DEBUG__.forceState('gameover');
      for (let i = 0; i < 15; i++) window.__WILDSONG_DEBUG__.stepManual(1 / 60);
      return { phase: window.__WILDSONG_DEBUG__.getSnapshot().phase };
    });
  });

  // 9. 10-second 24fps gameplay clip (active combat -> dash -> hits/pickups -> Warden climax snippet)
  if (!SKIP_VIDEO) {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate((s) => {
      window.__THREE_GAME_TEST_HOOKS__.setPausedForScreenshot(false);
      window.__THREE_GAME_TEST_HOOKS__.seed(s);
      window.__WILDSONG_DEBUG__.forceState('playing');
    }, SEED);
    // Warm up to 0:08 so combat & drops are immediately active
    await advanceDeterministicPlay(page, 8.0, 1 / 30);

    const fps = 24;
    const dt = 1 / fps;
    let frameIndex = 0;
    const snapFrame = async () => {
      const fpath = path.join(FRAME_DIR, `frame_${String(frameIndex).padStart(5, '0')}.jpg`);
      await page.screenshot({ path: fpath, type: 'jpeg', quality: 86 });
      frameIndex++;
    };

    // 7s active meadow combat (168 frames @ 24fps)
    for (let i = 0; i < 168; i++) {
      await page.evaluate(
        ({ stepDt, idx }) => {
          const dbg = window.__WILDSONG_DEBUG__;
          let snap = dbg.getSnapshot();
          if (snap.phase === 'levelup') {
            dbg.chooseUpgradeIndex(0);
            snap = dbg.getSnapshot();
          }
          const t = idx * stepDt;
          const dashPressed = idx === 36 || idx === 112;
          dbg.stepManual(stepDt, {
            moveX: Math.cos(t * 1.15),
            moveZ: Math.sin(t * 1.15),
            dashPressed,
          });
        },
        { stepDt: dt, idx: i },
      );
      await snapFrame();
    }

    // 3s Warden sunset combat (72 frames @ 24fps) -> total 240 frames = 10.0s
    await page.evaluate(() => {
      window.__WILDSONG_DEBUG__.forceState('boss');
    });
    for (let i = 0; i < 72; i++) {
      await page.evaluate(
        ({ stepDt, idx }) => {
          const dbg = window.__WILDSONG_DEBUG__;
          let snap = dbg.getSnapshot();
          if (snap.phase === 'levelup') dbg.chooseUpgradeIndex(0);
          const t = idx * stepDt;
          dbg.stepManual(stepDt, {
            moveX: Math.cos(t * 1.45),
            moveZ: Math.sin(t * 1.15),
            dashPressed: idx === 28,
          });
        },
        { stepDt: dt, idx: i },
      );
      await snapFrame();
    }

    const outMp4 = path.join(OUT_DIR, 'gameplay-10s.mp4');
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
          outMp4,
        ],
        { stdio: 'ignore' },
      );
      ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
    });
    fs.rmSync(FRAME_DIR, { recursive: true, force: true });
    metrics.video = 'gameplay-10s.mp4';
    console.log(`VIDEO: ${outMp4} (${frameIndex} frames @ ${fps}fps)`);
  }

  metrics.errors = errors;
  fs.writeFileSync(path.join(OUT_DIR, 'metrics.json'), JSON.stringify(metrics, null, 2));

  if (errors.length > 0) {
    console.error('RUNTIME_ERRORS:', errors);
    process.exitCode = 1;
  } else {
    console.log('RUNTIME_ERRORS: NONE (0 errors)');
  }
} finally {
  if (browser) await browser.close();
  if (process.platform === 'win32' && server.pid) {
    spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    server.kill();
  }
}
