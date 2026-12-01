import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

/**
 * Procedural painterly CanvasTextures for the sunlit Hyrule-inspired plateau,
 * weathered limestone ruins, ancient clay amphorae, and soft contact shadows.
 */

export const MEADOW_TRAILS = [-Math.PI * 0.75, -Math.PI * 0.25, Math.PI * 0.5];

export function meadowTrailAngle(direction: number, radius: number): number {
  return direction + Math.sin((radius - 10) * 0.17) * Math.sin((radius - 22) * 0.12) * 0.11;
}

export function createMeadowTerrainTexture(): THREE.CanvasTexture {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for meadow terrain texture.');
  }

  const rng = createSeededRandom(42077);
  const cx = size * 0.5;
  const cy = size * 0.5;
  // Paint in world metres with positive Z pointing down the canvas.
  const pxPerMeter = size / 128;

  // 1. Base BotW Ranch Ruins meadow gradient (warm yellow-green + ochre, mid-low saturation)
  const baseGrad = ctx.createRadialGradient(cx, cy, 40, cx, cy, size * 0.5);
  baseGrad.addColorStop(0.0, '#9a964c');
  baseGrad.addColorStop(0.38, '#8d8c45');
  baseGrad.addColorStop(0.68, '#7e8141');
  baseGrad.addColorStop(0.84, '#87764e');
  baseGrad.addColorStop(1.0, '#6a624c');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, size, size);

  // 2. Dappled sunlit yellow-green glades & warm ochre earth patches (calm mid-low saturation)
  for (let i = 0; i < 420; i++) {
    const angle = rng() * Math.PI * 2;
    const distM = 9 + rng() * 42;
    const x = cx + Math.cos(angle) * distM * pxPerMeter;
    const y = cy + Math.sin(angle) * distM * pxPerMeter;
    const r = (2.6 + rng() * 6.0) * pxPerMeter;
    const roll = rng();

    const patchGrad = ctx.createRadialGradient(x, y, 0, x, y, r);
    if (roll > 0.56) {
      patchGrad.addColorStop(0, 'rgba(174, 165, 76, 0.24)');
      patchGrad.addColorStop(0.6, 'rgba(156, 148, 72, 0.12)');
      patchGrad.addColorStop(1, 'rgba(156, 148, 72, 0)');
    } else if (roll > 0.24) {
      patchGrad.addColorStop(0, 'rgba(152, 120, 74, 0.26)');
      patchGrad.addColorStop(0.6, 'rgba(142, 114, 70, 0.12)');
      patchGrad.addColorStop(1, 'rgba(142, 114, 70, 0)');
    } else {
      patchGrad.addColorStop(0, 'rgba(104, 112, 54, 0.22)');
      patchGrad.addColorStop(0.65, 'rgba(108, 114, 58, 0.10)');
      patchGrad.addColorStop(1, 'rgba(108, 114, 58, 0)');
    }
    ctx.fillStyle = patchGrad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Soft painterly meadow brushstrokes (low contrast so hero & enemies dominate readability)
  ctx.lineCap = 'round';
  const strokePalette = [
    'rgba(172, 162, 78, 0.20)',
    'rgba(148, 142, 72, 0.22)',
    'rgba(122, 122, 62, 0.20)',
    'rgba(162, 132, 82, 0.18)',
    'rgba(112, 114, 58, 0.18)',
  ];
  for (let i = 0; i < 2800; i++) {
    const distM = 8.5 + Math.sqrt(rng()) * 41.0;
    const theta = rng() * Math.PI * 2;
    const x = cx + Math.cos(theta) * distM * pxPerMeter;
    const y = cy + Math.sin(theta) * distM * pxPerMeter;
    const windAngle = -0.38 + Math.sin(x * 0.015 + y * 0.01) * 0.28 + (rng() - 0.5) * 0.22;
    const len = (0.9 + rng() * 2.1) * pxPerMeter;

    ctx.strokeStyle = strokePalette[i % strokePalette.length];
    ctx.lineWidth = 1.6 + rng() * 2.6;
    ctx.beginPath();
    ctx.moveTo(x - Math.cos(windAngle) * len * 0.5, y - Math.sin(windAngle) * len * 0.5);
    ctx.quadraticCurveTo(
      x + (rng() - 0.5) * 3,
      y - 2.5,
      x + Math.cos(windAngle) * len * 0.5,
      y + Math.sin(windAngle) * len * 0.5,
    );
    ctx.stroke();
  }

  // A continuous broken-edged ribbon with dry wheel tracks and exposed aggregate.
  for (const direction of MEADOW_TRAILS) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pxPerMeter, pxPerMeter);
    const trail = new Path2D();
    for (const side of [-1, 1]) {
      for (let i = 0; i <= 88; i++) {
        const r = 9 + (side < 0 ? i : 88 - i) * 0.42;
        const a = meadowTrailAngle(direction, r);
        const w = side * (1.72 + 0.38 * Math.sin(r * 0.53 + direction) + rng() * 0.44);
        const x = Math.cos(a) * r - Math.sin(a) * w;
        const z = Math.sin(a) * r + Math.cos(a) * w;
        if (side < 0 && i === 0) trail.moveTo(x, z);
        else trail.lineTo(x, z);
      }
    }
    trail.closePath();
    ctx.fillStyle = 'rgba(161,133,89,0.51)';
    ctx.fill(trail);
    ctx.clip(trail);
    for (let i = 0; i < 1450; i++) {
      const r = 9 + rng() * 38;
      const a = meadowTrailAngle(direction, r);
      const offset = (rng() - 0.5) * 5;
      const x = r * Math.cos(a) - offset * Math.sin(a);
      const z = r * Math.sin(a) + offset * Math.cos(a);
      const rut = Math.abs(Math.abs(offset) - 0.72) < 0.28;
      ctx.strokeStyle = rut ? 'rgba(196,162,112,.40)' : i % 3 ? 'rgba(113,94,63,.19)' : 'rgba(193,175,134,.40)';
      const len = 0.08 + rng() * (rut ? 1.15 : 0.48);
      ctx.lineWidth = 0.024 + rng() * 0.105;
      ctx.beginPath();
      ctx.moveTo(x, z);
      ctx.lineTo(x + Math.cos(a + 0.19) * len, z + Math.sin(a + 0.19) * len);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5. Outer Cliff Rim Limestone & Moss Border (radius 44..64m)
  const rimInner = 44.5 * pxPerMeter;
  const rimOuter = 63.5 * pxPerMeter;
  const rimGrad = ctx.createRadialGradient(cx, cy, rimInner, cx, cy, rimOuter);
  rimGrad.addColorStop(0.0, 'rgba(148, 150, 122, 0.0)');
  rimGrad.addColorStop(0.18, 'rgba(156, 150, 128, 0.58)');
  rimGrad.addColorStop(0.45, 'rgba(138, 132, 114, 0.88)');
  rimGrad.addColorStop(0.78, 'rgba(104, 100, 88, 0.96)');
  rimGrad.addColorStop(1.0, 'rgba(78, 78, 72, 1.0)');
  ctx.fillStyle = rimGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, rimOuter, 0, Math.PI * 2);
  ctx.arc(cx, cy, rimInner, 0, Math.PI * 2, true);
  ctx.fill();

  // Craggy cliff strata & moss patches along rim
  for (let i = 0; i < 240; i++) {
    const ang = (i / 240) * Math.PI * 2 + (rng() - 0.5) * 0.05;
    const distM = 45.5 + rng() * 15.5;
    const rx = cx + Math.cos(ang) * distM * pxPerMeter;
    const ry = cy + Math.sin(ang) * distM * pxPerMeter;
    ctx.fillStyle =
      i % 3 === 0 ? 'rgba(106, 146, 68, 0.42)' : 'rgba(182, 174, 152, 0.34)';
    ctx.beginPath();
    const w = 9 + rng() * 19;
    const h = 2 + rng() * 4;
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(ang + Math.PI * 0.5);
    ctx.moveTo(-w, h);
    ctx.lineTo(-w * .64, -h * .32);
    ctx.lineTo(w * .29, -h);
    ctx.lineTo(w, -h * .44);
    ctx.lineTo(w * .40, h * .19);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 6. Central Ancient Sun Dial Mosaic Plaza (radius ~10.6m at origin)
  const plazaR = 10.6 * pxPerMeter;

  // Soft grass-to-stone transition halo (warm weathered sandstone/ochre)
  const plazaEdge = ctx.createRadialGradient(cx, cy, plazaR * 0.84, cx, cy, plazaR * 1.18);
  plazaEdge.addColorStop(0.0, 'rgba(176, 156, 118, 0.96)');
  plazaEdge.addColorStop(0.65, 'rgba(156, 134, 96, 0.70)');
  plazaEdge.addColorStop(1.0, 'rgba(144, 136, 78, 0.0)');
  ctx.fillStyle = plazaEdge;
  ctx.beginPath();
  ctx.arc(cx, cy, plazaR * 1.18, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pxPerMeter, pxPerMeter);
  ctx.fillStyle = '#7d7962';
  ctx.beginPath();
  ctx.arc(0, 0, 10.1, 0, Math.PI * 2);
  ctx.fill();

  // Stagger the joints by course. Each stone gets a shallow sunward bevel,
  // mineral strokes, occasional hairline fissures and lichen following its edge.
  const courses = [0.02, 1.92, 3.08, 4.55, 6.05, 7.68, 9.24, 10.12];
  const blocks = [6, 12, 16, 20, 24, 28, 32];
  const stone = ['#b2a689', '#b9ab8e', '#afa385', '#b6a98a', '#bcb095', '#b4aa90'];
  for (let row = 0; row < blocks.length; row++) {
    const n = blocks[row];
    const step = Math.PI * 2 / n;
    for (let i = 0; i < n; i++) {
      const a = (i + (row % 2) * 0.48) * step + 0.073 * row;
      const mid = a + step * 0.5;
      const r0 = courses[row] + 0.022;
      const r1 = courses[row + 1] - 0.023 - (row === 6 ? rng() * 0.13 : 0);
      const gap = 0.022 / ((r0 + r1) * 0.5);
      const slab = new Path2D();
      slab.arc(0, 0, r1, a + gap, a + step - gap);
      slab.arc(0, 0, r0, a + step - gap, a + gap, true);
      slab.closePath();
      ctx.save();
      ctx.clip(slab);
      ctx.fillStyle = stone[Math.floor(rng() * stone.length)];
      ctx.fill(slab);
      ctx.save();
      ctx.translate(0.048, 0.065);
      ctx.strokeStyle = 'rgba(236,221,186,.8)';
      ctx.lineWidth = 0.09;
      ctx.stroke(slab);
      ctx.restore();
      ctx.strokeStyle = 'rgba(96,85,65,.48)';
      ctx.lineWidth = 0.055;
      ctx.stroke(slab);
      for (let j = 0; j < 46; j++) {
        const rad = r0 + rng() * (r1 - r0);
        const ang = a + rng() * step;
        const x = rad * Math.cos(ang), z = rad * Math.sin(ang);
        ctx.strokeStyle = j % 3 ? 'rgba(233,219,182,.24)' : 'rgba(120,115,91,.31)';
        ctx.lineWidth = 0.015 + rng() * 0.05;
        ctx.beginPath();
        ctx.moveTo(x, z);
        ctx.lineTo(x + 0.04 + rng() * 0.45, z - rng() * 0.10);
        ctx.stroke();
      }
      if (rng() < 0.2) {
        ctx.save();
        ctx.rotate(mid);
        ctx.beginPath();
        ctx.moveTo(r1, 0);
        ctx.lineTo(r1 - 0.22, -0.07);
        ctx.lineTo(r1 - 0.36, -0.05);
        ctx.lineTo(r1 - 0.49, -0.19);
        ctx.lineWidth = 0.026;
        ctx.strokeStyle = '#8e8974';
        ctx.stroke();
        ctx.restore();
      }
      if (row > 2 && rng() < (row === 6 ? 0.72 : 0.20)) {
        const start = mid - rng() * step * 0.4;
        for (let j = 0; j < 38; j++) {
          const ang = start + rng() * step * 0.36;
          const rad = r1 - rng() * rng() * 0.21;
          ctx.fillStyle = j % 4 ? 'rgba(111,118,74,.68)' : 'rgba(152,149,91,.65)';
          ctx.fillRect(Math.cos(ang) * rad, Math.sin(ang) * rad, 0.045 + rng() * 0.12, 0.045);
        }
      }
      ctx.restore();
    }
  }

  // Worn brass surveying points inlaid flush with the stone.
  for (let i = 0; i < 8; i++) {
    ctx.save();
    ctx.rotate(i * Math.PI / 4);
    const tip = i % 2 ? 5.85 : 8.86;
    const w = i % 2 ? 0.26 : 0.41;
    for (const side of [-1, 1]) {
      ctx.fillStyle = side < 0 ? '#b49a65' : '#cdb785';
      ctx.beginPath();
      ctx.moveTo(0, -2.02);
      ctx.lineTo(w * side, -3.64);
      ctx.lineTo(0, -tip);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function createRuinsStoneTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for ruins stone texture.');
  }

  const rng = createSeededRandom(9012);
  ctx.fillStyle = '#c8c0ab';
  ctx.fillRect(0, 0, size, size);

  // Painterly limestone mottling
  for (let i = 0; i < 220; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const w = 10 + rng() * 28;
    const h = 6 + rng() * 18;
    ctx.fillStyle =
      i % 3 === 0
        ? 'rgba(226, 218, 198, 0.35)'
        : i % 3 === 1
          ? 'rgba(156, 148, 128, 0.32)'
          : 'rgba(130, 148, 100, 0.22)';
    ctx.beginPath();
    ctx.moveTo(x - w, y);
    ctx.bezierCurveTo(x - w * 0.4, y - h * 0.45, x + w * 0.45, y - h, x + w, y - h * 0.62);
    ctx.lineTo(x + w * 0.54, y - h * 0.14);
    ctx.lineTo(x - w * 0.62, y + h * 0.27);
    ctx.closePath();
    ctx.fill();
  }

  // Carved horizontal stone block courses & flutes
  ctx.strokeStyle = 'rgba(92, 86, 72, 0.42)';
  ctx.lineWidth = 2;
  for (let y = 32; y < size; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(242, 236, 218, 0.35)';
  ctx.lineWidth = 1.5;
  for (let y = 34; y < size; y += 48) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // Mossy base & crown tinting
  const mossTop = ctx.createLinearGradient(0, 0, 0, 58);
  mossTop.addColorStop(0, 'rgba(105, 121, 82, 0.24)');
  mossTop.addColorStop(1, 'rgba(98, 152, 62, 0)');
  ctx.fillStyle = mossTop;
  ctx.fillRect(0, 0, size, 58);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export function createPotTerracottaTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for pot texture.');
  }

  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0.0, '#b54932');
  grad.addColorStop(0.28, '#d46243');
  grad.addColorStop(0.55, '#c95539');
  grad.addColorStop(0.85, '#963b28');
  grad.addColorStop(1.0, '#6e2a1d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Dark glazed belly band
  ctx.fillStyle = '#47241e';
  ctx.fillRect(0, 92, size, 52);

  // Gold Hylian geometric triangles & trim lines
  ctx.fillStyle = '#ebbd52';
  ctx.fillRect(0, 88, size, 5);
  ctx.fillRect(0, 144, size, 5);

  const count = 8;
  const step = size / count;
  for (let i = 0; i < count; i++) {
    const x0 = i * step;
    ctx.beginPath();
    ctx.moveTo(x0 + 4, 138);
    ctx.lineTo(x0 + step * 0.5, 98);
    ctx.lineTo(x0 + step - 4, 138);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

let sharedShadowTex: THREE.CanvasTexture | null = null;

export function getSharedContactShadowTexture(): THREE.CanvasTexture {
  if (sharedShadowTex) return sharedShadowTex;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for shadow texture.');
  }

  const c = size * 0.5;
  const grad = ctx.createRadialGradient(c, c, 4, c, c, c);
  grad.addColorStop(0.0, 'rgba(24, 34, 22, 0.58)');
  grad.addColorStop(0.52, 'rgba(26, 38, 24, 0.30)');
  grad.addColorStop(0.85, 'rgba(26, 38, 24, 0.07)');
  grad.addColorStop(1.0, 'rgba(26, 38, 24, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  sharedShadowTex = tex;
  return tex;
}
