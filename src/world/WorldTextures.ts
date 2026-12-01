import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

/**
 * Procedural painterly CanvasTextures for the sunlit Hyrule-inspired plateau,
 * weathered limestone ruins, ancient clay amphorae, and soft contact shadows.
 */

export function createMeadowTerrainTexture(): THREE.CanvasTexture {
  const size = 1024;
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
  // UV maps [-64..64] meters across [0..1024] pixels -> 8 px per meter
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

  // 4. Warm ochre dirt & ancient flagstone trails toward the 3 Shrine directions
  // Typical cardinal shrine directions: NW (-2.35 rad), NE (-0.78 rad), South (1.57 rad)
  const pathAngles = [-Math.PI * 0.75, -Math.PI * 0.25, Math.PI * 0.5];
  for (const baseAng of pathAngles) {
    for (let step = 0; step < 38; step++) {
      const t = step / 37;
      const distM = 10.2 + t * 28.0;
      const meander = Math.sin(t * Math.PI * 2.2 + baseAng) * 0.09;
      const ang = baseAng + meander;
      const px = cx + Math.cos(ang) * distM * pxPerMeter;
      const py = cy + Math.sin(ang) * distM * pxPerMeter;
      const widthPx = (3.1 - t * 0.7 + Math.sin(step * 1.3) * 0.28) * pxPerMeter;

      const dirtGrad = ctx.createRadialGradient(px, py, widthPx * 0.15, px, py, widthPx);
      dirtGrad.addColorStop(0.0, 'rgba(156, 122, 74, 0.64)');
      dirtGrad.addColorStop(0.55, 'rgba(146, 116, 72, 0.36)');
      dirtGrad.addColorStop(1.0, 'rgba(138, 114, 70, 0)');
      ctx.fillStyle = dirtGrad;
      ctx.beginPath();
      ctx.arc(px, py, widthPx, 0, Math.PI * 2);
      ctx.fill();

      // Scattered weathered path cobblestones
      if (step % 2 === 0) {
        const sx = px + (rng() - 0.5) * widthPx * 0.65;
        const sy = py + (rng() - 0.5) * widthPx * 0.65;
        ctx.fillStyle = 'rgba(176, 162, 132, 0.40)';
        ctx.beginPath();
        ctx.ellipse(sx, sy, 4.2 + rng() * 3.5, 2.8 + rng() * 2.4, rng() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
    }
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
    ctx.ellipse(rx, ry, 8 + rng() * 12, 4 + rng() * 7, ang + Math.PI * 0.5, 0, Math.PI * 2);
    ctx.fill();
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

  // Main warm weathered limestone disc (calmer mid-value so combat VFX & telegraphs pop)
  const stoneGrad = ctx.createRadialGradient(cx - 10, cy - 10, 4, cx, cy, plazaR);
  stoneGrad.addColorStop(0.0, '#c8ba98');
  stoneGrad.addColorStop(0.58, '#b6a786');
  stoneGrad.addColorStop(0.88, '#a49678');
  stoneGrad.addColorStop(1.0, '#8d7f63');
  ctx.fillStyle = stoneGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, plazaR * 0.96, 0, Math.PI * 2);
  ctx.fill();

  // Radial masonry joint seams
  ctx.strokeStyle = 'rgba(116, 106, 86, 0.42)';
  ctx.lineWidth = 1.5;
  const ringRadii = [0.24, 0.46, 0.68, 0.86, 0.95];
  for (const rr of ringRadii) {
    ctx.beginPath();
    ctx.arc(cx, cy, plazaR * rr, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let s = 0; s < 24; s++) {
    const a = (s / 24) * Math.PI * 2;
    const inner = s % 2 === 0 ? plazaR * 0.24 : plazaR * 0.46;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * plazaR * 0.95, cy + Math.sin(a) * plazaR * 0.95);
    ctx.stroke();
  }

  // Burnished Gold Inlay Sun-Dial Compass Star (8-pointed Hylian sun motif)
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 8; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 4);
    const isCardinal = i % 2 === 0;
    const tipLen = plazaR * (isCardinal ? 0.84 : 0.64);
    const halfW = plazaR * (isCardinal ? 0.095 : 0.065);
    ctx.fillStyle = isCardinal ? '#ddb04a' : '#c99b3b';
    ctx.beginPath();
    ctx.moveTo(0, -plazaR * 0.16);
    ctx.lineTo(halfW, -plazaR * 0.34);
    ctx.lineTo(0, -tipLen);
    ctx.lineTo(-halfW, -plazaR * 0.34);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Gold concentric inlay bands
  ctx.strokeStyle = '#e2b64e';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, plazaR * 0.69, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(0, 0, plazaR * 0.33, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle glowing Turquoise Sheikah/Zonai rune channels inside the mosaic
  ctx.strokeStyle = 'rgba(72, 232, 214, 0.82)';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(0, 0, plazaR * 0.51, 0, Math.PI * 2);
  ctx.stroke();

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.fillStyle = 'rgba(84, 244, 226, 0.85)';
    ctx.beginPath();
    ctx.arc(Math.cos(a) * plazaR * 0.51, Math.sin(a) * plazaR * 0.51, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Creeping emerald moss tufts nibbling over outer plaza stones for organic age
  for (let i = 0; i < 28; i++) {
    const a = rng() * Math.PI * 2;
    const r = plazaR * (0.76 + rng() * 0.22);
    const mx = cx + Math.cos(a) * r;
    const my = cy + Math.sin(a) * r;
    ctx.fillStyle = 'rgba(104, 158, 62, 0.55)';
    ctx.beginPath();
    ctx.ellipse(mx, my, 3 + rng() * 6, 2.5 + rng() * 4.5, rng() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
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
    ctx.ellipse(x, y, w, h, rng() * 0.6, 0, Math.PI * 2);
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
  mossTop.addColorStop(0, 'rgba(98, 152, 62, 0.62)');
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
