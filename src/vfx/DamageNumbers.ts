import * as THREE from 'three';
import type { EnemyKind } from '../types/contracts';
import { createSeededRandom } from '../utils/random';
import { createBillboardQuadGeometry, preparePoolBuffers, uploadPrefix } from './VfxGeometryAndShaders';

/**
 * World-space pooled damage popups rendered in the 3D scene (single instanced
 * draw call, renderOrder 50, depthTest off, never clipped, never tied to the
 * DOM HUD shake).
 *
 * - Glyphs come from one pre-baked CanvasTexture digit atlas (built once in the
 *   constructor; zero per-frame canvas work).
 * - Size is screen-constant (fraction of view depth) so numbers stay readable
 *   on 390x844 phones and 1080p desktops alike.
 * - EaseOutBack pop-in, gentle arcing float, smooth fade.
 * - Merge spam: a hit on the same enemyId, or within 0.85 m, inside 0.18 s of the
 *   popup's last hit folds its damage into that popup and re-triggers the pop.
 */

const MAX_POPUPS = 64;
const MAX_DIGITS = 6;
const MAX_GLYPHS = MAX_POPUPS * MAX_DIGITS;
const MAX_VALUE = 999999;

const ATLAS_COLS = 10;
const CELL_W = 64;
const CELL_H = 96;
const GLYPH_ASPECT = CELL_W / CELL_H;
const GLYPH_ADVANCE = 0.5; // in glyph-height units

const MERGE_WINDOW = 0.18;
const MERGE_RADIUS_SQ = 0.85 * 0.85;
const POP_TIME = 0.13;
const NORMAL_LIFE = 0.55;
const CRIT_LIFE = 0.74;
// Glyph cell height as a fraction of view depth (~37px cell / ~25px digit at 720p; crits ~45% larger).
const NORMAL_SIZE = 0.034;
const CRIT_SIZE = 0.058;

interface Popup {
  active: boolean;
  enemyId: number;
  anchorX: number;
  anchorZ: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  sinceHit: number;
  popT: number;
  popFrom: number;
  value: number;
  crit: boolean;
  tilt: number;
  digitCount: number;
  digits: Uint8Array;
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const k = t - 1;
  return 1 + c3 * k * k * k + c1 * k * k;
}

function smooth01(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function anchorHeight(kind: EnemyKind): number {
  switch (kind) {
    case 'chuchu':
      return 1.15;
    case 'keese':
      return 1.75;
    case 'boko':
      return 1.85;
    case 'lizal':
      return 1.95;
    case 'stalker':
      return 3.8;
    case 'warden':
      return 4.8;
  }
}

function buildDigitAtlas(): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    tex.needsUpdate = true;
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = CELL_W * ATLAS_COLS;
  canvas.height = CELL_H;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '900 70px "Trebuchet MS", "Segoe UI", Verdana, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    for (let i = 0; i < ATLAS_COLS; i++) {
      const cx = i * CELL_W + CELL_W * 0.5;
      const cy = CELL_H * 0.5 + 3;
      const ch = String(i);
      // Crisp dark outline (alpha coverage, rgb = 0) then white fill (rgb = 1)
      ctx.lineWidth = 13;
      ctx.strokeStyle = '#000000';
      ctx.strokeText(ch, cx, cy);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(ch, cx, cy);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

// Two 32-bit words encode the 64 slots in each spatial bucket. Hash aliases
// only add candidates; the original distance/rectangle tests decide membership.
class SlotBuckets {
  private readonly words = new Uint32Array(128 * 2);

  set(key: number, slot: number, present: boolean): void {
    const index = (key & 127) * 2 + (slot >>> 5), bit = 1 << (slot & 31);
    if (present) this.words[index] |= bit;
    else this.words[index] &= ~bit;
  }

  mask(key: number, half: number): number {
    return this.words[(key & 127) * 2 + half];
  }

  neighbors(key: number, half: number): number {
    return this.mask(key - 1, half) | this.mask(key, half) | this.mask(key + 1, half);
  }

  clear(): void { this.words.fill(0); }
}

export class DamageNumbers {
  public readonly mesh: THREE.Mesh;

  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly atlas: THREE.Texture;
  private readonly centerAttr: THREE.InstancedBufferAttribute;
  private readonly glyphAttr: THREE.InstancedBufferAttribute;
  private readonly styleAttr: THREE.InstancedBufferAttribute;
  private readonly popups: Popup[] = [];
  private camera?: THREE.Camera;
  private readonly viewCenter = new THREE.Vector3();
  // View-space rectangles divided by eye depth, in the same units as glyph height.
  private readonly layoutX = new SlotBuckets();
  private readonly layoutY = new SlotBuckets();
  private readonly anchorX = new SlotBuckets();
  private readonly anchorZ = new SlotBuckets();
  private readonly enemyIds = new SlotBuckets();
  // Each internal node selects the first free slot, or oldest active slot.
  private readonly winners = new Uint8Array(MAX_POPUPS * 2);
  private live = 0;
  private readonly layout = new Float32Array(MAX_POPUPS * 4);
  private rng = createSeededRandom(7331);

  constructor(private readonly parent: THREE.Object3D) {
    this.atlas = buildDigitAtlas();
    this.geometry = createBillboardQuadGeometry(MAX_GLYPHS, { iCenter: 3, iGlyph: 4, iStyle: 4 });
    this.centerAttr = this.geometry.getAttribute('iCenter') as THREE.InstancedBufferAttribute;
    this.glyphAttr = this.geometry.getAttribute('iGlyph') as THREE.InstancedBufferAttribute;
    this.styleAttr = this.geometry.getAttribute('iStyle') as THREE.InstancedBufferAttribute;

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        uAtlas: { value: this.atlas },
        uNormalFill: { value: new THREE.Color('#fff7e6') },
        uCritFill: { value: new THREE.Color('#ffd056') },
        uCritCore: { value: new THREE.Color('#fffbe0') },
        uNormalOutline: { value: new THREE.Color('#1d1510') },
        uCritOutline: { value: new THREE.Color('#781b28') },
        uNormalIntensity: { value: 1.02 },
        uCritIntensity: { value: 1.55 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 iCenter;
        attribute vec4 iGlyph; // glyph index, x offset (advances), size (depth fraction), alpha
        attribute vec4 iStyle; // crit, heat, tilt, vertical layout offset
        varying vec2 vUv;
        varying float vAlpha;
        varying float vCrit;
        varying float vHeat;
        void main() {
          vec4 mv = modelViewMatrix * vec4(iCenter, 1.0);
          float depth = max(1.0, -mv.z);
          float h = iGlyph.z * depth;
          vec2 local = vec2(position.x * ${GLYPH_ASPECT.toFixed(5)} + iGlyph.y * ${GLYPH_ADVANCE.toFixed(3)}, position.y) * h;
          float c = cos(iStyle.z);
          float s = sin(iStyle.z);
          mv.xy += vec2(local.x * c - local.y * s, local.x * s + local.y * c);
          mv.y += iStyle.w * depth;
          gl_Position = projectionMatrix * mv;
          float cellU = 0.02 + (position.x + 0.5) * 0.96;
          vUv = vec2((iGlyph.x + cellU) / ${ATLAS_COLS.toFixed(1)}, position.y + 0.5);
          vAlpha = iGlyph.w;
          vCrit = iStyle.x;
          vHeat = iStyle.y;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uAtlas;
        uniform vec3 uNormalFill;
        uniform vec3 uCritFill;
        uniform vec3 uCritCore;
        uniform vec3 uNormalOutline;
        uniform vec3 uCritOutline;
        uniform float uNormalIntensity;
        uniform float uCritIntensity;
        varying vec2 vUv;
        varying float vAlpha;
        varying float vCrit;
        varying float vHeat;
        void main() {
          vec4 t = texture2D(uAtlas, vUv);
          float a = t.a * vAlpha;
          if (a < 0.01) discard;
          float fillMask = clamp(t.r, 0.0, 1.0);
          vec3 critFill = mix(uCritFill, uCritCore, smoothstep(0.45, 0.85, vUv.y) * 0.55) * uCritIntensity;
          vec3 fill = mix(uNormalFill * uNormalIntensity, critFill, vCrit);
          fill *= 1.0 + clamp(vHeat, 0.0, 1.0) * 0.3;
          vec3 outline = mix(uNormalOutline, uCritOutline, vCrit);
          gl_FragColor = vec4(mix(outline, fill, fillMask), clamp(a, 0.0, 1.0));
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'DamageNumbers';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 50;
    this.mesh.visible = false;
    this.parent.add(this.mesh);
    preparePoolBuffers(this.mesh);

    for (let i = 0; i < MAX_POPUPS; i++) {
      this.popups.push({
        active: false,
        enemyId: -1,
        anchorX: 0,
        anchorZ: 0,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        age: 0,
        life: NORMAL_LIFE,
        sinceHit: 0,
        popT: 0,
        popFrom: 0.3,
        value: 0,
        crit: false,
        tilt: 0,
        digitCount: 0,
        digits: new Uint8Array(MAX_DIGITS),
      });
    }
    this.resetSlots();
  }

  private resetSlots(): void {
    this.live = 0;
    this.anchorX.clear();
    this.anchorZ.clear();
    this.enemyIds.clear();
    for (let i = 0; i < MAX_POPUPS; i++) this.winners[MAX_POPUPS + i] = i;
    for (let i = MAX_POPUPS - 1; i > 0; i--) this.winners[i] = this.winners[i * 2];
  }

  private updateWinner(slot: number): void {
    for (let i = (MAX_POPUPS + slot) >>> 1; i; i >>>= 1) {
      this.selectWinner(i);
    }
  }

  private selectWinner(i: number): void {
    const l = this.winners[i * 2], r = this.winners[i * 2 + 1];
    const left = this.popups[l], right = this.popups[r];
    this.winners[i] = !left.active || (right.active && left.age >= right.age) ? l : r;
  }

  private indexAnchor(slot: number, present: boolean): void {
    const p = this.popups[slot];
    this.anchorX.set(Math.floor(p.anchorX), slot, present);
    this.anchorZ.set(Math.floor(p.anchorZ), slot, present);
    this.enemyIds.set(p.enemyId, slot, present);
  }

  private mergeTarget(enemyId: number, x: number, z: number): number {
    const cx = Math.floor(x), cz = Math.floor(z);
    for (let half = 0; half < 2; half++) {
      let bits = this.enemyIds.mask(enemyId, half) |
        (this.anchorX.neighbors(cx, half) & this.anchorZ.neighbors(cz, half));
      while (bits) {
        const slot = half * 32 + 31 - Math.clz32(bits & -bits);
        bits &= bits - 1;
        const p = this.popups[slot];
        if (p.sinceHit > MERGE_WINDOW || p.age > p.life * 0.6) continue;
        const dx = p.anchorX - x, dz = p.anchorZ - z;
        if (p.enemyId === enemyId || dx * dx + dz * dz <= MERGE_RADIUS_SQ) return slot;
      }
    }
    return -1;
  }

  public spawn(
    enemyId: number,
    enemyKind: EnemyKind,
    x: number,
    z: number,
    groundY: number,
    damage: number,
    crit: boolean,
    reducedMotion: boolean,
  ): void {
    if (!(damage > 0) || !Number.isFinite(damage)) return;

    // 1. Merge into a fresh popup on the same enemy / tight cluster
    const target = this.mergeTarget(enemyId, x, z);
    if (target >= 0) {
      const p = this.popups[target];
      p.value = Math.min(MAX_VALUE, p.value + damage);
      p.crit = p.crit || crit;
      p.life = p.crit ? CRIT_LIFE : NORMAL_LIFE;
      // Keep the original lifetime so sustained multi-hits cannot pin a label over the swarm.
      p.sinceHit = 0;
      p.popT = 0;
      p.popFrom = reducedMotion ? 1 : 0.74;
      if (crit && !reducedMotion) p.tilt = (this.rng() - 0.5) * 0.24;
      this.writeDigits(p);
      return;
    }

    // 2. New popup (steal the oldest when the pool is saturated)
    const index = this.winners[1];
    const slot = this.popups[index];
    if (slot.active) this.indexAnchor(index, false);
    else this.live++;
    slot.active = true;
    slot.enemyId = enemyId;
    slot.anchorX = x;
    slot.anchorZ = z;
    slot.x = x + ((enemyId & 1) ? 0.46 : -0.46) + (this.rng() - 0.5) * 0.4;
    slot.y = groundY + anchorHeight(enemyKind) + 0.42 + (enemyId % 3) * 0.14 + this.rng() * 0.10;
    slot.z = z + (this.rng() - 0.5) * 0.3;
    slot.vx = reducedMotion ? 0 : (this.rng() - 0.5) * 1.0;
    slot.vy = reducedMotion ? 0.35 : crit ? 2.7 : 2.15;
    slot.age = 0;
    slot.life = crit ? CRIT_LIFE : NORMAL_LIFE;
    slot.sinceHit = 0;
    slot.popT = 0;
    slot.popFrom = reducedMotion ? 1 : 0.3;
    slot.value = Math.min(MAX_VALUE, damage);
    slot.crit = crit;
    slot.tilt = crit && !reducedMotion ? (this.rng() - 0.5) * 0.24 : 0;
    this.indexAnchor(index, true);
    this.updateWinner(index);
    this.writeDigits(slot);
  }

  public setCamera(camera?: THREE.Camera): void {
    this.camera = camera;
  }

  private placeLabel(p: Popup, count: number): number {
    if (!this.camera) return 0;
    const center = this.viewCenter.set(p.x, p.y, p.z).applyMatrix4(this.camera.matrixWorldInverse);
    const depth = Math.max(1, -center.z);
    const x = center.x / depth, y = center.y / depth;
    const height = (p.crit ? CRIT_SIZE : NORMAL_SIZE) * 1.07;
    const halfWidth = height * (p.digitCount * GLYPH_ADVANCE + 0.30) * 0.5;
    const halfHeight = height * 0.47;
    // Each intersecting rectangle excludes a contiguous run of candidate rows.
    // Reserve room for the entire pop animation so labels stay in their rows as they grow.
    const step = height * 1.02;
    // A label spans at most 0.21 horizontally and 0.06 vertically. Bucket by
    // left/bottom edge; query a conservative neighborhood and test exact bounds.
    const left = x - halfWidth, right = x + halfWidth;
    const column = Math.floor(left * 4);
    let row = 0;
    for (; row < MAX_POPUPS; row += 8) {
      const minY = y + row * step - halfHeight;
      const maxY = y + (row + 7) * step + halfHeight;
      let blocked = 0;
      for (let half = 0; half < 2 && blocked !== 255; half++) {
        const columns = this.layoutX.neighbors(column, half);
        if (!columns) continue;
        let bands = 0;
        for (let band = Math.floor((minY - 0.07) * 4); band <= Math.floor(maxY * 4); band++) {
          bands |= this.layoutY.mask(band, half);
        }
        let bits = columns & bands;
        while (bits && blocked !== 255) {
          const j = (half * 32 + 31 - Math.clz32(bits & -bits)) * 4;
          bits &= bits - 1;
          if (right <= this.layout[j] || left >= this.layout[j + 1]) continue;
          const lo = Math.max(0, Math.ceil((this.layout[j + 2] - halfHeight - y) / step) - row);
          const hi = Math.min(7, Math.floor((this.layout[j + 3] + halfHeight - y) / step) - row);
          if (hi >= lo) blocked |= ((2 << hi) - 1) & (-1 << lo);
        }
      }
      const free = ~blocked & 255;
      if (free) {
        row += 31 - Math.clz32(free & -free);
        break;
      }
    }
    const offset = row * step;
    const j = count * 4;
    this.layout[j] = x - halfWidth;
    this.layout[j + 1] = x + halfWidth;
    this.layout[j + 2] = y + offset - halfHeight;
    this.layout[j + 3] = y + offset + halfHeight;
    this.layoutX.set(Math.floor(this.layout[j] * 4), count, true);
    this.layoutY.set(Math.floor(this.layout[j + 2] * 4), count, true);
    return offset;
  }

  public update(dt: number, reducedMotion: boolean): void {
    const centers = this.centerAttr.array as Float32Array;
    const glyphs = this.glyphAttr.array as Float32Array;
    const styles = this.styleAttr.array as Float32Array;
    let g = 0;
    const previousLive = this.live;
    let placed = 0;
    if (this.live && this.camera) {
      this.layoutX.clear();
      this.layoutY.clear();
    }

    for (let i = 0; this.live && i < MAX_POPUPS; i++) {
      const p = this.popups[i];
      if (!p.active) continue;
      p.age += dt;
      p.sinceHit += dt;
      p.popT += dt;
      if (p.age >= p.life) {
        this.indexAnchor(i, false);
        p.active = false;
        this.live--;
        continue;
      }

      if (!reducedMotion) {
        // Gentle arc: fast rise that settles, slight sideways drift
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy = Math.max(0.3, p.vy - 5.2 * dt);
        p.vx *= Math.max(0, 1 - dt * 2.6);
      } else {
        p.y += p.vy * dt;
      }

      const popK = Math.min(1, p.popT / POP_TIME);
      const pop = reducedMotion ? 1 : p.popFrom + (1 - p.popFrom) * easeOutBack(popK);
      const offset = this.placeLabel(p, placed++);
      const stacked = offset > 0;
      const fadeK = smooth01(p.life * (stacked ? 0.17 : 0.42), p.life, p.age);
      const fadeIn = smooth01(0, 0.035, p.age + (p.popFrom > 0.5 ? 0.035 : 0));
      const alpha = fadeIn * (1 - fadeK);
      const magnitude = 1 + Math.min(0.09, (p.digitCount - 1) * 0.025);
      const size = (p.crit ? CRIT_SIZE : NORMAL_SIZE) * pop * magnitude * (1 - 0.22 * fadeK);
      const heat = 1 - popK;
      const tilt = p.tilt * (0.35 + 0.65 * (1 - popK));
      const half = (p.digitCount - 1) * 0.5;

      for (let d = 0; d < p.digitCount; d++) {
        if (g >= MAX_GLYPHS) break;
        const c3 = g * 3;
        const c4 = g * 4;
        centers[c3] = p.x;
        centers[c3 + 1] = p.y;
        centers[c3 + 2] = p.z;
        glyphs[c4] = p.digits[d];
        glyphs[c4 + 1] = d - half;
        glyphs[c4 + 2] = size;
        glyphs[c4 + 3] = alpha;
        styles[c4] = p.crit ? 1 : 0;
        styles[c4 + 1] = heat;
        styles[c4 + 2] = tilt;
        styles[c4 + 3] = offset;
        g++;
      }
    }

    if (this.live !== previousLive) {
      for (let node = MAX_POPUPS - 1; node > 0; node--) this.selectWinner(node);
    }
    this.geometry.instanceCount = g;
    this.mesh.visible = g > 0;
    if (g > 0) {
      uploadPrefix(this.centerAttr, g);
      uploadPrefix(this.glyphAttr, g);
      uploadPrefix(this.styleAttr, g);
    }
  }

  public reset(): void {
    this.rng = createSeededRandom(7331);
    for (let i = 0; i < MAX_POPUPS; i++) this.popups[i].active = false;
    this.resetSlots();
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  public dispose(): void {
    this.reset();
    this.parent.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.atlas.dispose();
  }

  /** Active popup count (diagnostics). */
  public get activeCount(): number {
    return this.live;
  }

  private writeDigits(p: Popup): void {
    let v = Math.max(1, Math.min(MAX_VALUE, Math.round(p.value)));
    let count = 0;
    // Fill least-significant first, then reverse in place (no allocation)
    while (v > 0 && count < MAX_DIGITS) {
      p.digits[count++] = v % 10;
      v = Math.floor(v / 10);
    }
    for (let a = 0, b = count - 1; a < b; a++, b--) {
      const t = p.digits[a];
      p.digits[a] = p.digits[b];
      p.digits[b] = t;
    }
    p.digitCount = count;
  }
}
