# AGENTS.md - WILDSONG: Echoes of the Ruins

BotW-inspired 3D survivors game for the browser: Aelion weaves through monster hordes with
auto-firing relic weapons, claims Ancient Shrines, drafts upgrades, and beats the Ancient
Warden at ~4:30 (then Endless Wilds). Design intent: `artifacts/design-brief.md` (local, git-ignored).

## Stack and commands

- TypeScript + Vite 8 + three.js **0.184** with `WebGLRenderer` (ACES tone mapping today, no
  post-processing yet). `lil-gui` for debug panels. `docs/threejs-llms.txt` is the official
  three.js LLM guidance (targets r187, close to ours); stay on WebGL unless a task says otherwise.
- `npm run dev` (127.0.0.1:5188) · `npm run build` (= `tsc && vite build`, the typecheck gate)
- Gameplay unit tests: `node --test --test-force-exit --experimental-strip-types src/gameplay/__tests__/gameplay.test.ts`
  (27 tests). Keep `--test-force-exit`: without it the suite passes but the process never exits.
- Browser tests: `npm test` (Playwright; `tests/visual.spec.ts`). Captures:
  `node scripts/capture-gameplay-video.mjs <name>.mp4` (desktop + 390x844 shots + MP4 into
  `artifacts/`), `node scripts/capture-hero-video.mjs`, `npm run inspect:canvas`.
- `artifacts/` is git-ignored: put every capture, baseline and comparison there.
- Deploy: Vercel (`.vercelignore`).

## Gotchas

- One shared `WebGLRenderer` (`src/main.ts`) is reused by `Game` and `HeroShowcase`
  (`?showcase=hero`); call `renderer.state.reset()` on mode switches, never create a second one.
- `src/gameplay/**` is a deterministic simulation behind `src/types/contracts.ts`
  (`WorldSnapshot`, `InputIntent`, `GameplayEvent`). Rendering reads snapshots; it never owns
  gameplay state. All gameplay randomness goes through `createSeededRandom`
  (`src/utils/random.ts`); only `src/audio/SoundEngine.ts` still uses `Math.random`.
- Enemies and pickups render through pools (`src/world/EnemyVisualPool.ts`,
  `PickupVisualPool.ts`); VFX through `src/vfx/VfxSystem.ts`.
- Playwright must use the `chromium` channel (GPU); the headless shell falls back to
  SwiftShader and gives meaningless fps.
- Keep the 27 gameplay tests green; update them only when a mechanic deliberately changes.

## Debug and test hooks (drive every QA run through these)

- `window.__WILDSONG_DEBUG__`: `getSnapshot()`, `forceState('title'|'playing'|'levelup'|'boss'|'victory'|'gameover')`,
  `stepManual(dt, input?)`, `chooseUpgradeIndex(i)`, `setManualMode(bool)`.
- `window.__THREE_GAME_TEST_HOOKS__`: `seed(n)`, `setState(name)`, `setPausedForScreenshot(bool)`,
  `setReducedMotion(bool)`, `hideDebugUi(bool)`.
- `window.__THREE_GAME_DIAGNOSTICS__`: frame, elapsed, player, `renderer.calls/triangles/geometries/textures`, canvas.
  Extend these when you add systems (fps, seed, quality level); never remove fields.

## Art direction (visual authority: `art-reference/botw/` + its README)

- Painterly cel look: soft 2-3 band toon light, warm sun, cool sky fill, blue-grey aerial haze;
  no plastic shine, no pure-black shadows. Day runs golden noon -> dramatic sunset for the Warden.
- Ground: yellow-green grass + warm ochre dirt, mid-low saturation. Saturation and brightness
  are reserved for gameplay: readability order hero > enemies + telegraphs > pickups >
  interactables > decor.
- Sheikah language: cyan emissive with bloom on dark teal stone, orange accents (shrines, runes).
- Refs 13-15 are BotW's Blood Moon: we have no Blood Moon; use them only as the mood target
  for the Warden sunset/boss climax (red-orange sky, rim-lit enemies, glowing eyes, ash).
- UI: dark translucent panels, gold serif titles, minimal corner HUD.
- Our camera is a heroic 3/4 survivors view (`src/core/CameraRig.ts`), not BotW's third person:
  match palette, light, materials, silhouettes and VFX language, not framing.

## Budgets

- 60 fps on a mid-range laptop GPU at 1080p in a full swarm; 30+ fps on a mid-range phone.
- Draw calls < 300 in combat (baseline: 385 combat, 411 Warden fight). No per-frame allocations
  in hot loops; pool everything that spawns.

## Working rules

- After each visual/feel change: build, run the gameplay tests, capture the same seeded scenes
  at 1280x720 and 390x844 plus a short clip, compare with the references at equal size.
- Commit each verified step on its own. Never commit `art-reference` images, `artifacts/` or `dist/`.
