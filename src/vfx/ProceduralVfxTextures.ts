import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

export interface ProceduralVfxTextures {
  noiseTex: THREE.DataTexture;
  flowmapTex: THREE.DataTexture;
  smokePuffTex: THREE.DataTexture;
  starGlintTex: THREE.DataTexture;
}

const SIZE = 256;
const STAR_SIZE = 128;
let cache: ProceduralVfxTextures | undefined;
let users = 0;

const { lerp, smoothstep, clamp } = THREE.MathUtils;
const byte = (value: number) => Math.round(255 * clamp(value, 0, 1));
const wrap = (index: number, period: number) => ((index % period) + period) % period;

function texture(name: string, pixels: Uint8Array, size: number, wrapping: THREE.Wrapping): THREE.DataTexture {
  const tex = new THREE.DataTexture(pixels, size, size);
  tex.name = name;
  tex.wrapS = tex.wrapT = wrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Each octave tiles one UV unit, including at negative, domain-warped coordinates.
function periodicFbm(seed: number, cellsX: number, cellsY: number, octaves: number) {
  const rng = createSeededRandom(seed);
  const layers: { width: number; height: number; weight: number; values: Float32Array }[] = [];
  let weight = 1;
  let total = 0;
  for (let level = 0; level < octaves; level++) {
    layers.push({
      width: cellsX, height: cellsY, weight,
      values: Float32Array.from({ length: cellsX * cellsY }, rng),
    });
    total += weight;
    weight *= 0.5;
    cellsX *= 2;
    cellsY *= 2;
  }
  return (u: number, v: number): number => {
    let sum = 0;
    for (const { width, height, weight, values } of layers) {
      const px = u * width, py = v * height;
      const ix = Math.floor(px), iy = Math.floor(py);
      const fx = px - ix, fy = py - iy;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const x0 = wrap(ix, width), x1 = (x0 + 1) % width;
      const y0 = wrap(iy, height) * width, y1 = ((wrap(iy, height) + 1) % height) * width;
      sum += weight * lerp(lerp(values[y0 + x0], values[y0 + x1], sx),
        lerp(values[y1 + x0], values[y1 + x1], sx), sy);
    }
    return sum / total;
  };
}

function causticField(seed: number, cells: number) {
  const rng = createSeededRandom(seed);
  const jitter = Float32Array.from({ length: 2 * cells * cells }, () => 0.15 + 0.7 * rng());
  return (u: number, v: number): number => {
    const px = u * cells, py = v * cells;
    const ix = Math.floor(px), iy = Math.floor(py);
    let first = Infinity, second = Infinity;
    for (let y = iy - 1; y <= iy + 1; y++) {
      for (let x = ix - 1; x <= ix + 1; x++) {
        const j = 2 * (wrap(y, cells) * cells + wrap(x, cells));
        const dx = x - px + jitter[j], dy = y - py + jitter[j + 1];
        const d = dx * dx + dy * dy;
        if (d < first) {
          second = first;
          first = d;
        } else if (d < second) second = d;
      }
    }
    return 1 - smoothstep(Math.sqrt(second) - Math.sqrt(first), 0.015, 0.23);
  };
}

function bakeGlint(): THREE.DataTexture {
  const pixels = new Uint8Array(STAR_SIZE * STAR_SIZE * 4);
  for (let y = 0; y < STAR_SIZE; y++) {
    for (let x = 0; x < STAR_SIZE; x++) {
      const ax = Math.abs((x + 0.5) * 2 / STAR_SIZE - 1);
      const ay = Math.abs((y + 0.5) * 2 / STAR_SIZE - 1);
      const r2 = ax * ax + ay * ay;
      const core = Math.exp(-r2 * 280);
      const needle = Math.exp(-Math.min(ax, ay) * (22 + 105 * Math.max(ax, ay)))
        * (1 - smoothstep(Math.max(ax, ay), 0.02, 0.92));
      const halo = Math.exp(-r2 * 14) * (1 - smoothstep(r2, 0.45, 0.88));
      const k = 4 * (y * STAR_SIZE + x);
      pixels[k] = byte(core + 0.83 * needle + 0.17 * halo);
      pixels[k + 1] = byte(core + 0.71 * needle + 0.12 * halo);
      pixels[k + 2] = byte(core + 0.47 * needle + 0.08 * halo);
      pixels[k + 3] = byte(core + needle + 0.23 * halo);
    }
  }
  return texture('VFX four-point glint', pixels, STAR_SIZE, THREE.ClampToEdgeWrapping);
}

function bake(): ProceduralVfxTextures {
  const warp = periodicFbm(0xe903, 3, 3, 3);
  const organic = periodicFbm(0x73686569, 5, 5, 5);
  const brush = periodicFbm(0x221a, 4, 16, 4);
  const shred = periodicFbm(0x97ba, 4, 32, 3);
  const caustics = causticField(0xc15a, 9);
  const stream = periodicFbm(0x343b, 4, 4, 3);
  const erosion = periodicFbm(0xa6e1, 21, 21, 3);
  const psi = new Float32Array(SIZE * SIZE);
  const noise = new Uint8Array(psi.length * 4);
  const flow = new Uint8Array(noise.length);
  const puff = new Uint8Array(noise.length);

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x, k = i * 4;
      const u = (x + 0.5) / SIZE, v = (y + 0.5) / SIZE;
      const wu = u + (warp(u, v) - 0.5) * 0.22;
      const wv = v + (warp(u + 0.39, v - 0.27) - 0.5) * 0.22;
      const billow = organic(wu, wv);
      noise[k] = byte(billow);
      noise[k + 1] = byte(smoothstep(brush(u, lerp(v, wv, 0.45)), 0.13, 0.84));
      noise[k + 2] = byte(smoothstep(shred(u, lerp(v, wv, 0.28)), 0.43, 0.61));
      noise[k + 3] = byte(caustics(wu, wv));
      psi[i] = stream(u, v);

      const px = 2 * u - 1, py = 2 * v - 1;
      const radius = Math.hypot(px, py);
      const fine = erosion(wu, wv);
      const edge = 0.74 + (billow - 0.5) * 0.38 + (fine - 0.5) * 0.075 - radius;
      const nz = Math.sqrt(Math.max(0, 1 - radius * radius));
      puff[k] = byte(0.42 + 0.34 * py - 0.18 * px + 0.22 * nz + (billow - 0.5) * 0.3);
      puff[k + 1] = byte(billow);
      puff[k + 2] = byte(fine);
      puff[k + 3] = byte(smoothstep(edge, 0, 0.14));
    }
  }

  // A single global scale preserves the zero divergence of the rotated central
  // difference, including across both wrap boundaries (up to byte quantization).
  const vx = new Float32Array(psi.length), vy = new Float32Array(psi.length);
  let peak = 0.0001;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      vx[i] = psi[((y + 1) % SIZE) * SIZE + x] - psi[wrap(y - 1, SIZE) * SIZE + x];
      vy[i] = psi[y * SIZE + wrap(x - 1, SIZE)] - psi[y * SIZE + (x + 1) % SIZE];
      peak = Math.max(peak, Math.hypot(vx[i], vy[i]));
    }
  }
  for (let i = 0; i < psi.length; i++) {
    const k = i * 4;
    flow[k] = byte(0.5 + 0.5 * vx[i] / peak);
    flow[k + 1] = byte(0.5 + 0.5 * vy[i] / peak);
    flow[k + 2] = byte(Math.hypot(vx[i], vy[i]) / peak);
    flow[k + 3] = byte(psi[i]);
  }
  return {
    noiseTex: texture('VFX organic, brush, shreds and caustics', noise, SIZE, THREE.RepeatWrapping),
    flowmapTex: texture('VFX curl velocity, speed and potential', flow, SIZE, THREE.RepeatWrapping),
    smokePuffTex: texture('VFX smoke light, billow, erosion and coverage', puff, SIZE, THREE.ClampToEdgeWrapping),
    starGlintTex: bakeGlint(),
  };
}

export function acquireVfxTextures(_mobile?: boolean): ProceduralVfxTextures {
  cache ??= bake();
  users++;
  return cache;
}

export function releaseVfxTextures(): void {
  if (!cache || --users > 0) return;
  for (const tex of Object.values(cache)) tex.dispose();
  cache = undefined;
}
