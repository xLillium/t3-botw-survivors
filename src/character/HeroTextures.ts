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

/**
 * Embroidery with a recessed thread shadow, an optional couched antique-gold border, a crisp ivory
 * body woven with satin-stitch ticks, and a sunlit top sheen.
 */
function embroider(ctx: CanvasRenderingContext2D, path: Path2D, width: number, gold = false): void {
  ctx.save();
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'square';
  ctx.translate(0.8, 1.4);
  ctx.strokeStyle = 'rgba(8,38,66,0.55)';
  ctx.lineWidth = width + (gold ? 3.6 : 1.6);
  ctx.stroke(path);
  ctx.translate(-0.8, -1.4);
  if (gold) {
    ctx.strokeStyle = '#C9993E';
    ctx.lineWidth = width + 2.4;
    ctx.stroke(path);
    ctx.strokeStyle = 'rgba(255,226,140,0.55)';
    ctx.lineWidth = width + 1.2;
    ctx.stroke(path);
  }
  ctx.strokeStyle = '#EEF6EE';
  ctx.lineWidth = width;
  ctx.stroke(path);
  if (width >= 2.5) {
    // Woven satin-stitch ticks across the thread body.
    ctx.strokeStyle = 'rgba(176,170,140,0.5)';
    ctx.lineWidth = width * 0.62;
    ctx.setLineDash([1.2, 1.6]);
    ctx.stroke(path);
    ctx.setLineDash([]);
  }
  ctx.translate(-0.3, -0.7);
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth = Math.max(0.8, width * 0.28);
  ctx.stroke(path);
  ctx.restore();
}

/** Fine woven cerulean fibre: crisp twill ticks and slub highlights read in close-ups. */
function wovenCerulean(ctx: CanvasRenderingContext2D): void {
  const random = createSeededRandom(4127);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(4,36,72,0.07)';
  ctx.beginPath();
  for (let x = -512; x < 512; x += 3) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 512, 512);
  }
  ctx.stroke();
  for (let i = 0; i < 1400; i++) {
    const x = random() * 512, y = random() * 512;
    ctx.fillStyle = i % 3 ? 'rgba(150,222,255,0.08)' : 'rgba(6,34,70,0.09)';
    ctx.fillRect(x, y, 1, 2 + random() * 5);
  }
  ctx.restore();
}

/**
 * Crisp diagonal tension folds where the crossed leather straps pull the tunic taut, plus
 * cinched pleats gathering into the belt. Canvas x wraps around the bodice (front centre at
 * x = 0 / 512, the wearer's left toward +x); y runs from the collar (0) to the hem.
 */
function paintTensionFolds(ctx: CanvasRenderingContext2D): void {
  const fold = (x0: number, y0: number, x1: number, y1: number, w: number, depthIn: number): void => {
    // Deeper sculpted valleys under the cross-straps and sleeves.
    const depth = Math.min(0.5, depthIn * 1.4);
    const len = Math.hypot(x1 - x0, y1 - y0);
    const nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
    for (const dx of [-512, 0, 512]) {
      ctx.save();
      ctx.translate(dx, 0);
      ctx.lineCap = 'round';
      // Shadowed valley with a crisp cel edge on the far side.
      ctx.filter = 'blur(2.6px)';
      ctx.strokeStyle = `rgba(6,34,74,${depth.toFixed(3)})`;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo((x0 + x1) / 2 + nx * w * 0.6, (y0 + y1) / 2 + ny * w * 0.6, x1, y1);
      ctx.stroke();
      // Sunlit ridge beside it.
      ctx.filter = 'blur(1.6px)';
      ctx.strokeStyle = `rgba(170,232,255,${(depth * 0.75).toFixed(3)})`;
      ctx.lineWidth = w * 0.45;
      ctx.beginPath();
      ctx.moveTo(x0 - nx * w * 0.85, y0 - ny * w * 0.85);
      ctx.quadraticCurveTo((x0 + x1) / 2 - nx * w * 0.3, (y0 + y1) / 2 - ny * w * 0.3, x1 - nx * w * 0.85, y1 - ny * w * 0.85);
      ctx.stroke();
      ctx.restore();
    }
  };
  // Baldric pull: wearer's right shoulder toward the left hip.
  fold(452, 150, 540, 330, 14, 0.24);
  fold(478, 124, 566, 296, 11, 0.2);
  fold(430, 196, 506, 352, 12, 0.18);
  fold(504, 118, 588, 258, 9, 0.16);
  // Short return strap: wearer's left shoulder toward the right flank.
  fold(78, 150, 2, 286, 12, 0.2);
  fold(100, 178, 30, 302, 10, 0.16);
  fold(58, 126, -14, 236, 8, 0.14);
  // Side-seam drag lines under the arms.
  fold(118, 120, 146, 250, 6, 0.14);
  fold(394, 120, 366, 250, 6, 0.14);
  // Waist cinch: pleats fanning down into the belt all around the bodice.
  const random = createSeededRandom(5309);
  for (let x = 8; x < 512; x += 26 + random() * 10) {
    const lean = (random() - 0.5) * 10;
    fold(x + lean * 1.8, 318 + random() * 18, x, 392, 6 + random() * 3, 0.15 + random() * 0.07);
  }
}

export function createTunicTexture(): THREE.CanvasTexture {
  const tex = paintedTexture(512, ctx => {
    fabricGround(ctx, '#1F98D6', '#1270A8');
    wovenCerulean(ctx);
    // Soft painted fold shading: irregular vertical cloth valleys, darker toward the hem.
    const foldRandom = createSeededRandom(977);
    for (let x = 0; x < 512; x += 24 + foldRandom() * 22) {
      const w = 18 + foldRandom() * 22;
      const fold = ctx.createLinearGradient(x, 0, x + w, 0);
      fold.addColorStop(0, 'rgba(9,48,88,0)');
      fold.addColorStop(0.5, `rgba(9,48,88,${(0.07 + foldRandom() * 0.09).toFixed(3)})`);
      fold.addColorStop(1, 'rgba(9,48,88,0)');
      ctx.fillStyle = fold;
      ctx.fillRect(x, 140 + foldRandom() * 60, w, 372);
    }
    paintTensionFolds(ctx);
    const sheen = ctx.createLinearGradient(0, 0, 0, 512);
    sheen.addColorStop(0, 'rgba(160,226,255,0.10)');
    sheen.addColorStop(0.3, 'rgba(160,226,255,0)');
    sheen.addColorStop(0.85, 'rgba(6,30,60,0)');
    sheen.addColorStop(1, 'rgba(6,30,60,0.16)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, 512, 512);

    // Crisp geometric chest yoke: stepped chevron, twin lozenges, a central diamond and drop.
    const chest = new Path2D('M-56 20 L-38 46 L-15 41 L0 59 L15 41 L38 46 L56 20 M-34 61 L-21 52 L-9 64 L-21 76 Z M34 61 L21 52 L9 64 L21 76 Z M0 66 L12 79 L0 94 L-12 79 Z M-7 100 L0 109 L7 100');
    const chestFine = new Path2D('M-46 30 L-36 40 M46 30 L36 40 M-25 64 L-21 60 L-17 64 L-21 68 Z M25 64 L21 60 L17 64 L21 68 Z M-3 80 L0 77 L3 80 L0 83 Z');
    const hem = new Path2D('M-64 485 Q-33 488 -9 486 L-9 478 L-18 469 Q-7 473 0 480 Q7 473 18 469 L9 478 L9 486 Q33 488 64 485 M-48 476 L-42 467 L-38 475 Z M48 476 L42 467 L38 475 Z');
    const hemSteps = new Path2D('M-64 494 L-56 494 L-56 490 L-48 490 L-48 494 L-40 494 L-40 490 L-32 490 L-32 494 M32 494 L40 494 L40 490 L48 490 L48 494 L56 494 L56 490 L64 490 L64 494');
    // Front and back crests straddle a lathe's seam and opposite meridian.
    for (const x of [0, 256, 512]) {
      ctx.save();
      ctx.translate(x, 0);
      embroider(ctx, chest, 3.4, true);
      embroider(ctx, chestFine, 1.4);
      ctx.restore();
    }
    embroider(ctx, new Path2D('M0 10 Q64 0 128 9 T256 9 T384 9 T512 10'), 3.2, true);
    embroider(ctx, new Path2D('M0 16 Q64 7 128 15 T256 15 T384 15 T512 16'), 1.1);
    for (let x = 0; x <= 512; x += 128) {
      ctx.save();
      ctx.translate(x, 0);
      embroider(ctx, hem, 3, true);
      embroider(ctx, hemSteps, 1.4);
      ctx.restore();
    }
    stitch(ctx, new Path2D('M0 502 H512 M128 12 V477 M384 12 V477'), 'rgba(190,226,232,.7)');
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function paintLeather(ctx: CanvasRenderingContext2D, base: string, highlight: string): void {
  // Matte, worn hide: a gentle broad wash (no glossy band), mottled scuffs, pores and grain.
  const wash = ctx.createLinearGradient(0, 0, 0, 256);
  wash.addColorStop(0, base);
  wash.addColorStop(0.2, highlight);
  wash.addColorStop(0.42, base);
  wash.addColorStop(0.92, '#453225');
  wash.addColorStop(1, base);
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = base;
  ctx.globalAlpha = 0.45;
  ctx.fillRect(0, 0, 256, 256);
  ctx.globalAlpha = 1;
  const random = createSeededRandom(1277);
  // Mottled worn patches: soft darker blooms and pale scuffed tops.
  for (let i = 0; i < 60; i++) {
    const x = random() * 256, y = random() * 256, r = 6 + random() * 22;
    const blot = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = i % 3 !== 0;
    blot.addColorStop(0, dark ? 'rgba(40,24,16,0.16)' : 'rgba(226,190,146,0.12)');
    blot.addColorStop(1, 'rgba(40,24,16,0)');
    ctx.fillStyle = blot;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Pores.
  for (let i = 0; i < 1800; i++) {
    ctx.fillStyle = i % 4 ? 'rgba(34,20,14,0.2)' : 'rgba(240,206,160,0.16)';
    ctx.fillRect(random() * 256, random() * 256, 1, 1);
  }
  for (let i = 0; i < 1450; i++) {
    const x = random() * 256, y = random() * 256;
    const length = 1 + random() ** 3 * 13;
    ctx.strokeStyle = i % 3 ? 'rgba(42,27,22,.13)' : 'rgba(237,201,156,.17)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + length * 0.6, y - 2, x + length, y - 1 + random() * 3);
    ctx.stroke();
  }
  // Burnished dark edges with a warm sunlit crest just inside them.
  ctx.fillStyle = 'rgba(38,22,14,.45)';
  ctx.fillRect(0, 0, 256, 3);
  ctx.fillRect(0, 253, 256, 3);
  ctx.fillStyle = 'rgba(250,214,164,.34)';
  ctx.fillRect(0, 4, 256, 2);
  ctx.fillRect(0, 250, 256, 1);
  stitch(ctx, new Path2D('M0 13 H256 M0 242 H256'), '#D9B98E');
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
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Layered linen wrapping bands with woven ivory step-key embroidery and antique gold edging.
    for (const y of [22, 212]) {
      ctx.fillStyle = 'rgba(20,12,8,0.5)';
      ctx.fillRect(0, y - 2, 256, 26);
      const linen = ctx.createLinearGradient(0, y, 0, y + 22);
      linen.addColorStop(0, '#E9DCBE');
      linen.addColorStop(0.5, '#DCCAA2');
      linen.addColorStop(1, '#BFA878');
      ctx.fillStyle = linen;
      ctx.fillRect(0, y, 256, 22);
      goldTrim(ctx, 0, y, 256, 4, false);
      goldTrim(ctx, 0, y + 18, 256, 4, false);
      ctx.strokeStyle = '#C0612E';
      ctx.lineWidth = 2;
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      for (let x = 0; x < 256; x += 16) {
        ctx.moveTo(x, y + 15);
        ctx.lineTo(x, y + 8);
        ctx.lineTo(x + 6, y + 8);
        ctx.lineTo(x + 6, y + 12);
        ctx.lineTo(x + 10, y + 12);
        ctx.lineTo(x + 10, y + 15);
        ctx.lineTo(x + 16, y + 15);
      }
      ctx.stroke();
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** Hand-loomed wool: warm ivory twill, soft weft slubs and darker pile in the valleys. */
function wovenWool(ctx: CanvasRenderingContext2D, w: number, h: number, seed: number): void {
  const wash = ctx.createLinearGradient(0, 0, 0, h);
  wash.addColorStop(0, '#EFE4CC');
  wash.addColorStop(0.55, '#E4D5B6');
  wash.addColorStop(1, '#D3C09C');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, w, h);
  const random = createSeededRandom(seed);
  // Diagonal twill ribs.
  ctx.strokeStyle = 'rgba(120,92,58,0.10)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let x = -h; x < w + h; x += 5) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x + h * 0.55, h);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,250,236,0.12)';
  ctx.beginPath();
  for (let x = -h + 2; x < w + h; x += 5) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x + h * 0.55, h);
  }
  ctx.stroke();
  // Weft slubs.
  for (let i = 0; i < 520; i++) {
    const x = random() * w, y = random() * h;
    ctx.fillStyle = i % 2 ? 'rgba(255,248,228,0.22)' : 'rgba(118,88,56,0.12)';
    ctx.fillRect(x, y, 2 + random() * 7, 1);
  }
}

/** Antique Hylian gold braid with a dark bed, bright crest and stamped step motif. */
function goldTrim(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, vertical: boolean): void {
  ctx.save();
  ctx.fillStyle = '#5A3A16';
  ctx.fillRect(x, y, w, h);
  const g = vertical ? ctx.createLinearGradient(x, 0, x + w, 0) : ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0.08, '#8A6224');
  g.addColorStop(0.35, '#E8C766');
  g.addColorStop(0.55, '#F7E3A0');
  g.addColorStop(0.8, '#B68833');
  g.addColorStop(0.95, '#6E4A1C');
  ctx.fillStyle = g;
  if (vertical) ctx.fillRect(x + 1, y, w - 2, h);
  else ctx.fillRect(x, y + 1, w, h - 2);
  ctx.strokeStyle = 'rgba(70,42,14,0.75)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  const step = Math.max(w, h) > 0 ? (vertical ? w : h) * 0.9 : 8;
  if (vertical) {
    for (let yy = y; yy < y + h; yy += step) {
      ctx.moveTo(x + w * 0.25, yy);
      ctx.lineTo(x + w * 0.5, yy + step * 0.5);
      ctx.lineTo(x + w * 0.75, yy);
    }
  } else {
    for (let xx = x; xx < x + w; xx += step) {
      ctx.moveTo(xx, y + h * 0.25);
      ctx.lineTo(xx + step * 0.5, y + h * 0.5);
      ctx.lineTo(xx, y + h * 0.75);
    }
  }
  ctx.stroke();
  ctx.restore();
}

/** Cowl & shoulder drape: woven ivory wool, madder-red woven bands and a gold hem (v = 0). */
export function createScarfTexture(): THREE.CanvasTexture {
  const tex = paintedTexture(256, ctx => {
    wovenWool(ctx, 256, 256, 4421);
    // Madder bands sit just above the hem; a thin pair rides higher on the roll.
    ctx.fillStyle = '#A8442E';
    ctx.fillRect(0, 214, 256, 9);
    ctx.fillStyle = 'rgba(168,68,46,0.85)';
    ctx.fillRect(0, 200, 256, 3);
    ctx.fillRect(0, 92, 256, 3);
    ctx.fillRect(0, 99, 256, 2);
    // Little woven lozenges in the main band.
    ctx.fillStyle = '#F1E3C4';
    for (let x = 4; x < 256; x += 16) {
      ctx.beginPath();
      ctx.moveTo(x, 218.5);
      ctx.lineTo(x + 4, 215);
      ctx.lineTo(x + 8, 218.5);
      ctx.lineTo(x + 4, 222);
      ctx.closePath();
      ctx.fill();
    }
    goldTrim(ctx, 0, 236, 256, 20, false);
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

/** Scarf tails: u across the cloth (gold-bound selvedges), v from knot (0) to pointed tip (1). */
export function createScarfTailTexture(): THREE.CanvasTexture {
  const tex = paintedTexture(256, ctx => {
    wovenWool(ctx, 256, 256, 9127);
    // Long madder stripes run down the tail, then a woven band near the tip.
    ctx.fillStyle = '#A8442E';
    ctx.fillRect(34, 0, 8, 256);
    ctx.fillRect(214, 0, 8, 256);
    ctx.fillStyle = 'rgba(168,68,46,0.8)';
    ctx.fillRect(48, 0, 3, 256);
    ctx.fillRect(205, 0, 3, 256);
    ctx.fillRect(0, 40, 256, 10);
    ctx.fillRect(0, 56, 256, 3);
    goldTrim(ctx, 0, 0, 22, 256, true);
    goldTrim(ctx, 234, 0, 22, 256, true);
    goldTrim(ctx, 0, 0, 256, 22, false);
  });
  tex.anisotropy = 4;
  return tex;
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

const irisPalette = { ring: '#06182A', upper: '#0B3F6E', mid: '#1796DA', lower: '#3FF0E6', pupil: '#061019' };

export function createIrisTexture(): THREE.CanvasTexture {
  return paintedTexture(256, ctx => {
    ctx.translate(128, 128);
    const disc = (x: number, y: number, r: number, color: string | CanvasGradient) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    // Dark limbal ring framing a deep painterly cerulean iris.
    disc(0, 0, 127.5, irisPalette.ring);
    const color = ctx.createLinearGradient(0, -112, 0, 112);
    color.addColorStop(0, irisPalette.upper);
    color.addColorStop(0.3, '#0F5A8E');
    color.addColorStop(0.62, irisPalette.mid);
    color.addColorStop(0.9, irisPalette.lower);
    color.addColorStop(1, '#2FB4E0');
    disc(0, 0, 112, color);
    // Radial stroma fibres.
    const random = createSeededRandom(785);
    for (let i = 0; i < 220; i++) {
      const a = i * Math.PI / 110 + random() * 0.025;
      const start = 46 + random() * 30, end = start + 12 + random() * 34;
      ctx.strokeStyle = i % 3 ? 'rgba(4,40,70,.18)' : 'rgba(170,240,250,.24)';
      ctx.lineWidth = 0.6 + random() * 1.1;
      ctx.beginPath();
      ctx.moveTo(start * Math.cos(a), start * Math.sin(a));
      ctx.lineTo(end * Math.cos(a + 0.02), end * Math.sin(a + 0.02));
      ctx.stroke();
    }
    // Luminous lower crescent: sky bounce through the cornea.
    const crescent = ctx.createRadialGradient(0, -22, 54, 0, -22, 116);
    crescent.addColorStop(0, 'rgba(80,232,255,0)');
    crescent.addColorStop(0.72, 'rgba(96,236,255,.78)');
    crescent.addColorStop(1, 'rgba(96,236,255,0)');
    ctx.fillStyle = crescent;
    ctx.beginPath();
    ctx.arc(0, -22, 116, 0.12 * Math.PI, 0.88 * Math.PI);
    ctx.fill();
    // Upper-lid cast shadow: a soft dark cap across the top third.
    const lidShadow = ctx.createLinearGradient(0, -128, 0, -10);
    // A crisp cel band under the lid with a short soft tail (reads at portrait scale).
    lidShadow.addColorStop(0, 'rgba(3,16,32,.94)');
    lidShadow.addColorStop(0.42, 'rgba(3,18,36,.82)');
    lidShadow.addColorStop(0.5, 'rgba(3,22,40,.3)');
    lidShadow.addColorStop(1, 'rgba(3,22,40,0)');
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, 112, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = lidShadow;
    ctx.fillRect(-128, -128, 256, 118);
    // Deep sapphire upper rim: a thick limbal arc under the lid line.
    ctx.strokeStyle = 'rgba(8,34,92,.85)';
    ctx.lineWidth = 16;
    ctx.beginPath();
    ctx.arc(0, 0, 104, 1.12 * Math.PI, 1.88 * Math.PI);
    ctx.stroke();
    ctx.restore();
    // Inner limbal darkening around the pupil.
    const innerShadow = ctx.createRadialGradient(0, -8, 40, 0, -8, 86);
    innerShadow.addColorStop(0, 'rgba(4,30,50,.9)');
    innerShadow.addColorStop(0.5, 'rgba(4,40,62,.32)');
    innerShadow.addColorStop(1, 'rgba(4,40,62,0)');
    disc(0, -8, 86, innerShadow);
    disc(0, -8, 44, irisPalette.pupil);
    // Crisp dual catchlights: big sun key upper-left, small sky bounce lower-right.
    // Turquoise sparkle ring around the pupil.
    ctx.strokeStyle = 'rgba(110,250,236,.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, -8, 56, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    disc(-30, -44, 20, '#FFFFFF');
    disc(-10, -58, 6.5, '#FFFFFF');
    disc(38, 40, 8, '#E9FDFF');
  });
}

/**
 * Hero Studio iris emissive map (used with a white emissive): a faint sapphire glow through the
 * iris and crisp double white catchlights (big sun key, small sparkle) plus a cool sky bounce,
 * so the eyes stay alive even where the face falls into its cel shadow band.
 */
export function createIrisCatchlightTexture(): THREE.CanvasTexture {
  return paintedTexture(256, ctx => {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, 256, 256);
    ctx.translate(128, 128);
    const glow = ctx.createRadialGradient(0, 30, 10, 0, 10, 112);
    glow.addColorStop(0, 'rgba(40,150,190,0.0)');
    glow.addColorStop(0.55, 'rgba(30,120,190,0.3)');
    glow.addColorStop(1, 'rgba(10,60,110,0.0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 112, 0.05 * Math.PI, 0.95 * Math.PI);
    ctx.fill();
    const blob = (x: number, y: number, rx: number, ry: number, rot: number, color: string) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    // Seated below the upper-lid shadow so they always read.
    blob(-30, -16, 24, 18, -0.5, '#FFFFFF');
    blob(14, -30, 9, 8, 0, '#FFFFFF');
    blob(40, 46, 12, 7, -0.6, '#BFF6FF');
  });
}

/** Hero Studio blade emissive map: dim honed steel with hot etched rune grooves (selective HDR). */
export function createBladeRuneGlowTexture(): THREE.CanvasTexture {
  const width = 128;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#2A2A2A';
  ctx.fillRect(0, 0, width, height);
  // A faint luminous core down the fuller channel.
  const fuller = ctx.createLinearGradient(width * 0.38, 0, width * 0.62, 0);
  fuller.addColorStop(0, 'rgba(120,120,120,0)');
  fuller.addColorStop(0.5, 'rgba(150,150,150,0.9)');
  fuller.addColorStop(1, 'rgba(120,120,120,0)');
  ctx.fillStyle = fuller;
  ctx.fillRect(width * 0.38, 120, width * 0.24, height - 160);
  ctx.strokeStyle = '#FFFFFF';
  ctx.shadowColor = '#FFFFFF';
  ctx.shadowBlur = 12;
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const cx = width * 0.5;
  const glyphs = [
    'M0 -14 L0 14 M-7 -6 L0 0 L7 -6',
    'M-7 -12 L7 -12 L0 0 L7 12 L-7 12',
    'M0 -14 L-8 0 L0 14 L8 0 Z M0 -5 L0 5',
    'M-7 -12 L-7 12 M-7 0 L7 -10 M-7 0 L7 10',
    'M-8 -10 Q0 -16 8 -10 L0 0 L8 10 Q0 16 -8 10',
    'M0 -14 L0 14 M-8 -8 L8 -8 M-8 8 L8 8',
  ];
  let k = 0;
  for (let y = height - 96; y > 150; y -= 50) {
    ctx.save();
    ctx.translate(cx, y);
    ctx.stroke(new Path2D(glyphs[k++ % glyphs.length]));
    ctx.restore();
  }
  ctx.shadowBlur = 6;
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.beginPath();
  ctx.moveTo(cx, height - 40);
  ctx.lineTo(cx, 128);
  ctx.stroke();
  // Honed edges catch a thin glowing line.
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(200,200,200,0.7)';
  ctx.fillRect(0, 0, 3, height);
  ctx.fillRect(width - 3, 0, 3, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createBladeTexture(): THREE.CanvasTexture {
  const width = 128;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Cel-metal bevels: bright honed edges, cool steel flats, a deep teal fuller channel.
  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, '#F2FFFE');
  grad.addColorStop(0.07, '#CDEFF0');
  grad.addColorStop(0.1, '#7FC4CC');
  grad.addColorStop(0.3, '#9ED8DC');
  grad.addColorStop(0.39, '#5FAAB8');
  grad.addColorStop(0.42, '#1E5468');
  grad.addColorStop(0.5, '#164658');
  grad.addColorStop(0.58, '#1E5468');
  grad.addColorStop(0.61, '#5FAAB8');
  grad.addColorStop(0.7, '#9ED8DC');
  grad.addColorStop(0.9, '#7FC4CC');
  grad.addColorStop(0.93, '#CDEFF0');
  grad.addColorStop(1, '#F2FFFE');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
  // Crisp specular bevel lines either side of the fuller.
  ctx.fillStyle = 'rgba(236,255,255,0.85)';
  ctx.fillRect(width * 0.355, 30, 2, height - 60);
  ctx.fillRect(width * 0.63, 30, 2, height - 60);
  // The fuller fades out toward the point.
  const fade = ctx.createLinearGradient(0, 0, 0, 120);
  fade.addColorStop(0, 'rgba(158,216,220,1)');
  fade.addColorStop(1, 'rgba(158,216,220,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(width * 0.36, 0, width * 0.28, 120);

  // Luminous cyan relic glyphs inlaid along the fuller.
  ctx.strokeStyle = '#A6FFF7';
  ctx.shadowColor = '#4CE8D6';
  ctx.shadowBlur = 9;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const cx = width * 0.5;
  const glyphs = [
    'M0 -14 L0 14 M-7 -6 L0 0 L7 -6',
    'M-7 -12 L7 -12 L0 0 L7 12 L-7 12',
    'M0 -14 L-8 0 L0 14 L8 0 Z M0 -5 L0 5',
    'M-7 -12 L-7 12 M-7 0 L7 -10 M-7 0 L7 10',
    'M-8 -10 Q0 -16 8 -10 L0 0 L8 10 Q0 16 -8 10',
    'M0 -14 L0 14 M-8 -8 L8 -8 M-8 8 L8 8',
  ];
  let k = 0;
  for (let y = height - 96; y > 150; y -= 50) {
    ctx.save();
    ctx.translate(cx, y);
    ctx.stroke(new Path2D(glyphs[k++ % glyphs.length]));
    ctx.restore();
  }
  ctx.shadowBlur = 0;
  // Thin channel line linking the glyphs.
  ctx.strokeStyle = 'rgba(120,250,240,0.55)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(cx, height - 40);
  ctx.lineTo(cx, 128);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
