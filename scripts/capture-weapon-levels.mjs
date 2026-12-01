#!/usr/bin/env node
/**
 * Per-weapon level-by-level gameplay recording & visual verification harness.
 *
 * Usage:
 *   node scripts/capture-weapon-levels.mjs <weaponId> [seed]
 *
 * Produces in artifacts/weapons/<weaponId>/:
 *   - <weaponId>-levels.mp4          (24fps live recording: Lv1 -> Lv2 -> Lv3 -> Lv4 -> Lv5 -> Evolved)
 *   - lv1.png .. lv5.png, evolved.png (1280x720 peak-action stills for each rank)
 *   - contact-sheet.png              (3x2 side-by-side comparison of all 6 ranks)
 *   - levelup-card.png               (level-up card showing NEW ability one-liners)
 *   - mobile-evolved.png             (390x844 mobile viewport check + draw-call budget)
 *   - report.json                    (draw calls, VFX metrics, blackout & error checks)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { PNG } from 'pngjs';

const WEAPON_ID = process.argv[2] || 'gale_blade';
const SEED = Number(process.argv[3] || 0x57494c44);
const PORT = 5197;
const URL = `http://127.0.0.1:${PORT}/`;

const OUT_DIR = path.resolve('artifacts', 'weapons', WEAPON_ID);
const FRAME_DIR = path.join(OUT_DIR, '_frames_tmp');
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(FRAME_DIR, { recursive: true });
for (const f of fs.readdirSync(FRAME_DIR)) fs.unlinkSync(path.join(FRAME_DIR, f));

const WEAPON_CONFIGS = {
  gale_blade: {
    name: 'Gale Blade',
    evoName: 'Tempest Sever',
    labels: ['Lv1 Base Slash', 'Lv2 Backcut', 'Lv3 Third Beat', 'Lv4 Wind Edge', 'Lv5 Dash Cut', 'Tempest Sever (Evo)'],
    options: (rank) => ({ enemyCount: 24, withElite: rank >= 3, withPots: true }),
    dashFrames: (rank) => (rank === 5 ? [14, 42] : [36]),
    secondsPerRank: 2.8,
  },
  rune_boomerang: {
    name: 'Rune Boomerang',
    evoName: 'Astral Chakram',
    labels: ['Lv1 Base Curve', 'Lv2 Ricochet', 'Lv3 Twin Arc', 'Lv4 Catch & Throw', 'Lv5 Rune Trail', 'Astral Chakram (Evo)'],
    options: () => ({ enemyCount: 24, withElite: true }),
    dashFrames: (rank) => (rank === 6 ? [22, 50] : []),
    secondsPerRank: 3.2,
  },
  spirit_orbs: {
    name: 'Spirit Orbs',
    evoName: 'Sanctuary Ring',
    labels: ['Lv1 Orbit', 'Lv2 Breathing Orbit', 'Lv3 Kindred Threads', 'Lv4 Warding Lights', 'Lv5 Seeker', 'Sanctuary Ring (Evo)'],
    options: (rank) => ({ enemyCount: 20, withElite: rank >= 5, withStalker: rank >= 4 }),
    dashFrames: () => [],
    orbVolleyFrames: (rank) => (rank === 4 ? [14, 48] : rank === 6 ? [12, 42] : []),
    secondsPerRank: 3.4,
  },
  ember_bombs: {
    name: 'Ember Bombs',
    evoName: 'Calamity Meteor',
    labels: ['Lv1 Ember Lob', 'Lv2 Scatter Sparks', 'Lv3 Fuse Chain', 'Lv4 Scorched Earth', 'Lv5 Twin Lob', 'Calamity Meteor (Evo)'],
    options: () => ({ enemyCount: 28, withElite: true, withPots: true }),
    dashFrames: () => [],
    secondsPerRank: 3.4,
  },
  skyfall_arrows: {
    name: 'Skyfall Arrows',
    evoName: 'Divine Barrage',
    labels: ['Lv1 Skyfall', 'Lv2 Marked Prey', 'Lv3 Rain Line', 'Lv4 Shatterfall', 'Lv5 Sky Pin', 'Divine Barrage (Evo)'],
    options: (rank) => ({ enemyCount: 24, withElite: true, withStalker: rank >= 5 }),
    dashFrames: () => [],
    secondsForRank: (rank) => (rank === 3 ? 5.4 : 3.4),
    secondsPerRank: 3.4,
  },
  gale_pulse: {
    name: 'Gale Pulse',
    evoName: 'Zephyr Dominion',
    labels: ['Lv1 Wind Ring', 'Lv2 Echo Ring', 'Lv3 Updraft', 'Lv4 Return to Sender', 'Lv5 Second Wind', 'Zephyr Dominion (Evo)'],
    options: (rank) => ({ enemyCount: 26, withElite: true, withStalker: rank >= 4 }),
    dashFrames: () => [],
    orbVolleyFrames: (rank) => (rank === 4 || rank === 6 ? [8, 44] : []),
    secondsPerRank: 3.6,
  },
};

const cfg = WEAPON_CONFIGS[WEAPON_ID];
if (!cfg) {
  console.error(`Unknown weaponId: ${WEAPON_ID}`);
  process.exit(1);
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

function analyzePng(filePath) {
  const png = PNG.sync.read(fs.readFileSync(filePath));
  let sumLuma = 0;
  let blackPixels = 0;
  let samples = 0;
  const stride = Math.max(1, Math.floor((png.width * png.height) / 8192));
  for (let i = 0; i < png.width * png.height; i += stride) {
    const o = i * 4;
    const luma = 0.2126 * png.data[o] + 0.7152 * png.data[o + 1] + 0.0722 * png.data[o + 2];
    sumLuma += luma;
    if (luma < 4) blackPixels++;
    samples++;
  }
  const meanLuma = +(sumLuma / samples).toFixed(1);
  const blackShare = +(blackPixels / samples).toFixed(3);
  return { meanLuma, blackShare, blackoutSuspected: meanLuma < 8 || blackShare > 0.92 };
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', args, { stdio: 'ignore' });
    ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
  });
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
      channel: 'chromium',
      headless: true,
      args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
    });
  } catch {
    browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist'],
    });
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  const warnings = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`CONSOLE_ERROR: ${m.text()}`);
    if (m.type() === 'warning' && /webgl|feedback|gl_|invalid_operation/i.test(m.text())) {
      warnings.push(`WEBGL_WARN: ${m.text()}`);
    }
  });

  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__WILDSONG_DEBUG__ && window.__THREE_GAME_TEST_HOOKS__));

  const fps = 24;
  const dt = 1 / fps;
  let frameIndex = 0;
  let peakDesktopCalls = 0;
  const ranksReport = [];
  const stillPaths = [];

  for (let rank = 1; rank <= 6; rank++) {
    const evolved = rank === 6;
    const level = evolved ? 5 : rank;
    const label = cfg.labels[rank - 1];
    const slug = evolved ? 'evolved' : `lv${rank}`;
    const opts = { ...cfg.options(rank), bannerText: label };
    const dashes = cfg.dashFrames(rank);
    const orbVolleys = cfg.orbVolleyFrames ? cfg.orbVolleyFrames(rank) : [];

    await page.evaluate(
      ({ seed, weaponId, level, evolved, opts }) => {
        window.__THREE_GAME_TEST_HOOKS__.seed(seed);
        window.__WILDSONG_DEBUG__.forceWeaponTest(weaponId, level, evolved, opts);
      },
      { seed: SEED + rank * 37, weaponId: WEAPON_ID, level, evolved, opts },
    );

    const sec = cfg.secondsForRank ? cfg.secondsForRank(rank) : cfg.secondsPerRank;
    const totalFrames = Math.round(sec * fps);
    let bestScore = -1;
    let bestFramePath = null;
    let rankPeakCalls = 0;
    let totalDamage = 0;
    let eventCounts = {};

    for (let i = 0; i < totalFrames; i++) {
      const t = i * dt;
      const dashNow = dashes.includes(i);
      const spawnOrbs = orbVolleys.includes(i);
      const info = await page.evaluate(
        ({ stepDt, time, dash, volley }) => {
          const dbg = window.__WILDSONG_DEBUG__;
          if (volley) dbg.spawnTestEnemyOrbs(10);
          const snap = dbg.stepManual(stepDt, {
            moveX: Math.cos(time * 1.35) * 0.85,
            moveZ: Math.sin(time * 1.05) * 0.85,
            dashPressed: dash,
          });
          const diag = window.__THREE_GAME_DIAGNOSTICS__;
          return {
            calls: diag.renderer.calls,
            activeEffects: diag.vfx?.activeEffects ?? 0,
            activeParticles: diag.vfx?.activeParticles ?? 0,
            activeTrails: diag.vfx?.activeTrails ?? 0,
            activeArcs: diag.vfx?.activeArcs ?? 0,
            projs: snap.projectiles.length,
            events: snap.events.map((e) => e.type),
            damage: snap.weapons[0]?.totalDamage ?? 0,
          };
        },
        { stepDt: dt, time: t, dash: dashNow, volley: spawnOrbs },
      );

      rankPeakCalls = Math.max(rankPeakCalls, info.calls);
      peakDesktopCalls = Math.max(peakDesktopCalls, info.calls);
      totalDamage = info.damage;
      for (const ev of info.events) eventCounts[ev] = (eventCounts[ev] ?? 0) + 1;

      const framePath = path.join(FRAME_DIR, `frame_${String(frameIndex).padStart(5, '0')}.jpg`);
      await page.screenshot({ path: framePath, type: 'jpeg', quality: 86 });
      frameIndex++;

      // Pick the most visually active mid-clip moment (after the first 10 frames) for the rank still
      const activityScore = info.activeEffects * 3 + info.activeParticles * 0.25 + info.activeTrails * 6 + info.activeArcs * 5 + info.projs * 4;
      if (i >= 10 && i < totalFrames - 4 && activityScore > bestScore) {
        bestScore = activityScore;
        bestFramePath = framePath;
      }
    }

    // Save high-res PNG still by re-running or converting best frame; also capture a clean PNG at current frame if needed
    const stillOut = path.join(OUT_DIR, `${slug}.png`);
    if (bestFramePath) {
      await runFfmpeg(['-y', '-i', bestFramePath, stillOut]);
    } else {
      await page.screenshot({ path: stillOut });
    }
    const pixels = analyzePng(stillOut);
    stillPaths.push(stillOut);
    ranksReport.push({
      rank: slug,
      label,
      peakCalls: rankPeakCalls,
      totalDamage,
      eventCounts,
      pixels,
    });
    console.log(
      `[${WEAPON_ID}:${slug}] calls<=${rankPeakCalls} dmg=${totalDamage} luma=${pixels.meanLuma} blackout=${pixels.blackoutSuspected} events=${JSON.stringify(eventCounts)}`,
    );
  }

  // Level-up card capture (shows Lv1->Lv2 + preview cards, and Evolution card)
  await page.evaluate(({ seed, weaponId }) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(seed);
    window.__WILDSONG_DEBUG__.forceWeaponLevelUp(weaponId, 1, false);
  }, { seed: SEED, weaponId: WEAPON_ID });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(OUT_DIR, 'levelup-card.png') });

  await page.evaluate(({ seed, weaponId }) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(seed);
    window.__WILDSONG_DEBUG__.forceWeaponLevelUp(weaponId, 5, true);
  }, { seed: SEED, weaponId: WEAPON_ID });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(OUT_DIR, 'levelup-evo-card.png') });

  // Mobile 390x844 evolved combat check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(({ seed, weaponId, opts }) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(seed);
    window.__WILDSONG_DEBUG__.forceWeaponTest(weaponId, 5, true, opts);
    for (let i = 0; i < 36; i++) {
      const t = i / 24;
      window.__WILDSONG_DEBUG__.stepManual(1 / 24, {
        moveX: Math.cos(t * 1.2) * 0.8,
        moveZ: Math.sin(t * 1.0) * 0.8,
        dashPressed: i === 16,
      });
    }
  }, { seed: SEED + 99, weaponId: WEAPON_ID, opts: cfg.options(6) });
  await page.waitForTimeout(200);
  const mobilePath = path.join(OUT_DIR, 'mobile-evolved.png');
  await page.screenshot({ path: mobilePath });
  const mobileDiag = await page.evaluate(() => structuredClone(window.__THREE_GAME_DIAGNOSTICS__));
  const mobilePixels = analyzePng(mobilePath);

  // Encode 24fps MP4
  const outMp4 = path.join(OUT_DIR, `${WEAPON_ID}-levels.mp4`);
  await runFfmpeg([
    '-y',
    '-framerate', String(fps),
    '-i', path.join(FRAME_DIR, 'frame_%05d.jpg'),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-crf', '22',
    '-movflags', '+faststart',
    outMp4,
  ]);

  // Build 3x2 contact sheet PNG of all 6 ranks
  const sheetPath = path.join(OUT_DIR, 'contact-sheet.png');
  await runFfmpeg([
    '-y',
    ...stillPaths.flatMap((p) => ['-i', p]),
    '-filter_complex',
    '[0:v]scale=640:360[v0];[1:v]scale=640:360[v1];[2:v]scale=640:360[v2];[3:v]scale=640:360[v3];[4:v]scale=640:360[v4];[5:v]scale=640:360[v5];[v0][v1][v2]hstack=inputs=3[top];[v3][v4][v5]hstack=inputs=3[bot];[top][bot]vstack=inputs=2[out]',
    '-map', '[out]',
    sheetPath,
  ]);

  fs.rmSync(FRAME_DIR, { recursive: true, force: true });

  const report = {
    weaponId: WEAPON_ID,
    seed: SEED,
    peakDesktopCalls,
    mobileCalls: mobileDiag.renderer.calls,
    desktopBudgetOk: peakDesktopCalls <= 300,
    mobileBudgetOk: mobileDiag.renderer.calls <= 150,
    anyBlackout: ranksReport.some((r) => r.pixels.blackoutSuspected) || mobilePixels.blackoutSuspected,
    errors,
    warnings,
    ranks: ranksReport,
    video: outMp4,
    contactSheet: sheetPath,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  console.log('\n=== WEAPON CAPTURE SUMMARY ===');
  console.log(JSON.stringify({
    weaponId: WEAPON_ID,
    peakDesktopCalls,
    mobileCalls: mobileDiag.renderer.calls,
    desktopBudgetOk: report.desktopBudgetOk,
    mobileBudgetOk: report.mobileBudgetOk,
    anyBlackout: report.anyBlackout,
    errorsCount: errors.length,
    warningsCount: warnings.length,
    video: outMp4,
    contactSheet: sheetPath,
  }, null, 2));

  if (!report.desktopBudgetOk || !report.mobileBudgetOk || report.anyBlackout || errors.length > 0 || warnings.length > 0) {
    console.error('WEAPON CAPTURE FAILED:', { errors, warnings });
    process.exitCode = 1;
  }
} finally {
  if (browser) await browser.close();
  if (process.platform === 'win32' && server.pid) {
    spawn('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    server.kill();
  }
}
