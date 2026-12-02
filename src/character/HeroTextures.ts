import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

export type HeroExpression =
  | 'cheerful'
  | 'determined'
  | 'fierce'
  | 'wince'
  | 'triumphant'
  | 'exhausted';

function paintedTexture(size: number, paint: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  paint(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function fabricGround(ctx: CanvasRenderingContext2D, top: string, bottom: string): void {
  const size = ctx.canvas.width;
  const wash = ctx.createLinearGradient(0, 0, 0, size);
  wash.addColorStop(0, top);
  wash.addColorStop(1, bottom);
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, size, size);

  // Broken warp and weft threads soften into one pigment in the lower mip levels.
  const random = createSeededRandom(631);
  ctx.fillStyle = 'rgba(255,251,232,0.055)';
  for (let x = 1; x < size; x += 3) {
    for (let y = -8; y < size; y += 14) ctx.fillRect(x, y + random() * 5, 1, 2 + random() * 10);
  }
  ctx.fillStyle = 'rgba(12,26,38,0.065)';
  for (let y = 2; y < size; y += 4) ctx.fillRect(0, y, size, 1);
}

function stitch(ctx: CanvasRenderingContext2D, seam: Path2D, thread: string): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(27,23,26,0.25)';
  ctx.lineWidth = 3;
  ctx.stroke(seam);
  ctx.translate(0, -0.75);
  ctx.strokeStyle = thread;
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 4]);
  ctx.stroke(seam);
  ctx.restore();
}

export function createTunicTexture(): THREE.CanvasTexture {
  const tex = paintedTexture(512, ctx => {
    fabricGround(ctx, '#1C92D1', '#1474AC');
    const ivory = '#EBF4E9';
    const chest = new Path2D('M-53 20 L-36 45 L-14 40 L0 58 L14 40 L36 45 L53 20 M-34 61 L-21 52 L-9 64 L-21 76 Z M34 61 L21 52 L9 64 L21 76 Z M0 66 L12 79 L0 94 L-12 79 Z M-7 99 L0 108 L7 99');
    const hem = new Path2D('M-64 485 Q-33 488 -9 486 L-9 478 L-18 469 Q-7 473 0 480 Q7 473 18 469 L9 478 L9 486 Q33 488 64 485 M-48 476 L-42 467 L-38 475 Z M48 476 L42 467 L38 475 Z');
    // Front and back crests straddle a lathe's seam and opposite meridian.
    for (const x of [0, 256, 512]) {
      ctx.save();
      ctx.translate(x, 0);
      ctx.strokeStyle = ivory;
      ctx.lineWidth = 4;
      ctx.stroke(chest);
      ctx.restore();
    }
    ctx.strokeStyle = ivory;
    ctx.lineWidth = 4;
    ctx.stroke(new Path2D('M0 10 Q64 0 128 9 T256 9 T384 9 T512 10'));
    for (let x = 0; x <= 512; x += 128) {
      ctx.save();
      ctx.translate(x, 0);
      ctx.lineWidth = 3.5;
      ctx.stroke(hem);
      ctx.restore();
    }
    stitch(ctx, new Path2D('M0 498 H512 M128 12 V477 M384 12 V477'), 'rgba(178,213,218,.63)');
  });
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

function paintLeather(ctx: CanvasRenderingContext2D, base: string, highlight: string): void {
  const wash = ctx.createLinearGradient(0, 0, 0, 256);
  wash.addColorStop(0, base);
  wash.addColorStop(0.13, highlight);
  wash.addColorStop(0.52, base);
  wash.addColorStop(0.92, '#453225');
  wash.addColorStop(1, base);
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, 256, 256);
  const random = createSeededRandom(1277);
  for (let i = 0; i < 1450; i++) {
    const x = random() * 256, y = random() * 256;
    const length = 1 + random() ** 3 * 13;
    ctx.strokeStyle = i % 3 ? 'rgba(42,27,22,.13)' : 'rgba(237,201,156,.17)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + length * 0.6, y - 2, x + length, y - 1 + random() * 3);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(245,207,158,.26)';
  ctx.fillRect(0, 4, 256, 2);
  ctx.fillRect(0, 250, 256, 1);
  stitch(ctx, new Path2D('M0 13 H256 M0 242 H256'), '#C2A180');
}

export function createLeatherTexture(baseHex = '#654733', highlightHex = '#896449'): THREE.CanvasTexture {
  const tex = paintedTexture(256, ctx => paintLeather(ctx, baseHex, highlightHex));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

export function createEmbossedLeatherTexture(): THREE.CanvasTexture {
  const tex = paintedTexture(256, ctx => {
    paintLeather(ctx, '#44352E', '#604D3F');
    // Broad stamped feathers around a split lozenge, picked out by a worn bevel.
    const stamp = new Path2D('M0 -43 L15 -22 L0 -5 L-15 -22 Z M0 5 L11 17 L0 39 L-11 17 Z');
    const wing = new Path2D('M15 -8 L44 -29 L89 -41 L74 -24 L53 -17 L67 -18 L56 -5 L36 -4 L46 -1 L35 10 L18 9 L22 16 L14 24 L7 7 Z');
    ctx.translate(128, 128);
    stamp.addPath(wing);
    stamp.addPath(wing, new DOMMatrix().scale(-1, 1));
    ctx.fillStyle = 'rgba(36,25,24,.4)';
    ctx.fill(stamp);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#362B26';
    ctx.stroke(stamp);
    ctx.translate(0, 1.7);
    ctx.strokeStyle = 'rgba(207,168,123,.43)';
    ctx.stroke(stamp);
  });
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

export function createScarfTexture(): THREE.CanvasTexture {
  return paintedTexture(256, ctx => {
    fabricGround(ctx, '#49535E', '#2E363F');
    const ribs = new Path2D();
    for (let x = -8; x < 264; x += 8) {
      for (let y = -6; y < 256; y += 8) {
        ribs.moveTo(x, y);
        ribs.quadraticCurveTo(x + 1, y + 4, x + 3, y + 6);
        ribs.lineTo(x + 6, y);
      }
    }
    ctx.strokeStyle = 'rgba(199,207,200,.11)';
    ctx.stroke(ribs);
    ctx.fillStyle = '#424B53';
    ctx.fillRect(0, 227, 256, 5);
    ctx.fillRect(0, 237, 256, 2);
  });
}

export function createChainmailTexture(): THREE.CanvasTexture {
  const tex = paintedTexture(256, ctx => {
    ctx.fillStyle = '#262A2E';
    ctx.fillRect(0, 0, 256, 256);
    // Stagger the tilted rows. Extra rows around the tile complete crossing links.
    for (let row = -1; row <= 33; row++) {
      const odd = row & 1;
      for (let col = -1; col <= 16; col++) {
        const x = col * 16 + odd * 8, y = row * 8;
        const tilt = odd ? 0.48 : -0.48;
        ctx.beginPath();
        ctx.ellipse(x, y, 7.3, 5, tilt, 0, Math.PI * 2);
        ctx.strokeStyle = '#191E23';
        ctx.lineWidth = 3.8;
        ctx.stroke();
        ctx.strokeStyle = '#525960';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(x, y - 0.4, 7.3, 5, tilt, 3.4 - tilt, 5.2 - tilt);
        ctx.strokeStyle = '#8B9192';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
    // Bring one shoulder of each ring back over the next row at the crossing.
    for (let row = -1; row <= 32; row++) {
      const odd = row & 1;
      const tilt = odd ? 0.48 : -0.48;
      for (let col = -1; col <= 16; col++) {
        ctx.beginPath();
        ctx.ellipse(col * 16 + odd * 8, row * 8, 7.3, 5, tilt, 0.60 - tilt, 1.25 - tilt);
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = '#626A71';
        ctx.stroke();
      }
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

export function createTrousersTexture(): THREE.CanvasTexture {
  const tex = paintedTexture(256, ctx => {
    fabricGround(ctx, '#C8BB8E', '#A79A6F');
    ctx.strokeStyle = 'rgba(111,94,63,.10)';
    ctx.beginPath();
    for (let x = -128; x <= 256; x += 4) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 128, 256);
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(115,98,69,.15)';
    ctx.fillRect(61, 0, 6, 256);
    stitch(ctx, new Path2D('M61 0 V256 M67 0 V256'), '#D8CDA6');
  });
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

const irisPalette = { ring: '#082034', upper: '#0D4B7A', mid: '#1396DC', lower: '#29D8FF', pupil: '#071019' };

export function createIrisTexture(): THREE.CanvasTexture {
  return paintedTexture(256, ctx => {
    ctx.translate(128, 128);
    const disc = (x: number, y: number, r: number, color: string | CanvasGradient) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    disc(0, 0, 127.5, irisPalette.ring);
    const color = ctx.createLinearGradient(0, -117, 0, 117);
    color.addColorStop(0, irisPalette.upper);
    color.addColorStop(0.34, '#115C86');
    color.addColorStop(0.64, irisPalette.mid);
    color.addColorStop(1, irisPalette.lower);
    disc(0, 0, 117, color);
    const random = createSeededRandom(785);
    for (let i = 0; i < 180; i++) {
      const a = i * Math.PI / 90 + random() * 0.025;
      const start = 58 + random() * 35, end = start + 5 + random() * 18;
      ctx.strokeStyle = i % 3 ? 'rgba(5,52,84,.13)' : 'rgba(169,240,246,.20)';
      ctx.lineWidth = 0.6 + random() * 0.9;
      ctx.beginPath();
      ctx.moveTo(start * Math.cos(a), start * Math.sin(a));
      ctx.lineTo(end * Math.cos(a + 0.018), end * Math.sin(a + 0.018));
      ctx.stroke();
    }
    const crescent = ctx.createRadialGradient(0, -16, 58, 0, -16, 110);
    crescent.addColorStop(0, 'rgba(41,216,255,0)');
    crescent.addColorStop(0.8, 'rgba(41,216,255,.62)');
    crescent.addColorStop(1, 'rgba(41,216,255,0)');
    ctx.fillStyle = crescent;
    ctx.beginPath();
    ctx.arc(0, -16, 110, 0.14 * Math.PI, 0.86 * Math.PI);
    ctx.fill();
    const innerShadow = ctx.createRadialGradient(0, -12, 49, 0, -12, 100);
    innerShadow.addColorStop(0, 'rgba(7,40,58,.92)');
    innerShadow.addColorStop(0.52, 'rgba(7,52,73,.38)');
    innerShadow.addColorStop(1, 'rgba(7,52,73,0)');
    disc(0, -12, 100, innerShadow);
    disc(0, -12, 55, irisPalette.pupil);
    disc(-31, -49, 17, '#FCFFFF');
    disc(39, 43, 6, '#E7FCFF');
  });
}

export function createBladeTexture(): THREE.CanvasTexture {
  const width = 128;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Polished steel-turquoise BotW blade gradient
  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, '#D4F5F3');
  grad.addColorStop(0.32, '#71C6CD');
  grad.addColorStop(0.5, '#3C93A6');
  grad.addColorStop(0.68, '#71C6CD');
  grad.addColorStop(1, '#D4F5F3');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Etched glowing cyan Sheikah/Zonai runes along center fuller
  ctx.strokeStyle = '#92FFF6';
  ctx.shadowColor = '#4CE8D6';
  ctx.shadowBlur = 10;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(width * 0.5, 44);
  ctx.lineTo(width * 0.5, height - 48);
  ctx.stroke();

  for (let y = 90; y < height - 90; y += 56) {
    ctx.beginPath();
    ctx.moveTo(width * 0.5, y - 16);
    ctx.lineTo(width * 0.5 + 14, y);
    ctx.lineTo(width * 0.5, y + 16);
    ctx.lineTo(width * 0.5 - 14, y);
    ctx.closePath();
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
