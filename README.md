<div align="center">

<img src="assets/icon.svg" width="76" height="76" alt="WILDSONG emblem" />

# WILDSONG: Echoes of the Ruins

**A Breath-of-the-Wild-inspired 3D browser survivors action game built with Three.js, TypeScript, and Vite.**

Weave through monster hordes as **Aelion, the Wilds Wanderer**, purify **Ancient Shrines**, evolve six relic weapons, and topple the **Ancient Warden Colossus** at crimson sunset—running natively on desktop browsers and mobile touch screens with zero downloads.

[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Three.js](https://img.shields.io/badge/Three.js-0.184-000000?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org/)
[![Vite](https://img.shields.io/badge/Vite-8.0-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Platform](https://img.shields.io/badge/WebGL-Desktop_%26_Mobile_PWA-4CE8D6?style=flat-square)](#built-for-web--mobile-phone)
[![Tests](https://img.shields.io/badge/Gameplay_Tests-34%20passing-2EA043?style=flat-square)](#development--testing)

<br />

<img src="docs/screenshots/hero-ruins.jpg" alt="Aelion standing on a glowing Sheikah stone pedestal at golden hour in WILDSONG: Echoes of the Ruins" width="100%" />

</div>

---

## Launch Trailer (60 s)

<!--
  HOW TO ENABLE THE INLINE GITHUB VIDEO PLAYER:
  1. Open this README.md in the GitHub web editor (or any GitHub Issue/PR comment box).
  2. Drag & drop `artifacts/launch-film/out/wildsong-launch-github-10mb.mp4` (< 10 MB, 720p H.264 + AAC).
  3. GitHub uploads it and returns a `https://github.com/user-attachments/assets/...` URL.
  4. Paste that bare URL on its own line below (removing the placeholder image link) and commit!
-->

<div align="center">

[![Watch the WILDSONG 60s Launch Trailer](docs/screenshots/ancient-warden.jpg)](#launch-trailer-60-s)

<sub><em>60-second launch film built with Remotion &amp; Cinetic — 100% real-time captured WebGL desktop &amp; mobile gameplay.</em></sub>

</div>

<details>
<summary>Trailer audio &amp; asset credits</summary>

- **Music:** *"A New Life"* by Eugenio Mininni ([Mixkit Free Music Licence](https://mixkit.co/free-stock-music/discover/a-new-life/))
- **Sound Effects:** Kenney *Interface Sounds* &amp; *RPG Audio* ([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)), Mixkit *Modern technology select* &amp; *Paper quick slice* ([Mixkit SFX Free Licence](https://mixkit.co/license/#sfxFree))
- **Footage &amp; Visuals:** Original real-time WebGL recordings captured directly from *WILDSONG: Echoes of the Ruins*

</details>

---

## Gameplay Phases

A run spans a full real-time lighting arc—from golden noon across ancient ruins to a crimson twilight boss arena—and unlocks **Endless Wilds** after victory.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/meadow-awakening.jpg" alt="Wave 1 Meadow Awakening combat against Chuchus and Boko Raiders" />
      <br />
      <strong>Wave 1 · Meadow Awakening (0:00–1:00)</strong><br />
      <sub>Golden noon skirmishes against Chuchus &amp; Boko Raiders, clay pot drops, and early relic drafts.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/shrine-stalker.jpg" alt="Wave 2 Dusk Swarm with Ancient Stalker and Ancient Shrine purification shockwave" />
      <br />
      <strong>Wave 2 · Dusk Swarm &amp; Ancient Shrines (1:00–2:15)</strong><br />
      <sub>Dusk Keese, lunging Lizals, tracking Ancient Stalker lasers, and 3.5 s Shrine purification shockwaves.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/relic-surge.jpg" alt="Wave 3 Relic Surge with all six evolved relics active against elite hordes" />
      <br />
      <strong>Wave 3 · Relic Surge &amp; Evolutions (2:15–3:45)</strong><br />
      <sub>Maxed relics pair with Blessings to awaken six high-impact weapon evolutions against elite hordes.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/ancient-warden.jpg" alt="Wave 4 Crimson Sunset boss duel against the Ancient Warden Colossus" />
      <br />
      <strong>Wave 4 · The Ancient Warden (3:45–4:30+)</strong><br />
      <sub>Crimson twilight sky, colossal AoE slams, and enraged curved 16-orb malice volleys—then <em>Endless Wilds</em>.</sub>
    </td>
  </tr>
</table>

---

## Built for Web & Mobile Phone

<table>
  <tr>
    <td width="64%" valign="middle">

- **Instant Zero-Download WebGL:** Runs directly in modern desktop and mobile browsers via a shared `WebGLRenderer`, instanced enemy & shadow pools, static world matrix freezing, and sector-culled ruins.
- **Native Touch Controls & Haptics:** Direct floating virtual joystick (`#touch-move-zone`) and stamina-ring **Wind-Dash** button with haptic pulse (`navigator.vibrate`), pointer capture, and zero browser scroll/zoom interference.
- **Portrait-Aware Camera & PWA:** Dynamic `100dvh` / `visualViewport` layout, automatic portrait FOV padding so bosses and telegraphs stay in view, Screen Wake Lock, and installable PWA manifest.
- **Adaptive Quality (`High` / `Low`):** Persisted quality toggle scaling DPR, SMAA, depth prepass, and bloom resolution for smooth play across laptops and phones.

    </td>
    <td width="36%" align="center" valign="middle">
      <img src="docs/screenshots/mobile-touch.jpg" alt="WILDSONG portrait mobile gameplay showing floating virtual touch joystick and glowing cyan Dash button" width="260" />
      <br />
      <sub>Real portrait touch build: floating joystick + stamina-ring Wind-Dash.</sub>
    </td>
  </tr>
</table>

---

## Relic Arsenal & Evolutions

Reach **Level 5** on any Relic while holding its paired **Blessing** to unlock its Evolution on your next draft or Shrine chest:

| Base Relic | Paired Blessing | Evolved Form | Signature Evolution Effect |
|---|---|---|---|
| **Gale Blade** | *Hylian Whetstone* | **Tempest Sever** | 360° storm slash + 4 returning wind crescents + crit gusts |
| **Rune Boomerang** | *Swiftleaf Feather* | **Astral Chakram** | Twin speed-scaled chakrams with instant Wind-Dash recall |
| **Spirit Orbs** | *Echo Prism* | **Sanctuary Ring** | 5-orb closed ring that blocks & refracts enemy projectiles into beams |
| **Ember Bombs** | *Chrono Amber* | **Calamity Meteor** | 0.6 s Chrono-Amber stasis freeze followed by meteor & ember storm |
| **Skyfall Arrows** | *Magnet Stone* | **Divine Barrage** | Sky vortex enemy pull + 12-arrow divine crystal volley |
| **Gale Pulse** | *Hearty Truffle* | **Zephyr Dominion** | Permanent cyclone aura, HP-scaled shockwave & 1-hit wind shield |

---

## Controls

| Action | Desktop | Mobile / Touch |
|---|---|---|
| **Move** | `W A S D` or Arrow Keys | Drag anywhere on left/main touch zone (floating virtual stick) |
| **Wind-Dash** *(invulnerable burst)* | `Space` or `Shift` | Tap the bottom-right **Dash** button |
| **Draft Relic** | `1` / `2` / `3` or Click card | Tap card |
| **Pause** | `Esc` or `P` | Tap top-right Pause button |

---

## Architecture

- **Deterministic Simulation (`src/gameplay/**`):** Pure, frame-independent `1/60 s` simulation powered by `createSeededRandom` (`src/utils/random.ts`). Rendering never owns gameplay state—it reads immutable `WorldSnapshot`s and emits `InputIntent`s behind `src/types/contracts.ts`.
- **Painterly Cel Visuals (`src/world/**`, `src/vfx/**`, `src/core/PostPipeline.ts`):** Soft 2–3 band toon lighting, warm sun + cool sky fill, aerial haze, bloom-driven Sheikah cyan runes, instanced enemy/pickup pools (`EnemyVisualPool`, `PickupVisualPool`), and pooled combat VFX (`VfxSystem`).
- **Hero Studio Viewer (`?showcase=hero`):** Dedicated character showcase reusing the single shared `WebGLRenderer` (`src/main.ts`) with orbit presets (`face`, `bust`, `full`) and animation clip inspection.

---

## Quick Start

**Prerequisites:** Node.js `22+` and npm.

```bash
git clone https://github.com/xLillium/t3-botw-survivors.git
cd t3-botw-survivors
npm install
npm run dev
```

Open **http://127.0.0.1:5188** to play (or **http://127.0.0.1:5188/?showcase=hero** for the Aelion 3D Hero Showcase).

---

## Development & Testing

| Command | Purpose |
|---|---|
| `npm run dev` | Start Vite dev server on `127.0.0.1:5188` |
| `npm run build` | Type-check (`tsc`) and build production bundle (`vite build`) |
| `node --test --test-force-exit --experimental-strip-types src/gameplay/__tests__/gameplay.test.ts` | Run all 34 deterministic gameplay simulation & evolution tests |
| `npm test` | Run Playwright GPU visual regression suite (`tests/visual.spec.ts`) |
| `npm run inspect:canvas` | Measure renderer draw calls, triangles, and canvas health |

---

<div align="center">
<sub>Built with Three.js, TypeScript, Vite, and <a href="https://t3.codes">T3 Code</a>.</sub>
</div>
