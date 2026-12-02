import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

/**
 * Procedural painterly CanvasTextures for the sunlit Hyrule-inspired plateau,
 * weathered limestone ruins, ancient clay amphorae, and soft contact shadows.
 */

export const MEADOW_TRAILS = [-Math.PI * 0.75, -Math.PI * 0.25, Math.PI * 0.5, 0.045];

export function meadowTrailAngle(direction: number, radius: number): number {
  return direction + Math.sin((radius - 10) * 0.17) * Math.sin((radius - 22) * 0.12) * 0.16;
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

  // Paint within the same world-space trails used by the grass mask. Interrupted
  // ruts, soft banks of damp earth, and light grit stay registered at every LOD.
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(pxPerMeter, pxPerMeter);
  for (let lane = 0; lane <= MEADOW_TRAILS.length; lane++) {
    const ring = lane === MEADOW_TRAILS.length;
    const dir = MEADOW_TRAILS[lane] ?? 0;
    const at = (t: number, offset: number): [number, number] => {
      if (ring) {
        const a = t * Math.PI * 2;
        const r = 29.5 + 3.2 * Math.sin(3 * a + 0.65) + 1.1 * Math.cos(5 * a - 1.1) + offset;
        return [r * Math.cos(a), r * Math.sin(a)];
      }
      const r = 9.35 + t * 38.3,
        a = meadowTrailAngle(dir, r);
      return [r * Math.cos(a) - offset * Math.sin(a), r * Math.sin(a) + offset * Math.cos(a)];
    };
    ctx.save();
    const trail = new Path2D();
    const steps = ring ? 290 : 84;
    for (const side of [-1, 1]) {
      for (let j = 0; j <= steps; j++) {
        const t = (side < 0 ? j : steps - j) / steps;
        const w = (ring ? 1.48 : 2.03) + 0.21 * Math.sin(t * 46 + dir) + rng() * 0.43;
        const [x, z] = at(t, side * w);
        if (side < 0 && j === 0) trail.moveTo(x, z);
        else trail.lineTo(x, z);
      }
    }
    trail.closePath();
    ctx.fillStyle = ring ? 'rgba(144,112,72,0.41)' : 'rgba(157,122,75,0.60)';
    ctx.fill(trail);
    ctx.clip(trail);
    for (let i = 0; i < (ring ? 510 : 145); i++) {
      const t = rng(),
        offset = (rng() - 0.5) * 3.9;
      const [x, z] = at(t, offset);
      const radius = 0.18 + rng() * 0.89;
      const wash = ctx.createRadialGradient(x, z, 0, x, z, radius);
      wash.addColorStop(0, Math.abs(offset) > 0.88 ? 'rgba(77,75,46,.78)' : 'rgba(210,172,111,.68)');
      wash.addColorStop(1, 'rgba(124,101,63,0)');
      ctx.fillStyle = wash;
      ctx.fillRect(x - radius, z - radius, 2 * radius, 2 * radius);
    }
    // Wheel and foot wear cuts short arcs into the trail. Keep the centre ridge.
    for (let i = 0; i < (ring ? 235 : 92); i++) {
      const t = rng(),
        side = rng() < 0.5 ? -1 : 1;
      const offset = side * (0.62 + 0.13 * Math.sin(t * 31) + rng() * 0.16);
      const run = (0.6 + rng() * 2.9) / (ring ? 188 : 38.3);
      for (let lip = 0; lip < 2; lip++) {
        ctx.beginPath();
        for (let j = 0; j <= 4; j++) {
          const [x, z] = at(t + (run * j) / 4, offset + lip * 0.095);
          if (!j) ctx.moveTo(x, z);
          else ctx.lineTo(x, z);
        }
        ctx.lineWidth = lip ? 0.068 : 0.13;
        ctx.strokeStyle = lip ? 'rgba(207,174,115,.35)' : 'rgba(89,65,41,.37)';
        ctx.stroke();
      }
    }
    for (let i = 0; i < (ring ? 6000 : 1550); i++) {
      const [x, z] = at(rng(), (rng() - 0.5) * 4.5);
      const w = 0.024 + rng() * rng() * 0.105,
        h = w * (0.35 + rng() * 0.48);
      ctx.fillStyle = 'rgba(78,67,48,.46)';
      ctx.fillRect(x, z, w, h * 1.6);
      ctx.fillStyle = i % 3 ? 'rgba(189,167,122,.63)' : 'rgba(218,201,158,.68)';
      ctx.fillRect(x - w * 0.1, z - h * 0.46, w * 0.85, h);
    }
    const scatter = createSeededRandom(7834 + lane);
    for (let i = 0; i < (ring ? 105 : 28); i++) {
      const t = scatter();
      const [x, z] = at(t, (scatter() - .5) * 2.4);
      ctx.save();
      ctx.translate(x, z);
      ctx.rotate(scatter() * 3);
      if (i % 4 === 0) {
        const length = .20 + scatter() * .30;
        ctx.scale(length, length * .64);
        const stone = new Path2D();
        stone.moveTo(-1, -.35); stone.lineTo(-.53, -.80); stone.lineTo(.65, -.59);
        stone.lineTo(1, .06); stone.lineTo(.43, .73); stone.lineTo(-.86, .51); stone.closePath();
        ctx.fillStyle = '#73694d'; ctx.fill(stone);
        ctx.translate(-.06, -.15);
        ctx.fillStyle = i % 3 ? '#b9ac8a' : '#9a9e85'; ctx.fill(stone);
      } else {
        for (let j = 0; j < 5; j++) {
          ctx.translate((scatter() - .5) * .51, (scatter() - .5) * .35);
          ctx.rotate(scatter() * 2);
          ctx.beginPath(); ctx.moveTo(-.13, 0); ctx.quadraticCurveTo(-.01, -.11, .16, .014);
          ctx.quadraticCurveTo(.01, .075, -.13, 0);
          ctx.fillStyle = j % 3 ? '#9a793f' : '#cda05a'; ctx.fill();
        }
      }
      ctx.restore();
    }
    ctx.restore();
  }
  ctx.restore();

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
  // Silt and pulverized limestone fill the joints almost flush with the flags.
  ctx.fillStyle = '#a29578';
  ctx.beginPath();
  ctx.arc(0, 0, 10.12, 0, Math.PI * 2);
  ctx.fill();

  // Stagger the joints by course. Each stone gets a shallow sunward bevel,
  // mineral strokes, occasional hairline fissures and creeping moss/lichen along outer joints.
  const courses = [0.02, 1.92, 3.08, 4.55, 6.05, 7.68, 9.24, 10.12];
  const blocks = [6, 12, 16, 20, 24, 28, 32];
  const stone = ['#bbac89', '#c1b399', '#aaa993', '#b69e7b', '#c7b99b', '#afb09a', '#b6a486'];
  for (let row = 0; row < blocks.length; row++) {
    const n = blocks[row];
    const step = Math.PI * 2 / n;
    for (let i = 0; i < n; i++) {
      const a = (i + (row % 2) * 0.48) * step + 0.073 * row;
      const mid = a + step * 0.5;
      const r0 = courses[row] + (row >= 4 ? 0.032 : 0.024);
      const outerChip = row === 6 ? rng() * 0.49 : row === 5 ? rng() * 0.08 : 0;
      const r1 = courses[row + 1] - (row >= 4 ? 0.032 : 0.024) - outerChip;
      const gap = (row >= 4 ? 0.032 : 0.024) / ((r0 + r1) * 0.5);
      const slab = new Path2D();
      // Short diagonal breaks interrupt the outer corners of the flags.
      const chip = .045 + rng() ** 2 * .27;
      slab.moveTo(Math.cos(a + gap) * (r1 - chip), Math.sin(a + gap) * (r1 - chip));
      slab.arc(0, 0, r1, a + gap + chip / r1, a + step - gap - chip * .7 / r1);
      slab.lineTo(Math.cos(a + step - gap) * (r1 - chip * .6), Math.sin(a + step - gap) * (r1 - chip * .6));
      slab.arc(0, 0, r0, a + step - gap, a + gap, true);
      slab.closePath();
      ctx.save();
      ctx.clip(slab);
      ctx.fillStyle = stone[Math.floor(rng() * stone.length)];
      ctx.fill(slab);
      // Subtle cloudy iron and water stains span part of each porous flag.
      const stainR = 0.4 + rng() * 1.2;
      const stainX = Math.cos(mid) * (r0 + r1) * 0.5,
        stainZ = Math.sin(mid) * (r0 + r1) * 0.5;
      const stain = ctx.createRadialGradient(stainX, stainZ, 0, stainX, stainZ, stainR);
      stain.addColorStop(0, row > 3 ? 'rgba(107,117,77,.26)' : 'rgba(145,119,84,.25)');
      stain.addColorStop(1, 'rgba(126,103,71,0)');
      ctx.fillStyle = stain;
      ctx.fill(slab);
      ctx.save();
      ctx.translate(0.046, 0.082);
      ctx.strokeStyle = 'rgba(230,213,177,.50)';
      ctx.lineWidth = 0.14;
      ctx.stroke(slab);
      ctx.restore();
      ctx.strokeStyle = 'rgba(146,133,98,.32)';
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
      if (rng() < (row >= 4 ? 0.72 : 0.49)) {
        ctx.save();
        ctx.rotate(mid);
        ctx.beginPath();
        ctx.moveTo(r1, 0);
        ctx.lineTo(r1 - 0.22, -0.07);
        ctx.lineTo(r1 - 0.36, -0.05);
        ctx.lineTo(r1 - 0.52, -0.19);
        ctx.lineWidth = 0.032;
        ctx.strokeStyle = row >= 4 ? '#7a815d' : '#958669';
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
    const rad = i < 150 ? 7.25 + rng() * 3.05 : 5.9 + rng() * 3.5;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    const mr = 0.14 + rng() * (i < 150 ? 0.42 : 0.22);
    const mg = ctx.createRadialGradient(x, z, 0, x, z, mr);
    mg.addColorStop(0, 'rgba(128, 132, 76, 0.56)');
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
    const tip = i % 2 ? 4.65 : 7.3;
    const w = i % 2 ? 0.12 : 0.19;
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

  // Staggered ashlar courses. Chips break the upper lip of each joint;
  // paired offsets describe a lit bevel above the shaded mortar groove.
  const rows = [0, 61, 131, 189, size];
  const seams = [
    [22, 131],
    [82, 210],
    [11, 107, 198],
    [61, 182],
  ];
  for (let row = 0; row < 4; row++) {
    const top = rows[row],
      bottom = rows[row + 1];
    const bed = new Path2D();
    bed.moveTo(0, top);
    for (let x = 8; x < size; x += 8) bed.lineTo(x, top + (rng() - 0.5) * 2.8);
    bed.lineTo(size, top);
    const joints = new Path2D(bed);
    for (const left of seams[row]) {
      const tilt = (rng() - 0.5) * 4;
      joints.moveTo(left, top);
      joints.lineTo(left + tilt, top + (bottom - top) * 0.49);
      joints.lineTo(left + tilt - 1, bottom);
      // Shallow parallel tooth-chisel marks weather out before the next joint.
      for (let k = 0; k < 9; k++) {
        const x = left + 5 + k * 2.7,
          y = top + 7 + rng() * 5;
        ctx.strokeStyle = k % 2 ? 'rgba(228,216,185,.50)' : 'rgba(114,103,78,.31)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + 2 + rng() * 3, y + 3 + rng() * 4);
        ctx.stroke();
      }
      for (let i = 0; i < 30; i++) {
        const t = rng(),
          y = top + t * (bottom - top),
          x = left + tilt * t + (rng() - 0.5) * 8;
        ctx.fillStyle = i % 3 ? 'rgba(103,112,73,.53)' : 'rgba(156,159,115,.67)';
        ctx.fillRect(x, y, 1 + rng() * 4, 1 + rng() * 6);
      }
    }
    ctx.save();
    ctx.translate(1.4, 2.0);
    ctx.strokeStyle = 'rgba(235,224,196,.75)';
    ctx.lineWidth = 3.4;
    ctx.stroke(joints);
    ctx.restore();
    ctx.strokeStyle = 'rgba(108,105,82,.70)';
    ctx.lineWidth = 3.5;
    ctx.stroke(joints);
    ctx.strokeStyle = 'rgba(83,83,67,.74)';
    ctx.lineWidth = 1.25;
    ctx.stroke(joints);
    for (let i = 0; i < 50; i++) {
      const x = rng() * size,
        y = top + rng() * 4,
        w = 1 + rng() * 6;
      ctx.fillStyle = i % 3 ? 'rgba(129,134,91,.58)' : 'rgba(91,101,65,.58)';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y - 2);
      ctx.lineTo(x + w * 0.4, y + 2 + rng() * 4);
      ctx.fill();
    }
  }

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
