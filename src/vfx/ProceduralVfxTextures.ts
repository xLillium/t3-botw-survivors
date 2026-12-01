import * as THREE from 'three';
import { createSeededRandom } from '../utils/random';

export interface ProceduralVfxTextures {
  noiseTex: THREE.DataTexture;
  flowmapTex: THREE.DataTexture;
  smokePuffTex: THREE.DataTexture;
  starGlintTex: THREE.DataTexture;
}

const SIZE = 128;
let cache: ProceduralVfxTextures | undefined;
let users = 0;

function texture(name: string, pixels: Uint8Array): THREE.DataTexture {
  const tex = new THREE.DataTexture(pixels, SIZE, SIZE);
  tex.name = name;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function bake(): ProceduralVfxTextures {
  const rng = createSeededRandom(0x73686569);
  const field = new Float32Array(SIZE * SIZE);
  // All lattice periods divide the texture size, including at the wrap seam.
  for (let octave = 0; octave < 4; octave++) {
    const cells = 4 << octave;
    const lattice = Float32Array.from({ length: cells * cells }, rng);
    const amplitude = (8 >> octave) / 15;
    for (let y = 0; y < SIZE; y++) {
      const v = y * cells / SIZE;
      const iy = Math.floor(v);
      const fy = v - iy;
      const sy = fy * fy * (3 - 2 * fy);
      for (let x = 0; x < SIZE; x++) {
        const u = x * cells / SIZE;
        const ix = Math.floor(u);
        const fx = u - ix;
        const sx = fx * fx * (3 - 2 * fx);
        const jx = (ix + 1) % cells;
        const jy = (iy + 1) % cells;
        const north = THREE.MathUtils.lerp(lattice[iy * cells + ix], lattice[iy * cells + jx], sx);
        const south = THREE.MathUtils.lerp(lattice[jy * cells + ix], lattice[jy * cells + jx], sx);
        field[y * SIZE + x] += amplitude * THREE.MathUtils.lerp(north, south, sy);
      }
    }
  }

  const noise = new Uint8Array(SIZE * SIZE * 4);
  const flow = new Uint8Array(noise.length);
  const puff = new Uint8Array(noise.length);
  const star = new Uint8Array(noise.length);
  const byte = (value: number) => Math.round(255 * THREE.MathUtils.clamp(value, 0, 1));
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      const k = 4 * i;
      const n = field[i];
      noise[k] = noise[k + 1] = noise[k + 2] = byte(n);
      // A perpendicular finite difference of the periodic potential gives curling streamlines.
      const dx = field[y * SIZE + (x + 1) % SIZE] - field[y * SIZE + (x + SIZE - 1) % SIZE];
      const dy = field[((y + 1) % SIZE) * SIZE + x] - field[((y + SIZE - 1) % SIZE) * SIZE + x];
      flow[k] = byte(0.5 + 6 * dy);
      flow[k + 1] = byte(0.5 - 6 * dx);
      const px = (x + 0.5) * 2 / SIZE - 1;
      const py = (y + 0.5) * 2 / SIZE - 1;
      const angle = Math.atan2(py, px);
      const distance = 0.76 + 0.075 * Math.cos(5 * angle) + (n - 0.5) * 0.28 - Math.hypot(px, py);
      puff[k + 3] = byte(THREE.MathUtils.smoothstep(distance, -0.02, 0.07));
      puff[k] = byte((1 - THREE.MathUtils.smoothstep(distance, 0.05, 0.17)) * puff[k + 3] / 255);
      const ax = Math.abs(px);
      const ay = Math.abs(py);
      const ray = Math.min(ax + 7 * ay, ay + 7 * ax) + 32 * ax * ay;
      star[k] = byte(1 - THREE.MathUtils.smoothstep(ray, 0.32, 0.93));
      star[k + 3] = star[k];
      noise[k + 3] = flow[k + 3] = 255;
    }
  }
  return {
    noiseTex: texture('VFX value fBm', noise),
    flowmapTex: texture('VFX curl velocity', flow),
    smokePuffTex: texture('VFX smoke coverage and rim', puff),
    starGlintTex: texture('VFX four-point glint', star),
  };
}

export function acquireVfxTextures(): ProceduralVfxTextures {
  users++;
  return cache ??= bake();
}

export function releaseVfxTextures(): void {
  if (!cache || --users > 0) return;
  for (const tex of Object.values(cache)) tex.dispose();
  cache = undefined;
}
