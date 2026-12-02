import fs from 'node:fs';
import path from 'node:path';
import { devices, expect, test, type Page } from '@playwright/test';

const SHOT_DIR = path.resolve('artifacts', 'mobile-verify');

function ensureShotDir(): void {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
}

function attachErrorCollector(page: Page): { consoleErrors: string[]; pageErrors: string[] } {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  return { consoleErrors, pageErrors };
}

test.describe('Mobile PWA, Landscape UX & Responsive UI', () => {
  test('serves valid PWA manifest, icons, head meta tags, and active service worker', async ({ page, request }) => {
    const { consoleErrors, pageErrors } = attachErrorCollector(page);

    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.ok()).toBe(true);
    const manifest = await manifestRes.json();
    expect(manifest.short_name).toBe('WILDSONG');
    expect(manifest.display).toBe('fullscreen');
    expect(manifest.display_override).toContain('fullscreen');
    expect(manifest.display_override).toContain('standalone');
    expect(manifest.orientation).toBe('landscape');
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.some((i: { sizes?: string }) => i.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((i: { sizes?: string }) => i.sizes === '512x512')).toBe(true);
    expect(manifest.icons.some((i: { purpose?: string }) => i.purpose === 'maskable')).toBe(true);

    for (const icon of manifest.icons as Array<{ src: string }>) {
      const iconRes = await request.get(`/${icon.src.replace(/^\.?\//, '')}`);
      expect(iconRes.ok(), `icon ${icon.src}`).toBe(true);
      expect((await iconRes.body()).length).toBeGreaterThan(200);
    }
    const appleIconRes = await request.get('/icons/apple-touch-icon.png');
    expect(appleIconRes.ok()).toBe(true);
    expect((await appleIconRes.body()).length).toBeGreaterThan(500);

    await page.goto('/?sw=1');
    await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 6);

    const headMeta = await page.evaluate(() => ({
      manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
      appleCapable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute('content'),
      viewport: document.querySelector('meta[name="viewport"]')?.getAttribute('content'),
      appleIcon: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'),
    }));
    expect(headMeta.manifest).toBe('/manifest.webmanifest');
    expect(headMeta.appleCapable).toBe('yes');
    expect(headMeta.viewport).toContain('viewport-fit=cover');
    expect(headMeta.appleIcon).toBe('/icons/apple-touch-icon.png');

    const swState = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return 'unsupported';
      const reg = await navigator.serviceWorker.ready;
      return reg.active?.state ?? 'none';
    });
    expect(['activated', 'activating']).toContain(swState);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('landscape phone (844x390 & 667x375): fits all states, keeps dock between controls, enforces mobile DPR & mid-run rotate pause gate', async ({ browser }) => {
    ensureShotDir();
    const { defaultBrowserType: _dbt, ...iphone } = devices['iPhone 13'];
    const context = await browser.newContext({
      ...iphone,
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollector(page);

    try {
      await page.goto('/');
      await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);

      // Landscape detection & mobile DPR clamp (Math.min(844, 390) <= 540 -> dpr <= 1.5)
      await expect(page.locator('body')).toHaveAttribute('data-ws-mobile', 'true');
      await expect(page.locator('body')).toHaveAttribute('data-ws-orientation', 'landscape');
      await expect(page.locator('.ws-mobile-advisory')).toBeHidden();

      const dpr = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.canvas.dpr ?? 0);
      expect(dpr).toBeLessThanOrEqual(1.51);

      // Title screen fits completely inside 844x390 without clipping Start CTA
      const startBtn = page.locator('button[data-action="start"]');
      await expect(startBtn).toBeVisible();
      const startBox = await startBtn.boundingBox();
      expect(startBox).not.toBeNull();
      expect(startBox!.y + startBox!.height).toBeLessThanOrEqual(390);
      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-844x390-title.png') });

      // Start a live run
      await startBtn.click();
      await page.waitForFunction(() => document.body.getAttribute('data-ws-phase') === 'playing');
      await expect(page.locator('.ws-rotate-pill')).toBeHidden();

      // Verify touch controls sizing & bottom dock nestled between stick & dash
      const stickBox = await page.locator('#touch-stick').boundingBox();
      const dashBox = await page.locator('#dash-button').boundingBox();
      const dockBox = await page.locator('.ws-hud__bottom').boundingBox();
      const pauseBox = await page.locator('button[data-action="pause"]').boundingBox();
      expect(stickBox).not.toBeNull();
      expect(dashBox).not.toBeNull();
      expect(dockBox).not.toBeNull();
      expect(pauseBox).not.toBeNull();

      expect(stickBox!.width).toBeLessThanOrEqual(118);
      expect(dashBox!.width).toBeLessThanOrEqual(88);
      // Dock sits near bottom (NOT lifted 166px into mid-screen) and cleanly between stick and dash
      expect(dockBox!.y + dockBox!.height).toBeGreaterThan(310);
      expect(dockBox!.x).toBeGreaterThanOrEqual(stickBox!.x + stickBox!.width - 2);
      expect(dockBox!.x + dockBox!.width).toBeLessThanOrEqual(dashBox!.x + 2);
      // Pause touch button >= 44px
      expect(Math.min(pauseBox!.width, pauseBox!.height)).toBeGreaterThanOrEqual(42);

      // Test floating left-thumb drag in #touch-move-zone + --stick-angle convention (0deg = up)
      const beforeZ = await page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.z ?? 0);
      await page.mouse.move(190, 260);
      await page.mouse.down();
      await page.mouse.move(190, 195, { steps: 6 });
      const stickAngle = await page.evaluate(() => getComputedStyle(document.getElementById('touch-stick')!).getPropertyValue('--stick-angle').trim());
      await page.waitForTimeout(350);
      await page.mouse.up();
      const angleDeg = parseFloat(stickAngle);
      expect(Number.isFinite(angleDeg)).toBe(true);
      expect(angleDeg < 20 || angleDeg > 340, `Expected upward stick angle near 0deg, got ${stickAngle}`).toBe(true);
      await expect
        .poll(async () => page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__?.player.position.z ?? 0))
        .toBeLessThan(beforeZ - 0.25);

      // Test Wind-Dash touch press spends stamina
      const staminaBefore = await page.evaluate(() => window.__WILDSONG_DEBUG__?.getSnapshot().player.stamina ?? 100);
      await page.mouse.move(dashBox!.x + dashBox!.width / 2, dashBox!.y + dashBox!.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(140);
      await page.mouse.up();
      const staminaAfter = await page.evaluate(() => window.__WILDSONG_DEBUG__?.getSnapshot().player.stamina ?? 100);
      expect(staminaAfter).toBeLessThan(staminaBefore - 15);

      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-844x390-combat.png') });

      // Mid-run rotation: Landscape (844x390) -> Portrait (390x844) triggers full Rotate Gate + auto-pause!
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('body')).toHaveAttribute('data-ws-modal', 'rotate');
      await expect(page.locator('body')).toHaveAttribute('data-ws-phase', 'paused');
      await expect(page.locator('.ws-rotate-gate')).toBeVisible();
      await page.waitForTimeout(320);
      await page.screenshot({ path: path.join(SHOT_DIR, 'portrait-390x844-rotate-gate.png') });

      // Rotating back to Landscape (844x390) auto-dismisses gate and auto-resumes!
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(page.locator('body')).not.toHaveAttribute('data-ws-modal', 'rotate');
      await expect(page.locator('body')).toHaveAttribute('data-ws-phase', 'playing');

      // Rotate to Portrait again and test "Continue in Portrait" escape hatch
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('.ws-rotate-gate')).toBeVisible();
      await page.locator('.ws-rotate-gate [data-action="dismiss-rotate"]').click();
      await expect(page.locator('body')).not.toHaveAttribute('data-ws-modal', 'rotate');
      await expect(page.locator('body')).toHaveAttribute('data-ws-phase', 'playing');

      // Return to landscape for remaining screen-fit checks
      await page.setViewportSize({ width: 844, height: 390 });

      // Boss HUD
      await page.evaluate(() => window.__WILDSONG_DEBUG__?.forceState('boss'));
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-844x390-boss.png') });

      // Level-Up 3 horizontal cards fit inside 844x390 without scrolling
      await page.evaluate(() => window.__WILDSONG_DEBUG__?.forceState('levelup'));
      await page.waitForTimeout(150);
      const cards = page.locator('.ws-card');
      await expect(cards).toHaveCount(3);
      const cardBoxes = [
        await cards.nth(0).boundingBox(),
        await cards.nth(1).boundingBox(),
        await cards.nth(2).boundingBox(),
      ];
      for (const b of cardBoxes) {
        expect(b).not.toBeNull();
        expect(b!.y + b!.height).toBeLessThanOrEqual(390);
      }
      // Horizontal side-by-side: card 1 is to the right of card 0
      expect(cardBoxes[1]!.x).toBeGreaterThan(cardBoxes[0]!.x + 100);
      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-844x390-levelup.png') });

      // Pause modal fits inside 844x390
      await page.evaluate(() => window.__WILDSONG_DEBUG__?.forceState('playing'));
      await page.locator('button[data-action="pause"]').click();
      await expect(page.locator('body')).toHaveAttribute('data-ws-phase', 'paused');
      const pausePanel = await page.locator('.ws-pause__panel').boundingBox();
      expect(pausePanel).not.toBeNull();
      expect(pausePanel!.y + pausePanel!.height).toBeLessThanOrEqual(390);
      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-844x390-pause.png') });

      // Victory screen: actions reachable inside 844x390 without scrolling
      await page.evaluate(() => window.__WILDSONG_DEBUG__?.forceState('victory'));
      await page.waitForTimeout(150);
      const endlessBtn = page.locator('button[data-action="endless"]');
      const endlessBox = await endlessBtn.boundingBox();
      expect(endlessBox).not.toBeNull();
      expect(endlessBox!.y + endlessBox!.height).toBeLessThanOrEqual(390);
      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-844x390-victory.png') });

      // Shrine & Codex modals fit & close buttons are reachable
      await page.evaluate(() => {
        window.__WILDSONG_DEBUG__?.forceState('title');
        window.__WILDSONG_DEBUG__?.openModal?.('shrine');
      });
      await page.waitForTimeout(120);
      const shrineClose = await page.locator('.ws-shrine [data-action="close-modal"]').boundingBox();
      expect(shrineClose).not.toBeNull();
      expect(shrineClose!.y).toBeGreaterThanOrEqual(0);
      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-844x390-shrine.png') });

      await page.evaluate(() => window.__WILDSONG_DEBUG__?.openModal?.('codex'));
      await page.waitForTimeout(120);
      const codexClose = await page.locator('.ws-codex [data-action="close-modal"]').boundingBox();
      expect(codexClose).not.toBeNull();
      expect(codexClose!.y).toBeGreaterThanOrEqual(0);
      expect(codexClose!.y + codexClose!.height).toBeLessThanOrEqual(390);

      // Compact landscape phone (667x375 - iPhone SE landscape) also keeps dock between controls!
      await page.setViewportSize({ width: 667, height: 375 });
      await page.evaluate(() => {
        window.__WILDSONG_DEBUG__?.openModal?.(null);
        window.__WILDSONG_DEBUG__?.forceState('playing');
      });
      await page.waitForTimeout(120);
      const seStick = await page.locator('#touch-stick').boundingBox();
      const seDash = await page.locator('#dash-button').boundingBox();
      const seDock = await page.locator('.ws-hud__bottom').boundingBox();
      expect(seStick && seDash && seDock).toBeTruthy();
      expect(seDock!.y + seDock!.height).toBeGreaterThan(295);
      expect(seDock!.x).toBeGreaterThanOrEqual(seStick!.x + seStick!.width - 2);
      expect(seDock!.x + seDock!.width).toBeLessThanOrEqual(seDash!.x + 2);
      await page.screenshot({ path: path.join(SHOT_DIR, 'landscape-667x375-combat.png') });

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('portrait phone (390x844, iOS Safari UA): shows Rotate advisory, iOS Install guide, non-blocking rotate pill', async ({ browser }) => {
    ensureShotDir();
    const { defaultBrowserType: _dbt, ...iphone } = devices['iPhone 13'];
    const context = await browser.newContext({
      ...iphone,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollector(page);

    try {
      await page.goto('/');
      await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);

      // Portrait Title shows Rotate advisory + Install App button (iOS Safari) without blocking Start
      const advisory = page.locator('.ws-mobile-advisory');
      const startBtn = page.locator('button[data-action="start"]');
      await expect(advisory).toBeVisible();
      await expect(startBtn).toBeVisible();
      await page.waitForTimeout(750);
      await page.screenshot({ path: path.join(SHOT_DIR, 'portrait-390x844-title.png') });

      // Tapping Install App opens the 3-step iOS Add-to-Home-Screen guide modal
      const installBtn = page.locator('.ws-mobile-advisory [data-action="install-app"]');
      await expect(installBtn).toBeVisible();
      await installBtn.click();
      await expect(page.locator('body')).toHaveAttribute('data-ws-modal', 'install');
      await expect(page.locator('.ws-install-modal')).toBeVisible();
      await page.waitForTimeout(360);
      await page.screenshot({ path: path.join(SHOT_DIR, 'portrait-390x844-ios-install.png') });

      // Dismissing install tips hides Install CTA on portrait advisory
      await page.locator('.ws-install-modal [data-action="dismiss-install"]').click();
      await expect(page.locator('body')).not.toHaveAttribute('data-ws-modal', 'install');
      await expect(installBtn).toBeHidden();

      // Hero Studio clears --ws-app-height on dispose so rotating updates canvas size cleanly
      await page.locator('button[data-action="showcase"]').click();
      await expect(page.locator('#hero-showcase-ui')).toBeVisible();
      await page.setViewportSize({ width: 844, height: 390 });
      await expect
        .poll(async () => page.evaluate(() => document.getElementById('game-canvas')?.clientHeight ?? 0))
        .toBeLessThanOrEqual(392);
      await page.locator('#hero-showcase-ui button', { hasText: 'Return to Game' }).click();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(startBtn).toBeVisible();

      // Start game in portrait -> non-blocking rotate pill visible & clear of touch controls
      await startBtn.click();
      await page.waitForFunction(() => document.body.getAttribute('data-ws-phase') === 'playing');
      const pill = page.locator('.ws-rotate-pill');
      await expect(pill).toBeVisible();
      const pillBox = await pill.boundingBox();
      const stickBox = await page.locator('#touch-stick').boundingBox();
      expect(pillBox && stickBox).toBeTruthy();
      expect(pillBox!.y + pillBox!.height).toBeLessThan(stickBox!.y);
      await page.screenshot({ path: path.join(SHOT_DIR, 'portrait-390x844-combat.png') });

      // Dismiss pill
      await pill.locator('[data-action="dismiss-rotate"]').click();
      await expect(pill).toBeHidden();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('desktop window resized from landscape (1280x720) to portrait (700x800) never leaks touch controls or rotate gate', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      hasTouch: false,
      isMobile: false,
    });
    const page = await context.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollector(page);

    try {
      await page.goto('/');
      await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 8);
      await page.locator('button[data-action="start"]').click();
      await page.waitForFunction(() => document.body.getAttribute('data-ws-phase') === 'playing');

      // Resize mid-run to portrait desktop (e.g. tiled window / docked DevTools)
      await page.setViewportSize({ width: 700, height: 800 });
      await page.waitForTimeout(200);

      await expect(page.locator('body')).toHaveAttribute('data-ws-touch', 'false');
      await expect(page.locator('body')).toHaveAttribute('data-ws-phase', 'playing');
      await expect(page.locator('body')).not.toHaveAttribute('data-ws-modal', 'rotate');
      await expect(page.locator('.ws-rotate-gate')).toBeHidden();
      await expect(page.locator('#touch-controls')).toBeHidden();
      await expect(page.locator('.ws-mobile-advisory')).toBeHidden();
      await expect(page.locator('.ws-rotate-pill')).toBeHidden();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('android mobile: dismissed install falls back to Fullscreen instead of re-firing beforeinstallprompt', async ({ browser }) => {
    const { defaultBrowserType: _dbt, ...pixel } = devices['Pixel 5'];
    const context = await browser.newContext({
      ...pixel,
      viewport: { width: 851, height: 393 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const { consoleErrors, pageErrors } = attachErrorCollector(page);

    try {
      await page.addInitScript(() => {
        localStorage.setItem('wildsong.pwa.installDismissed', '1');
      });

      await page.goto('/');
      await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 8);

      // Stub requestFullscreen on <html> and fire a simulated beforeinstallprompt after load
      // on a return visit where installDismissed is already persisted.
      const prevented = await page.evaluate(() => {
        const w = window as unknown as { __fsCalls: number; __promptCalls: number };
        w.__fsCalls = 0;
        w.__promptCalls = 0;
        document.documentElement.requestFullscreen = async () => {
          w.__fsCalls += 1;
        };
        const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
          prompt?: () => Promise<void>;
          userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
        };
        ev.prompt = async () => {
          w.__promptCalls += 1;
        };
        ev.userChoice = Promise.resolve({ outcome: 'dismissed' });
        window.dispatchEvent(ev);
        return ev.defaultPrevented;
      });
      expect(prevented).toBe(true);

      const titleFsBtn = page.locator('.ws-title__link--device');
      await expect(titleFsBtn).toBeVisible();
      await expect(titleFsBtn).toContainText('Fullscreen');
      await titleFsBtn.click();

      const counts = await page.evaluate(() => ({
        fs: (window as unknown as { __fsCalls?: number }).__fsCalls ?? 0,
        prompt: (window as unknown as { __promptCalls?: number }).__promptCalls ?? 0,
      }));
      expect(counts.prompt).toBe(0);
      expect(counts.fs).toBe(1);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
