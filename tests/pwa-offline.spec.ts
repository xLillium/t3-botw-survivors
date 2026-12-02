import { devices, expect, test } from '@playwright/test';

test.describe('Production PWA Preview (vite preview)', () => {
  test('auto-registers service worker, precaches split chunks, and launches offline at /?source=pwa', async ({ browser, baseURL }) => {
    const { defaultBrowserType: _dbt, ...iphone } = devices['iPhone 13'];
    const context = await browser.newContext({
      ...iphone,
      baseURL,
      viewport: { width: 844, height: 390 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      // Production preview registers /sw.js automatically without ?sw=1
      await page.goto('/');
      await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 8);

      // Wait until the service worker activates and claims this client
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        if (reg.active?.state !== 'activated') {
          await new Promise<void>((resolve) => {
            reg.active?.addEventListener('statechange', () => {
              if (reg.active?.state === 'activated') resolve();
            });
          });
        }
      });
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

      // Verify the cache contains core shell, manifest, icons, AND code-split vendor/entry assets
      const cachedPaths = await page.evaluate(async () => {
        const cache = await caches.open('wildsong-pwa-v1');
        const keys = await cache.keys();
        return keys.map((req) => new URL(req.url).pathname);
      });
      expect(cachedPaths).toContain('/');
      expect(cachedPaths).toContain('/manifest.webmanifest');
      expect(cachedPaths).toContain('/icons/icon-192.png');
      expect(cachedPaths).toContain('/icons/icon-512.png');
      expect(cachedPaths).toContain('/icons/icon-maskable-512.png');
      expect(cachedPaths).toContain('/icons/apple-touch-icon.png');
      expect(cachedPaths.some((p) => /^\/assets\/three-vendor-.*\.js$/.test(p))).toBe(true);
      expect(cachedPaths.some((p) => /^\/assets\/postprocessing-vendor-.*\.js$/.test(p))).toBe(true);
      expect(cachedPaths.some((p) => /^\/assets\/index-.*\.js$/.test(p))).toBe(true);
      expect(cachedPaths.some((p) => /^\/assets\/index-.*\.css$/.test(p))).toBe(true);

      // Go completely offline and launch the exact manifest start_url (`/?source=pwa`)
      await context.setOffline(true);
      await page.goto('/?source=pwa');
      await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);

      const startBtn = page.locator('button[data-action="start"]');
      await expect(startBtn).toBeVisible();
      await startBtn.click();
      await page.waitForFunction(() => document.body.getAttribute('data-ws-phase') === 'playing');
      await expect(page.locator('#touch-stick')).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.setOffline(false).catch(() => {});
      await context.close();
    }
  });

  test('lazy-loads Hero Studio chunk on demand and preserves renderer across round trip', async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 720 },
    });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const requestedUrls: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => requestedUrls.push(new URL(req.url()).pathname));

    try {
      await page.goto('/');
      await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 8);

      // HeroShowcase chunk should NOT be fetched during initial game boot
      expect(requestedUrls.some((p) => /HeroShowcase/i.test(p))).toBe(false);

      // Opening Hero Studio loads the lazy chunk cleanly
      await page.locator('button[data-action="showcase"]').click();
      await expect(page.locator('#hero-showcase-ui')).toBeVisible();
      expect(requestedUrls.some((p) => /HeroShowcase/i.test(p))).toBe(true);

      // Returning to game remounts Game cleanly
      await page.locator('#hero-showcase-ui button', { hasText: 'Return to Game' }).click();
      await expect(page.locator('button[data-action="start"]')).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
