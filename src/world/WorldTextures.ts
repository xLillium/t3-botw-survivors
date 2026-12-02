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

  // 1. Base BotW painterly meadow undertone (warm yellow-green + olive, mid-low saturation)
  const baseGrad = ctx.createRadialGradient(cx, cy, 40, cx, cy, size * 0.5);
  baseGrad.addColorStop(0.0, '#8d9646');
  baseGrad.addColorStop(0.38, '#7e8a40');
  baseGrad.addColorStop(0.68, '#6f7c3c');
  baseGrad.addColorStop(0.84, '#797149');
  baseGrad.addColorStop(1.0, '#625e49');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, size, size);

  // 2. Soft painterly glade & earth mottling (subtle canvas variation beneath GLSL meadow shader)
  for (let i = 0; i < 420; i++) {
    const angle = rng() * Math.PI * 2;
    const distM = 9 + rng() * 42;
    const x = cx + Math.cos(angle) * distM * pxPerMeter;
    const y = cy + Math.sin(angle) * distM * pxPerMeter;
    const r = (2.6 + rng() * 6.0) * pxPerMeter;
    const roll = rng();

    const patchGrad = ctx.createRadialGradient(x, y, 0, x, y, r);
    if (roll > 0.56) {
      patchGrad.addColorStop(0, 'rgba(166, 168, 72, 0.24)');
      patchGrad.addColorStop(0.6, 'rgba(148, 152, 68, 0.12)');
      patchGrad.addColorStop(1, 'rgba(148, 152, 68, 0)');
    } else if (roll > 0.24) {
      patchGrad.addColorStop(0, 'rgba(138, 118, 68, 0.22)');
      patchGrad.addColorStop(0.6, 'rgba(132, 112, 66, 0.10)');
      patchGrad.addColorStop(1, 'rgba(132, 112, 66, 0)');
    } else {
      patchGrad.addColorStop(0, 'rgba(84, 108, 44, 0.26)');
      patchGrad.addColorStop(0.65, 'rgba(92, 112, 48, 0.12)');
      patchGrad.addColorStop(1, 'rgba(92, 112, 48, 0)');
    }
    ctx.fillStyle = patchGrad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 3. Soft painterly meadow brushstrokes (low contrast so hero & enemies dominate readability)
  ctx.lineCap = 'round';
  const strokePalette = [
    'rgba(162, 166, 74, 0.22)',
    'rgba(136, 146, 66, 0.24)',
    'rgba(104, 120, 52, 0.22)',
    'rgba(148, 130, 74, 0.18)',
    'rgba(92, 110, 48, 0.20)',
  ];
  for (let i = 0; i < 3000; i++) {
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

  // 4. Subtle dry wheel-track aggregate hints along radial trails (main ochre path & watercolor edge live in GLSL)
  for (const direction of MEADOW_TRAILS) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pxPerMeter, pxPerMeter);
    const trail = new Path2D();
    for (const side of [-1, 1]) {
      for (let i = 0; i <= 88; i++) {
        const r = 9.4 + (side < 0 ? i : 88 - i) * 0.42;
        const a = meadowTrailAngle(direction, r);
        const w = side * (1.72 + 0.34 * Math.sin(r * 0.53 + direction) + rng() * 0.38);
        const x = Math.cos(a) * r - Math.sin(a) * w;
        const z = Math.sin(a) * r + Math.cos(a) * w;
        if (side < 0 && i === 0) trail.moveTo(x, z);
        else trail.lineTo(x, z);
      }
    }
    trail.closePath();
    ctx.fillStyle = 'rgba(156,126,78,0.34)';
    ctx.fill(trail);
    ctx.clip(trail);
    for (let i = 0; i < 1200; i++) {
      const r = 9.4 + rng() * 38;
      const a = meadowTrailAngle(direction, r);
      const offset = (rng() - 0.5) * 4.6;
      const x = r * Math.cos(a) - offset * Math.sin(a);
      const z = r * Math.sin(a) + offset * Math.cos(a);
      const rut = Math.abs(Math.abs(offset) - 0.70) < 0.26;
      ctx.strokeStyle = rut ? 'rgba(188,152,98,.36)' : i % 3 ? 'rgba(110,88,58,.20)' : 'rgba(182,162,118,.34)';
      const len = 0.08 + rng() * (rut ? 1.1 : 0.45);
      ctx.lineWidth = 0.024 + rng() * 0.095;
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

  // 6. Central Ancient Sun Dial Mosaic Plaza (radius ~10.1m at origin, overgrown mossy rim & joints)
  const plazaR = 10.6 * pxPerMeter;

  // Soft mossy-earth & grass-to-stone transition halo (blends organically into meadow instead of hard ring)
  const plazaEdge = ctx.createRadialGradient(cx, cy, plazaR * 0.78, cx, cy, plazaR * 1.16);
  plazaEdge.addColorStop(0.0, 'rgba(136, 134, 96, 0.88)');
  plazaEdge.addColorStop(0.55, 'rgba(116, 122, 68, 0.54)');
  plazaEdge.addColorStop(1.0, 'rgba(112, 124, 58, 0.0)');
  ctx.fillStyle = plazaEdge;
  ctx.beginPath();
  ctx.arc(cx, cy, plazaR * 1.16, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pxPerMeter, pxPerMeter);
  // Mossy dark-earth mortar bed underneath stone slabs so cracks read as soil & moss
  ctx.fillStyle = '#5c6642';
  ctx.beginPath();
  ctx.arc(0, 0, 10.12, 0, Math.PI * 2);
  ctx.fill();

  // Stagger the joints by course. Each stone gets a shallow sunward bevel,
  // mineral strokes, occasional hairline fissures and creeping moss/lichen along outer joints.
  const courses = [0.02, 1.92, 3.08, 4.55, 6.05, 7.68, 9.24, 10.12];
  const blocks = [6, 12, 16, 20, 24, 28, 32];
  const stone = ['#aea286', '#b5a88b', '#a89d81', '#b2a588', '#b7ac91', '#afa489'];
  for (let row = 0; row < blocks.length; row++) {
    const n = blocks[row];
    const step = Math.PI * 2 / n;
    for (let i = 0; i < n; i++) {
      const a = (i + (row % 2) * 0.48) * step + 0.073 * row;
      const mid = a + step * 0.5;
      const r0 = courses[row] + (row >= 4 ? 0.032 : 0.024);
      const outerChip = row === 6 ? rng() * 0.24 : row === 5 ? rng() * 0.08 : 0;
      const r1 = courses[row + 1] - (row >= 4 ? 0.032 : 0.024) - outerChip;
      const gap = (row >= 4 ? 0.032 : 0.024) / ((r0 + r1) * 0.5);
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
      ctx.strokeStyle = 'rgba(232,217,182,.72)';
      ctx.lineWidth = 0.085;
      ctx.stroke(slab);
      ctx.restore();
      ctx.strokeStyle = 'rgba(84,78,56,.52)';
      ctx.lineWidth = 0.06;
      ctx.stroke(slab);
      for (let j = 0; j < 42; j++) {
        const rad = r0 + rng() * (r1 - r0);
        const ang = a + rng() * step;
        const x = rad * Math.cos(ang), z = rad * Math.sin(ang);
        ctx.strokeStyle = j % 3 ? 'rgba(229,215,178,.22)' : 'rgba(116,112,86,.30)';
        ctx.lineWidth = 0.015 + rng() * 0.05;
        ctx.beginPath();
        ctx.moveTo(x, z);
        ctx.lineTo(x + 0.04 + rng() * 0.45, z - rng() * 0.10);
        ctx.stroke();
      }
      if (rng() < (row >= 4 ? 0.34 : 0.18)) {
        ctx.save();
        ctx.rotate(mid);
        ctx.beginPath();
        ctx.moveTo(r1, 0);
        ctx.lineTo(r1 - 0.22, -0.07);
        ctx.lineTo(r1 - 0.36, -0.05);
        ctx.lineTo(r1 - 0.52, -0.19);
        ctx.lineWidth = 0.032;
        ctx.strokeStyle = row >= 4 ? '#687444' : '#85826c';
        ctx.stroke();
        ctx.restore();
      }
      if (row > 1 && rng() < (row === 6 ? 0.92 : row === 5 ? 0.58 : 0.26)) {
        const start = mid - rng() * step * 0.45;
        const mossCount = row === 6 ? 64 : row === 5 ? 46 : 30;
        for (let j = 0; j < mossCount; j++) {
          const ang = start + rng() * step * 0.55;
          const depth = row === 6 ? 0.48 : row === 5 ? 0.32 : 0.20;
          const rad = r1 - rng() * rng() * depth;
          ctx.fillStyle = j % 3 === 0 ? 'rgba(92,114,48,.76)' : j % 3 === 1 ? 'rgba(122,138,56,.68)' : 'rgba(148,150,66,.58)';
          ctx.fillRect(Math.cos(ang) * rad, Math.sin(ang) * rad, 0.055 + rng() * 0.14, 0.055 + rng() * 0.06);
        }
      }
      ctx.restore();
    }
  }

  // Soft creeping moss tufts painted along the outer plaza rim and course cracks
  for (let i = 0; i < 220; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = i < 150 ? 9.15 + rng() * 1.15 : 5.9 + rng() * 3.5;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    const mr = 0.14 + rng() * (i < 150 ? 0.42 : 0.22);
    const mg = ctx.createRadialGradient(x, z, 0, x, z, mr);
    mg.addColorStop(0, 'rgba(104, 126, 48, 0.62)');
    mg.addColorStop(0.55, 'rgba(126, 142, 58, 0.34)');
    mg.addColorStop(1, 'rgba(126, 142, 58, 0)');
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(x, z, mr, 0, Math.PI * 2);
    ctx.fill();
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
