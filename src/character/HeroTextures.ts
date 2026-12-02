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

/**
 * Live-painted expressive anime-adventure Face Texture.
 * Redraws only when blink amount, gaze offset, or expression meaningfully changes
 * so it stays zero-overhead at 60fps while giving Aelion unmistakable warmth & soul!
 */
export class DynamicFaceCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;

  private lastKey = '';

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 512;
    this.canvas.height = 512;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.redraw('cheerful', 0, 0, 0);
  }

  redraw(
    expression: HeroExpression,
    blinkAmount: number,
    gazeX: number,
    gazeY: number,
  ): void {
    const qBlink = Math.round(blinkAmount * 12);
    const qGx = Math.round(gazeX * 8);
    const qGy = Math.round(gazeY * 8);
    const key = `${expression}_${qBlink}_${qGx}_${qGy}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // Warm sunlit BotW cel-skin base with gentle forehead/chin contour shading
    const skinGrad = ctx.createRadialGradient(w * 0.5, h * 0.46, 26, w * 0.5, h * 0.52, w * 0.56);
    skinGrad.addColorStop(0, '#FEE5C8');
    skinGrad.addColorStop(0.64, '#F6C89E');
    skinGrad.addColorStop(1, '#DFA374');
    ctx.fillStyle = skinGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle warm chin & hairline cel-shadow accents
    const browShade = ctx.createLinearGradient(0, h * 0.34, 0, h * 0.49);
    browShade.addColorStop(0, 'rgba(184, 120, 74, 0.24)');
    browShade.addColorStop(1, 'rgba(184, 120, 74, 0)');
    ctx.fillStyle = browShade;
    ctx.fillRect(0, h * 0.34, w, h * 0.16);

    // Heroic BotW facial proportions: sleek almond eyes, balanced spacing to counter sphere UV stretch
    const cx = w * 0.5;
    const eyeY = h * 0.535;
    const eyeSpan = 37;

    // Soft warm BotW cheek blush
    const drawBlush = (bx: number, by: number) => {
      const bg = ctx.createRadialGradient(bx, by, 2, bx, by, 22);
      bg.addColorStop(0, 'rgba(232, 118, 92, 0.30)');
      bg.addColorStop(1, 'rgba(232, 118, 92, 0)');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.ellipse(bx, by, 24, 11, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    drawBlush(cx - eyeSpan - 6, eyeY + 26);
    drawBlush(cx + eyeSpan + 6, eyeY + 26);

    // Expressive BotW hero eyes: bright open anime-adventure oval with crisp tapered upper lash
    const effectiveBlink = Math.min(1, Math.max(0, blinkAmount));
    const drawEye = (side: -1 | 1) => {
      const ex = cx + side * eyeSpan;
      const ey = eyeY;
      const eyeW = 21.5;
      const eyeH = 29.0 * (1 - effectiveBlink * 0.92);

      if (expression === 'wince') {
        ctx.strokeStyle = '#362016';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(ex - side * 14, ey - 9);
        ctx.lineTo(ex + side * 11, ey + 2);
        ctx.lineTo(ex - side * 13, ey + 11);
        ctx.stroke();
        return;
      }

      if (effectiveBlink > 0.84) {
        ctx.strokeStyle = '#362016';
        ctx.lineWidth = 5.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(ex, ey + 4, 17, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
        return;
      }

      // Open expressive oval sclera clip with subtle heroic outer lift
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(ex, ey, eyeW, Math.max(4.0, eyeH), side * -0.05, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFDF8';
      ctx.fill();
      ctx.clip();

      // Cerulean iris with a dark limbal ring, matching the dimensional eyes
      const ix = ex + gazeX * 3.8 - side * 0.8;
      const iy = ey + 1.5 + gazeY * 2.2;
      ctx.fillStyle = irisPalette.ring;
      ctx.beginPath();
      ctx.ellipse(ix, iy, 16.5, 22.0, 0, 0, Math.PI * 2);
      ctx.fill();

      const irisGrad = ctx.createLinearGradient(ix, iy - 21, ix, iy + 21);
      irisGrad.addColorStop(0, irisPalette.upper);
      irisGrad.addColorStop(0.35, '#115C86');
      irisGrad.addColorStop(0.74, irisPalette.mid);
      irisGrad.addColorStop(1, irisPalette.lower);
      ctx.fillStyle = irisGrad;
      ctx.beginPath();
      ctx.ellipse(ix, iy, 14.8, 19.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Crisp dark pupil
      ctx.fillStyle = irisPalette.pupil;
      ctx.beginPath();
      ctx.ellipse(ix, iy - 0.5, 7.8, 10.6, 0, 0, Math.PI * 2);
      ctx.fill();

      // Soft upper eyelid shadow tint
      ctx.fillStyle = 'rgba(46, 22, 12, 0.24)';
      ctx.fillRect(ex - 26, ey - eyeH - 2, 52, 10);

      // Bright dual anime specular catchlights
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(ix - 5.4, iy - 7.0, 5.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ix + 5.2, iy + 6.8, 2.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();

      // Crisp curved upper eyelash arch with subtle outer wing
      ctx.strokeStyle = '#2E1A11';
      ctx.lineWidth = 5.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.ellipse(ex, ey - 1, eyeW + 1.2, Math.max(4.0, eyeH), side * -0.05, Math.PI * 1.07, Math.PI * 1.93);
      ctx.stroke();

      // Subtle upper eyelid crease
      ctx.strokeStyle = 'rgba(130, 74, 42, 0.36)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(ex, ey - 4.5, eyeW - 3, Math.max(3.5, eyeH - 1), side * -0.05, Math.PI * 1.18, Math.PI * 1.82);
      ctx.stroke();

      // Delicate lower lash hint
      ctx.strokeStyle = 'rgba(72, 42, 26, 0.36)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.ellipse(ex, ey + 2, eyeW - 4, Math.max(3.0, eyeH - 2), 0, Math.PI * 0.22, Math.PI * 0.78);
      ctx.stroke();
    };

    drawEye(-1);
    drawEye(1);

    // Expressive golden-chestnut eyebrows (refined heroic arch)
    const drawBrow = (side: -1 | 1) => {
      const bx = cx + side * eyeSpan;
      let by = eyeY - 29;
      let tilt = side * -0.08;
      if (expression === 'determined') {
        by += 3;
        tilt = side * -0.22;
      } else if (expression === 'fierce') {
        by += 6;
        tilt = side * -0.34;
      } else if (expression === 'wince') {
        by += 5;
        tilt = side * 0.24;
      } else if (expression === 'triumphant') {
        by -= 3;
        tilt = side * 0.08;
      } else if (expression === 'exhausted') {
        by += 2;
        tilt = side * 0.25;
      }

      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(tilt);
      ctx.strokeStyle = '#7D4B1E';
      ctx.lineWidth = 5.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-16, 2);
      ctx.quadraticCurveTo(0, -4.5, 16, 2.5);
      ctx.stroke();
      ctx.restore();
    };

    drawBrow(-1);
    drawBrow(1);

    // Crisp painterly anime nose wedge shadow + subtle highlight
    ctx.fillStyle = 'rgba(176, 112, 74, 0.56)';
    ctx.beginPath();
    ctx.moveTo(cx - 2.5, eyeY + 18);
    ctx.lineTo(cx + 4.0, eyeY + 25);
    ctx.lineTo(cx - 2.0, eyeY + 27);
    ctx.closePath();
    ctx.fill();

    // Expressive Mouth
    const my = eyeY + 44;
    ctx.strokeStyle = '#6A3626';
    ctx.lineWidth = 4.0;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (expression === 'cheerful') {
      ctx.beginPath();
      ctx.moveTo(cx - 14, my - 1);
      ctx.quadraticCurveTo(cx, my + 9, cx + 15, my - 2);
      ctx.stroke();
    } else if (expression === 'triumphant') {
      ctx.fillStyle = '#C95D52';
      ctx.beginPath();
      ctx.moveTo(cx - 17, my - 2);
      ctx.quadraticCurveTo(cx, my + 18, cx + 17, my - 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#FFFDF9';
      ctx.fillRect(cx - 12, my - 1, 24, 4.5);
      ctx.beginPath();
      ctx.moveTo(cx - 17, my - 2);
      ctx.quadraticCurveTo(cx, my + 18, cx + 17, my - 2);
      ctx.closePath();
      ctx.stroke();
    } else if (expression === 'determined') {
      ctx.beginPath();
      ctx.moveTo(cx - 12, my + 1);
      ctx.quadraticCurveTo(cx + 3, my + 5, cx + 14, my - 2);
      ctx.stroke();
    } else if (expression === 'fierce') {
      ctx.fillStyle = '#9E3832';
      ctx.beginPath();
      ctx.ellipse(cx, my + 3, 13, 8.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (expression === 'wince') {
      ctx.beginPath();
      ctx.moveTo(cx - 14, my + 5);
      ctx.quadraticCurveTo(cx - 5, my - 2, cx, my + 3);
      ctx.quadraticCurveTo(cx + 5, my + 9, cx + 14, my + 1);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(cx - 12, my + 5);
      ctx.quadraticCurveTo(cx, my - 2, cx + 12, my + 5);
      ctx.stroke();
    }

    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
