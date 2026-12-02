<div align="center">

<img src="assets/icon.svg" width="80" height="80" alt="WILDSONG emblem" />

# WILDSONG: Echoes of the Ruins

**A Breath-of-the-Wild-inspired 3D survivors action game built 100% procedurally in TypeScript, Three.js, WebGL2, and Web Audio.**

*Zero external 3D models. Zero downloaded textures. Zero audio files. Zero downloads to play.*

<p>
  <a href="https://t3-botw-survivors.vercel.app"><img src="https://img.shields.io/badge/▶%20Play%20Live-Browser%20%26%20Phone-4CE8D6?style=for-the-badge&labelColor=0D1922" alt="Play Live in Browser and Phone" /></a>
  <a href="https://t3-botw-survivors.vercel.app/?showcase=hero"><img src="https://img.shields.io/badge/Hero%20Studio-3D%20Viewer-E6C87A?style=for-the-badge&labelColor=0D1922" alt="Open Aelion 3D Hero Studio" /></a>
  <a href="https://raw.githubusercontent.com/xLillium/t3-botw-survivors/media/wildsong-launch-1080p.mp4"><img src="https://img.shields.io/badge/60s%20Launch%20Film-1080p%20MP4-F47359?style=for-the-badge&labelColor=0D1922" alt="Watch 60s 1080p Launch Film" /></a>
</p>

<p>
  <img src="https://img.shields.io/badge/TypeScript-6.0-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 6.0" />
  <img src="https://img.shields.io/badge/Three.js-0.184%20WebGL2-000000?style=flat-square&logo=threedotjs&logoColor=white" alt="Three.js 0.184" />
  <img src="https://img.shields.io/badge/Vite-8.0-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite 8.0" />
  <img src="https://img.shields.io/badge/Draw%20Calls-218--258%20Desktop%20%7C%20158--172%20Mobile-14232F?style=flat-square" alt="Draw Calls 218-258 Desktop / 158-172 Mobile" />
  <img src="https://img.shields.io/badge/Tests-34%20Sim%20%2B%209%20Playwright%20GPU-2EA043?style=flat-square" alt="34 Simulation + 9 Playwright GPU Tests" />
</p>

<br />

<a href="https://raw.githubusercontent.com/xLillium/t3-botw-survivors/media/wildsong-launch-1080p.mp4">
  <img src="https://raw.githubusercontent.com/xLillium/t3-botw-survivors/media/wildsong-launch-preview.gif" alt="WILDSONG: Echoes of the Ruins — 60-second launch film preview showing Aelion, Meadow Awakening, Ancient Shrines, 6 Evolved Relics, Ancient Warden Boss, Desktop Web and Mobile Touch" width="780" />
</a>

<p>
  <sub><strong>Click the trailer preview above to play or download the full 60-second 1920×1080 MP4 with mastered sound.</strong><br />
  100% real-time captured desktop &amp; mobile WebGL gameplay, directed and rendered in Remotion with <code>cinetic</code>.</sub>
</p>

</div>

---

## Why WILDSONG Stands Out

Most browser 3D prototypes either lean on heavy external `.glb` packs or collapse under frame-rate and draw-call debt once dozens of monsters and VFX hit the screen. **WILDSONG** is engineered from the ground up as a cohesive, zero-asset, console-feel web game:

- **100% Procedural Craft — Zero External Assets:** Every cel-shaded character rig (Aelion's tunic folds, facial shading, dual physics-driven scarf tails, and sword), monster archetype, mossy limestone ruin, grass chunk, HDR Sheikah shrine seal, combat VFX ribbon, UI glyph, and Web Audio synth/SFX engine is generated purely in TypeScript, WebGL2, and Web Audio.
- **Serious WebGL2 Performance Engineering:** Optimized from an initial `385–411` combat draw-call baseline down to **`218–258` draw calls on desktop** and **`158–172` on mobile**, with batched hero geometry (**`125 → 20` draws/frame, −84%**), bounded GPU pool uploads (**−89.9%**), **`7×` faster** terrain startup, frustum-culled 4×4 meadow grass, and zero-allocation simulation hot loops.
- **"Every Level Is a New Verb" Buildcraft (36 Distinct Milestones):** Leveling any of the 6 Relics (`Lv 1 → Lv 5 → Evolution`) never just bumps a damage multiplier—every single tier introduces a visible new shape, rhythm, or counterplay verb (*Backcut*, *Third Beat 360° Spin*, *Warding Lights* blocking boss projectiles, *Chrono-Amber* time-freeze, *Updraft* airborne bonus, *Return to Sender* orb reflection).
- **Painterly Day-to-Crimson-Sunset Art Direction:** Soft 2–3 band toon lighting, raking golden sun, cool sky fill, 5-ridge caldera & distant citadel horizon, selective HDR bloom on Sheikah cyan runes, transitioning seamlessly into a crimson-rimmed twilight climax for the **4:30 Ancient Warden Colossus** boss duel—and **Endless Wilds** after victory.
- **True Desktop + Mobile Touch PWA:** Built for both `WASD`/keyboard and native portrait phone touch (floating virtual joystick, stamina-ring haptic **Wind-Dash**, dynamic `100dvh` portrait FOV padding, Screen Wake Lock, adaptive `High`/`Low` quality, and verified offline Service Worker launch).
- **Deterministic Architecture & Automated GPU QA:** Pure seeded simulation (`src/gameplay/**`) decoupled from Three.js rendering behind `WorldSnapshot`/`InputIntent` contracts—backed by **34 deterministic gameplay tests** (including a full automated run clearing 3 shrines and defeating the Ancient Warden) and **9 Playwright GPU visual, responsive, and PWA tests**.

---

## Measured Engineering Highlights

Every optimization below is verified in commit history and automated GPU diagnostics (`window.__THREE_GAME_DIAGNOSTICS__`):

| System | Engineering Achievement | Measured Impact |
|---|---|---|
| **Hero Rig (`AelionRig`)** | Batched gameplay hero surfaces + zero-allocation dual scarf streaming | **`125 → 20` draws/frame (−84%)** |
| **GPU Entity & VFX Pools** | Partial active GPU buffer uploads, zero idle draws, `O(1)` VFX retirement | **−89.9% GPU upload volume** |
| **World & Meadow (`BotwWorld`, `MeadowGrass`)** | Sector-culled ruins/shrines/horizon, frozen static graph, 4×4 frustum-culled grass chunks, vertex-hoisted lighting | **`7×` faster terrain startup** · **`218–258`** desktop / **`158–172`** mobile combat draws |
| **Post-Processing (`PostPipeline`)** | Zero-duplicate WebGL2 opaque depth capture inside the main scene pass + selective HDR bloom | Eliminated redundant depth pre-pass; crisp bloom without near-camera washout |
| **Simulation & UI Hot Loop** | Zero-clone `stepLive` snapshots, pooled `SpatialHash`, zero-reflow HUD, shader precompilation warmup | Zero GC spikes & zero mid-combat shader compile stutters |
| **Visual Craft Progression (R00 → R06)** | 6 rounds of blind cross-family visual critique across 8 seeded desktop/mobile/studio scenes | Composition **+18.0** · Lighting **+23.0** · Color **+13.5** · Materials **+16.0** · Detail **+24.5** |

---

## Gameplay Phases & World Arc

A full run flows across a real-time sun-warmth lighting curve—from golden noon to crimson twilight—and seamlessly unlocks **Endless Wilds** once the Warden falls.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/meadow-awakening.jpg" alt="Wave 1 Meadow Awakening combat against Chuchus and Boko Raiders" />
      <br />
      <strong>Wave 1 · Meadow Awakening (0:00–1:00)</strong><br />
      <sub>Golden noon skirmishes against translucent Chuchus &amp; horned Boko Raiders, breakable clay pots, and early Spirit Shard combos.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/shrine-stalker.jpg" alt="Wave 2 Dusk Swarm with Ancient Stalker and Ancient Shrine purification shockwave" />
      <br />
      <strong>Wave 2 · Dusk Swarm &amp; Ancient Shrines (1:00–2:15)</strong><br />
      <sub>Swooping Dusk Keese, lunging Lizal Skirmishers, oxidized-bronze Ancient Stalker laser telegraphs, and 3.5 s Shrine purification shockwaves.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/relic-surge.jpg" alt="Wave 3 Relic Surge with all six evolved relics active against elite hordes" />
      <br />
      <strong>Wave 3 · Relic Surge &amp; Evolutions (2:15–3:45)</strong><br />
      <sub>Maxed Relics fuse with Blessings into six high-spectacle Evolutions shredding dense elite waves across the ruins.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/ancient-warden.jpg" alt="Wave 4 Crimson Sunset boss duel against the Ancient Warden Colossus" />
      <br />
      <strong>Wave 4 · The Ancient Warden (3:45–4:30+)</strong><br />
      <sub>Crimson twilight sky, colossal AoE ground slams, and enraged curved 16-orb malice volleys—defeat it to unlock <em>Endless Wilds</em>.</sub>
    </td>
  </tr>
</table>

---

## Dedicated 3D Hero Studio & Mobile Touch

<table>
  <tr>
    <td width="58%" align="center" valign="top">
      <img src="docs/screenshots/hero-studio.jpg" alt="Aelion in the dedicated backlit anime-cel Hero Studio viewer" />
      <br />
      <strong>Aelion Hero Studio (<code>?showcase=hero</code>)</strong><br />
      <sub>Lazy-loaded studio viewer reusing the single shared <code>WebGLRenderer</code>—featuring backlit anime-cel face/hair/cloth shading, selective HDR bloom, tucked scabbard, animation clip switching, and <code>face</code> / <code>bust</code> / <code>full</code> orbit presets.</sub>
    </td>
    <td width="42%" align="center" valign="top">
      <img src="docs/screenshots/mobile-touch.jpg" alt="WILDSONG portrait mobile gameplay showing floating virtual touch joystick and glowing cyan Dash button" width="235" />
      <br />
      <strong>First-Class Mobile Phone &amp; PWA</strong><br />
      <sub>Real portrait touch play: direct floating virtual stick, stamina-ring haptic Wind-Dash, portrait FOV boss padding, Wake Lock, adaptive <code>High</code>/<code>Low</code> quality, and offline Service Worker launch.</sub>
    </td>
  </tr>
</table>

---

## Relic Arsenal & 36-Milestone Progression

Every Relic gains a distinct visible verb at **Lv 2, Lv 3, Lv 4, and Lv 5**, then transforms into its **Evolution** when paired with its matching Blessing:

| Relic | Level 2 → 5 Milestones | Paired Blessing | Evolution | Signature Transformation |
|---|---|---|---|---|
| **Gale Blade** | Backcut → 3rd-Beat 360° Spin → Piercing Wind Edge → Dash Cut | *Hylian Whetstone* | **Tempest Sever** | Every swing is 360° + 4 returning wind crescents + crit gusts |
| **Rune Boomerang** | Ricochet → Twin Figure-8 Arc → Catch & Re-throw → Rune Trail | *Swiftleaf Feather* | **Astral Chakram** | Twin speed-scaled chakrams with instant Wind-Dash slicing recall |
| **Spirit Orbs** | Breathing Orbit → Kindred Threads → Warding Lights (blocks orbs) → Seeker | *Echo Prism* | **Sanctuary Ring** | 5-orb closed ring that intercepts enemy orbs & refracts them into beams |
| **Ember Bombs** | Scatter Sparks → Fuse Chain → Scorched Earth → Twin Lob | *Chrono Amber* | **Calamity Meteor** | 0.6 s Chrono-Amber stasis freeze → shattering meteor + ember storm |
| **Skyfall Arrows** | Marked Prey (+50%) → 5-Arrow Rain Line → Shatterfall Shards → Sky Pin | *Magnet Stone* | **Divine Barrage** | Sky rune vortex pulls enemies inward → 12-arrow divine volley |
| **Gale Pulse** | Echo Ring → Updraft (+30% airborne dmg) → Return to Sender → Second Wind Heal | *Hearty Truffle* | **Zephyr Dominion** | Permanent cyclone aura, HP-scaled shockwave & 1-hit wind shield |

---

## Controls

| Action | Desktop | Mobile / Touch |
|---|---|---|
| **Move** | `W A S D` or Arrow Keys | Drag anywhere in the main touch zone (floating virtual joystick) |
| **Wind-Dash** *(invulnerable burst)* | `Space` or `Shift` | Tap the bottom-right **Dash** button (stamina ring + haptics) |
| **Draft Relic / Evolution** | `1` / `2` / `3` or Click card | Tap card |
| **Pause / Quality Toggle** | `Esc` or `P` | Tap top-right Pause button |

---

## Architecture

```text
src/
├── gameplay/       # Deterministic 1/60s seeded simulation, waves, weapons, shrines, SpatialHash, 34 unit tests
├── types/          # Immutable WorldSnapshot, InputIntent & GameplayEvent contracts
├── core/           # CameraRig (3/4 + portrait FOV), InputController (KB + touch), PostPipeline (WebGL2 depth + HDR bloom), MobilePwa
├── game/           # Shared WebGLRenderer lifecycle, zero-reflow Game loop, debug/test/diagnostics hooks
├── world/          # Procedural BotwWorld, 4×4 frustum-culled MeadowGrass, batched AelionRig, EnemyVisualPool, PickupVisualPool
├── vfx/            # Pooled O(1) combat VFX, shrine purification rings, boss telegraphs & rim lighting
├── audio/          # Procedural Web Audio synthesizer & dynamic sound effects (SoundEngine)
└── ui/             # Zero-thrash BotW-styled HUD, Blessing of the Wilds draft modal, title/victory/gameover screens
```

- **Strict Sim/Render Separation:** `src/gameplay/**` has zero Three.js dependencies and runs deterministically from any seed via `createSeededRandom` (`src/utils/random.ts`).
- **One Shared `WebGLRenderer`:** Reused cleanly between live gameplay and `?showcase=hero` via `renderer.state.reset()`—zero leaked contexts.
- **Programmatic QA Hooks:** `window.__WILDSONG_DEBUG__`, `window.__THREE_GAME_TEST_HOOKS__`, and `window.__THREE_GAME_DIAGNOSTICS__` drive deterministic stepping, state forcing, quality toggling, and live draw-call/frame telemetry.

---

## Quick Start & Testing

**Prerequisites:** Node.js `22+` and npm.

```bash
git clone https://github.com/xLillium/t3-botw-survivors.git
cd t3-botw-survivors
npm install
npm run dev
```

Open **http://127.0.0.1:5188** to play (or **http://127.0.0.1:5188/?showcase=hero** for the Hero Studio).

| Command | What it verifies |
|---|---|
| `npm run build` | TypeScript strict type-check (`tsc`) + production Vite 8 bundle (`vite build`) |
| `node --test --test-force-exit --experimental-strip-types src/gameplay/__tests__/gameplay.test.ts` | All **34 deterministic gameplay tests** (movement, dash, all 6 base + 6 evolved weapons, 36 level milestones, shrines, pots, boss telegraphs, full public-API Warden victory run) |
| `npm test` | **9 Playwright GPU browser tests** (`desktop-chrome`, `mobile-chrome`, `pwa-preview`, offline SW launch, Hero Studio lazy chunk, responsive portrait/landscape) |
| `npm run inspect:canvas` | Captures live draw calls, triangles, geometry/texture counts, and canvas pixel health |

---

<details>
<summary>Launch film audio &amp; media credits</summary>

- **Full 1080p MP4 (26.5 MB, H.264 + AAC):** [wildsong-launch-1080p.mp4](https://raw.githubusercontent.com/xLillium/t3-botw-survivors/media/wildsong-launch-1080p.mp4)
- **Music:** *"A New Life"* by Eugenio Mininni ([Mixkit Free Music Licence](https://mixkit.co/free-stock-music/discover/a-new-life/))
- **Sound Effects:** Kenney *Interface Sounds* &amp; *RPG Audio* ([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)), Mixkit *Modern technology select* &amp; *Paper quick slice* ([Mixkit SFX Free Licence](https://mixkit.co/license/#sfxFree))
- **Footage &amp; Visuals:** Original real-time WebGL recordings captured directly from *WILDSONG: Echoes of the Ruins*

</details>

<div align="center">

<br />

<img src="docs/screenshots/hero-ruins.jpg" alt="Aelion poised in the sunlit ancient ruins of WILDSONG" width="100%" />

<br />
<sub>Built with Three.js, TypeScript, Vite, Web Audio, and <a href="https://t3.codes">T3 Code</a>.</sub>

</div>
