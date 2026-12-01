import * as THREE from 'three';

export type HeroExpression =
  | 'cheerful'
  | 'determined'
  | 'fierce'
  | 'wince'
  | 'triumphant'
  | 'exhausted';

/**
 * Generates hand-painted Zelda BotW-inspired procedural textures for Aelion:
 * - Tunic cloth weave with gold Hyrule border embroidery & cream undershirt placket
 * - Stitched leather for boots, bracers, belt, and baldric
 * - Glowing runic blade engraving
 * - Dynamic live-painted anime-adventure Face CanvasTexture (blinking, eye saccades, brows, mouth!)
 */
export function createTunicTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Base cerulean-teal BotW Champion tunic gradient
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#319DC2');
  grad.addColorStop(0.55, '#2587AD');
  grad.addColorStop(1, '#1C6C8E');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle woven painterly cloth strokes
  for (let y = 0; y < size; y += 4) {
    ctx.fillStyle = y % 8 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(10,30,45,0.04)';
    ctx.fillRect(0, y, size, 2);
  }
  for (let x = 0; x < size; x += 6) {
    ctx.fillStyle = 'rgba(255,248,220,0.025)';
    ctx.fillRect(x, 0, 2, size);
  }

  // Gold filigree trim band along the lower hem
  const hemY = size - 58;
  ctx.fillStyle = '#E8BA4A';
  ctx.fillRect(0, hemY, size, 10);
  ctx.fillRect(0, hemY + 34, size, 8);

  // Running diamond-and-swirl Hyrule motif between gold rails
  ctx.strokeStyle = '#F7DA82';
  ctx.lineWidth = 3.5;
  for (let x = 12; x < size; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, hemY + 22);
    ctx.lineTo(x + 12, hemY + 13);
    ctx.lineTo(x + 24, hemY + 22);
    ctx.lineTo(x + 12, hemY + 31);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = '#4CE8D6';
    ctx.beginPath();
    ctx.arc(x + 12, hemY + 22, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle collar/chest gold stitch detail near top
  ctx.strokeStyle = 'rgba(242, 200, 92, 0.72)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, 26);
  ctx.lineTo(size, 26);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

export function createLeatherTexture(baseHex = '#6C432B', highlightHex = '#8D5B3C'): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, highlightHex);
  grad.addColorStop(0.6, baseHex);
  grad.addColorStop(1, '#492B1B');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Painterly leather grain patches
  for (let i = 0; i < 120; i++) {
    const x = (i * 53) % size;
    const y = (i * 97) % size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,228,190,0.05)' : 'rgba(25,12,6,0.07)';
    ctx.beginPath();
    ctx.ellipse(x, y, 14, 7, (i % 5) * 0.4, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle top/bottom border stitch
  ctx.strokeStyle = 'rgba(232, 196, 130, 0.45)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.lineTo(size, 18);
  ctx.moveTo(0, size - 18);
  ctx.lineTo(size, size - 18);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

export function createScarfTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#DF5C42');
  grad.addColorStop(0.55, '#C8432E');
  grad.addColorStop(1, '#9E2D1D');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle woven linen ribbing + warm gold woven end stripe
  for (let y = 0; y < size; y += 6) {
    ctx.fillStyle = 'rgba(255, 224, 185, 0.05)';
    ctx.fillRect(0, y, size, 2);
  }
  ctx.fillStyle = 'rgba(240, 194, 94, 0.78)';
  ctx.fillRect(0, size - 30, size, 7);
  ctx.fillRect(0, size - 16, size, 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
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

      // Deep luminous BotW golden-amber adventurer iris with crisp dark limbal ring
      const ix = ex + gazeX * 3.8 - side * 0.8;
      const iy = ey + 1.5 + gazeY * 2.2;
      ctx.fillStyle = '#3A1D0C';
      ctx.beginPath();
      ctx.ellipse(ix, iy, 16.5, 22.0, 0, 0, Math.PI * 2);
      ctx.fill();

      const irisGrad = ctx.createLinearGradient(ix, iy - 21, ix, iy + 21);
      irisGrad.addColorStop(0, '#4E2911');
      irisGrad.addColorStop(0.35, '#B26A22');
      irisGrad.addColorStop(0.74, '#E8AE42');
      irisGrad.addColorStop(1, '#FDE68D');
      ctx.fillStyle = irisGrad;
      ctx.beginPath();
      ctx.ellipse(ix, iy, 14.8, 19.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Crisp dark pupil
      ctx.fillStyle = '#221108';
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
