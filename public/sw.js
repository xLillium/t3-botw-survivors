const CACHE = 'wildsong-pwa-v1';
const SHELL = './';
const CORE_ASSETS = ['./manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png',
  './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png'];

function extractAssets(html) {
  return [...new Set([...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g)].map(match => match[1]))];
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Stage the new shell in memory first and only publish it to the cache after
    // every static icon/manifest and code-split JS/CSS asset it references succeeds.
    // This ensures a failed SW update never leaves an existing offline install pointing
    // at uncached chunks from a partial deploy.
    const shellResponse = await fetch(SHELL);
    if (!shellResponse.ok) throw new Error('Shell prefetch failed: ' + shellResponse.status);
    const assets = extractAssets(await shellResponse.clone().text());
    await cache.addAll([...CORE_ASSETS, ...assets]);
    await cache.put(SHELL, shellResponse);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('wildsong-pwa-') && name !== CACHE)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function navigate(event, request) {
  try {
    const response = await fetch(request);
    if (response.status >= 500) {
      const shell = await (await caches.open(CACHE)).match(SHELL, { ignoreVary: true });
      if (shell) return shell;
    }
    if (response.ok && new URL(request.url).pathname === '/' && response.headers.get('content-type')?.includes('text/html')) {
      const shellCopy = response.clone();
      const htmlPromise = response.clone().text();
      event.waitUntil((async () => {
        try {
          const cache = await caches.open(CACHE);
          const assets = extractAssets(await htmlPromise);
          await Promise.all(assets.map(async (asset) => {
            if (await cache.match(asset, { ignoreVary: true })) return;
            const res = await fetch(asset);
            if (!res.ok) throw new Error('Asset prefetch failed: ' + asset);
            await cache.put(asset, res);
          }));
          // Only overwrite cached SHELL once every entry/vendor asset it points to is safely cached.
          await cache.put(SHELL, shellCopy);
        } catch { /* keep previous consistent shell + assets on partial network drop */ }
      })());
    }
    return response;
  } catch {
    return (await (await caches.open(CACHE)).match(SHELL, { ignoreVary: true })) ?? Response.error();
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request, { ignoreVary: true });
  const networkPromise = fetch(request)
    .then(async (response) => {
      if (response.ok) await cache.put(request, response.clone()).catch(() => {});
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(networkPromise);
    return cached;
  }
  return (await networkPromise) ?? Response.error();
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.searchParams.has('no-sw') || /^\/(?:@vite|@fs|src|node_modules)(?:\/|$)/.test(url.pathname)) return;
  if (request.mode === 'navigate') event.respondWith(navigate(event, request));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(cacheFirst(request));
  else if (url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});
