#!/usr/bin/env node
/**
 * AAA VFX Motion Verification Harness for WILDSONG: Echoes of the Ruins.
 *
 * Verifies in real GPU Chromium (channel: 'chromium' / 'chrome'):
 *  1. Idle vs Peak renderer & VFX diagnostics (draw calls, tris, textures, zero stuck lights/optics)
 *  2. Base 6-weapon arsenal + Evolved 6-weapon arsenal + Warden climax motion sequences
 *     capturing Anticipation -> Impact Climax -> Sustained Payload -> Cooling Aftermath
 *  3. Bloom ON vs Bloom OFF silhouette readability comparison at climax
 *  4. Desktop (1280x720, Depth Pass ON) vs Mobile (390x844, Depth Pass fallback OFF)
 *  5. Quality toggle (high -> low -> high) preserving shared depth uniforms
 *  6. Reduced-motion compliance (zero optical flashes / impact frames)
 *  7. Zero console/page/WebGL errors & zero NaN blackout frames (PNG luminance/variance check)
 *  8. 24fps MP4 motion clip in artifacts/vfx-verification/vfx-motion-verify.mp4
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { PNG } from 'pngjs';

const OUT_DIR = path.resolve('artifacts', 'vfx-verification');
const FRAME_DIR = path.join(OUT_DIR, '_frames_tmp');
const PORT = 5196;
const URL = `http://127.0.0.1:${PORT}/`;
const SEED = 0x57494c44;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(FRAME_DIR, { recursive: true });
for (const f of fs.readdirSync(FRAME_DIR)) fs.unlinkSync(path.join(FRAME_DIR, f));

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
  let brightPixels = 0;
  let samples = 0;
  const stride = Math.max(1, Math.floor((png.width * png.height) / 8192));
  for (let i = 0; i < png.width * png.height; i += stride) {
    const o = i * 4;
    const luma = 0.2126 * png.data[o] + 0.7152 * png.data[o + 1] + 0.0722 * png.data[o + 2];
    sumLuma += luma;
    if (luma < 4) blackPixels++;
    if (luma > 235) brightPixels++;
    samples++;
  }
  const meanLuma = +(sumLuma / samples).toFixed(1);
  const blackShare = +(blackPixels / samples).toFixed(3);
  const brightShare = +(brightPixels / samples).toFixed(3);
  return {
    width: png.width,
    height: png.height,
    meanLuma,
    blackShare,
    brightShare,
    blackoutSuspected: meanLuma < 8 || blackShare > 0.92,
  };
}

function comparePngs(pathA, pathB, threshold = 6) {
  const a = PNG.sync.read(fs.readFileSync(pathA));
  const b = PNG.sync.read(fs.readFileSync(pathB));
  if (a.width !== b.width || a.height !== b.height) return { diffShare: 1, meanDelta: 255 };
  let diffPixels = 0;
  let sumDelta = 0;
  const total = a.width * a.height;
  const stride = Math.max(1, Math.floor(total / 32768));
  let samples = 0;
  for (let i = 0; i < total; i += stride) {
    const o = i * 4;
    const d = Math.max(
      Math.abs(a.data[o] - b.data[o]),
      Math.abs(a.data[o + 1] - b.data[o + 1]),
      Math.abs(a.data[o + 2] - b.data[o + 2]),
    );
    if (d >= threshold) diffPixels++;
    sumDelta += d;
    samples++;
  }
  return {
    diffShare: +(diffPixels / samples).toFixed(4),
    meanDelta: +(sumDelta / samples).toFixed(2),
  };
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

  const gpuInfo = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl');
    if (!gl) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      webgl2: typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext,
    };
  });

  const report = {
    seed: SEED,
    gpu: gpuInfo,
    checks: {},
    captures: {},
    errors,
    webglWarnings: warnings,
  };

  // Helper to take a named screenshot + diagnostics + blackout check
  async function snapNamed(name) {
    const filePath = path.join(OUT_DIR, `${name}.png`);
    await page.screenshot({ path: filePath });
    const diag = await page.evaluate(() => structuredClone(window.__THREE_GAME_DIAGNOSTICS__));
    const pixels = analyzePng(filePath);
    report.captures[name] = {
      file: `${name}.png`,
      calls: diag.renderer.calls,
      triangles: diag.renderer.triangles,
      geometries: diag.renderer.geometries,
      textures: diag.renderer.textures,
      vfx: diag.vfx,
      pixels,
    };
    console.log(
      `[${name}] calls=${diag.renderer.calls} tris=${diag.renderer.triangles} tex=${diag.renderer.textures} ` +
      `depth=${diag.vfx?.depthPassActive} bloom=${diag.vfx?.bloomEnabled} ` +
      `fx=${diag.vfx?.activeEffects} parts=${diag.vfx?.activeParticles} trails=${diag.vfx?.activeTrails} arcs=${diag.vfx?.activeArcs} lights=${diag.vfx?.activeLights} ` +
      `luma=${pixels.meanLuma} blackout=${pixels.blackoutSuspected}`,
    );
    return report.captures[name];
  }

  // 1. Idle baseline on Title (verify 0 active VFX particles/lights/optics, depth pass ON)
  await page.evaluate((s) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(s);
    window.__WILDSONG_DEBUG__.forceState('title');
    for (let i = 0; i < 30; i++) window.__WILDSONG_DEBUG__.stepManual(1 / 60);
  }, SEED);
  const idleCap = await snapNamed('01-idle-title');
  report.checks.idleClean =
    idleCap.vfx.activeParticles === 0 &&
    idleCap.vfx.activeEffects === 0 &&
    idleCap.vfx.activeLights === 0 &&
    idleCap.vfx.opticalActive === false &&
    idleCap.vfx.depthPassActive === true;

  // 2. Full 6-weapon BASE arsenal motion capture (Anticipation -> Impact -> Sustained -> Aftermath)
  const fps = 24;
  const dt = 1 / fps;
  let frameIndex = 0;
  const pushVideoFrame = async () => {
    await page.screenshot({
      path: path.join(FRAME_DIR, `frame_${String(frameIndex).padStart(5, '0')}.jpg`),
      type: 'jpeg',
      quality: 86,
    });
    frameIndex++;
  };

  await page.evaluate((s) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(s);
    window.__WILDSONG_DEBUG__.forceVfxShowcase(false);
  }, SEED);

  let peakCallsDesktop = 0;
  let peakParticles = 0;
  let peakTrails = 0;
  let peakArcs = 0;
  let sawOptical = false;
  let baseImpactCaptured = false;

  // 4.5s of base 6-weapon combat (108 frames @ 24fps)
  for (let i = 0; i < 108; i++) {
    const t = i * dt;
    const stepInfo = await page.evaluate(({ stepDt, time, idx }) => {
      const dbg = window.__WILDSONG_DEBUG__;
      const snap = dbg.stepManual(stepDt, {
        moveX: Math.cos(time * 1.15),
        moveZ: Math.sin(time * 0.95),
        dashPressed: idx === 20 || idx === 72,
      });
      if (snap.phase === 'levelup') dbg.chooseUpgradeIndex(0);
      const diag = window.__THREE_GAME_DIAGNOSTICS__;
      return {
        calls: diag.renderer.calls,
        vfx: diag.vfx,
        events: snap.events.map((e) => e.type),
        projs: snap.projectiles.map((p) => p.kind),
      };
    }, { stepDt: dt, time: t, idx: i });

    peakCallsDesktop = Math.max(peakCallsDesktop, stepInfo.calls);
    peakParticles = Math.max(peakParticles, stepInfo.vfx?.activeParticles ?? 0);
    peakTrails = Math.max(peakTrails, stepInfo.vfx?.activeTrails ?? 0);
    peakArcs = Math.max(peakArcs, stepInfo.vfx?.activeArcs ?? 0);
    if (stepInfo.vfx?.opticalActive) sawOptical = true;

    if (i === 4) await snapNamed('02-base-anticipation');
    if (!baseImpactCaptured && i >= 16 && (stepInfo.events.includes('explosion') || stepInfo.events.includes('skyfall_strike') || i === 24)) {
      baseImpactCaptured = true;
      await snapNamed('03-base-impact-climax');
    }
    if (i === 46) await snapNamed('04-base-sustained-payload');
    if (i === 76) await snapNamed('05-base-aftermath');

    await pushVideoFrame();
  }

  // 3. Full 6-weapon EVOLVED arsenal + Ancient Warden sunset climax (4.5s = 108 frames @ 24fps)
  await page.evaluate((s) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(s);
    window.__WILDSONG_DEBUG__.forceVfxShowcase(true);
  }, SEED);

  let bloomCompareDone = false;
  for (let i = 0; i < 108; i++) {
    const t = i * dt;
    const stepInfo = await page.evaluate(({ stepDt, time, idx }) => {
      const dbg = window.__WILDSONG_DEBUG__;
      const snap = dbg.stepManual(stepDt, {
        moveX: Math.cos(time * 1.35),
        moveZ: Math.sin(time * 1.1),
        dashPressed: idx === 16 || idx === 64,
      });
      if (snap.phase === 'levelup') dbg.chooseUpgradeIndex(0);
      const diag = window.__THREE_GAME_DIAGNOSTICS__;
      return {
        calls: diag.renderer.calls,
        vfx: diag.vfx,
        events: snap.events.map((e) => e.type),
      };
    }, { stepDt: dt, time: t, idx: i });

    peakCallsDesktop = Math.max(peakCallsDesktop, stepInfo.calls);
    peakParticles = Math.max(peakParticles, stepInfo.vfx?.activeParticles ?? 0);
    peakTrails = Math.max(peakTrails, stepInfo.vfx?.activeTrails ?? 0);
    peakArcs = Math.max(peakArcs, stepInfo.vfx?.activeArcs ?? 0);
    if (stepInfo.vfx?.opticalActive) sawOptical = true;

    if (i === 18) await snapNamed('06-evolved-anticipation');
    if (!bloomCompareDone && i >= 26 && (stepInfo.events.includes('explosion') || stepInfo.events.includes('skyfall_strike') || i === 38)) {
      bloomCompareDone = true;
      await snapNamed('07-evolved-climax-bloom-on');
      await page.evaluate(() => window.__WILDSONG_DEBUG__.setBloomEnabled(false));
      await snapNamed('08-evolved-climax-bloom-off');
      await page.evaluate(() => window.__WILDSONG_DEBUG__.setBloomEnabled(true));
    }
    if (i === 72) {
      await snapNamed('09-evolved-boss-sustained');
      await page.evaluate(() => window.__WILDSONG_DEBUG__.setDepthPassEnabled(false));
      await snapNamed('09b-evolved-boss-depth-off');
      await page.evaluate(() => window.__WILDSONG_DEBUG__.setDepthPassEnabled(true));
    }

    await pushVideoFrame();
  }

  // 3b. Chuchu shadow parity check (depth pass ON vs OFF on early Chuchu horde with no active depth-soft VFX)
  await page.evaluate((s) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(s);
    window.__WILDSONG_DEBUG__.forceState('playing');
    for (let i = 0; i < 45; i++) window.__WILDSONG_DEBUG__.stepManual(1 / 30, { moveX: 0, moveZ: 0, dashPressed: false });
  }, SEED);
  await page.waitForTimeout(450);
  await snapNamed('09c-chuchu-shadow-depth-on');
  await page.evaluate(() => window.__WILDSONG_DEBUG__.setDepthPassEnabled(false));
  await snapNamed('09d-chuchu-shadow-depth-off');
  await page.evaluate(() => window.__WILDSONG_DEBUG__.setDepthPassEnabled(true));

  // 4. Quality toggle (high -> low -> high) preserves depthUniforms & cleanly toggles depthPassActive
  const qualityCheck = await page.evaluate(() => {
    const dbg = window.__WILDSONG_DEBUG__;
    dbg.setQuality('low');
    const lowDepth = window.__THREE_GAME_DIAGNOSTICS__.vfx?.depthPassActive;
    dbg.setQuality('high');
    const highDepth = window.__THREE_GAME_DIAGNOSTICS__.vfx?.depthPassActive;
    return { lowDepth, highDepth };
  });
  report.checks.qualityToggleDepthPreserved = qualityCheck.lowDepth === false && qualityCheck.highDepth === true;

  // 5. Reduced-motion compliance check
  await page.evaluate(() => {
    window.__THREE_GAME_TEST_HOOKS__.setReducedMotion(true);
    for (let i = 0; i < 12; i++) window.__WILDSONG_DEBUG__.stepManual(1 / 30, { moveX: 0.6, moveZ: 0.5, dashPressed: false });
  });
  const rmCap = await snapNamed('10-reduced-motion');
  report.checks.reducedMotionClean = rmCap.vfx.opticalActive === false && !rmCap.pixels.blackoutSuspected;
  await page.evaluate(() => window.__THREE_GAME_TEST_HOOKS__.setReducedMotion(false));

  // 6. Mobile viewport (390x844) active evolved combat (verify depth pass fallback OFF & mobile draw-call budget)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate((s) => {
    window.__THREE_GAME_TEST_HOOKS__.seed(s);
    window.__WILDSONG_DEBUG__.forceVfxShowcase(true);
    for (let i = 0; i < 32; i++) {
      const t = i / 24;
      const snap = window.__WILDSONG_DEBUG__.stepManual(1 / 24, {
        moveX: Math.cos(t * 1.2),
        moveZ: Math.sin(t * 1.0),
        dashPressed: i === 12,
      });
      if (snap.phase === 'levelup') window.__WILDSONG_DEBUG__.chooseUpgradeIndex(0);
    }
  }, SEED);
  await page.waitForTimeout(250);
  const mobileCap = await snapNamed('11-mobile-evolved-combat');
  report.checks.mobileDepthFallback = mobileCap.vfx.depthPassActive === false;
  report.checks.mobileBudgetOk = mobileCap.calls <= 150;

  // 7. Reset cleanup check (zero stuck lights/optics/particles after returning to title)
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => {
    window.__WILDSONG_DEBUG__.forceState('title');
  });
  const resetDiag = await page.evaluate(() => structuredClone(window.__THREE_GAME_DIAGNOSTICS__));
  report.checks.resetClean =
    resetDiag.vfx.activeLights === 0 &&
    resetDiag.vfx.opticalActive === false &&
    resetDiag.vfx.activeParticles === 0 &&
    resetDiag.vfx.activeEffects === 0;

  const bloomDiff = comparePngs(
    path.join(OUT_DIR, '07-evolved-climax-bloom-on.png'),
    path.join(OUT_DIR, '08-evolved-climax-bloom-off.png'),
    4,
  );
  const depthDiff = comparePngs(
    path.join(OUT_DIR, '09-evolved-boss-sustained.png'),
    path.join(OUT_DIR, '09b-evolved-boss-depth-off.png'),
    3,
  );
  const chuchuShadowDiff = comparePngs(
    path.join(OUT_DIR, '09c-chuchu-shadow-depth-on.png'),
    path.join(OUT_DIR, '09d-chuchu-shadow-depth-off.png'),
    10,
  );
  const motion02_03 = comparePngs(path.join(OUT_DIR, '02-base-anticipation.png'), path.join(OUT_DIR, '03-base-impact-climax.png'));
  const motion03_04 = comparePngs(path.join(OUT_DIR, '03-base-impact-climax.png'), path.join(OUT_DIR, '04-base-sustained-payload.png'));
  const motion04_05 = comparePngs(path.join(OUT_DIR, '04-base-sustained-payload.png'), path.join(OUT_DIR, '05-base-aftermath.png'));
  const minMotionDiffShare = Math.min(motion02_03.diffShare, motion03_04.diffShare, motion04_05.diffShare);

  const hardwareGpu = Boolean(gpuInfo?.renderer) && !/swiftshader|llvmpipe|software|basic render/i.test(gpuInfo.renderer);
  report.checks.hardwareGpu = hardwareGpu;
  report.checks.bloomEffectMeasured = bloomDiff.diffShare > 0.002;
  report.checks.depthSofteningMeasured = depthDiff.diffShare > 0.001;
  report.checks.chuchuShadowsPreserved = chuchuShadowDiff.diffShare < 0.01;
  report.checks.motionAcrossBeatsMeasured = minMotionDiffShare > 0.02;

  report.pixelComparisons = {
    bloomDiff,
    depthDiff,
    chuchuShadowDiff,
    motion02_03,
    motion03_04,
    motion04_05,
  };

  report.summary = {
    peakCallsDesktop,
    mobileCalls: mobileCap.calls,
    peakParticles,
    peakTrails,
    peakArcs,
    sawOptical,
    anyBlackout: Object.values(report.captures).some((c) => c.pixels.blackoutSuspected),
    desktopBudgetOk: peakCallsDesktop <= 300,
    zeroErrors: errors.length === 0 && warnings.length === 0,
  };

  // 8. Encode 24fps MP4 motion verification clip
  const outMp4 = path.join(OUT_DIR, 'vfx-motion-verify.mp4');
  await new Promise((resolve, reject) => {
    const ff = spawn(
      'ffmpeg',
      [
        '-y',
        '-framerate', String(fps),
        '-i', path.join(FRAME_DIR, 'frame_%05d.jpg'),
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-crf', '22',
        '-movflags', '+faststart',
        outMp4,
      ],
      { stdio: 'ignore' },
    );
    ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))));
  });
  fs.rmSync(FRAME_DIR, { recursive: true, force: true });
  report.video = outMp4;

  const reportPath = path.join(OUT_DIR, 'vfx-motion-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('\n=== VFX MOTION VERIFICATION SUMMARY ===');
  console.log(JSON.stringify({
    checks: report.checks,
    pixelComparisons: report.pixelComparisons,
    summary: report.summary,
    video: outMp4,
  }, null, 2));

  const failedChecks = Object.entries(report.checks).filter(([, ok]) => !ok).map(([k]) => k);
  if (
    failedChecks.length > 0 ||
    !report.summary.desktopBudgetOk ||
    !report.summary.zeroErrors ||
    report.summary.anyBlackout ||
    !report.summary.sawOptical ||
    report.summary.peakParticles <= 0 ||
    report.summary.peakTrails <= 0 ||
    report.summary.peakArcs <= 0
  ) {
    console.error('VERIFICATION FAILED:', { failedChecks, errors, warnings, summary: report.summary });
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
