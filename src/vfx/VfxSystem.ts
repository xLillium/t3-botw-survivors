import * as THREE from 'three';
import {
  getTerrainHeight,
  type EnemyKind,
  type EnemySnapshot,
  type GameplayEvent,
  type PickupKind,
  type ProjectileKind,
  type ProjectileSnapshot,
  type WeaponId,
  type WorldSnapshot,
} from '../types/contracts';
import { createSeededRandom } from '../utils/random';
import { createBotwToonMaterial } from '../utils/toonMaterial';
import { acquireVfxTextures, releaseVfxTextures, type ProceduralVfxTextures } from './ProceduralVfxTextures';
import { fadeNearLens, makeDepthUniforms, type DepthSharedUniforms } from './DepthShared';
import { DamageNumbers } from './DamageNumbers';
import {
  addInstanceAttributes,
  commitInstances,
  preparePoolBuffers,
  uploadPrefix,
  withPoolWarmup,
  createBillboardQuadGeometry,
  createBoomerangBladeGeometry,
  createCeramicShardGeometry,
  createChakramBladeGeometry,
  createCrescentSlashGeometry,
  createCycloneRibbonGeometry,
  createExplosionDomeGeometry,
  createExplosionDomeMaterial,
  createFresnelShellMaterial,
  createGlintBatchMaterial,
  createGuardianBeamMaterial,
  createMaliceMaterial,
  createGroundDecalMaterial,
  createCupolaWaveGeometry,
  createDebrisChunkGeometry,
  createFractureMaterial,
  createBeamHelixGeometry,
  createGustWallMaterial,
  createInstancedShockRingMaterial,
  createInstancedSmokeMaterial,
  createJellyDropletMaterial,
  createJellySplatMaterial,
  createLightPillarMaterial,
  createPolarCuppedRingGeometry,
  createSdfSigilMaterial,
  createRuneLanternCrystalGeometry,
  createSlashBackingMaterial,
  createWindSlashMaterial,
  setHexColor,
  ShapeBatch,
} from './VfxGeometryAndShaders';

/**
 * WILDSONG VFX director.
 *
 * Every weapon follows anticipation -> impact -> aftermath and reads its level
 * (1..5) + evolution from `snapshot.weapons` each frame. All particles live in
 * pre-allocated pools; most render through single-draw-call instanced batches
 * (glints, rune sigils, smoke, rings, jelly, splats, damage numbers) and every
 * instanced mesh hides itself (count 0) when idle, so idle VFX cost 0 draws.
 *
 * update() is allocation-free: colours are parsed with a regex-free hex reader
 * into scratch THREE.Color objects, and all randomness is seeded.
 */

// ============================================================================
// Constants
// ============================================================================

export interface HeroVfxSockets {
  handL?: THREE.Object3D;
  handR?: THREE.Object3D;
  swordTip?: THREE.Object3D;
  compass?: THREE.Object3D;
}

export interface HeroVfxCoupling {
  onWindImpulse?: (strength: number, inward?: boolean) => void;
  onCastRim?: (hexColor: number, intensity: number, duration?: number) => void;
}

export interface VfxDiagnostics {
  activeParticles: number;
  activeEffects: number;
  activeTrails: number;
  activeArcs: number;
  activeLights: number;
}

export type OpticalImpactKind = 'shockwave' | 'crit' | 'shrine' | 'evolution' | 'heat_haze' | 'bubble_lens' | 'boss_slam' | 'tempest_slash';
type OpticalCallback = (kind: OpticalImpactKind, worldX: number, worldZ: number, strength: number, angle?: number) => void;

const TAU = Math.PI * 2;

const MAX_BOOMERANGS = 36;
const MAX_CHAKRAMS = 36;
const MAX_SPIRIT_ORBS = 48;
const MAX_BOMBS = 32;
const MAX_SKYFALL_ARROWS = 64;
const MAX_ENEMY_ORBS = 80;

const MAX_DOMES = 18;
const MAX_SMOKE_PUFFS = 120;
const MAX_SHOCK_RINGS = 72;
const MAX_DECALS = 28;
const MAX_PILLARS = 14;
const MAX_TRANSIENT_RIBBONS = 24;
const MAX_SPARKS = 360;
const MAX_POT_SHARDS = 96;
const MAX_GLINTS = 512;
const MAX_RUNES = 256;
const MAX_GLOW_SHELLS = 96;
const MAX_JELLY_DROPS = 72;
const MAX_JELLY_SPLATS = 32;
const MAX_TRACKED = 512;
const MAX_PULSES = 6;
const POOLED_POINT_LIGHTS = 3;

const TRAIL_INTERVAL = 0.033;
const CHIME_INTERVAL = 0.085;

// Weapon slots (index into level tables)
const W_BLADE = 0;
const W_BOOMERANG = 1;
const W_ORBS = 2;
const W_BOMBS = 3;
const W_SKYFALL = 4;
const W_PULSE = 5;

// Tracked projectile kinds (end-of-life choreography)
const K_NONE = 0;
const K_BOOMERANG = 1;
const K_CHAKRAM = 2;
const K_PULSE = 3;
const K_ENEMY_ORB = 4;

// Glint shapes
const G_FLASH = 0;
const G_STAR = 1;
const G_RING = 2;
const G_RUNE = 3;
const G_EMBER = 4;
const G_LEAF = 5;

// Rune batch modes
const R_WAKE = 0;
const R_RING = 1;
const R_SIGIL = 2;
const R_BRAID = 3;
const R_PULL_ARROWS = 11;

// Ring styles
const RS_SHOCK = 0;
const RS_CHIME = 1;
const RS_SUCTION = 2;
const RS_HALO = 3;

// Smoke styles
const SS_SPIRIT = 0;
const SS_DARK = 1;
const SS_FLAME = 2;

// Per-frame colour constants (copied, never parsed, inside update())
const C_SLASH_BODY = new THREE.Color('#35f0be');
const C_SLASH_RIM = new THREE.Color('#148772');
const C_TEMPEST_BODY = new THREE.Color('#06e6d9');
const C_TEMPEST_RIM = new THREE.Color('#ff9f20');
const C_BOOM_WAKE = new THREE.Color('#5ff8ff');
const C_CHAKRAM_GOLD = new THREE.Color('#ffd35a');
const C_CHAKRAM_CYAN = new THREE.Color('#5ef6ff');
const C_ORB_HALO = new THREE.Color('#3ff2ff');
const C_ORB_RUNE = new THREE.Color('#9ffbff');
const C_ORB_GOLD = new THREE.Color('#ffc94a');
const C_ORB_SAPPHIRE = new THREE.Color('#3f74ff');
const C_BOMB_FUSE = new THREE.Color('#ff6b24');
const C_BOMB_HOT = new THREE.Color('#fff2cc');
const C_METEOR_FUSE = new THREE.Color('#ffa21f');
const C_LANCE_GOLD = new THREE.Color('#fff1a8');
const C_LANCE_CYAN = new THREE.Color('#bdfcff');
const C_STREAK_GOLD = new THREE.Color('#ffcf4d');
const C_STREAK_CYAN = new THREE.Color('#5feeff');
const C_SIGIL_GOLD = new THREE.Color('#ffd866');
const C_SIGIL_CYAN = new THREE.Color('#62f4ff');
const C_PULSE_RIBBON = new THREE.Color('#38e8c6');
const C_PULSE_GOLD = new THREE.Color('#ffd859');
const C_PULSE_EMERALD = new THREE.Color('#2ff08f');
const C_PULSE_WALL = new THREE.Color('#0bdcbd');
const C_PULSE_WALL_EVO = new THREE.Color('#9dff7a');
const C_WHITE = new THREE.Color('#ffffff');

const CAST_COLORS = [C_SLASH_BODY, C_BOOM_WAKE, C_ORB_HALO, C_BOMB_FUSE, C_LANCE_GOLD, C_PULSE_WALL];
const C_MALICE = new THREE.Color('#ff244d');
const _obj = new THREE.Object3D();
const _color = new THREE.Color();

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function weaponIndex(id: WeaponId): number {
  switch (id) {
    case 'gale_blade':
      return W_BLADE;
    case 'rune_boomerang':
      return W_BOOMERANG;
    case 'spirit_orbs':
      return W_ORBS;
    case 'ember_bombs':
      return W_BOMBS;
    case 'skyfall_arrows':
      return W_SKYFALL;
    case 'gale_pulse':
      return W_PULSE;
  }
}

function trackedKind(kind: ProjectileKind): number {
  switch (kind) {
    case 'boomerang':
      return K_BOOMERANG;
    case 'chakram':
      return K_CHAKRAM;
    case 'gale_pulse':
      return K_PULSE;
    case 'enemy_orb':
      return K_ENEMY_ORB;
    default:
      return K_NONE;
  }
}

function flagAttr(geo: THREE.BufferGeometry, name: string, count: number): void {
  const a = geo.getAttribute(name) as THREE.BufferAttribute;
  uploadPrefix(a, count);
}

// ============================================================================
// Pooled slot types
// ============================================================================

/** Enumerate live particle slots in their original (blend-order) index order. */
class ActiveSlots {
  private readonly words: Uint32Array;

  constructor(capacity: number) {
    this.words = new Uint32Array(Math.ceil(capacity / 32));
  }

  add(slot: number): void { this.words[slot >>> 5] |= 1 << (slot & 31); }
  remove(slot: number): void { this.words[slot >>> 5] &= ~(1 << (slot & 31)); }
  clear(): void { this.words.fill(0); }

  next(start: number): number {
    let word = start >>> 5;
    let bits = this.words[word] & (-1 << (start & 31));
    while (!bits && ++word < this.words.length) bits = this.words[word];
    return bits ? word * 32 + 31 - Math.clz32(bits & -bits) : -1;
  }
}

interface SlashProjectileSlot {
  group: THREE.Group;
  backingMesh: THREE.Mesh;
  oppBackingMesh: THREE.Mesh;
  backingMat: THREE.ShaderMaterial;
  primaryMesh: THREE.Mesh;
  oppPrimaryMesh: THREE.Mesh;
  primaryMat: THREE.ShaderMaterial;
  echoMesh: THREE.Mesh;
  whisperMesh: THREE.Mesh;
  echoMat: THREE.ShaderMaterial;
  secondaryMesh: THREE.Mesh;
  oppSecondaryMesh: THREE.Mesh;
  secondaryMat: THREE.ShaderMaterial;
  lastId: number;
  lastAngle: number;
  sweepSign: number;
}

interface CycloneProjectileSlot {
  group: THREE.Group;
  outerRibbon: THREE.Mesh;
  innerRibbon: THREE.Mesh;
  wallMesh: THREE.Mesh;
  wallMat: THREE.ShaderMaterial;
  innerWallMesh: THREE.Mesh;
  innerWallMat: THREE.ShaderMaterial;
}

interface ExplosionDomeSlot {
  active: boolean;
  age: number;
  duration: number;
  maxRadius: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface GroundDecalSlot {
  active: boolean;
  age: number;
  duration: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface LightPillarSlot {
  active: boolean;
  age: number;
  duration: number;
  baseRadius: number;
  height: number;
  followPlayer: boolean;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface TransientRibbonSlot {
  active: boolean;
  age: number;
  duration: number;
  startScale: number;
  endScale: number;
  spin: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface SparkParticle {
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  scale: number;
  stretch: number;
  color: THREE.Color;
}

interface PotShardParticle {
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  scale: number;
  colorIdx: number;
  kind: number; // 0 ceramic, 1 basalt, 2 astral spire, 3 malice slab
}

interface FlashLightSlot {
  active: boolean;
  age: number;
  duration: number;
  peakIntensity: number;
  light: THREE.PointLight;
}

// ============================================================================
// Instanced batches (one draw call each)
// ============================================================================

interface Glint {
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  drag: number;
  gravity: number;
  size0: number;
  size1: number;
  rot: number;
  spin: number;
  shape: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  follow: boolean;
  orbitRadius: number;
  orbitPhase: number;
  orbitSpeed: number;
}

/** Camera-facing additive glints: flashes, star glints, rune glyphs, embers, leaves. */
class GlintBatch {
  public readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly items: Glint[] = [];
  private readonly active = new ActiveSlots(MAX_GLINTS);
  private cursor = 0;

  constructor(parent: THREE.Object3D, textures: ProceduralVfxTextures, depth: DepthSharedUniforms) {
    this.geometry = createBillboardQuadGeometry(MAX_GLINTS, { iPos: 3, iGlint: 4, iColor: 3 });
    this.material = createGlintBatchMaterial(textures, depth);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'VfxGlints';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
    this.mesh.visible = false;
    parent.add(this.mesh);
    for (let i = 0; i < MAX_GLINTS; i++) {
      this.items.push({
        age: 0, duration: 0.2, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        drag: 0, gravity: 0, size0: 0.5, size1: 0.5, rot: 0, spin: 0, shape: 0,
        r: 1, g: 1, b: 1, alpha: 1, follow: false, orbitRadius: 0, orbitPhase: 0, orbitSpeed: 0,
      });
    }
  }

  spawn(
    shape: number,
    x: number,
    y: number,
    z: number,
    size0: number,
    size1: number,
    duration: number,
    color: THREE.Color,
    intensity: number,
  ): Glint {
    const g = this.items[this.cursor];
    this.active.add(this.cursor);
    this.cursor = (this.cursor + 1) % MAX_GLINTS;
    g.age = 0;
    g.duration = Math.max(0.02, duration);
    g.x = x;
    g.y = y;
    g.z = z;
    g.vx = 0;
    g.vy = 0;
    g.vz = 0;
    g.drag = 0;
    g.gravity = 0;
    g.size0 = size0;
    g.size1 = size1;
    g.rot = 0;
    g.spin = 0;
    g.shape = shape;
    intensity = Math.min(3.8, intensity);
    g.r = color.r * intensity;
    g.g = color.g * intensity;
    g.b = color.b * intensity;
    g.alpha = 1;
    g.follow = false;
    g.orbitRadius = 0;
    return g;
  }

  update(dt: number, px: number, py: number, pz: number): void {
    const pos = (this.geometry.getAttribute('iPos') as THREE.InstancedBufferAttribute).array as Float32Array;
    const prm = (this.geometry.getAttribute('iGlint') as THREE.InstancedBufferAttribute).array as Float32Array;
    const col = (this.geometry.getAttribute('iColor') as THREE.InstancedBufferAttribute).array as Float32Array;
    let n = 0;
    for (let i = this.active.next(0); i >= 0; i = this.active.next(i + 1)) {
      const g = this.items[i];
      g.age += dt;
      if (g.age >= g.duration) {
        this.active.remove(i);
        continue;
      }
      if (g.age < 0) continue; // delayed spawn
      g.vy += g.gravity * dt;
      if (g.drag > 0) {
        const k = Math.max(0, 1 - g.drag * dt);
        g.vx *= k;
        g.vy *= k;
        g.vz *= k;
      }
      g.x += g.vx * dt;
      g.y += g.vy * dt;
      g.z += g.vz * dt;
      g.rot += g.spin * dt;

      const t = g.age / g.duration;
      const fadeIn = smoothstep(0, 0.12, t);
      const alpha = g.alpha * fadeIn * (1 - smoothstep(0.35, 1, t));
      const ease = 1 - (1 - t) * (1 - t);
      const size = g.size0 + (g.size1 - g.size0) * ease;

      const i3 = n * 3;
      const i4 = n * 4;
      pos[i3] = g.follow ? px + g.x : g.x;
      pos[i3 + 1] = g.follow ? py + g.y : g.y;
      pos[i3 + 2] = g.follow ? pz + g.z : g.z;
      if (g.orbitRadius > 0) {
        const angle = g.orbitPhase + g.age * g.orbitSpeed;
        const radius = g.orbitRadius * (1 - 0.26 * ease);
        pos[i3] += Math.cos(angle) * radius;
        pos[i3 + 2] += Math.sin(angle) * radius;
      }
      prm[i4] = size;
      prm[i4 + 1] = g.rot;
      prm[i4 + 2] = g.shape;
      prm[i4 + 3] = alpha;
      col[i3] = g.r;
      col[i3 + 1] = g.g;
      col[i3 + 2] = g.b;
      n++;
    }
    this.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n > 0) {
      flagAttr(this.geometry, 'iPos', n);
      flagAttr(this.geometry, 'iGlint', n);
      flagAttr(this.geometry, 'iColor', n);
    }
  }

  get activeCount(): number {
    return this.geometry.instanceCount;
  }

  reset(): void {
    this.cursor = 0;
    this.active.clear();
    this.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface Puff {
  age: number;
  delay: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  drag: number;
  s0: number;
  s1: number;
  rx: number;
  ry: number;
  seed: number;
  style: number;
  core: THREE.Color;
  mid: THREE.Color;
  dark: THREE.Color;
}

/** Instanced cel smoke puffs (spirit defeat smoke, dark-rimmed blast smoke, clay dust). */
class SmokeBatch {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly items: Puff[] = [];
  private readonly active = new ActiveSlots(MAX_SMOKE_PUFFS);
  private cursor = 0;

  constructor(parent: THREE.Object3D, textures: ProceduralVfxTextures, depth: DepthSharedUniforms) {
    this.geometry = new THREE.IcosahedronGeometry(0.52, 2);
    addInstanceAttributes(this.geometry, MAX_SMOKE_PUFFS, { iSmoke: 4, iCore: 3, iMid: 3, iDark: 3 });
    this.material = createInstancedSmokeMaterial(textures, depth);
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_SMOKE_PUFFS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.name = 'VfxSmoke';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
    this.mesh.count = 0;
    this.mesh.visible = false;
    parent.add(this.mesh);
    for (let i = 0; i < MAX_SMOKE_PUFFS; i++) {
      this.items.push({
        age: 0, delay: 0, duration: 0.5, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        drag: 2.8, s0: 0.5, s1: 1.4, rx: 0, ry: 0, seed: 0, style: 0,
        core: new THREE.Color(), mid: new THREE.Color(), dark: new THREE.Color(),
      });
    }
  }

  spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    delay: number,
    duration: number,
    s0: number,
    s1: number,
    coreHex: string,
    midHex: string,
    darkHex: string,
    style: number,
    rng: () => number,
  ): Puff {
    const p = this.items[this.cursor];
    this.active.add(this.cursor);
    this.cursor = (this.cursor + 1) % MAX_SMOKE_PUFFS;
    p.age = 0;
    p.delay = delay;
    p.duration = Math.max(0.05, duration);
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.drag = 2.8;
    p.s0 = Math.min(1.7, s0);
    p.s1 = Math.min(1.7, s1);
    p.rx = rng() * Math.PI;
    p.ry = rng() * Math.PI;
    p.seed = rng() * 50;
    p.style = style;
    setHexColor(p.core, coreHex);
    setHexColor(p.mid, midHex);
    setHexColor(p.dark, darkHex);
    return p;
  }

  update(dt: number): void {
    const sm = (this.geometry.getAttribute('iSmoke') as THREE.InstancedBufferAttribute).array as Float32Array;
    const co = (this.geometry.getAttribute('iCore') as THREE.InstancedBufferAttribute).array as Float32Array;
    const mi = (this.geometry.getAttribute('iMid') as THREE.InstancedBufferAttribute).array as Float32Array;
    const da = (this.geometry.getAttribute('iDark') as THREE.InstancedBufferAttribute).array as Float32Array;
    let n = 0;
    for (let i = this.active.next(0); i >= 0; i = this.active.next(i + 1)) {
      const p = this.items[i];
      p.age += dt;
      if (p.age < p.delay) continue;
      const a = p.age - p.delay;
      if (a >= p.duration) {
        this.active.remove(i);
        continue;
      }
      const t = a / p.duration;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const k = Math.max(0, 1 - dt * p.drag);
      p.vx *= k;
      p.vz *= k;
      const s = THREE.MathUtils.lerp(p.s0, p.s1, 1 - Math.pow(1 - t, 2.2));
      _obj.position.set(p.x, p.y, p.z);
      _obj.rotation.set(p.style === SS_FLAME ? 0 : p.rx, p.ry + t * 0.8, 0);
      _obj.scale.setScalar(s);
      _obj.updateMatrix();
      this.mesh.setMatrixAt(n, _obj.matrix);
      const i4 = n * 4;
      const i3 = n * 3;
      sm[i4] = t;
      sm[i4 + 1] = p.seed;
      sm[i4 + 2] = p.style;
      sm[i4 + 3] = getTerrainHeight(p.x, p.z);
      co[i3] = p.core.r;
      co[i3 + 1] = p.core.g;
      co[i3 + 2] = p.core.b;
      mi[i3] = p.mid.r;
      mi[i3 + 1] = p.mid.g;
      mi[i3 + 2] = p.mid.b;
      da[i3] = p.dark.r;
      da[i3 + 1] = p.dark.g;
      da[i3 + 2] = p.dark.b;
      n++;
    }
    commitInstances(this.mesh, n);
    if (n > 0) {
      flagAttr(this.geometry, 'iSmoke', n);
      flagAttr(this.geometry, 'iCore', n);
      flagAttr(this.geometry, 'iMid', n);
      flagAttr(this.geometry, 'iDark', n);
    }
  }

  reset(): void {
    this.cursor = 0;
    this.active.clear();
    commitInstances(this.mesh, 0);
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface Ring {
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  startR: number;
  endR: number;
  follow: boolean;
  yOffset: number;
  rise: number;
  style: number;
  intensity: number;
  alpha: number;
  rotY: number;
  tiltX: number;
  tiltZ: number;
  spin: number;
  color: THREE.Color;
}

/** Instanced additive rings: shockwaves, chime sparkle rings, suction rings, spirit halos. */
class RingBatch {
  quietPlayerRings = false;
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly items: Ring[] = [];
  private readonly active = new ActiveSlots(MAX_SHOCK_RINGS);
  private cursor = 0;

  constructor(parent: THREE.Object3D) {
    this.geometry = createPolarCuppedRingGeometry(0.48, 1.0, 56, 4, 0.14);
    addInstanceAttributes(this.geometry, MAX_SHOCK_RINGS, { iRing: 4, iRingColor: 3 });
    this.material = createInstancedShockRingMaterial();
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_SHOCK_RINGS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.name = 'VfxRings';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    this.mesh.count = 0;
    this.mesh.visible = false;
    parent.add(this.mesh);
    for (let i = 0; i < MAX_SHOCK_RINGS; i++) {
      this.items.push({
        age: 0, duration: 0.4, x: 0, y: 0, z: 0, startR: 0.4, endR: 3,
        follow: false, yOffset: 0.04, rise: 0, style: 0, intensity: 1, alpha: 1, rotY: 0, spin: 2.5,
        color: new THREE.Color(), tiltX: 0, tiltZ: 0,
      });
    }
  }

  spawn(
    x: number,
    z: number,
    startR: number,
    endR: number,
    duration: number,
    hex: string,
    follow: boolean,
    yOffset: number,
    rise: number,
    style: number,
    intensity: number,
    delay: number,
    rotY: number,
  ): Ring {
    const r = this.items[this.cursor];
    this.active.add(this.cursor);
    this.cursor = (this.cursor + 1) % MAX_SHOCK_RINGS;
    r.age = -Math.max(0, delay);
    r.duration = Math.max(0.05, duration);
    r.x = x;
    r.z = z;
    r.y = getTerrainHeight(x, z) + yOffset;
    r.startR = startR;
    r.endR = endR;
    r.follow = follow;
    r.yOffset = yOffset;
    r.rise = rise;
    r.style = style;
    r.intensity = intensity;
    r.alpha = 1;
    r.rotY = rotY;
    r.tiltX = r.tiltZ = 0;
    r.spin = style === RS_SUCTION ? -4.0 : 2.5;
    setHexColor(r.color, hex);
    return r;
  }

  update(dt: number, px: number, py: number, pz: number): void {
    const rp = (this.geometry.getAttribute('iRing') as THREE.InstancedBufferAttribute).array as Float32Array;
    const rc = (this.geometry.getAttribute('iRingColor') as THREE.InstancedBufferAttribute).array as Float32Array;
    let n = 0;
    for (let i = this.active.next(0); i >= 0; i = this.active.next(i + 1)) {
      const r = this.items[i];
      r.age += dt;
      if (r.age >= r.duration) {
        this.active.remove(i);
        continue;
      }
      if (r.age < 0) continue;
      const t = r.age / r.duration;
      const ease = 1 - Math.pow(1 - t, 2.6);
      const rad = Math.max(0.01, THREE.MathUtils.lerp(r.startR, r.endR, ease));
      r.rotY += r.spin * dt;
      if (r.follow) _obj.position.set(px, py + r.yOffset + r.age * r.rise, pz);
      else _obj.position.set(r.x, r.y + r.age * r.rise, r.z);
      _obj.rotation.set(r.tiltX, r.rotY, r.tiltZ);
      _obj.scale.set(rad, 1, rad);
      _obj.updateMatrix();
      this.mesh.setMatrixAt(n, _obj.matrix);
      const i4 = n * 4;
      const i3 = n * 3;
      rp[i4] = t;
      rp[i4 + 1] = r.intensity;
      rp[i4 + 2] = r.style;
      // An expanding ring can cross the hero even when its centre is several metres away.
      const reach = rad + 1.4;
      const nearPlayer = r.follow || (r.x-px)**2 + (r.z-pz)**2 < reach*reach;
      rp[i4 + 3] = this.quietPlayerRings && nearPlayer ? r.alpha * (1 - smoothstep(0.05, 0.38, t)) * 0.42 : r.alpha;
      rc[i3] = r.color.r;
      rc[i3 + 1] = r.color.g;
      rc[i3 + 2] = r.color.b;
      n++;
    }
    commitInstances(this.mesh, n);
    if (n > 0) {
      flagAttr(this.geometry, 'iRing', n);
      flagAttr(this.geometry, 'iRingColor', n);
    }
  }

  reset(): void {
    this.cursor = 0;
    this.active.clear();
    commitInstances(this.mesh, 0);
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface JellyDrop {
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  squash: number;
}

/** Bouncing translucent Chuchu jelly droplets (one draw call). */
class JellyBatch {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly items: JellyDrop[] = [];
  private readonly active = new ActiveSlots(MAX_JELLY_DROPS);
  private cursor = 0;

  constructor(parent: THREE.Object3D) {
    this.geometry = new THREE.IcosahedronGeometry(0.18, 2);
    this.material = createJellyDropletMaterial();
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_JELLY_DROPS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.name = 'VfxJelly';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.count = 0;
    this.mesh.visible = false;
    parent.add(this.mesh);
    for (let i = 0; i < MAX_JELLY_DROPS; i++) {
      this.items.push({ age: 0, duration: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 1, squash: 0 });
    }
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, duration: number): void {
    const d = this.items[this.cursor];
    this.active.add(this.cursor);
    this.cursor = (this.cursor + 1) % MAX_JELLY_DROPS;
    d.age = 0;
    d.duration = duration;
    d.x = x;
    d.y = y;
    d.z = z;
    d.vx = vx;
    d.vy = vy;
    d.vz = vz;
    d.size = size;
    d.squash = 0;
  }

  update(dt: number): void {
    let n = 0;
    for (let i = this.active.next(0); i >= 0; i = this.active.next(i + 1)) {
      const d = this.items[i];
      d.age += dt;
      if (d.age >= d.duration) {
        this.active.remove(i);
        continue;
      }
      d.vy -= 15.5 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      const floor = getTerrainHeight(d.x, d.z) + 0.1 * d.size;
      if (d.y < floor) {
        d.y = floor;
        if (d.vy < -0.6) {
          d.vy = -d.vy * 0.42;
          d.squash = Math.min(0.65, 0.25 + Math.abs(d.vy) * 0.08);
        } else {
          d.vy = 0;
        }
        d.vx *= 0.62;
        d.vz *= 0.62;
      }
      d.squash = Math.max(0, d.squash - dt * 3.2);
      const t = d.age / d.duration;
      const shrink = 1 - smoothstep(0.7, 1, t);
      const stretch = 1 + Math.min(0.45, Math.abs(d.vy) * 0.035);
      const s = d.size * shrink;
      _obj.position.set(d.x, d.y, d.z);
      _obj.rotation.set(0, 0, 0);
      _obj.scale.set(
        s * (1 + d.squash * 0.55) / Math.sqrt(stretch),
        s * (1 - d.squash * 0.55) * stretch,
        s * (1 + d.squash * 0.55) / Math.sqrt(stretch),
      );
      _obj.updateMatrix();
      this.mesh.setMatrixAt(n++, _obj.matrix);
    }
    commitInstances(this.mesh, n);
  }

  reset(): void {
    this.cursor = 0;
    this.active.clear();
    commitInstances(this.mesh, 0);
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface Splat {
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  size: number;
  rotY: number;
  seed: number;
}

/** Wet teal jelly splat ground decals (one draw call). */
class SplatBatch {
  public readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly items: Splat[] = [];
  private readonly active = new ActiveSlots(MAX_JELLY_SPLATS);
  private cursor = 0;

  constructor(parent: THREE.Object3D) {
    this.geometry = new THREE.PlaneGeometry(2, 2);
    this.geometry.rotateX(-Math.PI * 0.5);
    addInstanceAttributes(this.geometry, MAX_JELLY_SPLATS, { iSplat: 4 });
    this.material = createJellySplatMaterial();
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_JELLY_SPLATS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.name = 'VfxJellySplats';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.count = 0;
    this.mesh.visible = false;
    parent.add(this.mesh);
    for (let i = 0; i < MAX_JELLY_SPLATS; i++) {
      this.items.push({ age: 0, duration: 2, x: 0, y: 0, z: 0, size: 1, rotY: 0, seed: 0 });
    }
  }

  spawn(x: number, z: number, size: number, duration: number, rng: () => number): void {
    const s = this.items[this.cursor];
    this.active.add(this.cursor);
    this.cursor = (this.cursor + 1) % MAX_JELLY_SPLATS;
    s.age = 0;
    s.duration = duration;
    s.x = x;
    s.z = z;
    s.y = getTerrainHeight(x, z) + 0.035;
    s.size = size;
    s.rotY = rng() * TAU;
    s.seed = rng() * 40;
  }

  update(dt: number): void {
    const sp = (this.geometry.getAttribute('iSplat') as THREE.InstancedBufferAttribute).array as Float32Array;
    let n = 0;
    for (let i = this.active.next(0); i >= 0; i = this.active.next(i + 1)) {
      const s = this.items[i];
      s.age += dt;
      if (s.age >= s.duration) {
        this.active.remove(i);
        continue;
      }
      const t = s.age / s.duration;
      // Wet slap: quick 0.08s spread-in with a tiny overshoot
      const grow = s.age < 0.1 ? 0.55 + 0.55 * smoothstep(0, 0.1, s.age) : 1.1 - 0.1 * smoothstep(0.1, 0.25, s.age);
      _obj.position.set(s.x, s.y, s.z);
      _obj.rotation.set(0, s.rotY, 0);
      _obj.scale.set(s.size * grow, 1, s.size * grow);
      _obj.updateMatrix();
      this.mesh.setMatrixAt(n, _obj.matrix);
      const i4 = n * 4;
      sp[i4] = t;
      sp[i4 + 1] = s.seed;
      sp[i4 + 2] = 1;
      sp[i4 + 3] = 0;
      n++;
    }
    commitInstances(this.mesh, n);
    if (n > 0) flagAttr(this.geometry, 'iSplat', n);
  }

  reset(): void {
    this.cursor = 0;
    this.active.clear();
    commitInstances(this.mesh, 0);
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

const STRIP_POINTS = 17;
const TRAIL_SLOTS = 24;
const ORBIT_LINKS = 8;
const HIT_BOLTS = 14;
const STRIP_CAPACITY = TRAIL_SLOTS + ORBIT_LINKS * 2 + HIT_BOLTS;

function arcNoise(key: number): number {
  let n = Math.imul(key ^ (key >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 2147483648 - 1;
}

/** One draw for all camera-facing weapon wakes, constellation filaments and discharges. */
class WeaponStrips {
  private readonly geo = new THREE.BufferGeometry();
  private readonly pos = new THREE.BufferAttribute(new Float32Array(STRIP_CAPACITY * STRIP_POINTS * 6), 3);
  private readonly ink = new THREE.BufferAttribute(new Float32Array(STRIP_CAPACITY * STRIP_POINTS * 6), 3);
  private readonly mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    vertexShader: `
      attribute vec3 stripInk;
      varying vec3 vInk;
      void main() {
        vInk = stripInk;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vInk;
      void main() {
        float edge = abs(vInk.y);
        float trim = smoothstep(0.55, 0.79, edge);
        vec3 teal = vec3(0.018, 0.32, 0.33);
        vec3 cyan = vec3(0.012, 0.88, 1.72);
        vec3 gold = vec3(2.0, 0.60, 0.026);
        vec3 pigment = mix(teal, cyan, trim);
        if (vInk.z > 0.5) pigment = mix(pigment, gold, smoothstep(0.12, 0.8, vInk.y));
        if (vInk.z > 1.5) pigment = mix(vInk.z > 2.5 ? gold : cyan, vec3(2.0), (1.0 - edge) * 0.19);
        float coverage = (1.0 - smoothstep(0.81, 1.0, edge)) * vInk.x;
        gl_FragColor = vec4(pigment, coverage);
      }`,
  });
  readonly mesh = new THREE.Mesh(this.geo, this.mat);
  private readonly trails = Array.from({ length: TRAIL_SLOTS }, () => ({
    id: -1, seen: false, head: 0, count: 0, age: -1,
    points: new Float32Array(STRIP_POINTS * 3),
  }));
  private readonly bolts = Array.from({ length: HIT_BOLTS }, () => ({
    age: 1, duration: 0.14, width: 0.075, style: 2, jitter: 0.12, start: new THREE.Vector3(), end: new THREE.Vector3(), id: 0,
  }));
  private readonly orbs = Array.from({ length: ORBIT_LINKS }, () => new THREE.Vector3());
  private readonly orbIds = new Int32Array(ORBIT_LINKS);
  private readonly spine = Array.from({ length: STRIP_POINTS }, () => new THREE.Vector3());
  private readonly eye = new THREE.Vector3();
  private readonly view = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly tangent = new THREE.Vector3();
  private hasCamera = false;
  private orbCount = 0;
  private orbLevel = 1;
  private evolved = false;
  private boltCursor = 0;
  private count = 0;
  activeTrails = 0;
  activeArcs = 0;

  constructor() {
    this.mesh.name = 'VfxWeaponStrips';
    this.mesh.renderOrder = 9;
    this.mesh.frustumCulled = false;
    this.geo.setAttribute('position', this.pos.setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('stripInk', this.ink.setUsage(THREE.DynamicDrawUsage));
    const indices: number[] = [];
    for (let s = 0; s < STRIP_CAPACITY; s++) {
      for (let j = 0; j < STRIP_POINTS - 1; j++) {
        const k = 2 * (s * STRIP_POINTS + j);
        indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
    this.geo.setIndex(indices);
    this.reset();
  }

  reset(): void {
    for (const trail of this.trails) trail.id = -1;
    for (const bolt of this.bolts) bolt.age = 1;
    this.boltCursor = this.activeTrails = this.activeArcs = 0;
    this.mesh.visible = false;
    this.geo.setDrawRange(0, 0);
  }

  begin(projectiles: ProjectileSnapshot[], time: number, camera?: THREE.Camera, orbLevel = 1): void {
    this.count = this.activeTrails = this.activeArcs = this.orbCount = 0;
    this.orbLevel = orbLevel;
    this.hasCamera = !!camera;
    camera?.getWorldPosition(this.eye);
    for (let j = 0; j < TRAIL_SLOTS; j++) this.trails[j].seen = false;
    for (let i = 0; i < projectiles.length && this.orbCount < ORBIT_LINKS; i++) {
      const pr = projectiles[i];
      if (pr.kind !== 'spirit_orb') continue;
      const floor = getTerrainHeight(pr.x, pr.z);
      const y = Math.max(floor + 0.85, pr.y) + Math.sin(time * 6 + pr.id) * 0.08;
      this.orbs[this.orbCount].set(pr.x, y, pr.z);
      this.orbIds[this.orbCount++] = pr.id;
      this.evolved = pr.evolved;
    }
  }

  discharge(x: number, y: number, z: number, px: number, py: number, pz: number, id: number): void {
    const bolt = this.bolts[this.boltCursor];
    this.boltCursor = (this.boltCursor + 1) % HIT_BOLTS;
    bolt.age = 0;
    bolt.duration = 0.14;
    bolt.width = 0.075;
    bolt.style = 2;
    bolt.jitter = 0.12;
    bolt.id = id;
    bolt.start.set(px, py, pz);
    bolt.end.set(x, y, z);
    let best = Infinity;
    for (let i = 0; i < this.orbCount; i++) {
      const distance = this.orbs[i].distanceToSquared(bolt.end);
      if (distance < best) {
        best = distance;
        bolt.start.copy(this.orbs[i]);
      }
    }
  }

  beam(
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    id: number,
    duration = 0.24,
    width = 0.12,
    gold = false,
    jitter = 0.035,
  ): void {
    const bolt = this.bolts[this.boltCursor];
    this.boltCursor = (this.boltCursor + 1) % HIT_BOLTS;
    bolt.age = 0;
    bolt.duration = duration;
    bolt.width = width;
    bolt.style = gold ? 3 : 2;
    bolt.jitter = jitter;
    bolt.id = id;
    bolt.start.set(x1, y1, z1);
    bolt.end.set(x2, y2, z2);
  }

  trail(pr: ProjectileSnapshot, y: number, evolved: boolean, reduced: boolean): void {
    let free = -1, index = -1;
    for (let i = 0; i < TRAIL_SLOTS; i++) {
      if (this.trails[i].id === pr.id) { index = i; break; }
      if (free === -1 && this.trails[i].id === -1) free = i;
    }
    if (index < 0 && free < 0) return;
    const slot = this.trails[index < 0 ? free : index];
    const points = slot.points;
    const last = 3 * ((slot.head + STRIP_POINTS - 1) % STRIP_POINTS);
    const dist = (pr.x - points[last]) ** 2 + (y - points[last + 1]) ** 2 + (pr.z - points[last + 2]) ** 2;
    if (slot.id !== pr.id || pr.age < slot.age || dist > 25) {
      slot.count = slot.head = 0;
      slot.id = pr.id;
    }
    slot.seen = true;
    if (!slot.count || dist > 0.016) {
      const k = slot.head * 3;
      points[k] = pr.x;
      points[k + 1] = y;
      points[k + 2] = pr.z;
      slot.head = (slot.head + 1) % STRIP_POINTS;
      slot.count = Math.min(STRIP_POINTS, slot.count + 1);
    }
    slot.age = pr.age;
    const n = Math.min(slot.count, reduced ? 5 : Math.ceil(STRIP_POINTS * 0.53));
    if (n < 2) return;
    for (let i = 0; i < n; i++) {
      const k = ((slot.head + STRIP_POINTS - n + i) % STRIP_POINTS) * 3;
      this.spine[i].fromArray(points, k);
    }
    this.write(n, evolved ? 0.14 : 0.10, evolved ? 1 : 0, 0.73);
    this.activeTrails++;
  }

  finish(dt: number, seed: number, time: number, reduced: boolean, bossFight: boolean): void {
    for (let i = 0; i < TRAIL_SLOTS; i++) if (!this.trails[i].seen) this.trails[i].id = -1;
    const frame = Math.imul(Math.floor(time * 24), 0x45d9f3b) ^ seed;
    const links = this.orbCount === 2 ? 1 : this.orbCount;
    // Kindred Threads unlock at Spirit Orbs Lv3 (3+ spirits) and Sanctuary Ring Evolution (5 spirits closed ring)
    if (this.orbCount >= 3 || (this.evolved && this.orbCount >= 2)) {
      for (let i = 0; i < links; i++) {
        const a = this.orbs[i], b = this.orbs[(i + 1) % this.orbCount];
        const key = frame ^ Math.imul(this.orbIds[i], 733);
        const w = this.evolved ? 0.037 : this.orbLevel >= 4 ? 0.031 : 0.026;
        this.arc(a, b, key, w * (bossFight ? 0.65 : 1), 2, (this.evolved ? 0.58 : 0.46) * (bossFight ? 0.32 : 1), reduced ? 0.02 : this.evolved ? 0.045 : 0.075);
        if (this.evolved && !bossFight) this.arc(a, b, ~key, 0.022, 3, 0.39, reduced ? 0.02 : 0.065);
      }
    }
    for (let i = 0; i < HIT_BOLTS; i++) {
      const bolt = this.bolts[i];
      if (bolt.age >= bolt.duration) continue;
      this.arc(
        bolt.start,
        bolt.end,
        frame ^ bolt.id,
        bolt.width,
        bolt.style,
        1 - bolt.age / bolt.duration,
        reduced ? bolt.jitter * 0.3 : bolt.jitter,
      );
      bolt.age += dt;
    }
    this.geo.setDrawRange(0, this.count * (STRIP_POINTS - 1) * 6);
    this.mesh.visible = this.count > 0;
    const vertices = this.count * STRIP_POINTS * 2;
    uploadPrefix(this.pos, vertices);
    uploadPrefix(this.ink, vertices);
  }

  private arc(a: THREE.Vector3, b: THREE.Vector3, key: number, width: number, style: number, opacity: number, jitter: number): void {
    const last = STRIP_POINTS - 1;
    this.spine[0].copy(a);
    this.spine[last].copy(b);
    const length = Math.min(6, a.distanceTo(b));
    // Four midpoint-displacement octaves. Anchors remain exact at every time step.
    for (let span = last; span >= 2; span >>= 1) {
      for (let l = 0; l < last; l += span) {
        const m = l + span / 2;
        const p = this.spine[m].lerpVectors(this.spine[l], this.spine[l + span], 0.5);
        const amplitude = length * jitter * span / last;
        const n = key ^ Math.imul(m, 104729);
        p.x += amplitude * arcNoise(n);
        p.y += amplitude * arcNoise(n ^ 5741);
        p.z += amplitude * arcNoise(n ^ 8191);
      }
    }
    this.write(STRIP_POINTS, width, style, opacity);
    this.activeArcs++;
  }

  private write(n: number, width: number, style: number, opacity: number): void {
    const base = this.count++ * STRIP_POINTS * 2;
    for (let j = 0; j < STRIP_POINTS; j++) {
      const i = Math.min(j, n - 1);
      const p = this.spine[i], t = i / (n - 1);
      this.tangent.subVectors(this.spine[Math.min(i + 1, n - 1)], this.spine[Math.max(0, i - 1)]);
      if (this.hasCamera) this.view.subVectors(this.eye, p);
      else this.view.set(0, 1, 0);
      this.side.crossVectors(this.tangent, this.view);
      if (this.side.lengthSq() < 1e-8) this.side.set(1, 0, 0);
      this.side.setLength(width * (style < 2 ? 0.02 + 0.98 * t * t : 0.7 + 0.3 * Math.sin(Math.PI * t)));
      const v = base + j * 2;
      this.pos.setXYZ(v, p.x - this.side.x, p.y - this.side.y, p.z - this.side.z);
      this.pos.setXYZ(v + 1, p.x + this.side.x, p.y + this.side.y, p.z + this.side.z);
      const alpha = opacity * (style < 2 ? t * t : 1);
      this.ink.setXYZ(v, alpha, -1, style);
      this.ink.setXYZ(v + 1, alpha, 1, style);
    }
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}

/** Fixed-capacity projectile snapshot table used to detect end-of-life (catch / shatter / cool-down). */
class ProjectileTrack {
  readonly ids = new Int32Array(MAX_TRACKED);
  readonly kinds = new Uint8Array(MAX_TRACKED);
  readonly evolved = new Uint8Array(MAX_TRACKED);
  readonly x = new Float32Array(MAX_TRACKED);
  readonly y = new Float32Array(MAX_TRACKED);
  readonly z = new Float32Array(MAX_TRACKED);
  readonly life = new Float32Array(MAX_TRACKED);
  readonly radius = new Float32Array(MAX_TRACKED);
  count = 0;
}

// ============================================================================
// VfxSystem
// ============================================================================

export class VfxSystem {
  public readonly root = new THREE.Group();
  // Local-space animation controls. Only their instanced batches enter the scene.
  private readonly shapes = new THREE.Group();
  private readonly shapeBatches: ShapeBatch[] = [];

  private readonly textures = acquireVfxTextures();
  private opticalCallback: OpticalCallback | null = null;
  private disposed = false;
  private seed = 202604;
  private rng = createSeededRandom(this.seed);
  private readonly depth: DepthSharedUniforms;
  private sockets: HeroVfxSockets | null = null;
  private coupling: HeroVfxCoupling | null = null;
  private readonly socketAnchor = new THREE.Vector3();
  private readonly charges = Array.from({ length: 6 }, () => ({ age: 1, angle: 0, evolved: false }));
  private readonly strips = new WeaponStrips();
  private readonly lightRoot = new THREE.Group();
  private readonly compactViewport = typeof matchMedia === 'function'
    ? matchMedia('(max-width: 540px)') : null;
  private readonly optionalLayers: THREE.Mesh[] = [];
  private readonly diagnostics: VfxDiagnostics = {
    activeParticles: 0, activeEffects: 0, activeTrails: 0, activeArcs: 0, activeLights: 0,
  };
  private lastEventsRef: GameplayEvent[] | null = null;
  private dashTrailCooldown = 0;
  private bombTrailTimer = 0;
  private trailTimer = 0;
  private emitTrail = false;
  private chimeCooldown = 0;
  private reducedMotion = false;
  private quality: 'high' | 'low' = 'high';
  private dustWindX = 0;
  private nextPackDust = 0;
  private dustWindZ = 0;

  // Player anchor (refreshed before events are handled)
  private bossFight = false;
  private volleyChargeId = -1;
  private readonly guardianBeam: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private beamLife = 0;
  private lockedLaserId = -1;
  private lockedLaserX = 0;
  private lockedLaserZ = 0;
  private px = 0;
  private py = 0;
  private pz = 0;

  // Weapon level (1..5) + evolution, read from snapshot.weapons every frame
  private readonly weaponLevel = new Float32Array(6);
  private readonly weaponLv = new Float32Array(6); // normalized 0..1
  private readonly weaponEvolved = new Uint8Array(6);

  // Projectile end-of-life tracking (double buffered, no allocation)
  private readonly trackedHeads = new Int16Array(MAX_TRACKED * 2);
  private readonly trackedNext = new Int16Array(MAX_TRACKED);
  private trackA = new ProjectileTrack();
  private trackB = new ProjectileTrack();
  private readonly pulseX = new Float32Array(MAX_PULSES);
  private readonly pulseZ = new Float32Array(MAX_PULSES);
  private readonly pulseR = new Float32Array(MAX_PULSES);
  private pulseCount = 0;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  // Shared Geometries
  private readonly slashGeo: THREE.BufferGeometry;
  private readonly cycloneOuterGeo: THREE.BufferGeometry;
  private readonly cycloneInnerGeo: THREE.BufferGeometry;
  private readonly heroContact: THREE.Mesh;
  private readonly decalDiscGeo: THREE.BufferGeometry;
  private readonly domeGeo: THREE.BufferGeometry;
  private readonly pillarCylGeo: THREE.BufferGeometry;
  private readonly gustWallGeo: THREE.BufferGeometry;

  // Instanced projectile renderers
  private readonly boomerangMesh: THREE.InstancedMesh;
  private readonly chakramMesh: THREE.InstancedMesh;
  private readonly spiritOrbCoreMesh: THREE.InstancedMesh;
  private readonly bombShellMesh: THREE.InstancedMesh;
  private readonly glowShellMesh: THREE.InstancedMesh;
  private readonly skyfallLanceMesh: THREE.InstancedMesh;
  private readonly skyfallStreakMesh: THREE.InstancedMesh;
  private readonly enemyOrbCoreMesh: THREE.InstancedMesh;
  private readonly enemyOrbMaliceMesh: THREE.InstancedMesh;
  private readonly runeMesh: THREE.InstancedMesh;
  private readonly runeGeo: THREE.BufferGeometry;
  private runeCount = 0;
  private boomIdx = 0;
  private chakramIdx = 0;
  private orbIdx = 0;
  private bombIdx = 0;
  private arrowIdx = 0;
  private enemyOrbIdx = 0;
  // Per-projectile frame context shared with the per-kind render methods
  private curLife = 0;
  private curFade = 0;
  private curGround = 0;
  private curPy = 0;
  private curAnim = 0;
  private curEmit = false;
  private curReduced = false;
  private curBombSparks = false;
  private glowCount = 0;

  // Pooled ribbon / cyclone projectile slots
  private readonly slashProjPool: SlashProjectileSlot[] = [];
  private readonly cycloneProjPool: CycloneProjectileSlot[] = [];
  private readonly cycloneOuterMat: THREE.ShaderMaterial;
  private readonly cycloneInnerMat: THREE.ShaderMaterial;

  // Pre-allocated transient pools
  private readonly domePool: ExplosionDomeSlot[] = [];
  private readonly decalPool: GroundDecalSlot[] = [];
  private readonly pillarPool: LightPillarSlot[] = [];
  private readonly ribbonPool: TransientRibbonSlot[] = [];
  private readonly lightPool: FlashLightSlot[] = [];

  private domeCursor = 0;
  private decalCursor = 0;
  private pillarCursor = 0;
  private ribbonCursor = 0;
  private readonly activeSparks = new ActiveSlots(MAX_SPARKS);
  private sparkCursor = 0;
  private readonly activeShards = new ActiveSlots(MAX_POT_SHARDS);
  private shardCursor = 0;
  private lightCursor = 0;

  // Instanced particle batches
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparks: SparkParticle[] = [];
  private readonly debrisMesh: THREE.InstancedMesh;
  private readonly potShardMesh: THREE.InstancedMesh;
  private readonly potShards: PotShardParticle[] = [];
  private readonly shardPalette: THREE.Color[] = [];
  private readonly glints: GlintBatch;
  private readonly smoke: SmokeBatch;
  private readonly rings: RingBatch;
  private readonly jelly: JellyBatch;
  private readonly splats: SplatBatch;
  private readonly damageNumbers: DamageNumbers;

  // Scratch math objects (zero GC)
  private readonly dummyObj = new THREE.Object3D();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpNegDir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpColor2 = new THREE.Color();

  constructor(private readonly scene: THREE.Scene, depthShared?: DepthSharedUniforms | null) {
    this.depth = makeDepthUniforms(depthShared);
    const beamTube = this.trackGeo(new THREE.CylinderGeometry(1, 1, 1, 32, 1, true));
    beamTube.translate(0, 0.5, 0);
    this.guardianBeam = new THREE.Mesh(beamTube, this.trackMat(createGuardianBeamMaterial(this.depth)));
    this.guardianBeam.name = 'Guardian discharge';
    this.guardianBeam.visible = false;
    this.guardianBeam.renderOrder = 8;
    this.root.add(this.strips.mesh, this.guardianBeam);
    this.root.name = 'VfxSystem';
    this.scene.add(this.root);

    // 1. Shared parametric geometries
    this.slashGeo = this.trackGeo(createCrescentSlashGeometry(1.05, 0.49, Math.PI * 0.99, 0.25));
    this.cycloneOuterGeo = this.trackGeo(createCycloneRibbonGeometry(0.55, 1.02, 0.65, 1.15, 0.095));
    this.cycloneInnerGeo = this.trackGeo(createCycloneRibbonGeometry(0.32, 0.78, 0.85, 0.85, 0.10));
    this.decalDiscGeo = this.trackGeo(createPolarCuppedRingGeometry(0.0, 1.0, 48, 4, 0.08));
    this.domeGeo = this.trackGeo(createExplosionDomeGeometry(1.0, 28, 16));
    this.pillarCylGeo = this.trackGeo(new THREE.CylinderGeometry(0.52, 0.88, 1.0, 20, 1, true));
    this.pillarCylGeo.translate(0, 0.5, 0);
    this.gustWallGeo = this.trackGeo(createCupolaWaveGeometry(48));

    // 2. Instanced projectile meshes
    // Rune Boomerang: carved teal Sheikah crescent, dark body + cyan emissive inlay
    const boomerangGeo = this.trackGeo(createBoomerangBladeGeometry());
    const boomerangMat = this.trackMat(
      createBotwToonMaterial({
        color: '#1d6f78',
        emissive: '#18a7b8',
        emissiveIntensity: 0.9,
        rimColor: '#dcffff',
        rimStrength: 0.7,
      }),
    );
    this.boomerangMesh = this.makeInstanced(boomerangGeo, boomerangMat, MAX_BOOMERANGS);

    // Astral Chakram
    const chakramGeo = this.trackGeo(createChakramBladeGeometry());
    const chakramMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffd24c',
        emissive: '#d48a14',
        emissiveIntensity: 0.58,
        rimColor: '#fff2bb',
        rimStrength: 0.75,
      }),
    );
    this.chakramMesh = this.makeInstanced(chakramGeo, chakramMat, MAX_CHAKRAMS);

    // Spirit Orbs -> faceted Sheikah rune-lantern crystals (dark teal stone + cyan core light)
    const crystalGeo = this.trackGeo(createRuneLanternCrystalGeometry());
    const crystalMat = this.trackMat(
      createBotwToonMaterial({
        color: '#2a8c98',
        emissive: '#2fe6f0',
        emissiveIntensity: 0.52,
        rimColor: '#e6ffff',
        rimStrength: 0.75,
      }),
    );
    this.spiritOrbCoreMesh = this.makeInstanced(crystalGeo, crystalMat, MAX_SPIRIT_ORBS);

    // Ember bomb shell
    const bombShellGeo = this.trackGeo(new THREE.DodecahedronGeometry(0.34, 1));
    const bombShellMat = this.trackMat(
      createBotwToonMaterial({
        color: '#2c3646',
        emissive: '#291208',
        emissiveIntensity: 0.35,
        rimColor: '#ffaa44',
        rimStrength: 0.55,
      }),
    );
    this.bombShellMesh = this.makeInstanced(bombShellGeo, bombShellMat, MAX_BOMBS);

    // Shared additive Fresnel glow shells (bomb fuse glow + lantern halos), HDR via instanceColor
    const glowGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.36, 2));
    const glowMat = this.trackMat(createFresnelShellMaterial(2.8));
    this.glowShellMesh = this.makeInstanced(glowGeo, glowMat, MAX_GLOW_SHELLS, true);
    this.glowShellMesh.renderOrder = 9;

    // Skyfall light-lance core + long trailing sky streak (HDR via instanceColor)
    const lanceGeo = this.trackGeo(new THREE.ConeGeometry(0.16, 2.6, 6));
    lanceGeo.rotateX(Math.PI); // tip along -Y
    const lanceMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.skyfallLanceMesh = this.makeInstanced(lanceGeo, lanceMat, MAX_SKYFALL_ARROWS, true);
    const streakGeo = this.trackGeo(createBeamHelixGeometry());
    const streakMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.skyfallStreakMesh = this.makeInstanced(streakGeo, streakMat, MAX_SKYFALL_ARROWS, true);

    // Enemy calamity malice orbs
    const maliceCoreGeo = this.trackGeo(new THREE.SphereGeometry(0.26, 12, 10));
    const maliceCoreMat = this.trackMat(createMaliceMaterial(false));
    this.enemyOrbCoreMesh = this.makeInstanced(maliceCoreGeo, maliceCoreMat, MAX_ENEMY_ORBS);
    const maliceAuraGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.35, 1));
    const maliceAuraMat = this.trackMat(createMaliceMaterial(true));
    this.enemyOrbMaliceMesh = this.makeInstanced(maliceAuraGeo, maliceAuraMat, MAX_ENEMY_ORBS);

    // Instanced rune / sigil batch (rune wakes, lantern rings, braided auras, target sigils)
    this.runeGeo = this.trackGeo(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI * 0.5));
    addInstanceAttributes(this.runeGeo, MAX_RUNES, { iRune: 4, iRuneColor: 3 });
    const runeMat = this.trackMat(createSdfSigilMaterial());
    this.runeMesh = this.makeInstanced(this.runeGeo, runeMat, MAX_RUNES);
    this.runeMesh.renderOrder = 8;

    // Cyclone shared materials + warm pools for slash & cyclone projectiles
    this.cycloneOuterMat = this.trackMat(createWindSlashMaterial(this.textures, '#ffffff', '#3cf2c6', '#16877a'));
    this.cycloneInnerMat = this.trackMat(createWindSlashMaterial(this.textures, '#fff9cc', '#ffd859', '#38e8c6'));
    for (let i = 0; i < 20; i++) this.allocateSlashProjectileSlot();
    for (let i = 0; i < 10; i++) this.allocateCycloneProjectileSlot();

    // 3. Transient mesh pools (few, large shapes)
    for (let i = 0; i < MAX_DOMES; i++) {
      const mat = this.trackMat(createExplosionDomeMaterial(this.textures, this.depth));
      const mesh = new THREE.Mesh(this.domeGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 8;
      this.shapes.add(mesh);
      this.domePool.push({ active: false, age: 0, duration: 0.5, maxRadius: 2, mesh, mat });
    }

    for (let i = 0; i < MAX_DECALS; i++) {
      const mat = this.trackMat(createGroundDecalMaterial());
      const mesh = new THREE.Mesh(this.decalDiscGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.shapes.add(mesh);
      this.decalPool.push({ active: false, age: 0, duration: 2.0, mesh, mat });
    }

    const contactMat = this.trackMat(createGroundDecalMaterial());
    contactMat.uniforms.uIsRune.value = -1;
    this.heroContact = new THREE.Mesh(this.decalDiscGeo, contactMat);
    this.heroContact.scale.set(0.44, 0.05, 0.32);
    this.heroContact.renderOrder = 2;
    this.shapes.add(this.heroContact);

    for (let i = 0; i < MAX_PILLARS; i++) {
      const mat = this.trackMat(createLightPillarMaterial(this.depth));
      const mesh = new THREE.Mesh(this.pillarCylGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 9;
      this.shapes.add(mesh);
      this.pillarPool.push({
        active: false, age: 0, duration: 0.9, baseRadius: 1.2, height: 14, followPlayer: false, mesh, mat,
      });
    }

    for (let i = 0; i < MAX_TRANSIENT_RIBBONS; i++) {
      const mat = this.trackMat(createWindSlashMaterial(this.textures, '#ffffff', '#4ef7d4', '#169688'));
      const mesh = new THREE.Mesh(this.slashGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 8;
      this.shapes.add(mesh);
      this.ribbonPool.push({
        active: false, age: 0, duration: 0.28, startScale: 0.9, endScale: 1.5, spin: 0, mesh, mat,
      });
    }

    this.createShapeBatches();

    // 4. Instanced hit sparks (one draw call)
    const sparkGeo = this.trackGeo(new THREE.OctahedronGeometry(0.085, 0));
    const sparkMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.sparkMesh = this.makeInstanced(sparkGeo, sparkMat, MAX_SPARKS, true);
    this.sparkMesh.renderOrder = 10;
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({
        age: 0, duration: 0.4, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        gravity: -9.8, scale: 1, stretch: 1.8, color: new THREE.Color('#ffffff'),
      });
    }

    // 5. Instanced ceramic pot shards (one draw call)
    const shardGeo = this.trackGeo(createCeramicShardGeometry());
    const shardMat = this.trackMat(
      createBotwToonMaterial({ color: '#ffffff', rimColor: '#ffe7b2', rimStrength: 0.35 }),
    );
    this.potShardMesh = this.makeInstanced(shardGeo, shardMat, MAX_POT_SHARDS, true);
    this.debrisMesh = this.makeInstanced(this.trackGeo(createDebrisChunkGeometry()),
      this.trackMat(createFractureMaterial()), MAX_POT_SHARDS, true);
    this.debrisMesh.name = 'VfxFractures';
    this.shardPalette.push(new THREE.Color('#cc5b3d'), new THREE.Color('#ebbd52'), new THREE.Color('#572b22'));
    for (let i = 0; i < MAX_POT_SHARDS; i++) {
      this.potShards.push({
        age: 0, duration: 0.75, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0, vrx: 0, vry: 0, scale: 1, kind: 0, colorIdx: i % 5 === 0 ? 1 : i % 3 === 0 ? 2 : 0,
      });
    }

    // 6. Single-draw-call batches
    this.glints = new GlintBatch(this.root, this.textures, this.depth);
    this.smoke = new SmokeBatch(this.root, this.textures, this.depth);
    this.rings = new RingBatch(this.root);
    this.jelly = new JellyBatch(this.root);
    this.splats = new SplatBatch(this.root);
    this.damageNumbers = new DamageNumbers(this.root);
    // Drop secondary passes first when simultaneous casts fill a phone screen.
    this.optionalLayers.push(this.enemyOrbMaliceMesh, this.glowShellMesh, this.splats.mesh,
      this.jelly.mesh, this.potShardMesh, this.sparkMesh, this.skyfallStreakMesh);
    for (const batch of this.shapeBatches) {
      if (batch.mesh.geometry.type === 'BufferGeometry' && batch.mesh.renderOrder === 7)
        this.optionalLayers.push(batch.mesh);
    }
    this.optionalLayers.push(this.smoke.mesh, this.rings.mesh, this.glints.mesh);

    const treated = new Set<THREE.Material>();
    this.root.traverse(node => {
      if (!(node instanceof THREE.Mesh) || treated.has(node.material)) return;
      treated.add(node.material);
      fadeNearLens(node.material);
    });

    // 7. Pooled dynamic PointLights (kept visible at intensity 0 outside depth-excluded root
    //    so WebGLLights never thrashes program variants between depth pre-pass and main pass)
    this.lightRoot.name = 'VfxLights';
    this.scene.add(this.lightRoot);
    for (let i = 0; i < POOLED_POINT_LIGHTS; i++) {
      const light = new THREE.PointLight('#ffd480', 0, 14, 1.8);
      light.visible = true;
      this.lightRoot.add(light);
      this.lightPool.push({ active: false, age: 0, duration: 0.4, peakIntensity: 4, light });
    }

    for (let i = 0; i < 6; i++) {
      this.weaponLevel[i] = 1;
      this.weaponLv[i] = 0;
    }
    preparePoolBuffers(this.root);
  }

  public withWarmup(draw: () => void): void {
    withPoolWarmup(this.root, draw);
  }

  private createShapeBatches(): void {
    type Shape = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const groups: Shape[][] = [];
    this.shapes.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const shape = node as Shape;
      const group = groups.find(([first]) =>
        first.geometry === shape.geometry && first.renderOrder === shape.renderOrder &&
        first.material.fragmentShader === shape.material.fragmentShader &&
        first.material.vertexShader === shape.material.vertexShader);
      if (group) group.push(shape);
      else groups.push([shape]);
    });
    for (const group of groups) {
      const batch = new ShapeBatch(group);
      this.shapeBatches.push(batch);
      this.root.add(batch.mesh);
    }
  }

  private updateShapeBatches(): void {
    const controls = this.shapes.children;
    for (let i = 0; i < controls.length; i++) {
      if (controls[i].visible) controls[i].updateMatrixWorld(true);
    }
    for (let i = 0; i < this.shapeBatches.length; i++) this.shapeBatches[i].update();
  }

  public setSeed(seed: number): void {
    this.seed = seed >>> 0;
    this.rng = createSeededRandom(this.seed);
  }

  public setQuality(quality: 'high' | 'low'): void {
    this.quality = quality;
  }

  public setWind(dirX: number, dirZ: number, strength: number): void {
    const speed = 0.8 + THREE.MathUtils.clamp(strength, 0, 1) * 1.1;
    this.dustWindX = dirX * speed;
    this.dustWindZ = dirZ * speed;
  }

  public spawnFootstepDust(x: number, z: number, foot: 'left' | 'right', running: boolean): void {
    const small = this.quality === 'low' || this.reducedMotion;
    const count = running && !small ? 2 : 1;
    const size = (running ? 0.37 : 0.27) * (small ? 0.75 : 1);
    const y = getTerrainHeight(x, z) + 0.08;
    for (let i = 0; i < count; i++) {
      const kick = (foot === 'left' ? -1 : 1) * i * 0.24;
      this.spawnDust(x, y, z, kick, 0, size * (1 - i * 0.25), 0.32 + this.rng() * 0.10);
    }
  }

  private spawnDust(x: number, y: number, z: number, vx: number, vz: number, size: number, duration: number): void {
    const speed = this.reducedMotion ? 0.4 : 1;
    const puff = this.smoke.spawn(x, y, z, (this.dustWindX + vx) * speed,
      (0.34 + size * 0.48) * speed, (this.dustWindZ + vz) * speed, 0, duration,
      size * 0.38, size, '#d4bb87', '#b69a69', '#917b58', SS_SPIRIT, this.rng);
    puff.drag = 0.75;
  }

  public spawnDashBurst(x: number, z: number, facingAngle: number, phase: 'start' | 'end'): void {
    const launch = phase === 'start';
    const small = this.quality === 'low' || this.reducedMotion;
    const count = small ? (launch ? 3 : 2) : (launch ? 6 : 4);
    const dx = Math.sin(facingAngle), dz = Math.cos(facingAngle);
    for (let i = 0; i < count; i++) {
      const side = (this.rng() - 0.5) * 0.52;
      const along = launch ? -0.8 - this.rng() * 0.6 : 0.2 + this.rng() * 0.6;
      const sx = x + dz * side, sz = z - dx * side;
      const size = (0.56 + this.rng() * 0.24) * (this.reducedMotion ? 0.66 : 1);
      this.spawnDust(sx, getTerrainHeight(sx, sz) + 0.11, sz,
        dx * along + dz * side * 3, dz * along - dx * side * 3, size, 0.35 + this.rng() * 0.1);
    }
    const length = (launch ? 0.86 : 0.58) * (this.reducedMotion ? 0.65 : 1);
    const skid = this.spawnGroundDecal(x - dx * length * 0.7, z - dz * length * 0.7,
      1, launch ? 0.40 : 0.36, false, '#877751', '#baa276', 0.7);
    skid.mesh.rotation.y = facingAngle;
    skid.mesh.scale.set(launch ? 0.13 : 0.10, 0.1, length);
  }

  public setHeroSockets(sockets: HeroVfxSockets | null, coupling?: HeroVfxCoupling | null): void {
    this.sockets = sockets;
    this.coupling = coupling ?? null;
  }

  /** Live counters. Copy the result when retaining samples across frames. */
  public getDiagnostics(): VfxDiagnostics {
    const d = this.diagnostics;
    d.activeParticles = this.glints.activeCount + this.sparkMesh.count + this.potShardMesh.count +
      this.debrisMesh.count + this.smoke.mesh.count + this.jelly.mesh.count;
    d.activeEffects = this.rings.mesh.count + this.splats.mesh.count + this.boomerangMesh.count +
      this.chakramMesh.count + this.spiritOrbCoreMesh.count + this.bombShellMesh.count +
      this.skyfallLanceMesh.count + this.enemyOrbCoreMesh.count;
    for (let i = 0; i < this.shapeBatches.length; i++) d.activeEffects += this.shapeBatches[i].mesh.count;
    for (let i = 0; i < this.charges.length; i++) if (this.charges[i].age < 0.18) d.activeEffects++;
    d.activeLights = 0;
    for (let i = 0; i < this.lightPool.length; i++) if (this.lightPool[i].active) d.activeLights++;
    d.activeTrails = this.strips.activeTrails;
    d.activeArcs = this.strips.activeArcs;
    return d;
  }

  public setOpticalCallback(cb: OpticalCallback | null): void {
    this.opticalCallback = cb;
  }

  public update(dt: number, elapsed: number, snapshot: WorldSnapshot, reducedMotion = false, camera?: THREE.Camera): void {
    const stepDt = reducedMotion ? Math.min(dt, 0.05) : Math.min(dt, 0.08);
    const animTime = reducedMotion ? 0 : elapsed;
    this.reducedMotion = reducedMotion;

    // 0. Player anchor, weapon levels, emission clocks
    this.px = snapshot.player.x;
    this.pz = snapshot.player.z;
    this.py = getTerrainHeight(this.px, this.pz);
    this.bossFight = Boolean(snapshot.activeBoss);
    this.readWeaponLevels(snapshot);
    this.strips.begin(snapshot.projectiles, animTime, camera, this.weaponLevel[W_ORBS]);
    this.trailTimer += stepDt;
    this.emitTrail = !reducedMotion && this.trailTimer >= TRAIL_INTERVAL;
    if (this.trailTimer >= TRAIL_INTERVAL) this.trailTimer = 0;
    this.chimeCooldown = Math.max(0, this.chimeCooldown - stepDt);

    // 1. Trigger transient VFX bursts from new GameplayEvents
    if (snapshot.events && snapshot.events !== this.lastEventsRef) {
      this.lastEventsRef = snapshot.events;
      for (let i = 0; i < snapshot.events.length; i++) {
        this.handleGameplayEvent(snapshot.events[i], reducedMotion);
      }
    }

    // 2. Continuous wind-dash ribbon wakes while dashing
    if (snapshot.player.isDashing && stepDt > 0) {
      this.dashTrailCooldown -= stepDt;
      if (this.dashTrailCooldown <= 0) {
        this.dashTrailCooldown = 0.055;
        this.spawnTransientRibbon(
          this.px, this.py + 0.65, this.pz, snapshot.player.facingAngle + Math.PI,
          0.22, 0.85, 1.35, '#ffffff', '#62ffdc', '#1fa898', 1.1,
        );
        if (!reducedMotion) {
          this.spawnSparkBurst(this.px, this.py + 0.55, this.pz, 3, 2.2, 1.5, -1.5, 0.35, '#98f56c', 1.2);
        }
      }
    } else {
      this.dashTrailCooldown = 0;
    }

    // 3. Active projectiles + enemy/hero status auras (+ end-of-life choreography)
    this.updateProjectiles(stepDt, animTime, snapshot.projectiles, snapshot.enemies, Boolean(snapshot.player.windShield), reducedMotion);

    // 4. Transient pools + batches
    this.strips.finish(stepDt, this.seed, animTime, reducedMotion, this.bossFight);
    this.updateTransientPools(stepDt, animTime);
    this.heroContact.visible = snapshot.phase === 'playing';
    this.heroContact.position.set(this.px, this.py + 0.055, this.pz);
    this.heroContact.rotation.y = snapshot.player.facingAngle;
    this.updateShapeBatches();
    // The draft freezes simulation elapsed time. The ring and motes use clamped presentation time.
    const burstDt = snapshot.phase === 'levelup' ? Math.min(0.05, Math.max(0, dt)) : stepDt;
    this.glints.update(burstDt, this.px, this.py, this.pz);
    this.smoke.update(stepDt);
    this.rings.quietPlayerRings = snapshot.elapsed > 200 || this.bossFight;
    this.rings.update(burstDt, this.px, this.py, this.pz);
    this.jelly.update(stepDt);
    this.splats.update(stepDt);
    this.damageNumbers.setCamera(camera);
    this.damageNumbers.update(stepDt, reducedMotion);
    if (this.compactViewport?.matches) this.limitMobileLayers();
  }

  public reset(): void {
    this.rng = createSeededRandom(this.seed);
    this.strips.reset();
    this.beamLife = 0;
    this.nextPackDust = 0;
    this.guardianBeam.visible = false;
    this.lockedLaserId = -1;
    this.volleyChargeId = -1;
    this.domeCursor = this.decalCursor = this.pillarCursor = this.ribbonCursor = 0;
    this.sparkCursor = this.shardCursor = this.lightCursor = 0;
    this.weaponLevel.fill(1);
    this.weaponLv.fill(0);
    this.weaponEvolved.fill(0);
    for (const charge of this.charges) charge.age = 1;
    this.lastEventsRef = null;
    this.dashTrailCooldown = 0;
    this.bombTrailTimer = 0;
    this.trailTimer = 0;
    this.emitTrail = false;
    this.chimeCooldown = 0;
    this.trackA.count = 0;
    this.trackB.count = 0;
    this.pulseCount = 0;

    for (const d of this.domePool) {
      d.active = false;
      d.mesh.visible = false;
    }
    for (const dec of this.decalPool) {
      dec.active = false;
      dec.mesh.visible = false;
    }
    for (const p of this.pillarPool) {
      p.active = false;
      p.mesh.visible = false;
    }
    for (const rib of this.ribbonPool) {
      rib.active = false;
      rib.mesh.visible = false;
    }
    this.activeSparks.clear();
    this.activeShards.clear();
    for (const l of this.lightPool) {
      l.active = false;
      l.light.intensity = 0;
    }
    for (const sl of this.slashProjPool) {
      sl.group.visible = false;
      sl.lastId = -1;
    }
    for (const cy of this.cycloneProjPool) cy.group.visible = false;

    commitInstances(this.boomerangMesh, 0);
    commitInstances(this.chakramMesh, 0);
    commitInstances(this.spiritOrbCoreMesh, 0);
    commitInstances(this.bombShellMesh, 0);
    commitInstances(this.glowShellMesh, 0);
    commitInstances(this.skyfallLanceMesh, 0);
    commitInstances(this.skyfallStreakMesh, 0);
    commitInstances(this.enemyOrbCoreMesh, 0);
    commitInstances(this.enemyOrbMaliceMesh, 0);
    commitInstances(this.runeMesh, 0);
    commitInstances(this.sparkMesh, 0);
    commitInstances(this.debrisMesh, 0);
    commitInstances(this.potShardMesh, 0);

    this.glints.reset();
    this.smoke.reset();
    this.rings.reset();
    this.jelly.reset();
    this.splats.reset();
    this.damageNumbers.reset();
    this.updateShapeBatches();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    this.opticalCallback = null;
    this.sockets = this.coupling = null;
    this.strips.dispose();
    for (const slot of this.lightPool) slot.light.dispose();
    this.scene.remove(this.lightRoot);
    releaseVfxTextures();
    this.glints.dispose();
    this.smoke.dispose();
    this.rings.dispose();
    this.jelly.dispose();
    this.splats.dispose();
    this.damageNumbers.dispose();
    for (const batch of this.shapeBatches) {
      this.root.remove(batch.mesh);
      batch.dispose();
    }
    // The smoke, ring and jelly batches own their instance buffers.
    for (const mesh of [this.boomerangMesh, this.chakramMesh, this.spiritOrbCoreMesh, this.bombShellMesh,
      this.glowShellMesh, this.skyfallLanceMesh, this.skyfallStreakMesh, this.enemyOrbCoreMesh,
      this.enemyOrbMaliceMesh, this.runeMesh, this.sparkMesh, this.potShardMesh, this.debrisMesh]) mesh.dispose();
    this.scene.remove(this.root);
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }

  // ============================================================================
  // Weapon level state
  // ============================================================================

  private limitMobileLayers(): void {
    let draws = 0;
    for (let i = 0; i < this.root.children.length; i++) {
      const node = this.root.children[i];
      if (node.visible && node instanceof THREE.Mesh) draws++;
    }
    for (let i = 0; draws > 13 && i < this.optionalLayers.length; i++) {
      const mesh = this.optionalLayers[i];
      if (mesh.visible) {
        mesh.visible = false;
        draws--;
      }
    }
  }

  private locateSocket(index: number, angle: number): THREE.Vector3 {
    const sockets = this.sockets;
    const socket = index === W_BLADE ? sockets?.swordTip : index === W_ORBS || index === W_PULSE
      ? sockets?.compass : index === W_SKYFALL ? sockets?.handL ?? sockets?.handR : sockets?.handR ?? sockets?.handL;
    if (socket) return socket.getWorldPosition(this.socketAnchor);
    return this.socketAnchor.set(this.px + Math.sin(angle) * 0.56, this.py + 1.13, this.pz + Math.cos(angle) * 0.56);
  }

  private updateSocketCharges(dt: number): void {
    for (let i = 0; i < this.charges.length; i++) {
      const c = this.charges[i];
      if (c.age >= 0.18) continue;
      const t = c.age / 0.18;
      const radius = 0.28 + 0.34 * Math.sin(t * Math.PI);
      const tint = c.evolved && i !== W_BOMBS ? C_CHAKRAM_GOLD : CAST_COLORS[i];
      this.dummyObj.position.copy(this.locateSocket(i, c.angle));
      this.dummyObj.rotation.set(0.65, c.angle + (this.reducedMotion ? 0 : t * 1.7), 0.25);
      this.dummyObj.scale.setScalar(radius);
      this.dummyObj.updateMatrix();
      this.pushRune(5 + i, 0, t * 0.7, 1 - t, tint, 1.8);
      this.pushGlow(tint, 2.25 * (1 - t));
      c.age += dt;
    }
  }

  private trackReturningBlade(pr: ProjectileSnapshot, y: number, evolved: boolean): void {
    this.strips.trail(pr, y, evolved, this.curReduced);
    if (this.curEmit && this.curLife > 0.85) {
      const target = this.locateSocket(W_BOOMERANG, pr.angle);
      const g = this.glints.spawn(G_STAR, pr.x, y, pr.z, 0.44, 0.09, 0.12,
        evolved ? C_CHAKRAM_GOLD : C_BOOM_WAKE, 1.7);
      g.vx = (target.x - pr.x) * 8;
      g.vy = (target.y - y) * 8;
      g.vz = (target.z - pr.z) * 8;
    }
  }

  private readWeaponLevels(snapshot: WorldSnapshot): void {
    const weapons = snapshot.weapons;
    if (!weapons) return;
    for (let i = 0; i < weapons.length; i++) {
      const w = weapons[i];
      const idx = weaponIndex(w.id);
      const lvl = Math.max(1, Math.min(w.maxLevel > 0 ? w.maxLevel : 5, w.level));
      this.weaponLevel[idx] = lvl;
      this.weaponLv[idx] = THREE.MathUtils.clamp((lvl - 1) / Math.max(1, (w.maxLevel > 1 ? w.maxLevel : 5) - 1), 0, 1);
      this.weaponEvolved[idx] = w.evolved ? 1 : 0;
    }
  }

  // ============================================================================
  // Active projectile rendering
  // ============================================================================

  private updateProjectiles(
    stepDt: number,
    animTime: number,
    projectiles: ProjectileSnapshot[],
    enemies: EnemySnapshot[],
    hasWindShield: boolean,
    reducedMotion: boolean,
  ): void {
    let slashIdx = 0;
    let cycloneIdx = 0;
    this.boomIdx = 0;
    this.chakramIdx = 0;
    this.orbIdx = 0;
    this.bombIdx = 0;
    this.arrowIdx = 0;
    this.enemyOrbIdx = 0;
    this.runeCount = 0;
    this.glowCount = 0;
    this.pulseCount = 0;

    const cur = this.trackA;
    cur.count = 0;
    this.trackedHeads.fill(-1);

    this.cycloneOuterMat.uniforms.uTime.value = animTime;
    this.cycloneInnerMat.uniforms.uTime.value = animTime;
    const pulseEvo = this.weaponEvolved[W_PULSE] === 1;
    (this.cycloneInnerMat.uniforms.uBodyColor.value as THREE.Color).copy(pulseEvo ? C_PULSE_GOLD : C_PULSE_RIBBON);
    (this.cycloneOuterMat.uniforms.uBodyColor.value as THREE.Color).copy(pulseEvo ? C_PULSE_EMERALD : C_PULSE_WALL);
    this.cycloneOuterMat.uniforms.uHead.value = this.bossFight ? 0.54 : -1;
    this.cycloneOuterMat.uniforms.uSweepFocus.value = this.bossFight ? 0.85 : 0;
    this.cycloneOuterMat.uniforms.uIntensity.value = pulseEvo ? 1.5 : 1.1;
    this.cycloneInnerMat.uniforms.uIntensity.value = pulseEvo ? 1.6 : 1.0;

    this.bombTrailTimer += stepDt;
    const emitBombSparks = !reducedMotion && this.bombTrailTimer >= 0.045;
    if (emitBombSparks) this.bombTrailTimer = 0;
    const emit = this.emitTrail;

    for (let i = 0; i < projectiles.length; i++) {
      const pr = projectiles[i];
      const lifeRatio = pr.duration > 0 ? THREE.MathUtils.clamp(pr.age / pr.duration, 0, 1) : 0;
      const fadeOut = 1.0 - smoothstep(0.78, 1.0, lifeRatio);
      const groundY = getTerrainHeight(pr.x, pr.z);
      const py = Number.isFinite(pr.y) && pr.y !== 0 ? pr.y : groundY + 0.72;

      this.curLife = lifeRatio;
      this.curFade = fadeOut;
      this.curGround = groundY;
      this.curPy = py;
      this.curAnim = animTime;
      this.curEmit = emit;
      this.curReduced = reducedMotion;
      this.curBombSparks = emitBombSparks;

      const tk = trackedKind(pr.kind);
      if (tk !== K_NONE && cur.count < MAX_TRACKED) {
        const c = cur.count++;
        cur.ids[c] = pr.id;
        const bucket = pr.id & (this.trackedHeads.length - 1);
        this.trackedNext[c] = this.trackedHeads[bucket];
        this.trackedHeads[bucket] = c;
        cur.kinds[c] = tk;
        cur.evolved[c] = pr.evolved ? 1 : 0;
        cur.x[c] = pr.x;
        cur.y[c] = py;
        cur.z[c] = pr.z;
        cur.life[c] = lifeRatio;
        cur.radius[c] = pr.radius;
      }

      switch (pr.kind) {
        case 'gale_slash':
        case 'gale_spin':
        case 'tempest_wave': {
          const slot = this.slashProjPool[slashIdx++];
          if (!slot) break;
          this.renderSlash(slot, pr, lifeRatio, groundY, animTime, emit);
          break;
        }

        case 'wind_edge': {
          const slot = this.slashProjPool[slashIdx++];
          if (!slot) break;
          this.renderWindEdge(slot, pr, lifeRatio, groundY, animTime, emit);
          break;
        }

        case 'gale_dash_cut': {
          const slot = this.slashProjPool[slashIdx++];
          if (!slot) break;
          this.renderDashCut(slot, pr, lifeRatio, groundY, animTime, emit);
          break;
        }

        case 'cutting_gust': {
          const slot = this.cycloneProjPool[cycloneIdx++];
          if (!slot) break;
          this.renderCuttingGust(slot, pr, lifeRatio, fadeOut, groundY, animTime, emit);
          break;
        }

        case 'boomerang': {
          this.renderBoomerang(pr);
          break;
        }

        case 'rune_trail': {
          this.renderRuneTrail(pr);
          break;
        }

        case 'chakram': {
          this.renderChakram(pr);
          break;
        }

        case 'spirit_orb': {
          this.renderSpiritOrb(pr);
          break;
        }

        case 'ember_bomb':
        case 'meteor_bomb': {
          this.renderBomb(pr);
          break;
        }

        case 'scatter_ember': {
          this.renderScatterEmber(pr);
          break;
        }

        case 'fuse_chain': {
          this.renderFuseChain(pr);
          break;
        }

        case 'scorched_crater': {
          const slot = pr.evolved ? this.cycloneProjPool[cycloneIdx++] : undefined;
          this.renderScorchedCrater(pr, slot);
          break;
        }

        case 'skyfall_arrow': {
          this.renderSkyfall(pr);
          break;
        }

        case 'skyfall_shard': {
          this.renderSkyfallShard(pr);
          break;
        }

        case 'sky_vortex': {
          this.renderSkyVortex(pr);
          break;
        }

        case 'gale_pulse': {
          const slot = this.cycloneProjPool[cycloneIdx++];
          if (!slot) break;
          this.renderGalePulse(slot, pr, lifeRatio, fadeOut, groundY, animTime, emit);
          break;
        }

        case 'wind_shard': {
          this.renderWindShard(pr);
          break;
        }

        case 'zephyr_cyclone': {
          const slot = this.cycloneProjPool[cycloneIdx++];
          if (!slot) break;
          this.renderZephyrCyclone(slot, pr, groundY, animTime, emit);
          break;
        }

        case 'enemy_orb': {
          this.renderEnemyOrb(pr);
          break;
        }
      }
    }

    for (let i = slashIdx; i < this.slashProjPool.length; i++) this.slashProjPool[i].group.visible = false;
    for (let i = cycloneIdx; i < this.cycloneProjPool.length; i++) this.cycloneProjPool[i].group.visible = false;

    this.beamLife = Math.max(0, this.beamLife - stepDt);
    this.guardianBeam.visible = this.beamLife > 0;
    this.guardianBeam.material.uniforms.uEnergy.value = smoothstep(0, 0.21, this.beamLife);
    this.renderBossAttacks(enemies, projectiles, animTime);
    this.renderEnemyStatusAuras(enemies, animTime, emit);
    if (hasWindShield) {
      // Zephyr Dominion protective wind shield hugging Aelion (BotW Daruk/Revali wind barrier)
      const pulse = 1 + 0.05 * Math.sin(animTime * 6.5);
      this.dummyObj.position.set(this.px, this.py + 0.98, this.pz);
      this.dummyObj.rotation.set(0, animTime * 1.4, 0);
      this.dummyObj.scale.setScalar(2.65 * pulse);
      this.dummyObj.updateMatrix();
      this.pushGlow(C_PULSE_WALL_EVO, 1.35);

      this.dummyObj.position.set(this.px, this.py + 0.92, this.pz);
      this.dummyObj.rotation.set(0.32, animTime * 2.8, 0.18);
      this.dummyObj.scale.setScalar(1.38 * pulse);
      this.dummyObj.updateMatrix();
      this.pushRune(R_BRAID, 0.5, animTime * 0.8, 0.85, C_PULSE_WALL, 1.65);
    }
    this.updateSocketCharges(stepDt);
    commitInstances(this.boomerangMesh, this.boomIdx);
    commitInstances(this.chakramMesh, this.chakramIdx);
    commitInstances(this.spiritOrbCoreMesh, this.orbIdx);
    commitInstances(this.bombShellMesh, this.bombIdx);
    commitInstances(this.skyfallLanceMesh, this.arrowIdx);
    commitInstances(this.skyfallStreakMesh, this.arrowIdx);
    commitInstances(this.enemyOrbCoreMesh, this.enemyOrbIdx);
    commitInstances(this.enemyOrbMaliceMesh, this.enemyOrbIdx);
    commitInstances(this.glowShellMesh, this.glowCount);
    commitInstances(this.runeMesh, this.runeCount);
    if (this.runeCount > 0) {
      flagAttr(this.runeGeo, 'iRune', this.runeCount);
      flagAttr(this.runeGeo, 'iRuneColor', this.runeCount);
    }

    // End-of-life detection: entries in the previous table that vanished this frame
    const prev = this.trackB;
    for (let i = 0; i < prev.count; i++) {
      const id = prev.ids[i];
      let index = this.trackedHeads[id & (this.trackedHeads.length - 1)];
      while (index >= 0 && cur.ids[index] !== id) index = this.trackedNext[index];
      if (index < 0) {
        this.onProjectileEnded(prev.kinds[i], prev.x[i], prev.y[i], prev.z[i], prev.life[i], prev.radius[i], prev.evolved[i] === 1);
      }
    }
    this.trackA = prev;
    this.trackB = cur;
  }

  private renderBoomerang(pr: ProjectileSnapshot): void {
    const fadeOut = this.curFade;
    const groundY = this.curGround;
    const py = this.curPy;
    const animTime = this.curAnim;
    const emit = this.curEmit;
    if (this.boomIdx < MAX_BOOMERANGS) {
      const lv = this.weaponLv[W_BOOMERANG];
      const s = Math.max(0.85, pr.radius * 1.25);
      const y = Math.max(groundY + 0.75, py);
      const spin = animTime * 16.0 + pr.id;
      this.dummyObj.position.set(pr.x, y, pr.z);
      this.dummyObj.rotation.set(0.16, spin, 0);
      this.dummyObj.scale.setScalar(s);
      this.dummyObj.updateMatrix();
      this.boomerangMesh.setMatrixAt(this.boomIdx, this.dummyObj.matrix);
      this.boomIdx++;
      this.trackReturningBlade(pr, y, false);

      // Curved luminous rune wake trailing the spin (brighter per level + double-damage return glow at Lv4+)
      const superReturn = this.weaponLevel[W_BOOMERANG] >= 4 && this.curLife >= 0.5;
      this.dummyObj.scale.setScalar(s * (superReturn ? 1.4 : 1.22));
      this.dummyObj.updateMatrix();
      this.pushRune(
        R_WAKE,
        0.5 + 0.18 * lv,
        0,
        0.95 * fadeOut,
        superReturn ? C_CHAKRAM_GOLD : C_BOOM_WAKE,
        (superReturn ? 1.85 : 0.95) + 1.15 * lv,
      );
      if (superReturn) {
        this.dummyObj.rotation.set(0, 0, 0);
        this.dummyObj.scale.setScalar(s * 0.95);
        this.dummyObj.updateMatrix();
        this.pushGlow(C_CHAKRAM_GOLD, 1.55 * fadeOut);
      }

      if (emit) {
        const g = this.glints.spawn(
          G_RUNE,
          pr.x,
          y,
          pr.z,
          0.34 + 0.12 * lv,
          0.18,
          0.42,
          superReturn ? C_CHAKRAM_GOLD : C_BOOM_WAKE,
          (superReturn ? 1.55 : 0.75) + 1.2 * lv,
        );
        g.vy = 0.35;
        g.rot = this.rng() * TAU;
        if (lv >= 0.5 || superReturn) {
          this.glints.spawn(G_STAR, pr.x, y + 0.1, pr.z, superReturn ? 0.56 : 0.42, 0.1, 0.18, superReturn ? C_CHAKRAM_GOLD : C_WHITE, 1.6 + lv);
        }
      }
    }
  }

  private renderRuneTrail(pr: ProjectileSnapshot): void {
    const t = this.curLife;
    const appear = smoothstep(0, 0.1, t);
    const fade = 1 - smoothstep(0.55, 1.0, t);
    const alpha = appear * fade;
    const groundY = this.curGround;
    const evo = pr.evolved;
    const rad = Math.max(0.7, pr.radius * (0.95 + 0.18 * Math.sin(t * Math.PI)));

    // Grounded Sheikah rune glyph disc along the flight path
    this.dummyObj.position.set(pr.x, groundY + 0.06, pr.z);
    this.dummyObj.rotation.set(0, pr.angle + this.curAnim * 0.9, 0);
    this.dummyObj.scale.setScalar(rad);
    this.dummyObj.updateMatrix();
    this.pushRune(
      R_RING,
      0.5,
      this.curAnim * 0.45 + pr.id * 0.17,
      0.88 * alpha,
      evo ? C_CHAKRAM_GOLD : C_BOOM_WAKE,
      evo ? 1.8 : 1.55,
    );

    if (this.curEmit && !this.curReduced && t < 0.75 && (pr.id & 1) === 0) {
      const g = this.glints.spawn(
        G_RUNE,
        pr.x + (this.rng() - 0.5) * 0.4,
        groundY + 0.22,
        pr.z + (this.rng() - 0.5) * 0.4,
        0.36,
        0.14,
        0.32,
        evo ? C_CHAKRAM_GOLD : C_BOOM_WAKE,
        1.65,
      );
      g.vy = 0.85;
      g.rot = this.rng() * TAU;
    }
  }

  private renderChakram(pr: ProjectileSnapshot): void {
    const fadeOut = this.curFade;
    const groundY = this.curGround;
    const py = this.curPy;
    const animTime = this.curAnim;
    const emit = this.curEmit;
    if (this.chakramIdx < MAX_CHAKRAMS) {
      const lv = this.weaponLv[W_BOOMERANG];
      const s = Math.max(1.0, pr.radius * 1.35);
      const y = Math.max(groundY + 0.75, py);
      const spin = animTime * 22.0 + pr.id;
      this.dummyObj.position.set(pr.x, y, pr.z);
      this.dummyObj.rotation.set(0.12, spin, 0);
      this.dummyObj.scale.setScalar(s);
      this.dummyObj.updateMatrix();
      this.chakramMesh.setMatrixAt(this.chakramIdx, this.dummyObj.matrix);
      this.chakramIdx++;
      this.trackReturningBlade(pr, y, true);

      // Twin sweeping orbital wakes (gold outer + cyan inner, opposite phase)
      this.dummyObj.scale.setScalar(s * 1.3);
      this.dummyObj.updateMatrix();
      this.pushRune(R_WAKE, 0.78, 0, fadeOut, C_CHAKRAM_GOLD, 2.0 + 0.6 * lv);
      this.dummyObj.scale.setScalar(s * 1.02);
      this.dummyObj.updateMatrix();
      this.pushRune(R_WAKE, 0.6, 0.5, fadeOut * 0.9, C_CHAKRAM_CYAN, 1.7 + 0.5 * lv);

      if (emit) {
        // Twin star-sparks riding the blade rim
        const a = animTime * 9.0 + pr.id;
        const rr = 0.82 * s;
        const ca = Math.cos(a) * rr;
        const sa = Math.sin(a) * rr;
        const g1 = this.glints.spawn(G_STAR, pr.x + ca, y + 0.05, pr.z + sa, 0.62, 0.3, 0.09, C_CHAKRAM_GOLD, 2.6);
        g1.rot = a;
        const g2 = this.glints.spawn(G_STAR, pr.x - ca, y + 0.05, pr.z - sa, 0.62, 0.3, 0.09, C_CHAKRAM_CYAN, 2.4);
        g2.rot = -a;
        const gt = this.glints.spawn(G_RUNE, pr.x, y, pr.z, 0.5, 0.2, 0.5, C_CHAKRAM_GOLD, 1.3 + 0.6 * lv);
        gt.vy = 0.4;
        gt.rot = a;
      }
    }
  }

  private renderSpiritOrb(pr: ProjectileSnapshot): void {
    const fadeOut = this.curFade;
    const groundY = this.curGround;
    const py = this.curPy;
    const animTime = this.curAnim;
    const emit = this.curEmit;
    if (this.orbIdx < MAX_SPIRIT_ORBS) {
      const lv = this.weaponLv[W_ORBS];
      const evo = pr.evolved;
      const s = (evo ? 1.18 : 1.0) * THREE.MathUtils.clamp(pr.radius * 1.3, 0.8, 1.05) * (1 + 0.22 * lv);
      const bobY = Math.max(groundY + 0.85, py) + Math.sin(animTime * 6.0 + pr.id) * 0.08;

      // Faceted rune-lantern crystal
      this.dummyObj.position.set(pr.x, bobY, pr.z);
      this.dummyObj.rotation.set(0, animTime * 2.2 + pr.id, Math.sin(animTime * 1.7 + pr.id) * 0.18);
      this.dummyObj.scale.setScalar(s * 1.3);
      this.dummyObj.updateMatrix();
      this.spiritOrbCoreMesh.setMatrixAt(this.orbIdx, this.dummyObj.matrix);
      this.orbIdx++;

      // Fresnel halo shell (level enlarges + intensifies)
      this.dummyObj.rotation.set(0, 0, 0);
      this.dummyObj.scale.setScalar(s * (0.78 + 0.24 * lv));
      this.dummyObj.updateMatrix();
      this.pushGlow(C_ORB_HALO, (0.55 + 0.95 * lv + (evo ? 0.35 : 0)) * fadeOut * (this.bossFight ? 0.48 : 1));

      // Angled inner Sheikah rune ring
      this.dummyObj.rotation.set(0.95 + Math.sin(animTime * 2.0 + pr.id) * 0.25, animTime * 2.5 + pr.id, 0.3);
      this.dummyObj.scale.setScalar(s * 0.66);
      this.dummyObj.updateMatrix();
      this.pushRune(R_RING, 0, animTime * 0.2, fadeOut * (this.bossFight ? 0.16 : 1), C_ORB_RUNE, 1.15 + 0.9 * lv);

      // Lv5 Seeker comet wake when darting fast at an elite/boss
      const speedSq = pr.vx * pr.vx + pr.vz * pr.vz;
      if (speedSq > 64) {
        this.strips.trail(pr, bobY, false, this.curReduced);
        if (emit) {
          this.glints.spawn(G_STAR, pr.x, bobY, pr.z, 0.62, 0.14, 0.14, C_ORB_HALO, 2.3).rot = animTime * 6;
        }
      }

      if (evo) {
        // Closed Sanctuary Ring floor halo drawn once per frame (on orbIdx === 1)
        if (this.orbIdx === 1) {
          const ringR = Math.hypot(pr.x - this.px, pr.z - this.pz);
          this.dummyObj.position.set(this.px, this.py + 0.07, this.pz);
          this.dummyObj.rotation.set(0, animTime * 0.55, 0);
          this.dummyObj.scale.setScalar(Math.max(1.8, ringR));
          this.dummyObj.updateMatrix();
          this.pushRune(R_RING, 0.6, animTime * 0.3, this.bossFight ? 0.12 : 0.46, C_ORB_GOLD, 1.05);
          this.dummyObj.scale.setScalar(Math.max(1.8, ringR * 0.96));
          this.dummyObj.updateMatrix();
          if (!this.bossFight) this.pushRune(R_RING, 0.5, -animTime * 0.35, 0.34, C_ORB_HALO, 0.98);
          this.dummyObj.position.set(pr.x, bobY, pr.z);
        }
        // Twin golden-sapphire braided aura rings
        this.dummyObj.rotation.set(0.7, animTime * 3.0 + pr.id, 0);
        this.dummyObj.scale.setScalar(s * 0.98);
        this.dummyObj.updateMatrix();
        this.pushRune(R_BRAID, 0, animTime * 0.8, fadeOut * (this.bossFight ? 0.34 : 0.62), C_ORB_GOLD, 1.2);
        this.dummyObj.rotation.set(-0.7, -animTime * 3.4 - pr.id, 0);
        this.dummyObj.updateMatrix();
        if (!this.bossFight) this.pushRune(R_BRAID, 0, -animTime * 0.9, fadeOut * 0.64, C_ORB_SAPPHIRE, 1.35);
        if (emit) {
          const g = this.glints.spawn(
            G_EMBER, pr.x, bobY, pr.z, 0.26, 0.08, 0.36,
            (pr.id & 1) === 0 ? C_ORB_GOLD : C_ORB_SAPPHIRE, 2.0,
          );
          g.vy = 0.5;
        }
      }
    }
  }

  private renderBomb(pr: ProjectileSnapshot): void {
    const lifeRatio = this.curLife;
    const groundY = this.curGround;
    const animTime = this.curAnim;
    const emit = this.curEmit;
    const reducedMotion = this.curReduced;
    const emitBombSparks = this.curBombSparks;
    if (this.bombIdx < MAX_BOMBS) {
      const lv = this.weaponLv[W_BOMBS];
      const isMeteor = pr.kind === 'meteor_bomb' || pr.evolved;
      const s = isMeteor ? 1.42 : 1.0;
      const by = Math.max(groundY + 0.35, pr.y || groundY + 0.85);
      const t = lifeRatio;

      this.dummyObj.position.set(pr.x, by, pr.z);
      this.dummyObj.rotation.set(animTime * 6.5 + pr.id, animTime * 5.2, 0);
      this.dummyObj.scale.setScalar(s);
      this.dummyObj.updateMatrix();
      this.bombShellMesh.setMatrixAt(this.bombIdx, this.dummyObj.matrix);
      this.bombIdx++;

      // Anticipation: the fuse glow blinks faster + hotter as detonation nears
      const blinkPhase = t * (5.0 + 28.0 * t) * TAU;
      const blink = reducedMotion ? 1 : 0.5 + 0.5 * Math.cos(blinkPhase);
      const heat = 0.7 + 2.4 * t * t;
      const intensity = heat * (0.45 + 0.55 * blink) * (1 + 0.25 * lv) * (isMeteor ? 1.2 : 1);
      this.tmpColor.copy(isMeteor ? C_METEOR_FUSE : C_BOMB_FUSE).lerp(C_BOMB_HOT, t * t * t);
      this.dummyObj.rotation.set(0, 0, 0);
      this.dummyObj.scale.setScalar(s * (1.22 + 0.14 * blink * t) * (1 - 0.52 * smoothstep(0.82, 0.95, t)));
      this.dummyObj.updateMatrix();
      this.pushGlow(this.tmpColor, intensity);

      const remaining = Math.max(0, pr.duration - pr.age);
      const tx = pr.x + THREE.MathUtils.clamp(pr.vx * remaining, -30, 30);
      const tz = pr.z + THREE.MathUtils.clamp(pr.vz * remaining, -30, 30);
      this.dummyObj.position.set(tx, getTerrainHeight(tx, tz) + 0.07, tz);
      this.dummyObj.scale.setScalar((isMeteor ? 3.8 : 2.45) * (1.14 - 0.14 * t));
      this.dummyObj.updateMatrix();
      this.pushRune(R_SIGIL, t, pr.id * 0.16, 0.42 + t * 0.48, C_METEOR_FUSE, 1.25);
      if (t > 0.82 && emit) {
        const a = this.rng() * TAU;
        const dx = Math.cos(a) * s, dz = Math.sin(a) * s;
        const g = this.glints.spawn(G_EMBER, pr.x + dx, by + 0.35, pr.z + dz, 0.36, 0.09, 0.12, C_BOMB_HOT, 2);
        g.vx = -dx * 8;
        g.vy = -2.6;
        g.vz = -dz * 8;
      }
      if (emitBombSparks) {
        this.spawnSparkBurst(pr.x, by, pr.z, isMeteor ? 2 : 1, 1.2, 1.4, 0.5, 0.28, isMeteor ? '#ffd24d' : '#ff7b29', 1.2);
      }
      if (emit) {
        if (t > 0.78) {
          this.glints.spawn(G_FLASH, pr.x, by, pr.z, 0.9 * s, 1.3 * s, 0.07, C_BOMB_HOT, 1.6 + 1.2 * blink);
        }
        if (isMeteor) {
          // Flaming meteor trail
          setHexColor(this.tmpColor2, (pr.id + Math.floor(animTime * 30)) % 3 === 0 ? '#ffd24d' : '#ff6a1f');
          const f = this.glints.spawn(G_FLASH, pr.x, by + 0.1, pr.z, 0.95, 0.35, 0.26, this.tmpColor2, 1.9);
          f.vy = 0.8;
        }
      }
    }
  }

  private renderScatterEmber(pr: ProjectileSnapshot): void {
    const groundY = this.curGround;
    const animTime = this.curAnim;
    const ey = Math.max(groundY + 0.18, pr.y || groundY + 0.4);
    if (this.bombIdx < MAX_BOMBS) {
      this.dummyObj.position.set(pr.x, ey, pr.z);
      this.dummyObj.rotation.set(animTime * 11 + pr.id, animTime * 9, 0);
      this.dummyObj.scale.setScalar(0.56);
      this.dummyObj.updateMatrix();
      this.bombShellMesh.setMatrixAt(this.bombIdx++, this.dummyObj.matrix);
    }
    this.dummyObj.position.set(pr.x, ey, pr.z);
    this.dummyObj.rotation.set(0, 0, 0);
    this.dummyObj.scale.setScalar(0.88 + 0.25 * this.curLife);
    this.dummyObj.updateMatrix();
    this.pushGlow(pr.evolved ? C_METEOR_FUSE : C_BOMB_FUSE, 2.35);
    if (this.curEmit && !this.curReduced) {
      const g = this.glints.spawn(G_EMBER, pr.x, ey, pr.z, 0.34, 0.1, 0.22, C_METEOR_FUSE, 2.2);
      g.vy = 0.7;
    }
  }

  private renderFuseChain(pr: ProjectileSnapshot): void {
    const t = this.curLife;
    const groundY = this.curGround;
    const y = groundY + 0.72;
    this.dummyObj.position.set(pr.x, y, pr.z);
    this.dummyObj.rotation.set(0, 0, 0);
    this.dummyObj.scale.setScalar(0.85 + 0.9 * t);
    this.dummyObj.updateMatrix();
    this.pushGlow(C_BOMB_FUSE, 2.2 + 1.4 * t);

    this.dummyObj.position.set(pr.x, groundY + 0.08, pr.z);
    this.dummyObj.scale.setScalar(1.8 * (1.1 - 0.25 * t));
    this.dummyObj.updateMatrix();
    this.pushRune(R_SIGIL, t, pr.id * 0.2, 0.95, C_BOMB_FUSE, 2.2);
  }

  private renderScorchedCrater(pr: ProjectileSnapshot, cycloneSlot?: CycloneProjectileSlot): void {
    const t = this.curLife;
    const appear = smoothstep(0, 0.08, t);
    const fade = 1 - smoothstep(0.75, 1, t);
    const env = appear * fade;
    const groundY = this.curGround;
    const animTime = this.curAnim;
    const rad = Math.max(1.4, pr.radius);
    const evo = pr.evolved;

    // Glowing magma-cracked scorched earth perimeter rune
    this.dummyObj.position.set(pr.x, groundY + 0.06, pr.z);
    this.dummyObj.rotation.set(0, pr.angle + animTime * (evo ? 0.55 : 0.18), 0);
    this.dummyObj.scale.setScalar(rad * 1.02);
    this.dummyObj.updateMatrix();
    this.pushRune(R_SIGIL, 0.65 + 0.2 * Math.sin(animTime * 8 + pr.id), animTime * 0.35, 0.85 * env, evo ? C_METEOR_FUSE : C_BOMB_FUSE, evo ? 1.85 : 1.5);

    // Evolved Calamity Meteor leaves a raging swirling Ember Storm inside the crater!
    if (evo && cycloneSlot) {
      cycloneSlot.outerRibbon.visible = !this.bossFight;
      cycloneSlot.innerRibbon.visible = cycloneSlot.innerWallMesh.visible = !this.bossFight;
      cycloneSlot.wallMat.uniforms.uOpacity.value = 1;
      cycloneSlot.group.visible = true;
      cycloneSlot.group.position.set(pr.x, groundY + 0.05, pr.z);
      cycloneSlot.group.scale.set(rad * 0.9, 1, rad * 0.9);
      cycloneSlot.outerRibbon.scale.y = 1.6 * env + 0.2;
      cycloneSlot.innerRibbon.scale.y = 2.0 * env + 0.2;
      cycloneSlot.outerRibbon.rotation.y = animTime * 9.5 + pr.id;
      cycloneSlot.innerRibbon.rotation.y = -animTime * 13.0 - pr.id;

      cycloneSlot.wallMesh.scale.set(0.95, 1.45 * env, 0.95);
      const wm = cycloneSlot.wallMat.uniforms;
      wm.uProgress.value = t * 0.55;
      wm.uTime.value = animTime * 2.0 + pr.id;
      wm.uIntensity.value = 1.5 * env;
      wm.uDensity.value = 15;
      (wm.uColor.value as THREE.Color).copy(C_BOMB_FUSE);
      (wm.uCoreColor.value as THREE.Color).copy(C_METEOR_FUSE);

      cycloneSlot.innerWallMesh.scale.set(0.58, 1.75 * env, 0.58);
      const iw = cycloneSlot.innerWallMat.uniforms;
      iw.uProgress.value = t * 0.62;
      iw.uTime.value = -animTime * 2.3 + pr.id;
      iw.uIntensity.value = 1.35 * env;
      iw.uDensity.value = 12;
      (iw.uColor.value as THREE.Color).copy(C_CHAKRAM_GOLD);
    }

    if (this.curEmit && !this.curReduced && t < 0.9) {
      const count = evo ? 3 : 2;
      for (let i = 0; i < count; i++) {
        const a = this.rng() * TAU;
        const d = Math.sqrt(this.rng()) * rad * 0.88;
        const ex = pr.x + Math.cos(a) * d;
        const ez = pr.z + Math.sin(a) * d;
        const ey = getTerrainHeight(ex, ez) + 0.22;
        const g = this.glints.spawn(
          i === 0 ? G_FLASH : G_EMBER,
          ex,
          ey,
          ez,
          i === 0 ? (evo ? 0.85 : 0.62) : 0.36,
          0.12,
          0.38,
          (i & 1) === 0 ? C_BOMB_FUSE : C_METEOR_FUSE,
          evo ? 2.1 : 1.75,
        );
        g.vy = evo ? 2.4 + this.rng() * 1.6 : 1.4 + this.rng() * 0.9;
        if (evo) {
          g.vx = -Math.sin(a) * 3.8;
          g.vz = Math.cos(a) * 3.8;
        }
      }
      if (this.rng() < (evo ? 0.4 : 0.25)) {
        const a = this.rng() * TAU;
        const d = this.rng() * rad * 0.65;
        this.smoke.spawn(
          pr.x + Math.cos(a) * d,
          groundY + 0.35,
          pr.z + Math.sin(a) * d,
          Math.cos(a) * 0.6,
          1.4 + this.rng() * 0.7,
          Math.sin(a) * 0.6,
          0,
          0.65,
          0.35,
          0.85,
          '#ffa246',
          '#5a4946',
          '#2a2226',
          SS_DARK,
          this.rng,
        );
      }
    }
  }

  private renderBossAttacks(enemies: EnemySnapshot[], shots: ProjectileSnapshot[], time: number): void {
    let charging = -1;
    let volley = -1;
    for (let i = 0; i < enemies.length; i++) {
      const boss = enemies[i];
      if (!boss.isBoss || boss.hp <= 0) continue;
      const x = boss.telegraphTargetX, z = boss.telegraphTargetZ;
      const t = boss.telegraphProgress;
      if (boss.kind === 'stalker' && boss.telegraphKind === 'volley') volley = boss.id;
      if (this.volleyChargeId === boss.id && boss.telegraphKind === 'none') {
        const y = getTerrainHeight(boss.x, boss.z);
        this.spawnFlashLight(boss.x, y + 1.1, boss.z, '#46ebff', 5.4, 0.30);
        this.spawnSparkBurst(boss.x, y + 2.65, boss.z, this.reducedMotion ? 3 : 12, 4.5, 2.8, -8, 0.44, '#ffb559', 2.0);
      }
      if (boss.telegraphKind === 'slam') {
        this.dummyObj.position.set(x, getTerrainHeight(x, z) + 0.11, z);
        this.dummyObj.rotation.set(0, boss.facingAngle, 0);
        this.dummyObj.scale.setScalar(boss.telegraphRadius);
        this.dummyObj.updateMatrix();
        this.pushRune(R_SIGIL, t, t * 0.18, 0.34 + 0.38 * t, C_METEOR_FUSE,
          0.9 + 0.3 * Math.sin(time * 10 + t * t * 8));
      } else if (boss.telegraphKind === 'laser') {
        charging = boss.id;
        this.lockedLaserX = x;
        this.lockedLaserZ = z;
        const yaw = Math.atan2(x - boss.x, z - boss.z);
        const eyeX = boss.x + 0.95 * Math.sin(yaw), eyeZ = boss.z + 0.95 * Math.cos(yaw);
        // Refresh one existing light in place throughout lock-on. Its short decay
        // also handles a cancelled charge or a Stalker killed during the wind-up.
        const lamp = this.lightPool[this.compactViewport?.matches ? 0 : POOLED_POINT_LIGHTS - 1];
        lamp.active = true;
        lamp.age = 0;
        lamp.duration = 0.16;
        lamp.peakIntensity = 3.8 + 5.0*t;
        lamp.light.position.set(eyeX, getTerrainHeight(boss.x, boss.z) + 2.70, eyeZ);
        lamp.light.color.setHex(0x64efff);
        if (this.emitTrail) {
          const along = 0.05 + this.rng()*0.72;
          const sx = eyeX + (x-eyeX)*along, sz = eyeZ + (z-eyeZ)*along;
          this.spawnSparkBurst(sx, getTerrainHeight(sx,sz)+0.13, sz, 2, 1.4, 2.1, -6.4, 0.28, '#ffc363', 2.6);
        }
      } else if (this.lockedLaserId === boss.id) {
        for (let j = 0; j < shots.length; j++) {
          const pr = shots[j];
          if (!pr.fromEnemy || pr.age > 0.15 || pr.vx * pr.vx + pr.vz * pr.vz < 400 ||
              Math.hypot(pr.x - boss.x, pr.z - boss.z) > 4) continue;
          const tx = this.lockedLaserX, tz = this.lockedLaserZ;
          const y = getTerrainHeight(tx, tz);
          const yaw = Math.atan2(tx - boss.x, tz - boss.z);
          const beam = this.guardianBeam;
          beam.position.set(boss.x + Math.sin(yaw) * 0.87, getTerrainHeight(boss.x, boss.z) + 2.88,
            boss.z + Math.cos(yaw) * 0.87);
          this.tmpDir.set(tx, y + 0.16, tz).sub(beam.position);
          const length = Math.max(0.001, this.tmpDir.length());
          beam.quaternion.setFromUnitVectors(this.upAxis, this.tmpDir.divideScalar(length));
          beam.scale.set(0.57, length, 0.57);
          beam.material.uniforms.uEnergy.value = 1;
          this.beamLife = this.reducedMotion ? 0.20 : 0.32;
          beam.visible = true;
          this.spawnFlashLight(tx, y + 0.78, tz, '#ff8838', 7.6, 0.34);
          // The impact can land beyond the camera. Vent pressure from either side
          // of the gun so discharge remains legible at the source as well.
          this.spawnFlashLight(boss.x, beam.position.y - 0.65, boss.z, '#ff962e', 14.0, 0.54);
          for (let side = -1; side <= 1; side += 2) {
            const lateralX = side * Math.cos(yaw), lateralZ = -side * Math.sin(yaw);
            const ex = boss.x + lateralX * 1.17, ez = boss.z + lateralZ * 1.17;
            const ey = beam.position.y - 0.98;
            for (let lobe = 0; lobe < (this.reducedMotion ? 1 : 3); lobe++) {
              const offset = lobe * 0.28;
              this.spawnGuardianFlame(ex + lateralX * offset, ey + offset, ez + lateralZ * offset,
                lateralX * (3.4-lobe*0.4), 2.4+lobe, lateralZ * (3.4-lobe*0.4), lobe * 0.035);
            }
            this.smoke.spawn(ex,ey+0.20,ez,lateralX*2.7,3.8,lateralZ*2.7,
              0.16,0.89,0.46,1.56,'#926548','#51423e','#29232c',SS_DARK,this.rng);
          }
          this.glints.spawn(G_STAR, beam.position.x, beam.position.y, beam.position.z,
            1.25, 0.32, 0.24, C_LANCE_CYAN, 4.6);
          this.spawnLightPillar(tx, y, tz, 0.60, 2.15, 0.48, '#ff6b17', '#ffe8aa', false, 3.8);
          this.glints.spawn(G_STAR, tx, y + 0.48, tz, 1.8, 0.45, 0.17, C_BOMB_HOT, 2.1);
          this.spawnExplosionDome(tx, y, tz, 2.35, 0.49, '#fff7dc', '#ff661c', '#512937', 2.1);
          this.spawnGroundDecal(tx, tz, 2.55, 3.5, false, '#251d25', '#ff8132', 2.55);
          this.opticalCallback?.('heat_haze', tx, tz, 0.32);
          for (let k = 0; k < (this.reducedMotion ? 3 : 7); k++) {
            const a = k * 2.4 + pr.angle;
            this.spawnGuardianFlame(tx+Math.cos(a)*0.68,y+0.42,tz+Math.sin(a)*0.68,
              Math.cos(a)*2.7,3.1+(k%3)*0.9,Math.sin(a)*2.7,k*0.025);
            this.smoke.spawn(tx + Math.cos(a) * 0.42, y + 0.32, tz + Math.sin(a) * 0.42,
              Math.cos(a) * 1.6, 1.9 + (k % 3) * 0.6, Math.sin(a) * 1.6, 0.08 + k * 0.037, 1.12, 0.42, 1.55,
              '#ff9e43', '#634d4b', '#302836', SS_DARK, this.rng);
          }
          this.spawnSparkBurst(tx, y + 0.28, tz, this.reducedMotion ? 3 : 12, 5, 3.8, -9, 0.48, '#ffd279', 1.7);
          break;
        }
      }
    }
    this.lockedLaserId = charging;
    this.volleyChargeId = volley;
  }

  private spawnGuardianFlame(x: number, y: number, z: number, vx: number, vy: number, vz: number, delay: number): void {
    const flame = this.smoke.spawn(x, y, z, vx, vy, vz, delay, 0.53, 0.52, 1.45,
      '#fff39c', '#ff9123', '#cb3e0c', SS_FLAME, this.rng);
    flame.core.multiplyScalar(4.0);
    flame.mid.multiplyScalar(2.2);
  }

  private renderEnemyStatusAuras(enemies: EnemySnapshot[], animTime: number, emit: boolean): void {
    // One cadence for the entire pack keeps dust emission independent of crowd size.
    if (emit && animTime >= this.nextPackDust && enemies.length) {
      this.nextPackDust = animTime + 0.17;
      const runner = enemies[Math.floor(animTime * 11) % enemies.length];
      if ((runner.kind === 'boko' || runner.kind === 'lizal') && runner.vx ** 2 + runner.vz ** 2 > 4) {
        this.spawnDust(runner.x, getTerrainHeight(runner.x, runner.z) + 0.11, runner.z,
          -0.22 * runner.vx, -0.22 * runner.vz, 0.46, 0.36);
      }
    }
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.hp <= 0 || (!e.markedPrey && (e.amberTimer ?? 0) <= 0 && (e.pinTimer ?? 0) <= 0 && (e.airborneTimer ?? 0) <= 0)) continue;
      const gy = getTerrainHeight(e.x, e.z);
      if ((e.amberTimer ?? 0) > 0) {
        const s = Math.max(1.2, e.radius * 3.1);
        this.dummyObj.position.set(e.x, gy + Math.max(0.7, e.radius * 1.05), e.z);
        this.dummyObj.rotation.set(0.3, animTime * 0.6 + e.id, 0.2);
        this.dummyObj.scale.set(s, s * 1.25, s);
        this.dummyObj.updateMatrix();
        this.pushGlow(C_CHAKRAM_GOLD, 1.32);

        this.dummyObj.position.set(e.x, gy + 0.08, e.z);
        this.dummyObj.rotation.set(0, animTime * 1.2, 0);
        this.dummyObj.scale.setScalar(Math.max(0.9, e.radius * 1.75));
        this.dummyObj.updateMatrix();
        this.pushRune(R_SIGIL, 0.85, animTime * 0.4, 0.92, C_CHAKRAM_GOLD, 2.0);
        if (emit && !this.curReduced && (i & 1) === 0) {
          this.glints.spawn(G_STAR, e.x, gy + 1.0, e.z, 0.48, 0.12, 0.16, C_CHAKRAM_GOLD, 2.2).rot = animTime * 2;
        }
      }
      // Skyfall Arrows Lv2+ Marked Prey: glowing golden sky reticle + hovering celestial diamond above target
      if (e.markedPrey) {
        const markH = e.kind === 'warden' ? 4.8 : e.kind === 'stalker' ? 4.15 : 2.35;
        this.dummyObj.position.set(e.x, gy + 0.09, e.z);
        this.dummyObj.rotation.set(0, animTime * 1.6, 0);
        this.dummyObj.scale.setScalar(Math.max(1.15, e.radius * 1.95));
        this.dummyObj.updateMatrix();
        this.pushRune(R_SIGIL, 0.72 + 0.16 * Math.sin(animTime * 8), animTime * 0.5, e.isBoss ? 0.22 : 0.64, C_SIGIL_GOLD, 1.2);

        this.dummyObj.position.set(e.x, gy + markH + Math.sin(animTime * 5) * 0.14, e.z);
        this.dummyObj.rotation.set(0, -animTime * 2.2, 0);
        this.dummyObj.scale.setScalar(0.85);
        this.dummyObj.updateMatrix();
        this.pushRune(R_BRAID, 0.5, animTime * 0.7, 0.92, C_LANCE_GOLD, 2.3);
        if (emit) {
          const g = this.glints.spawn(G_STAR, e.x, gy + markH, e.z, 1.05, 0.45, 0.12, C_LANCE_GOLD, 2.6);
          g.rot = animTime * 2.5;
        }
      }
      // Skyfall Arrows Lv5+ Sky Pin: planted radiant light-spear pinning the enemy to the ground
      if ((e.pinTimer ?? 0) > 0) {
        this.dummyObj.position.set(e.x, gy + 0.08, e.z);
        this.dummyObj.rotation.set(0, animTime * 2.0, 0);
        this.dummyObj.scale.setScalar(Math.max(1.0, e.radius * 1.7));
        this.dummyObj.updateMatrix();
        this.pushRune(R_RING, 0.5, animTime * 0.6, e.isBoss ? 0.22 : 0.60, C_LANCE_CYAN, 1.2);

        if (this.arrowIdx < MAX_SKYFALL_ARROWS) {
          this.dummyObj.position.set(e.x, gy + 1.15, e.z);
          this.dummyObj.rotation.set(0, animTime * 1.5 + e.id, 0);
          this.dummyObj.scale.set(0.82, 0.95, 0.82);
          this.dummyObj.updateMatrix();
          this.skyfallLanceMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
          this.tmpColor.copy(C_LANCE_CYAN).multiplyScalar(2.4);
          this.skyfallLanceMesh.setColorAt(this.arrowIdx, this.tmpColor);

          this.dummyObj.scale.set(0.55, 0.7, 0.55);
          this.dummyObj.updateMatrix();
          this.skyfallStreakMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
          this.tmpColor.copy(C_LANCE_GOLD).multiplyScalar(1.3);
          this.skyfallStreakMesh.setColorAt(this.arrowIdx, this.tmpColor);
          this.arrowIdx++;
        }
      }
      // Gale Pulse Lv3+ Updraft: emerald wind updraft vortex under airborne enemies (+30% damage vulnerability)
      if ((e.airborneTimer ?? 0) > 0) {
        this.dummyObj.position.set(e.x, gy + 0.08, e.z);
        this.dummyObj.rotation.set(0, animTime * 4.5 + e.id, 0);
        this.dummyObj.scale.setScalar(Math.max(0.95, e.radius * 1.75));
        this.dummyObj.updateMatrix();
        this.pushRune(R_WAKE, 0.72, animTime * 0.9, 0.92, C_PULSE_WALL_EVO, 1.9);
        if (emit && !this.curReduced && (i & 1) === 0) {
          const g = this.glints.spawn(G_LEAF, e.x + (this.rng() - 0.5) * 0.7, gy + 0.5, e.z + (this.rng() - 0.5) * 0.7, 0.36, 0.16, 0.28, C_PULSE_WALL_EVO, 1.8);
          g.vy = 3.8;
          g.spin = 9;
        }
      }
    }
  }

  private renderSkyfall(pr: ProjectileSnapshot): void {
    const lifeRatio = this.curLife;
    const groundY = this.curGround;
    const animTime = this.curAnim;
    const emit = this.curEmit;
    const reducedMotion = this.curReduced;
    if (this.arrowIdx < MAX_SKYFALL_ARROWS) {
      const lv = this.weaponLv[W_SKYFALL];
      const evo = pr.evolved;
      const t = lifeRatio;
      // Project the ten-metre simulation descent into a low, readable strike above the target.
      const ay = groundY + 0.62 + 0.40 * Math.max(0, pr.y - groundY);
      this.tmpDir.set(pr.vx, pr.vy || -22, pr.vz);
      if (this.tmpDir.lengthSq() < 0.001) this.tmpDir.set(0, -1, 0);
      else this.tmpDir.normalize();

      this.dummyObj.position.set(pr.x, ay, pr.z);
      this.tmpNegDir.copy(this.tmpDir).negate();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpNegDir);
      const s = evo ? 1.17 : 1.0;
      const w = s * (0.50 + 0.12 * lv);
      this.dummyObj.scale.set(w, s * 0.57, w);
      this.dummyObj.matrix.compose(this.dummyObj.position, this.tmpQuat, this.dummyObj.scale);
      this.skyfallLanceMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.tmpColor.copy(evo && (pr.id & 1) === 1 ? C_LANCE_CYAN : C_LANCE_GOLD).multiplyScalar(1.35 + 0.34 * lv);
      this.skyfallLanceMesh.setColorAt(this.arrowIdx, this.tmpColor);

      this.dummyObj.scale.set(w * 0.9, s * (0.44 + 0.10 * lv), w * 0.9);
      this.dummyObj.matrix.compose(this.dummyObj.position, this.tmpQuat, this.dummyObj.scale);
      this.skyfallStreakMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.tmpColor.copy(evo && (pr.id & 1) === 1 ? C_STREAK_GOLD : C_STREAK_CYAN).multiplyScalar(0.7 + 0.7 * lv);
      this.skyfallStreakMesh.setColorAt(this.arrowIdx, this.tmpColor);
      this.arrowIdx++;

      this.dummyObj.position.set(pr.x, groundY + 5.3, pr.z);
      this.dummyObj.rotation.set(0.24, pr.id + animTime, 0);
      this.dummyObj.scale.setScalar(s * (0.8 + 0.26 * (1 - t)));
      this.dummyObj.updateMatrix();
      this.pushRune(R_WAKE, 0.86, animTime * 0.32, 1 - t, evo ? C_LANCE_CYAN : C_LANCE_GOLD, 1.95);

      // Pulsing ground target sigil: closing reticle charges up as the lance falls
      this.dummyObj.position.set(pr.x, groundY + 0.06, pr.z);
      this.dummyObj.rotation.set(0, 0, 0);
      this.dummyObj.scale.setScalar(1.3 + 0.24 * lv + (evo ? 0.8 : 0));
      this.dummyObj.updateMatrix();
      const pulse = reducedMotion ? 1 : 0.8 + 0.2 * Math.sin(animTime * (10 + 18 * t));
      this.pushRune(
        R_SIGIL, Math.pow(t, 1.3), animTime * 0.35 + pr.id * 0.13, this.bossFight ? 0.34 : 0.95,
        evo && (pr.id & 1) === 1 ? C_SIGIL_CYAN : C_SIGIL_GOLD, (0.75 + 1.9 * t * t) * pulse,
      );

      if (emit) {
        const tipY = ay - 1.3 * 0.57 * s;
        const g = this.glints.spawn(G_STAR, pr.x, tipY, pr.z, 0.8 + 0.3 * lv, 0.4, 0.07, C_LANCE_GOLD, 2.4 + lv);
        g.rot = animTime * 3;
      }
    }
  }

  private renderSkyfallShard(pr: ProjectileSnapshot): void {
    const groundY = this.curGround;
    const y = groundY + 0.55;
    const fade = 1 - smoothstep(0.65, 1, this.curLife);
    if (this.arrowIdx < MAX_SKYFALL_ARROWS) {
      this.tmpDir.set(Math.sin(pr.angle), 0, Math.cos(pr.angle)).normalize();
      this.tmpNegDir.copy(this.tmpDir).negate();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpNegDir);
      this.dummyObj.position.set(pr.x, y, pr.z);
      const s = 0.62 * fade;
      this.dummyObj.scale.set(s * 0.9, s * 0.78, s * 0.9);
      this.dummyObj.matrix.compose(this.dummyObj.position, this.tmpQuat, this.dummyObj.scale);
      this.skyfallLanceMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.tmpColor.copy(pr.evolved ? C_LANCE_CYAN : C_LANCE_GOLD).multiplyScalar(2.4);
      this.skyfallLanceMesh.setColorAt(this.arrowIdx, this.tmpColor);

      this.dummyObj.scale.set(s * 0.65, s * 0.52, s * 0.65);
      this.dummyObj.matrix.compose(this.dummyObj.position, this.tmpQuat, this.dummyObj.scale);
      this.skyfallStreakMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.tmpColor.copy(pr.evolved ? C_STREAK_CYAN : C_STREAK_GOLD).multiplyScalar(1.3);
      this.skyfallStreakMesh.setColorAt(this.arrowIdx, this.tmpColor);
      this.arrowIdx++;
    }
    this.strips.trail(pr, y, pr.evolved, this.curReduced);
    if (this.curEmit && !this.curReduced) {
      this.glints.spawn(G_STAR, pr.x, y, pr.z, 0.46, 0.1, 0.14, pr.evolved ? C_LANCE_CYAN : C_LANCE_GOLD, 2.2).rot = pr.angle;
    }
  }

  private renderSkyVortex(pr: ProjectileSnapshot): void {
    const t = this.curLife;
    const appear = smoothstep(0, 0.12, t);
    const groundY = this.curGround;
    const animTime = this.curAnim;
    const rad = Math.max(2.5, pr.radius);

    // 1. Radiant BotW Sheikah rune circle opening in the sky above the cluster (stays cleanly below camera lens!)
    const skyY = groundY + 4.4 - t * 0.45;
    const skyR = Math.min(1.55, rad * 0.32) * (0.48 + 0.52 * appear);
    this.dummyObj.position.set(pr.x, skyY, pr.z);
    this.dummyObj.rotation.set(0, animTime * 0.9, 0);
    this.dummyObj.scale.setScalar(skyR);
    this.dummyObj.updateMatrix();
    this.pushRune(R_PULL_ARROWS, t, 0, 0.68 * appear, C_STREAK_CYAN, 1.28);
    this.dummyObj.rotation.set(0, -animTime * 1.25, 0);
    this.dummyObj.scale.setScalar(skyR * 0.8);
    this.dummyObj.updateMatrix();
    this.pushRune(R_WAKE, 0.48, -animTime * 0.7, 0.62 * appear, C_LANCE_GOLD, 1.18);

    // 2. Ground gravitational pull sigil beneath the sky circle
    const groundR = rad * (1.05 - 0.35 * t);
    this.dummyObj.position.set(pr.x, groundY + 0.08, pr.z);
    this.dummyObj.rotation.set(0, -animTime * 0.8, 0);
    this.dummyObj.scale.setScalar(groundR);
    this.dummyObj.updateMatrix();
    this.pushRune(R_PULL_ARROWS, t, 0, 0.72 * appear, C_SIGIL_GOLD, 1.22);

    // 3. Inward-pulling star motes swirling into the tight group
    if (this.curEmit && !this.curReduced) {
      for (let i = 0; i < 3; i++) {
        const a = animTime * 5 + i * (TAU / 3) + this.rng() * 0.4;
        const d = rad * (0.4 + 0.55 * this.rng());
        const g = this.glints.spawn(
          G_STAR,
          pr.x + Math.cos(a) * d,
          groundY + 0.4 + this.rng() * 1.2,
          pr.z + Math.sin(a) * d,
          0.55,
          0.14,
          0.28,
          (i & 1) === 0 ? C_LANCE_CYAN : C_LANCE_GOLD,
          2.2,
        );
        g.vx = -Math.cos(a) * d * 2.6;
        g.vz = -Math.sin(a) * d * 2.6;
        g.vy = 1.6;
        g.rot = a;
      }
    }
  }

  private renderEnemyOrb(pr: ProjectileSnapshot): void {
    const groundY = this.curGround;
    const py = this.curPy;
    const animTime = this.curAnim;
    if (pr.vx * pr.vx + pr.vz * pr.vz > 400 && this.arrowIdx < MAX_SKYFALL_ARROWS) {
      this.tmpNegDir.set(-pr.vx, 0, -pr.vz).normalize();
      this.dummyObj.quaternion.setFromUnitVectors(this.upAxis, this.tmpNegDir);
      this.dummyObj.position.set(pr.x, Math.max(groundY + 0.65, py), pr.z);
      this.dummyObj.scale.set(0.63, 1.25, 0.63);
      this.dummyObj.updateMatrix();
      this.skyfallLanceMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.skyfallLanceMesh.setColorAt(this.arrowIdx, C_LANCE_CYAN);
      this.dummyObj.rotateY(animTime * 8 + pr.id);
      this.dummyObj.scale.set(0.72, 0.68, 0.72);
      this.dummyObj.updateMatrix();
      this.skyfallStreakMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.skyfallStreakMesh.setColorAt(this.arrowIdx++, C_STREAK_CYAN);
      return;
    }
    if (this.enemyOrbIdx < MAX_ENEMY_ORBS) {
      const s = Math.max(0.85, pr.radius * 1.65);
      const oy = Math.max(groundY + 0.65, py);
      this.dummyObj.position.set(pr.x, oy, pr.z);
      this.dummyObj.rotation.set(0, animTime * 2.8 + pr.id, 0);
      this.dummyObj.scale.setScalar(s);
      this.dummyObj.updateMatrix();
      this.enemyOrbCoreMesh.setMatrixAt(this.enemyOrbIdx, this.dummyObj.matrix);

      const pulse = 1.0 + Math.sin(animTime * 16.0 + pr.id) * 0.16;
      this.dummyObj.rotation.set(animTime * 7.0 + pr.id, animTime * 9.0, 0);
      this.dummyObj.scale.setScalar(s * pulse);
      this.dummyObj.updateMatrix();
      this.enemyOrbMaliceMesh.setMatrixAt(this.enemyOrbIdx, this.dummyObj.matrix);
      this.enemyOrbIdx++;
      if (this.curEmit) {
        const ember = this.glints.spawn(G_EMBER, pr.x, oy, pr.z, 0.30, 0.08, 0.31,
          (pr.id & 1) === 0 ? C_METEOR_FUSE : C_MALICE, 1.65);
        ember.vx = -pr.vx * 0.07;
        ember.vz = -pr.vz * 0.07;
        ember.vy = 0.55;
      }
    }
  }

  private renderSlash(
    slot: SlashProjectileSlot,
    pr: ProjectileSnapshot,
    t: number,
    groundY: number,
    animTime: number,
    emit: boolean,
  ): void {
    const lv = this.weaponLv[W_BLADE];
    const level = this.weaponLevel[W_BLADE];
    const isTempest = pr.kind === 'tempest_wave' || pr.evolved;
    const isSpin = pr.kind === 'gale_spin';
    const isFullCircle = isTempest || isSpin;

    // Sweep direction drives which tip carries the hot head
    if (slot.lastId === pr.id) {
      const d = pr.angle - slot.lastAngle;
      if (Math.abs(d) > 1e-4) slot.sweepSign = d > 0 ? 1 : -1;
    } else {
      slot.lastId = pr.id;
      slot.sweepSign = 0;
    }
    slot.lastAngle = pr.angle;
    const sign = slot.sweepSign === 0 ? 1 : slot.sweepSign;

    // Anticipation (0-14%) -> impact climax (~32%) -> aftermath fade
    const appear = smoothstep(0, 0.14, t);
    const fade = 1 - smoothstep(0.36, 0.64, t);
    const dk = t - 0.32;
    const impact = Math.exp(-(dk * dk) / 0.02);
    const opacity = appear * fade;
    const intensity = (isTempest ? 1.55 : isSpin ? 1.65 : 1.75 + 0.4 * lv) * (1 + 0.45 * impact);
    const fill = isFullCircle ? (this.bossFight ? 0.28 : 1.0) : 0.64 + 0.30 * lv;
    const head = slot.sweepSign === 0 ? 0.5 : 0.5 + 0.3 * slot.sweepSign;

    slot.group.visible = fade > 0;
    if (!slot.group.visible) return;
    slot.group.position.set(pr.x, groundY + 0.62, pr.z);
    slot.group.rotation.set(0, pr.angle, 0);
    const scaleR = Math.max(0.82, pr.radius * (isFullCircle ? 1.15 : 1.05)) * (0.88 + 0.12 * appear + 0.05 * smoothstep(0.6, 1, t));
    slot.group.scale.set(scaleR, Math.min(1.5, scaleR), scaleR);

    const pm = slot.primaryMat.uniforms;
    pm.uTime.value = animTime + pr.id * 0.37;
    pm.uOpacity.value = opacity * (this.bossFight && (isFullCircle || level >= 3) ? 0.32 : 1);
    pm.uIntensity.value = intensity;
    pm.uFill.value = fill;
    pm.uHead.value = head;
    pm.uSweepFocus.value = this.bossFight && (isFullCircle || level >= 3) ? 1 : 0;
    (pm.uBodyColor.value as THREE.Color).copy(isTempest ? C_TEMPEST_BODY : C_SLASH_BODY);
    (pm.uRimColor.value as THREE.Color).copy(isTempest ? C_TEMPEST_RIM : isSpin ? C_ORB_HALO : C_SLASH_RIM);

    const bm = slot.backingMat.uniforms;
    bm.uOpacity.value = opacity * (this.bossFight ? 0.15 : 0.85);
    bm.uFill.value = fill;

    // Level 3+: trailing echo arc; level 5: outer whisper arc
    const showEcho = !this.bossFight && !isTempest && level >= 3;
    const showWhisper = !this.bossFight && !isTempest && level >= 5;
    slot.echoMesh.visible = showEcho;
    slot.whisperMesh.visible = showWhisper;
    if (showEcho) {
      slot.echoMesh.rotation.y = -0.3 * sign;
      slot.whisperMesh.rotation.y = 0.14 * sign;
      const em = slot.echoMat.uniforms;
      em.uTime.value = animTime * 1.1 + pr.id;
      em.uOpacity.value = opacity * 0.33;
      em.uIntensity.value = intensity * 0.72;
      em.uFill.value = fill * 0.8;
      em.uHead.value = -1;
    }

    // Full-circle 360° twin arcs (Lv3 Third Beat + Tempest Sever Evolution)
    slot.oppPrimaryMesh.visible = isFullCircle && !this.bossFight;
    slot.oppBackingMesh.visible = isFullCircle && !this.bossFight;
    slot.secondaryMesh.visible = isTempest && !this.bossFight;
    slot.oppSecondaryMesh.visible = isTempest && !this.bossFight;
    if (isTempest) {
      const sm = slot.secondaryMat.uniforms;
      sm.uTime.value = animTime * 1.25 + pr.id;
      sm.uOpacity.value = opacity * 0.41;
      sm.uIntensity.value = intensity;
      sm.uFill.value = 0.78;
      sm.uHead.value = head;
    }

    if (emit) {
      const reach = 0.6 * 1.05 * scaleR;
      const a = pr.angle + 0.35 * (head - 0.5) * sign;
      const hx = pr.x + Math.sin(a) * reach;
      const hz = pr.z + Math.cos(a) * reach;
      const y = groundY + 0.7;
      if (isTempest) {
        this.spawnSparkBurst(hx, y, hz, 1, 2.4, 1.6, -2.0, 0.3, '#ffe27a', 1.6);
        this.spawnSparkBurst(pr.x - (hx - pr.x), y, pr.z - (hz - pr.z), 1, 2.4, 1.6, -2.0, 0.3, '#6ffff0', 1.6);
        const g = this.glints.spawn(G_STAR, hx, y + 0.1, hz, 0.7, 0.2, 0.12, C_TEMPEST_RIM, 2.2);
        g.rot = a;
      } else if (isSpin) {
        const g1 = this.glints.spawn(G_LEAF, hx, y, hz, 0.42, 0.18, 0.32, C_SLASH_BODY, 1.8);
        g1.vx = Math.cos(a) * 3.2 * sign;
        g1.vz = -Math.sin(a) * 3.2 * sign;
        g1.vy = 0.9;
        g1.rot = a;
        g1.spin = 8 * sign;
        const g2 = this.glints.spawn(G_STAR, pr.x - (hx - pr.x), y, pr.z - (hz - pr.z), 0.56, 0.14, 0.16, C_ORB_RUNE, 2.0);
        g2.rot = a + Math.PI;
      } else {
        const g = this.glints.spawn(G_STAR, hx, y, hz, 0.42 + 0.18 * lv, 0.08, 0.18, C_ORB_RUNE, 1.45 + 0.3 * lv);
        g.vx = Math.cos(a) * 2.2 * sign;
        g.vz = -Math.sin(a) * 2.2 * sign;
        g.vy = 0.6;
        g.rot = a;
        g.spin = 6 * sign;
      }
    }
  }

  private renderWindEdge(
    slot: SlashProjectileSlot,
    pr: ProjectileSnapshot,
    t: number,
    groundY: number,
    animTime: number,
    emit: boolean,
  ): void {
    const evo = pr.evolved;
    const appear = smoothstep(0, 0.12, t);
    const fade = 1 - smoothstep(0.53, 0.80, t);
    const opacity = appear * fade;
    const y = groundY + 0.82;

    slot.group.visible = fade > 0;
    if (!slot.group.visible) return;
    slot.group.position.set(pr.x, y, pr.z);
    slot.group.rotation.set(0, pr.angle, evo ? 0.16 * Math.sin(animTime * 14 + pr.id) : 0);
    const s = Math.max(1.15, pr.radius * (evo ? 1.42 : 1.28));
    slot.group.scale.set(s, s * 0.72, s * 1.18);

    const pm = slot.primaryMat.uniforms;
    pm.uTime.value = animTime * 1.6 + pr.id * 0.5;
    pm.uOpacity.value = opacity * (this.bossFight ? 0.28 : 1);
    pm.uIntensity.value = evo ? 2.15 : 1.9;
    pm.uFill.value = evo ? 0.9 : 0.78;
    pm.uHead.value = 0.5;
    pm.uSweepFocus.value = this.bossFight ? 1 : 0;
    (pm.uBodyColor.value as THREE.Color).copy(evo ? C_TEMPEST_RIM : C_ORB_HALO);
    (pm.uRimColor.value as THREE.Color).copy(evo ? C_TEMPEST_BODY : C_SLASH_RIM);

    const bm = slot.backingMat.uniforms;
    bm.uOpacity.value = opacity * 0.82;
    bm.uFill.value = 0.78;

    slot.oppPrimaryMesh.visible = false;
    slot.oppBackingMesh.visible = false;
    slot.echoMesh.visible = !this.bossFight;
    slot.whisperMesh.visible = false;
    slot.echoMesh.rotation.y = 0;
    const em = slot.echoMat.uniforms;
    em.uTime.value = animTime * 1.8 + pr.id;
    em.uOpacity.value = opacity * 0.65;
    em.uIntensity.value = evo ? 1.6 : 1.25;
    em.uFill.value = 0.65;
    em.uHead.value = 0.5;

    slot.secondaryMesh.visible = evo && !this.bossFight;
    slot.oppSecondaryMesh.visible = false;
    if (evo) {
      const sm = slot.secondaryMat.uniforms;
      sm.uTime.value = animTime * 2.0 + pr.id;
      sm.uOpacity.value = opacity * 0.72;
      sm.uIntensity.value = 1.9;
      sm.uFill.value = 0.72;
      sm.uHead.value = 0.5;
      this.strips.trail(pr, y, true, this.curReduced);
    } else {
      this.strips.trail(pr, y, false, this.curReduced);
    }

    if (emit) {
      const g = this.glints.spawn(
        G_STAR,
        pr.x,
        y,
        pr.z,
        evo ? 0.62 : 0.44,
        0.12,
        0.16,
        evo ? C_TEMPEST_RIM : C_SLASH_BODY,
        evo ? 2.2 : 1.7,
      );
      g.rot = pr.angle;
    }
  }

  private renderDashCut(
    slot: SlashProjectileSlot,
    pr: ProjectileSnapshot,
    t: number,
    groundY: number,
    animTime: number,
    emit: boolean,
  ): void {
    const evo = pr.evolved;
    const appear = smoothstep(0, 0.14, t);
    const fade = 1 - smoothstep(0.43, 0.77, t);
    const opacity = appear * fade;
    const y = groundY + 0.78;

    slot.group.visible = fade > 0;
    if (!slot.group.visible) return;
    slot.group.position.set(pr.x, y, pr.z);
    slot.group.rotation.set(0, pr.angle, 0);
    const s = Math.max(1.2, pr.radius * 1.05);
    slot.group.scale.set(s * 1.12, 1, s * 1.25);

    const pm = slot.primaryMat.uniforms;
    pm.uTime.value = animTime * 2.2 + pr.id;
    pm.uOpacity.value = opacity * (this.bossFight ? 0.28 : 1);
    pm.uIntensity.value = evo ? 2.1 : 1.85;
    pm.uFill.value = 0.92;
    pm.uHead.value = 0.5;
    pm.uSweepFocus.value = this.bossFight ? 1 : 0;
    (pm.uBodyColor.value as THREE.Color).copy(evo ? C_TEMPEST_BODY : C_ORB_HALO);
    (pm.uRimColor.value as THREE.Color).copy(evo ? C_TEMPEST_RIM : C_SLASH_BODY);

    slot.backingMat.uniforms.uOpacity.value = opacity * 0.85;
    slot.backingMat.uniforms.uFill.value = 0.9;

    // Swept dual-wing wake during dash cut
    slot.oppPrimaryMesh.visible = false;
    slot.oppBackingMesh.visible = false;
    slot.echoMesh.visible = !this.bossFight;
    slot.whisperMesh.visible = !this.bossFight;
    slot.echoMesh.rotation.y = -0.58;
    slot.whisperMesh.rotation.y = 0.58;
    const em = slot.echoMat.uniforms;
    em.uTime.value = animTime * 2.0 + pr.id;
    em.uOpacity.value = opacity * 0.75;
    em.uIntensity.value = 1.65;
    em.uFill.value = 0.8;
    em.uHead.value = 0.5;

    slot.secondaryMesh.visible = evo && !this.bossFight;
    slot.oppSecondaryMesh.visible = false;
    if (evo) {
      slot.secondaryMat.uniforms.uTime.value = animTime * 2.4 + pr.id;
      slot.secondaryMat.uniforms.uOpacity.value = opacity * 0.75;
      slot.secondaryMat.uniforms.uIntensity.value = 2.0;
      slot.secondaryMat.uniforms.uFill.value = 0.8;
      slot.secondaryMat.uniforms.uHead.value = 0.5;
    }

    if (emit && !this.curReduced) {
      const sideX = Math.cos(pr.angle) * pr.radius * 0.65;
      const sideZ = -Math.sin(pr.angle) * pr.radius * 0.65;
      this.glints.spawn(G_STAR, pr.x + sideX, y, pr.z + sideZ, 0.7, 0.14, 0.16, evo ? C_TEMPEST_RIM : C_SLASH_BODY, 2.2).rot = pr.angle;
      this.glints.spawn(G_STAR, pr.x - sideX, y, pr.z - sideZ, 0.7, 0.14, 0.16, C_ORB_HALO, 2.2).rot = pr.angle;
    }
  }

  private renderCuttingGust(
    slot: CycloneProjectileSlot,
    pr: ProjectileSnapshot,
    t: number,
    fadeOut: number,
    groundY: number,
    animTime: number,
    emit: boolean,
  ): void {
    const appear = smoothstep(0, 0.12, t);
    const env = appear * fadeOut;
    const rad = Math.max(1.1, pr.radius * (0.85 + 0.2 * Math.sin(t * Math.PI)));

    slot.group.visible = true;
    slot.group.position.set(pr.x, groundY + 0.04, pr.z);
    slot.group.scale.set(rad, 1, rad);
    slot.outerRibbon.visible = !this.bossFight;
    slot.outerRibbon.scale.y = 1.55 * env + 0.18;
    slot.innerRibbon.visible = slot.innerWallMesh.visible = !this.bossFight;
    slot.innerRibbon.scale.y = 1.95 * env + 0.18;
    slot.outerRibbon.rotation.y = animTime * 14.5 + pr.id;
    slot.innerRibbon.rotation.y = -animTime * 18.0 - pr.id;

    slot.wallMesh.scale.set(0.84, 1.32 * env, 0.84);
    const wm = slot.wallMat.uniforms;
    wm.uProgress.value = t * 0.65;
    wm.uTime.value = animTime * 2.2 + pr.id;
    wm.uIntensity.value = 1.35 * env;
    wm.uOpacity.value = this.bossFight ? 0.24 * (1 - smoothstep(0.35, 0.79, t)) : 1;
    wm.uDensity.value = 14;
    (wm.uColor.value as THREE.Color).copy(C_TEMPEST_BODY);
    (wm.uCoreColor.value as THREE.Color).copy(C_TEMPEST_RIM);

    slot.innerWallMesh.scale.set(0.52, 1.58 * env, 0.52);
    const iw = slot.innerWallMat.uniforms;
    iw.uProgress.value = t * 0.72;
    iw.uTime.value = -animTime * 2.6 + pr.id;
    iw.uIntensity.value = 1.2 * env;
    iw.uDensity.value = 11;
    (iw.uColor.value as THREE.Color).copy(C_TEMPEST_RIM);

    // Spinning wind-rune floor circle
    this.dummyObj.position.set(pr.x, groundY + 0.06, pr.z);
    this.dummyObj.rotation.set(0, 0, 0);
    this.dummyObj.scale.setScalar(rad * 0.96);
    this.dummyObj.updateMatrix();
    if (!this.bossFight) this.pushRune(R_RING, 0, animTime * 1.1 + pr.id * 0.2, 0.75 * env, C_TEMPEST_BODY, 1.8);

    if (emit && !this.curReduced) {
      const a = animTime * 12 + pr.id;
      const g = this.glints.spawn(
        G_LEAF,
        pr.x + Math.cos(a) * rad * 0.75,
        groundY + 0.4 + this.rng() * 1.1,
        pr.z + Math.sin(a) * rad * 0.75,
        0.4,
        0.16,
        0.26,
        (Math.floor(animTime * 20) & 1) === 0 ? C_TEMPEST_RIM : C_TEMPEST_BODY,
        1.9,
      );
      g.vx = -Math.sin(a) * 5.2;
      g.vz = Math.cos(a) * 5.2;
      g.vy = 2.0;
      g.spin = 11;
    }
  }

  private renderGalePulse(
    slot: CycloneProjectileSlot,
    pr: ProjectileSnapshot,
    t: number,
    fadeOut: number,
    groundY: number,
    animTime: number,
    emit: boolean,
  ): void {
    const lv = this.weaponLv[W_PULSE];
    const evo = pr.evolved;
    const rad = Math.max(1.2, pr.radius);

    slot.outerRibbon.visible = !this.bossFight;
    slot.wallMat.uniforms.uOpacity.value = this.bossFight ? 0.23 * (1 - smoothstep(0.22, 0.62, t)) : 1;
    slot.group.visible = true;
    slot.group.position.set(pr.x, groundY + 0.04, pr.z);
    slot.group.scale.set(rad, 1, rad);
    const ribbonH = (evo ? 1.35 : 1.0) * fadeOut + 0.25;
    slot.outerRibbon.scale.y = ribbonH;
    slot.innerRibbon.visible = slot.innerWallMesh.visible = !this.bossFight;
    slot.innerRibbon.scale.y = ribbonH * (evo ? 1.25 : 1.0);
    slot.outerRibbon.rotation.y = animTime * 8.5 + pr.id;
    slot.innerRibbon.rotation.y = -animTime * 11.0 - pr.id;

    // Sculpted multi-layer gust wave wall (level -> height & streak density)
    const wallH = (0.85 + 0.95 * lv) * (evo ? 1.45 : 1.0);
    slot.wallMesh.scale.set(1, wallH, 1);
    const wm = slot.wallMat.uniforms;
    wm.uProgress.value = t;
    wm.uTime.value = animTime + pr.id * 0.21;
    wm.uIntensity.value = 1.15 + 0.5 * lv + (evo ? 0.55 : 0);
    wm.uDensity.value = 9 + 7 * lv;
    (wm.uColor.value as THREE.Color).copy(evo ? C_PULSE_WALL_EVO : C_PULSE_WALL);
    (wm.uCoreColor.value as THREE.Color).copy(evo ? C_PULSE_GOLD : C_WHITE);

    slot.innerWallMesh.scale.set(0.8, wallH * 0.6, 0.8);
    const iw = slot.innerWallMat.uniforms;
    iw.uProgress.value = Math.min(1, t * 1.12);
    iw.uTime.value = -animTime * 1.3 + pr.id;
    iw.uIntensity.value = 1.0 + 0.4 * lv;
    iw.uDensity.value = 7 + 5 * lv;
    (iw.uColor.value as THREE.Color).copy(evo ? C_PULSE_GOLD : C_PULSE_WALL);

    if (this.pulseCount < MAX_PULSES) {
      this.pulseX[this.pulseCount] = pr.x;
      this.pulseZ[this.pulseCount] = pr.z;
      this.pulseR[this.pulseCount] = rad;
      this.pulseCount++;
    }

    if (emit && t < 0.85) {
      const count = 2 + Math.round(lv * 2) + (evo ? 2 : 0);
      for (let k = 0; k < count; k++) {
        const ang = this.rng() * TAU;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const g = this.glints.spawn(
          G_LEAF,
          pr.x + ca * rad,
          groundY + 0.25 + this.rng() * wallH * 0.7,
          pr.z + sa * rad,
          0.36,
          0.22,
          0.34,
          evo && (k & 1) === 0 ? C_PULSE_GOLD : C_PULSE_WALL_EVO,
          evo ? 1.6 : 1.1,
        );
        // Swirl: tangential + outward drift
        g.vx = -sa * 4.2 + ca * 2.2;
        g.vz = ca * 4.2 + sa * 2.2;
        g.vy = 1.0;
        g.drag = 2.0;
        g.rot = ang;
        g.spin = 7;
      }
    }
  }

  private renderWindShard(pr: ProjectileSnapshot): void {
    const groundY = this.curGround;
    const y = groundY + 0.88;
    const fade = 1 - smoothstep(0.75, 1, this.curLife);
    if (this.arrowIdx < MAX_SKYFALL_ARROWS) {
      this.tmpDir.set(Math.sin(pr.angle), 0, Math.cos(pr.angle)).normalize();
      this.tmpNegDir.copy(this.tmpDir).negate();
      this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpNegDir);
      this.dummyObj.position.set(pr.x, y, pr.z);
      const s = 0.82 * fade;
      this.dummyObj.scale.set(s * 0.95, s * 0.9, s * 0.95);
      this.dummyObj.matrix.compose(this.dummyObj.position, this.tmpQuat, this.dummyObj.scale);
      this.skyfallLanceMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.tmpColor.copy(pr.evolved ? C_PULSE_WALL_EVO : C_PULSE_WALL).multiplyScalar(2.5);
      this.skyfallLanceMesh.setColorAt(this.arrowIdx, this.tmpColor);

      this.dummyObj.scale.set(s * 0.7, s * 0.6, s * 0.7);
      this.dummyObj.matrix.compose(this.dummyObj.position, this.tmpQuat, this.dummyObj.scale);
      this.skyfallStreakMesh.setMatrixAt(this.arrowIdx, this.dummyObj.matrix);
      this.tmpColor.copy(C_SLASH_BODY).multiplyScalar(1.4);
      this.skyfallStreakMesh.setColorAt(this.arrowIdx, this.tmpColor);
      this.arrowIdx++;
    }
    this.strips.trail(pr, y, pr.evolved, this.curReduced);
    if (this.curEmit && !this.curReduced) {
      this.glints.spawn(G_LEAF, pr.x, y, pr.z, 0.36, 0.12, 0.18, C_PULSE_WALL_EVO, 2.0).rot = pr.angle;
    }
  }

  private renderZephyrCyclone(
    slot: CycloneProjectileSlot,
    pr: ProjectileSnapshot,
    groundY: number,
    animTime: number,
    emit: boolean,
  ): void {
    const rad = Math.max(2.4, pr.radius);
    slot.outerRibbon.visible = !this.bossFight;
    slot.wallMat.uniforms.uOpacity.value = this.bossFight ? 0.23 * (1 - smoothstep(0.22, 0.62, this.curLife)) : 1;
    slot.group.visible = true;
    slot.group.position.set(pr.x, groundY + 0.04, pr.z);
    slot.group.scale.set(rad, 1, rad);
    slot.outerRibbon.scale.y = 0.95;
    slot.innerRibbon.visible = slot.innerWallMesh.visible = !this.bossFight;
    slot.innerRibbon.scale.y = 1.15;
    slot.outerRibbon.rotation.y = animTime * 7.2;
    slot.innerRibbon.rotation.y = -animTime * 9.5;

    // Subtle translucent perimeter gust wall so Aelion stays 100% readable inside
    slot.wallMesh.scale.set(1.0, 0.95, 1.0);
    const wm = slot.wallMat.uniforms;
    wm.uProgress.value = 0.38 + 0.08 * Math.sin(animTime * 3.5);
    wm.uTime.value = animTime * 1.4;
    wm.uIntensity.value = 0.95;
    wm.uDensity.value = 12;
    (wm.uColor.value as THREE.Color).copy(C_PULSE_WALL_EVO);
    (wm.uCoreColor.value as THREE.Color).copy(C_PULSE_GOLD);

    slot.innerWallMesh.scale.set(0.76, 0.65, 0.76);
    const iw = slot.innerWallMat.uniforms;
    iw.uProgress.value = 0.45;
    iw.uTime.value = -animTime * 1.7;
    iw.uIntensity.value = 0.75;
    iw.uDensity.value = 9;
    (iw.uColor.value as THREE.Color).copy(C_PULSE_WALL);

    // Perimeter emerald-gold wind rune ring on the ground
    this.dummyObj.position.set(pr.x, groundY + 0.06, pr.z);
    this.dummyObj.rotation.set(0, animTime * 0.85, 0);
    this.dummyObj.scale.setScalar(rad * 0.98);
    this.dummyObj.updateMatrix();
    this.pushRune(R_RING, 0.5, animTime * 0.5, this.bossFight ? 0.14 : 0.65, C_PULSE_WALL_EVO, 1.45);

    if (emit && !this.curReduced) {
      for (let k = 0; k < 2; k++) {
        const a = animTime * 4.5 + k * Math.PI + this.rng() * 0.5;
        const g = this.glints.spawn(
          G_LEAF,
          pr.x + Math.cos(a) * rad * 0.95,
          groundY + 0.3 + this.rng() * 0.9,
          pr.z + Math.sin(a) * rad * 0.95,
          0.36,
          0.18,
          0.3,
          k === 0 ? C_PULSE_WALL_EVO : C_PULSE_GOLD,
          1.5,
        );
        g.vx = -Math.sin(a) * 5.2;
        g.vz = Math.cos(a) * 5.2;
        g.vy = 1.2;
        g.spin = 8;
      }
    }
  }

  private onProjectileEnded(
    kind: number,
    x: number,
    y: number,
    z: number,
    life: number,
    radius: number,
    evolved: boolean,
  ): void {
    const rm = this.reducedMotion;
    switch (kind) {
      case K_BOOMERANG:
      case K_CHAKRAM: {
        if (life < 0.85) return;
        // Catch sparkle at Aelion's hand
        const isAstral = kind === K_CHAKRAM;
        const c = isAstral ? C_CHAKRAM_GOLD : C_BOOM_WAKE;
        const anchor = this.locateSocket(W_BOOMERANG, Math.atan2(x - this.px, z - this.pz));
        this.glints.spawn(G_FLASH, anchor.x, anchor.y, anchor.z, 0.5, 1.2, 0.12, c, 1.8);
        this.glints.spawn(G_RING, anchor.x, anchor.y, anchor.z, 0.4, isAstral ? 1.9 : 1.4, 0.22, c, 1.6);
        const n = isAstral ? 5 : 3;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU + this.rng();
          const g = this.glints.spawn(
            G_STAR, anchor.x + Math.cos(a) * 0.35, anchor.y + this.rng() * 0.3, anchor.z + Math.sin(a) * 0.35,
            0.55, 0.12, 0.26, i % 2 === 0 ? c : C_WHITE, 2.0,
          );
          if (!rm) {
            g.vx = Math.cos(a) * 1.4;
            g.vz = Math.sin(a) * 1.4;
            g.vy = 1.1;
            g.drag = 3;
          }
        }
        if (!rm) {
          this.rings.spawn(this.px, this.pz, 0.3, isAstral ? 1.3 : 0.95, 0.24, isAstral ? '#ffd35a' : '#6ff9ff', true, 0.95, 0, RS_CHIME, 1.5, 0, 0);
        }
        break;
      }

      case K_PULSE: {
        // Cooling wind spiral aftermath
        const gy = getTerrainHeight(x, z);
        const r = Math.max(1.2, radius);
        for (let i = 0; i < 3; i++) {
          const slot = this.spawnTransientRibbon(
            x, gy + 0.45 + i * 0.12, z, (i / 3) * TAU + this.rng() * 0.4, 0.5,
            r * 0.24, r * 0.4, '#ffffff', evolved ? '#c9ff8f' : '#bff7e6', evolved ? '#d9a93a' : '#4fbfa8', 0.85,
          );
          slot.spin = rm ? 0 : 3.2;
        }
        this.rings.spawn(x, z, r * 0.85, r * 1.08, 0.6, evolved ? '#d8ffb0' : '#b8fff0', false, 0.1, rm ? 0 : 1.1, RS_HALO, 0.9, 0, 0);
        break;
      }

      case K_ENEMY_ORB: {
        if (life >= 0.97) return;
        let shattered = false;
        for (let i = 0; i < this.pulseCount; i++) {
          const dx = x - this.pulseX[i];
          const dz = z - this.pulseZ[i];
          const rr = this.pulseR[i] + 0.8;
          if (dx * dx + dz * dz <= rr * rr) {
            shattered = true;
            break;
          }
        }
        if (shattered) {
          setHexColor(this.tmpColor2, '#ff5fa2');
          this.glints.spawn(G_FLASH, x, y, z, 0.5, 1.4, 0.1, this.tmpColor2, 2.0);
          this.glints.spawn(G_STAR, x, y, z, 1.1, 0.2, 0.14, C_WHITE, 2.2).rot = this.rng() * TAU;
          if (!rm) this.spawnSparkBurst(x, y, z, 8, 5.5, 2.5, -8, 0.32, '#ff3f8e', 2.0);
        } else if (!rm) {
          this.spawnSparkBurst(x, y, z, 3, 2.5, 1.5, -6, 0.22, '#ff4f7a', 1.4);
        }
        break;
      }
    }
  }

  // ============================================================================
  // Transient GameplayEvent choreography
  // ============================================================================

  private handleGameplayEvent(ev: GameplayEvent, reducedMotion: boolean): void {
    switch (ev.type) {
      case 'weapon_cast':
        this.handleWeaponCast(ev.weaponId, ev.evolved, ev.x, ev.z, ev.angle, ev.radius, reducedMotion);
        break;

      case 'weapon_ability':
        this.handleWeaponAbility(ev, reducedMotion);
        break;

      case 'enemy_hit': {
        const gy = getTerrainHeight(ev.x, ev.z);
        const y = gy + (ev.enemyKind === 'keese' ? 1.4 : ev.enemyKind === 'warden' ? 2.6 : 0.82);
        this.damageNumbers.spawn(ev.enemyId, ev.enemyKind, ev.x, ev.z, gy, ev.damage, ev.crit, reducedMotion);
        const hitCol = this.getWeaponSparkColor(ev.weaponId, ev.crit);
        const hitAngle = Math.atan2(ev.x - this.px, ev.z - this.pz);
        const count = reducedMotion ? 3 : ev.crit ? 12 : 7;
        this.spawnSparkBurst(ev.x, y, ev.z, count, ev.crit ? 6.5 : 4.5, 3.2, -12.0, ev.crit ? 0.36 : 0.25, hitCol, ev.crit ? 3.8 : 2.8, 0, Math.PI * 0.5 - hitAngle);
        if (ev.crit) {
          if (ev.damage >= 20) this.opticalCallback?.('crit', ev.x, ev.z, Math.min(0.72, ev.damage / 90));
          setHexColor(this.tmpColor2, '#ffe985');
          const g = this.glints.spawn(G_STAR, ev.x, y + 0.1, ev.z, 1.5, 0.3, 0.16, this.tmpColor2, 2.6);
          g.rot = this.rng() * TAU;
          this.rings.spawn(ev.x, ev.z, 0.2, 1.45, 0.24, '#ffe985', false, 0.75, 0, RS_SHOCK, 1.4, 0, 0);
        }

        switch (ev.weaponId) {
          case 'gale_blade':
            this.glints.spawn(6, ev.x, y, ev.z, 1.95, 0.58, 0.13, C_LANCE_CYAN, 3.1).rot = 0.7 + hitAngle;
            if (!reducedMotion && ev.enemyKind !== 'keese') {
              this.smoke.spawn(ev.x, gy + 0.12, ev.z, Math.sin(hitAngle), 0.7, Math.cos(hitAngle), 0.03, 0.24,
                0.20, 0.66, '#d4c997', '#af9368', '#75695a', SS_DARK, this.rng);
              this.glints.spawn(G_LEAF, ev.x, gy + 0.18, ev.z, 0.23, 0.1, 0.24, C_SLASH_BODY, 0.8).vy = 1.5;
            }
            if (ev.crit && ev.damage >= 20) this.opticalCallback?.('tempest_slash', ev.x, ev.z, 0.48, hitAngle);
            break;
          case 'rune_boomerang':
            this.glints.spawn(G_STAR, ev.x, y, ev.z, 1.35, 0.3, 0.16, C_BOOM_WAKE, 2.7).spin = reducedMotion ? 0 : 9;
            break;
          case 'skyfall_arrows':
            this.glints.spawn(7, ev.x, y, ev.z, 2.25, 0.46, 0.14, C_LANCE_GOLD, 2.8);
            break;
          case 'ember_bombs':
            this.glints.spawn(G_EMBER, ev.x, y, ev.z, 0.62, 1.12, 0.13, C_METEOR_FUSE, 2.4).vy = 1.2;
            break;
          case 'gale_pulse':
            this.spawnShockRing(ev.x, ev.z, 0.2, 1.14, 0.2, '#83ffe0');
            break;
        }
        if (ev.weaponId === 'spirit_orbs') {
          this.strips.discharge(ev.x, y, ev.z, this.px, this.py + 1.1, this.pz, ev.enemyId);
          this.glints.spawn(G_RUNE, ev.x, y, ev.z, 0.65, 0.22, 0.14, C_ORB_HALO, 2.0);
          // Lantern impact burst sparks
          this.glints.spawn(G_FLASH, ev.x, y, ev.z, 0.4, 0.9, 0.09, C_ORB_HALO, 1.7);
          if (!reducedMotion) this.spawnSparkBurst(ev.x, y, ev.z, 3, 3.5, 2.5, -6, 0.26, '#a6fbff', 1.6);
        }
        break;
      }

      case 'enemy_killed':
        this.handleEnemyKilled(ev.enemyKind, ev.x, ev.z, ev.isElite, ev.isBoss, reducedMotion);
        break;

      case 'explosion': {
        const y = getTerrainHeight(ev.x, ev.z);
        const rad = Math.max(1.6, ev.radius);
        if (ev.kind === 'ember') this.handleEmberExplosion(ev.x, y, ev.z, rad, ev.evolved, reducedMotion);
        else if (ev.kind === 'gale') {
          this.opticalCallback?.('bubble_lens', ev.x, ev.z, ev.evolved ? 0.68 : 0.42);
          // Outward gust shock + scattered wind leaves (the gust wall itself is the gale_pulse projectile)
          this.spawnShockRing(ev.x, ev.z, 0.5, rad * 1.18, 0.42, ev.evolved ? '#9dff9a' : '#5cffdf', false, 0.04, 0, RS_SHOCK, 1.35, 0.1);
          if (!reducedMotion) {
            this.spawnSparkBurst(ev.x, y + 0.5, ev.z, 10, 6.8, 3.5, -3.0, 0.48, ev.evolved ? '#c9ff7a' : '#70ffdf', 2.0, 0.1);
          }
        } else if (ev.kind === 'shrine') {
          this.spawnShockRing(ev.x, ev.z, rad * 0.35, rad, 0.65, '#53daca', false, 0.16, 0.32, RS_CHIME, 1.3);
          this.spawnShockRing(ev.x, ev.z, 0.8, rad * 1.35, 0.68, '#58fff0', false, 0.04, 0, RS_SHOCK, 1.5);
          this.spawnGroundDecal(ev.x, ev.z, rad * 0.85, 2.0, true, '#1a3030', '#4ef5e6', 1.5);
          this.spawnFlashLight(ev.x, y + 2.2, ev.z, '#4ef5e6', 6.5, 0.65);
          setHexColor(this.tmpColor2, '#8ffcff');
          this.glints.spawn(G_FLASH, ev.x, y + 1.2, ev.z, rad * 0.6, rad * 1.4, 0.2, this.tmpColor2, 2.6);
        } else if (ev.kind === 'boss_slam') {
          this.opticalCallback?.('boss_slam', ev.x, ev.z, 1);
          this.spawnFragments(ev.x, y, ev.z, rad, 3, 14);
          this.spawnShockRing(ev.x, ev.z, rad * 0.6, rad, 0.34, '#ffb857', false, 0.12, 0.08, RS_CHIME, 1.20);
          this.spawnShockRing(ev.x, ev.z, 0.6, rad * 1.25, 0.52, '#ff4757', false, 0.04, 0, RS_SHOCK, 1.4);
          this.spawnGroundDecal(ev.x, ev.z, rad * 0.96, 2.4, false, '#26141a', '#ff3b56', 1.3);
          this.spawnFlashLight(ev.x, y + 1.8, ev.z, '#ff4757', 6.0, 0.45);
          for (let p = 0; p < 4; p++) {
            const a = (p / 4) * TAU + this.rng();
            this.smoke.spawn(
              ev.x + Math.cos(a) * rad * 0.4, y + 0.6, ev.z + Math.sin(a) * rad * 0.4,
              Math.cos(a) * 1.4, 1.4 + this.rng(), Math.sin(a) * 1.4, 0.1 + p * 0.04, 0.9,
              0.8, 1.9, '#ff7a4a', '#5a3a44', '#26141a', SS_DARK, this.rng,
            );
          }
          if (!reducedMotion) {
            this.spawnSparkBurst(ev.x, y + 0.4, ev.z, 18, 8.2, 5.8, -14.0, 0.55, '#ff9f43', 2.2);
          }
        }
        break;
      }

      case 'skyfall_strike':
        this.handleSkyfallStrike(ev.x, ev.z, ev.radius, ev.evolved, reducedMotion);
        break;

      case 'player_dash': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnTransientRibbon(ev.x, y + 0.68, ev.z, ev.angle + Math.PI, 0.32, 1.05, 1.75, '#ffffff', '#5effdb', '#1fa898', 1.2);
        this.spawnShockRing(ev.x, ev.z, 0.35, 1.85, 0.28, '#80ffdf');
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.5, ev.z, 8, 3.8, 2.2, -2.0, 0.42, '#a3f76d', 1.6);
        }
        break;
      }

      case 'player_hurt': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnShockRing(ev.x, ev.z, 0.3, 2.2, 0.32, '#ff3b4e');
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.85, ev.z, 10, 5.5, 3.5, -11.0, 0.36, '#ff4d5e', 2.0);
        }
        break;
      }

      case 'pickup_collected':
        this.handlePickupCollected(ev.kind, ev.comboIndex, reducedMotion);
        break;

      case 'level_up': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnLightPillar(ev.x, y, ev.z, 1.35, reducedMotion ? 2.6 : 4.7, 0.88, '#4bdac4', '#ffcf65', true, 1.18);
        const count = reducedMotion ? 8 : this.quality === 'low' ? 10 : 22;
        const ring = this.rings.spawn(ev.x, ev.z, 0.5, reducedMotion ? 2.0 : 3.2,
          0.74, '#ffe086', false, 0.08, 0, RS_SHOCK, 1.15, 0, 0);
        // Fit the ring to the local slope once so its far edge stays visible on hills.
        ring.tiltX = Math.atan(getTerrainHeight(ev.x, ev.z - 0.5) - getTerrainHeight(ev.x, ev.z + 0.5));
        ring.tiltZ = Math.atan(getTerrainHeight(ev.x + 0.5, ev.z) - getTerrainHeight(ev.x - 0.5, ev.z));
        ring.spin = 0;
        ring.alpha = reducedMotion ? 0.46 : 0.78;
        this.spawnFlashLight(ev.x, y + 1.6, ev.z, '#ffdc91', reducedMotion ? 0.45 : 1.35, 0.42);
        for (let i = 0; i < count; i++) {
          const size = (0.17 + this.rng() * 0.16) * (reducedMotion ? 0.8 : 1);
          const mote = this.glints.spawn(G_STAR, ev.x, y + 0.14 + this.rng() * 0.52, ev.z,
            size, size * 0.46, 0.95 + this.rng() * 0.4, C_CHAKRAM_GOLD, 1.6);
          mote.orbitPhase = i * 2.39996;
          mote.orbitRadius = 0.52 + this.rng() * 0.93;
          mote.orbitSpeed = reducedMotion ? 0.22 : 0.9 + this.rng() * 0.5;
          const drift = reducedMotion ? 0.09 : 0.24;
          mote.vx = this.dustWindX * drift;
          mote.vz = this.dustWindZ * drift;
          mote.vy = reducedMotion ? 0.72 : 1.3 + this.rng() * 0.9;
          mote.rot = i * 0.72;
        }
        break;
      }
      case 'evolution_unlocked': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.opticalCallback?.('evolution', ev.x, ev.z, 0.82);
        this.spawnLightPillar(ev.x, y, ev.z, 2.45, 6.2, 1.35, '#46eed4', '#ffdb69', true, 1.35);
        this.spawnShockRing(ev.x, ev.z, 0.6, 2.8, 0.65, '#ffe47a', true, 0.06, 0.24, RS_CHIME, 0.8);
        this.spawnShockRing(ev.x, ev.z, 0.5, 3.6, 0.85, '#54f7e4', true, 0.04, 0.16, RS_SHOCK, 0.68);
        this.spawnGroundDecal(ev.x, ev.z, 2.4, 1.4, true, '#242010', '#ffe47a', 1.4);
        this.spawnFlashLight(ev.x, y + 2.0, ev.z, '#ffdc91', 1.8, 0.42);
        const stars = reducedMotion ? 4 : 12;
        for (let i = 0; i < stars; i++) {
          const a = i * 2.39996;
          const g = this.glints.spawn(G_STAR, Math.cos(a) * 1.55, 0.5 + (i % 3) * 0.38, Math.sin(a) * 1.55,
            0.62, 0.15, 0.62, C_CHAKRAM_GOLD, 1.85);
          g.follow = true;
          g.age = -0.035 * i;
          g.vy = reducedMotion ? 0.22 : 2.8;
        }
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.3, ev.z, 20, 2.8, 5.8, 2.2, 0.75, '#ffe885', 1.9);
        }
        break;
      }

      case 'shrine_activated': {
        this.opticalCallback?.('bubble_lens', ev.x, ev.z, 0.62);
        this.opticalCallback?.('shrine', ev.x, ev.z, 0.78);
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnLightPillar(ev.x, y, ev.z, 2.1, 24.0, 1.45, '#48f5e2', '#fff6cc', false, 1.7);
        this.spawnShockRing(ev.x, ev.z, 1.2, 11.5, 0.85, '#52f7e4', false, 0.04, 0, RS_SHOCK, 1.5);
        this.spawnShockRing(ev.x, ev.z, 0.8, 7.5, 0.65, '#ffe480', false, 0.04, 0, RS_SHOCK, 1.3, 0.08);
        this.spawnGroundDecal(ev.x, ev.z, 4.6, 2.5, true, '#142b2b', '#4ef7e6', 1.6);
        this.spawnFlashLight(ev.x, y + 3.0, ev.z, '#4ef7e6', 7.5, 0.95);
        setHexColor(this.tmpColor2, '#c8fdff');
        this.glints.spawn(G_FLASH, ev.x, y + 2.0, ev.z, 2.0, 5.5, 0.3, this.tmpColor2, 2.8);
        this.glints.spawn(G_STAR, ev.x, y + 2.4, ev.z, 5.0, 1.0, 0.35, C_WHITE, 2.6);
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.6, ev.z, 22, 4.5, 7.2, 1.8, 0.9, '#80fff4', 2.2);
        }
        break;
      }

      case 'pot_broken': {
        const y = getTerrainHeight(ev.x, ev.z);
        const shardCount = reducedMotion ? 5 : 11;
        for (let s = 0; s < shardCount; s++) this.spawnPotShard(ev.x, y + 0.45, ev.z);
        for (let p = 0; p < 2; p++) {
          const a = this.rng() * TAU;
          this.smoke.spawn(
            ev.x + Math.cos(a) * 0.15, y + 0.42, ev.z + Math.sin(a) * 0.15,
            Math.cos(a) * 0.9, 0.95, Math.sin(a) * 0.9, 0, 0.42, 0.52, 1.15,
            '#fff0d4', '#cfa97e', '#7d6347', SS_SPIRIT, this.rng,
          );
        }
        break;
      }

      case 'boss_spawned': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnLightPillar(ev.x, y, ev.z, 2.4, 22.0, 1.25, '#e83824', '#ffb648', false, 1.45);
        this.spawnShockRing(ev.x, ev.z, 1.0, 9.5, 0.78, '#f04a26', false, 0.04, 0, RS_SHOCK, 1.35);
        this.spawnGroundDecal(ev.x, ev.z, 4.2, 2.4, true, '#2b120e', '#f26528', 1.35);
        this.spawnFlashLight(ev.x, y + 2.8, ev.z, '#ff6a2b', 7.0, 0.85);
        break;
      }

      case 'boss_defeated': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnExplosionDome(ev.x, y, ev.z, 5.2, 0.95, '#ffffff', '#ffd166', '#6a1b7a', 2.0);
        this.spawnLightPillar(ev.x, y, ev.z, 2.6, 26.0, 1.6, '#ffe26a', '#ffffff', false, 1.8);
        this.spawnShockRing(ev.x, ev.z, 1.0, 14.0, 0.95, '#ffe47a', false, 0.04, 0, RS_SHOCK, 1.5);
        this.spawnShockRing(ev.x, ev.z, 0.8, 9.5, 0.75, '#4ef5e6', false, 0.04, 0, RS_SHOCK, 1.4, 0.1);
        this.spawnFlashLight(ev.x, y + 3.0, ev.z, '#ffe47a', 8.5, 1.2);
        setHexColor(this.tmpColor2, '#fff4dc');
        this.glints.spawn(G_FLASH, ev.x, y + 3.0, ev.z, 3.0, 9.0, 0.35, this.tmpColor2, 3.0);
        for (let p = 0; p < 10; p++) {
          const ang = (p / 10) * TAU;
          this.smoke.spawn(
            ev.x + Math.cos(ang) * 0.8, y + 1.2 + (p % 3) * 0.6, ev.z + Math.sin(ang) * 0.8,
            Math.cos(ang) * 2.8, 1.8 + this.rng() * 2.0, Math.sin(ang) * 2.8, p * 0.04, 0.85, 1.25, 2.9,
            '#ffe07d', '#a83894', '#3b1747', SS_SPIRIT, this.rng,
          );
        }
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 1.4, ev.z, 28, 9.5, 8.0, -8.5, 0.95, '#ffe680', 2.5);
        }
        break;
      }
    }
  }

  private handleWeaponAbility(
    ev: Extract<GameplayEvent, { type: 'weapon_ability' }>,
    reducedMotion: boolean,
  ): void {
    const gy = getTerrainHeight(ev.x, ev.z);
    const y = gy + 0.78;
    const rad = ev.radius ?? 2.2;
    const ang = ev.angle ?? 0;

    switch (ev.ability) {
      case 'backcut': {
        this.spawnTransientRibbon(
          ev.x, y - 0.04, ev.z, ang, 0.22, Math.max(0.85, rad * 0.48), Math.max(1.25, rad * 0.68),
          '#e8fff8', '#2fd8b0', '#0f6e5e', 1.15,
        );
        break;
      }
      case 'third_beat': {
        this.opticalCallback?.('tempest_slash', ev.x, ev.z, 0.52, ang);
        this.spawnShockRing(ev.x, ev.z, 0.5, rad * 1.18, 0.36, '#5cffdf', true, 0.08, 0, RS_SHOCK, 1.55);
        this.spawnShockRing(ev.x, ev.z, 0.4, rad * 0.85, 0.28, '#e8fff8', true, 0.65, 0.4, RS_CHIME, 1.35);
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y, ev.z, 12, 6.2, 2.2, -3.5, 0.36, '#80ffeb', 1.9);
        }
        break;
      }
      case 'wind_edge': {
        const fx = ev.x + Math.sin(ang) * 0.85;
        const fz = ev.z + Math.cos(ang) * 0.85;
        this.glints.spawn(G_STAR, fx, y + 0.08, fz, 0.75, 0.16, 0.14, C_SLASH_BODY, 2.1).rot = ang;
        break;
      }
      case 'dash_cut': {
        this.opticalCallback?.('tempest_slash', ev.x, ev.z, 0.44, ang);
        this.spawnShockRing(ev.x, ev.z, 0.4, rad * 1.15, 0.3, ev.evolved ? '#ffe27a' : '#5ef6ff', false, 0.08, 0, RS_SHOCK, 1.5);
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y, ev.z, 10, 6.8, 2.4, -3.5, 0.34, ev.evolved ? '#ffe680' : '#64ffea', 2.0);
        }
        break;
      }
      case 'tempest_cross': {
        this.opticalCallback?.('tempest_slash', ev.x, ev.z, 0.72, ang);
        this.spawnShockRing(ev.x, ev.z, 0.6, rad * 0.72, 0.44, '#ffe27a', true, 0.08, 0, RS_SHOCK, 1.7);
        if (!this.bossFight) this.spawnShockRing(ev.x, ev.z, 0.4, rad * 0.52, 0.36, '#58ffe8', true, 0.55, 0.3, RS_CHIME, 1.5);
        if (!reducedMotion) {
          for (let k = 0; k < 4; k++) {
            const a = ang + (k * Math.PI) / 2;
            const g = this.glints.spawn(G_STAR, ev.x + Math.sin(a) * 1.1, y, ev.z + Math.cos(a) * 1.1, 1.1, 0.2, 0.2, C_TEMPEST_RIM, 2.5);
            g.rot = a;
          }
          this.spawnSparkBurst(ev.x, y, ev.z, 14, 7.2, 2.6, -3.0, 0.4, '#ffe680', 2.0);
        }
        break;
      }
      case 'cutting_gust': {
        this.spawnShockRing(ev.x, ev.z, 0.3, rad * 1.05, 0.35, '#58ffe8', false, 0.06, 0, RS_SHOCK, 1.4);
        this.spawnGroundDecal(ev.x, ev.z, rad * 0.9, 1.05, true, '#0e282a', '#58ffe8', 1.35);
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, gy + 0.5, ev.z, 8, 4.2, 3.8, -4.0, 0.42, '#ffe885', 1.8);
        }
        break;
      }
      case 'boomerang_ricochet': {
        const ty = ev.targetX !== undefined && ev.targetZ !== undefined ? getTerrainHeight(ev.targetX, ev.targetZ) + 0.9 : y;
        this.glints.spawn(G_STAR, ev.x, y + 0.15, ev.z, 1.15, 0.2, 0.18, C_BOOM_WAKE, 2.5).rot = this.rng() * TAU;
        this.spawnShockRing(ev.x, ev.z, 0.25, 1.75, 0.26, '#5ff8ff', false, 0.75, 0, RS_CHIME, 1.5);
        if (ev.targetX !== undefined && ev.targetZ !== undefined) {
          this.strips.beam(ev.x, y + 0.15, ev.z, ev.targetX, ty, ev.targetZ, Math.floor(ev.x * 31 + ev.z * 17), 0.2, 0.085, false, 0.05);
        }
        break;
      }
      case 'boomerang_bounce_hit': {
        this.glints.spawn(G_FLASH, ev.x, y + 0.1, ev.z, 0.6, 1.5, 0.12, C_BOOM_WAKE, 2.3);
        this.spawnShockRing(ev.x, ev.z, 0.2, 1.6, 0.24, '#7ff9ff', false, 0.08, 0, RS_SHOCK, 1.4);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, y + 0.1, ev.z, 8, 5.2, 2.5, -8, 0.3, '#6ff9ff', 1.9);
        break;
      }
      case 'twin_arc': {
        const sx = Math.cos(ang) * 0.7;
        const sz = -Math.sin(ang) * 0.7;
        this.glints.spawn(G_STAR, ev.x + sx, y + 0.2, ev.z + sz, 0.95, 0.2, 0.16, C_BOOM_WAKE, 2.2).rot = ang;
        this.glints.spawn(G_STAR, ev.x - sx, y + 0.2, ev.z - sz, 0.95, 0.2, 0.16, C_BOOM_WAKE, 2.2).rot = -ang;
        break;
      }
      case 'catch_and_throw': {
        this.glints.spawn(G_FLASH, ev.x, y + 0.25, ev.z, 0.5, 1.45, 0.14, C_CHAKRAM_GOLD, 2.4);
        this.spawnShockRing(ev.x, ev.z, 0.35, 1.85, 0.26, '#ffd859', true, 0.85, 0, RS_CHIME, 1.65);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, y + 0.25, ev.z, 9, 5.4, 2.4, -5, 0.3, '#ffe47a', 1.9);
        break;
      }
      case 'chakram_pull': {
        if (ev.targetX !== undefined && ev.targetZ !== undefined) {
          const ty = getTerrainHeight(ev.targetX, ev.targetZ) + 0.95;
          this.strips.beam(ev.x, y + 0.2, ev.z, ev.targetX, ty, ev.targetZ, Math.floor(ev.x * 19 + ev.z * 23), 0.36, 0.18, true, 0.025);
          this.strips.beam(ev.x, y + 0.2, ev.z, ev.targetX, ty, ev.targetZ, Math.floor(ev.x * 13 + ev.z * 37) ^ 99, 0.32, 0.1, false, 0.045);
        }
        this.opticalCallback?.('tempest_slash', this.px, this.pz, 0.56, Math.atan2((ev.targetX ?? this.px) - ev.x, (ev.targetZ ?? this.pz) - ev.z));
        this.spawnShockRing(this.px, this.pz, 0.4, 2.9, 0.32, '#ffd35a', true, 0.75, 0, RS_SHOCK, 1.65);
        if (!reducedMotion) this.spawnSparkBurst(this.px, this.py + 0.9, this.pz, 10, 7.2, 2.5, -5, 0.35, '#ffe074', 2.2);
        break;
      }
      case 'chakram_surge': {
        this.spawnShockRing(ev.x, ev.z, 0.6, Math.min(4.8, rad), 0.36, '#ffd35a', true, 0.75, 0, RS_CHIME, 1.25);
        break;
      }
      case 'spirit_block': {
        // BotW shield-parry cyan burst (09-combat-hud-blocking.png style)
        this.glints.spawn(G_FLASH, ev.x, y + 0.2, ev.z, 0.65, 1.9, 0.14, C_ORB_HALO, 2.6);
        this.glints.spawn(G_STAR, ev.x, y + 0.2, ev.z, 1.5, 0.25, 0.2, C_WHITE, 2.5).rot = this.rng() * TAU;
        this.spawnShockRing(ev.x, ev.z, 0.2, 1.9, 0.28, '#6ef9ff', false, 0.85, 0, RS_CHIME, 1.7);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, y + 0.2, ev.z, 10, 6.2, 2.6, -6, 0.34, '#8ffcff', 2.0);
        break;
      }
      case 'spirit_seeker_launch': {
        this.glints.spawn(G_STAR, ev.x, y + 0.2, ev.z, 1.0, 0.25, 0.16, C_ORB_HALO, 2.3).rot = this.rng() * TAU;
        this.spawnShockRing(ev.x, ev.z, 0.2, 1.4, 0.22, '#7ff9ff', false, 0.9, 0, RS_CHIME, 1.4);
        break;
      }
      case 'spirit_seeker_hit': {
        this.glints.spawn(G_FLASH, ev.x, y + 0.25, ev.z, 0.8, 2.1, 0.16, C_ORB_HALO, 2.7);
        this.glints.spawn(G_STAR, ev.x, y + 0.25, ev.z, 1.65, 0.3, 0.22, C_WHITE, 2.6).rot = this.rng() * TAU;
        this.spawnShockRing(ev.x, ev.z, 0.3, 2.4, 0.32, '#5ff8ff', false, 0.1, 0, RS_SHOCK, 1.6);
        this.spawnFlashLight(ev.x, y + 0.8, ev.z, '#5ff8ff', 4.2, 0.25);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, y + 0.25, ev.z, 12, 6.5, 3.2, -8, 0.38, '#9ffbff', 2.1);
        break;
      }
      case 'sanctuary_beam': {
        // Sanctuary Ring converts blocked enemy orb into a blazing golden-cyan Sheikah beam!
        this.glints.spawn(G_FLASH, ev.x, y + 0.2, ev.z, 0.65, 1.8, 0.14, C_ORB_GOLD, 2.6);
        this.spawnShockRing(ev.x, ev.z, 0.2, 1.75, 0.26, '#ffd35a', false, 0.85, 0, RS_CHIME, 1.65);
        if (ev.targetX !== undefined && ev.targetZ !== undefined) {
          const ty = getTerrainHeight(ev.targetX, ev.targetZ) + 0.95;
          const beamId = Math.floor(ev.x * 29 + ev.z * 31 + ev.targetX * 7);
          this.strips.beam(ev.x, y + 0.2, ev.z, ev.targetX, ty, ev.targetZ, beamId, 0.32, 0.19, false, 0.02);
          this.strips.beam(ev.x, y + 0.2, ev.z, ev.targetX, ty, ev.targetZ, beamId ^ 77, 0.28, 0.11, true, 0.04);
          this.glints.spawn(G_FLASH, ev.targetX, ty, ev.targetZ, 0.9, 2.4, 0.16, C_ORB_HALO, 2.8);
          this.glints.spawn(G_STAR, ev.targetX, ty, ev.targetZ, 1.85, 0.3, 0.22, C_ORB_GOLD, 2.6).rot = this.rng() * TAU;
          this.spawnShockRing(ev.targetX, ev.targetZ, 0.3, 2.3, 0.32, '#5ff8ff', false, 0.08, 0, RS_SHOCK, 1.65);
          this.spawnFlashLight(ev.targetX, ty + 0.6, ev.targetZ, '#6cf7ff', 4.8, 0.28);
          if (!reducedMotion) this.spawnSparkBurst(ev.targetX, ty, ev.targetZ, 12, 6.8, 3.4, -9, 0.38, '#ffe27a', 2.2);
        }
        break;
      }
      case 'scatter_pop': {
        this.spawnExplosionDome(ev.x, gy, ev.z, rad * 0.72, 0.32, '#fff5cc', '#ff6e1f', '#3a1c1a', 1.3);
        this.spawnShockRing(ev.x, ev.z, 0.2, rad * 1.1, 0.28, '#ffa84a', false, 0.06, 0, RS_SHOCK, 1.45);
        this.glints.spawn(G_FLASH, ev.x, gy + 0.45, ev.z, 0.5, 1.4, 0.1, C_BOMB_HOT, 2.3);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, gy + 0.35, ev.z, 8, 5.4, 4.2, -12, 0.36, '#ffb238', 1.8);
        break;
      }
      case 'fuse_chain': {
        this.glints.spawn(G_STAR, ev.x, gy + 0.7, ev.z, 1.5, 0.3, 0.18, C_METEOR_FUSE, 2.5).rot = this.rng() * TAU;
        this.spawnShockRing(ev.x, ev.z, 0.3, rad * 1.25, 0.34, '#ff5924', false, 0.08, 0, RS_SHOCK, 1.65);
        break;
      }
      case 'scorched_earth':
      case 'ember_storm': {
        const isStorm = ev.ability === 'ember_storm';
        this.spawnGroundDecal(ev.x, ev.z, rad * 1.04, isStorm ? 2.7 : 2.1, false, '#241410', isStorm ? '#ffb02e' : '#ff681f', isStorm ? 1.55 : 1.25);
        break;
      }
      case 'twin_lob': {
        this.glints.spawn(G_FLASH, ev.x, y + 0.3, ev.z, 0.45, 1.15, 0.12, C_METEOR_FUSE, 2.1);
        break;
      }
      case 'amber_freeze': {
        // Chrono Amber Stasis freeze wave over the meteor impact zone!
        this.spawnShockRing(ev.x, ev.z, rad * 1.15, 0.35, 0.34, '#ffd24d', false, 0.1, 0, RS_SUCTION, 1.75);
        this.spawnGroundDecal(ev.x, ev.z, rad * 1.05, 0.7, true, '#2e2208', '#ffd24d', 1.65);
        this.spawnFlashLight(ev.x, gy + 1.8, ev.z, '#ffcf4d', 5.2, 0.55);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, gy + 0.7, ev.z, 12, 4.8, 3.2, -4, 0.45, '#ffe074', 2.0);
        break;
      }
      case 'amber_shatter': {
        // Golden Chrono Amber crystal shatter burst on meteor impact!
        this.opticalCallback?.('shockwave', ev.x, ev.z, 0.92);
        this.spawnFragments(ev.x, gy, ev.z, rad, 2, 16);
        this.spawnShockRing(ev.x, ev.z, 0.5, rad * 1.55, 0.48, '#ffe26a', false, 0.1, 0, RS_SHOCK, 1.9);
        this.glints.spawn(G_STAR, ev.x, gy + 1.0, ev.z, 3.2, 0.5, 0.24, C_CHAKRAM_GOLD, 2.9).rot = this.rng() * TAU;
        if (!reducedMotion) this.spawnSparkBurst(ev.x, gy + 0.8, ev.z, 20, 8.8, 6.2, -12, 0.55, '#ffe680', 2.3);
        break;
      }
      case 'marked_prey': {
        this.spawnShockRing(ev.x, ev.z, rad * 1.9, rad * 0.9, 0.3, '#ffe26a', false, 0.12, 0, RS_SUCTION, 1.65);
        this.glints.spawn(G_STAR, ev.x, gy + 2.2, ev.z, 1.8, 0.5, 0.22, C_LANCE_GOLD, 2.6).rot = 0.4;
        break;
      }
      case 'rain_line': {
        const fx = ev.x + Math.sin(ang) * 2.8;
        const fz = ev.z + Math.cos(ang) * 2.8;
        this.spawnTransientRibbon(fx, gy + 0.6, fz, ang, 0.38, 1.0, 2.2, '#ffffff', '#ffe47a', '#5feeff', 1.4);
        break;
      }
      case 'shatterfall': {
        this.glints.spawn(G_STAR, ev.x, gy + 0.65, ev.z, 1.7, 0.3, 0.2, ev.evolved ? C_LANCE_CYAN : C_LANCE_GOLD, 2.5).rot = this.rng() * TAU;
        this.spawnShockRing(ev.x, ev.z, 0.3, 2.4, 0.3, ev.evolved ? '#62f4ff' : '#ffe26a', false, 0.08, 0, RS_SHOCK, 1.55);
        break;
      }
      case 'sky_pin':
      case 'sky_pin_cancel': {
        const cancelled = ev.ability === 'sky_pin_cancel';
        this.spawnShockRing(ev.x, ev.z, 0.3, cancelled ? 2.6 : 1.7, 0.3, cancelled ? '#62f4ff' : '#ffe680', false, 0.1, 0, RS_CHIME, cancelled ? 1.8 : 1.35);
        if (cancelled) {
          this.glints.spawn(G_FLASH, ev.x, gy + 1.1, ev.z, 0.7, 2.2, 0.14, C_LANCE_CYAN, 2.8);
          if (!reducedMotion) this.spawnSparkBurst(ev.x, gy + 1.0, ev.z, 12, 6.2, 3.6, -8, 0.38, '#7ff9ff', 2.0);
        }
        break;
      }
      case 'divine_vortex': {
        this.spawnShockRing(ev.x, ev.z, rad * 1.1, 0.4, 0.55, '#62f4ff', false, 0.1, 0, RS_SUCTION, 1.8);
        this.spawnShockRing(ev.x, ev.z, rad * 0.9, 0.3, 0.75, '#ffe26a', false, 0.16, 0, RS_SUCTION, 1.65, 0.2);
        this.spawnLightPillar(ev.x, gy, ev.z, Math.min(1.4, rad * 0.25), 5.4, 0.84, '#62f4ff', '#fff7d6', false, 1.25);
        this.spawnFlashLight(ev.x, gy + 3.0, ev.z, '#7ef8ff', 5.5, 0.95);
        break;
      }
      case 'divine_barrage': {
        this.opticalCallback?.('shrine', ev.x, ev.z, 0.72);
        this.spawnShockRing(ev.x, ev.z, 0.6, rad * 1.15, 0.52, '#ffe26a', false, 0.08, 0, RS_SHOCK, 1.85);
        break;
      }
      case 'echo_ring': {
        this.spawnShockRing(ev.x, ev.z, 0.4, rad * 1.12, 0.36, ev.evolved ? '#b8ff85' : '#6cf5d8', false, 0.1, 0, RS_CHIME, 1.45);
        break;
      }
      case 'updraft': {
        this.spawnShockRing(ev.x, ev.z, Math.max(0.8, rad * 0.7), rad * 1.15, 0.35, '#9dff7a', false, 0.18, 1.6, RS_HALO, 1.45);
        break;
      }
      case 'return_to_sender': {
        this.glints.spawn(G_FLASH, ev.x, y + 0.15, ev.z, 0.55, 1.6, 0.12, C_PULSE_WALL_EVO, 2.5);
        this.glints.spawn(G_STAR, ev.x, y + 0.15, ev.z, 1.4, 0.25, 0.18, C_WHITE, 2.4).rot = ang;
        this.spawnShockRing(ev.x, ev.z, 0.2, 1.8, 0.25, '#7affb8', false, 0.85, 0, RS_CHIME, 1.6);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, y + 0.15, ev.z, 8, 5.8, 2.2, -5, 0.3, '#88ffce', 2.0);
        break;
      }
      case 'second_wind': {
        // Lush BotW emerald-gold healing breeze rising around Aelion!
        this.spawnShockRing(ev.x, ev.z, 0.4, 2.4, 0.48, '#6cf598', true, 0.25, 1.4, RS_CHIME, 1.75);
        this.spawnShockRing(ev.x, ev.z, 0.3, 1.9, 0.52, '#ffe47a', true, 0.55, 1.8, RS_HALO, 1.45, 0.08);
        this.spawnFlashLight(ev.x, gy + 1.5, ev.z, '#6cf598', 4.0, 0.4);
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * TAU;
          const g = this.glints.spawn(G_STAR, Math.cos(a) * 1.1, 0.5 + (i % 2) * 0.4, Math.sin(a) * 1.1, 0.56, 0.14, 0.48, i % 2 === 0 ? C_PULSE_WALL_EVO : C_PULSE_GOLD, 2.1);
          g.follow = true;
          g.vy = 2.6;
        }
        break;
      }
      case 'wind_shield_gain': {
        this.spawnShockRing(ev.x, ev.z, 2.0, 0.8, 0.28, '#8effa8', true, 0.85, 0, RS_SUCTION, 1.55);
        break;
      }
      case 'wind_shield_absorb': {
        this.opticalCallback?.('bubble_lens', ev.x, ev.z, 0.55);
        this.spawnShockRing(ev.x, ev.z, 0.5, 3.2, 0.36, '#8effa8', true, 0.85, 0, RS_SHOCK, 1.9);
        this.glints.spawn(G_FLASH, ev.x, gy + 1.0, ev.z, 0.8, 2.4, 0.16, C_PULSE_WALL_EVO, 2.7);
        if (!reducedMotion) this.spawnSparkBurst(ev.x, gy + 0.9, ev.z, 14, 7.2, 3.4, -6, 0.4, '#b8ff9a', 2.1);
        break;
      }
      default:
        break;
    }
  }

  private handleWeaponCast(
    weaponId: WeaponId,
    evolved: boolean,
    x: number,
    z: number,
    angle: number,
    radius: number,
    reducedMotion: boolean,
  ): void {
    const gy = getTerrainHeight(x, z);
    const y = gy + 0.78;
    const index = weaponIndex(weaponId);
    const lv = this.weaponLv[index];
    const c = this.charges[index];
    c.age = 0;
    c.angle = angle;
    c.evolved = evolved;
    const anchor = this.locateSocket(index, angle);
    const tint = evolved && index !== W_BOMBS ? C_CHAKRAM_GOLD : CAST_COLORS[index];
    this.coupling?.onCastRim?.(tint.getHex(), reducedMotion ? 0.35 : evolved ? 0.93 : 0.68, 0.18);
    this.coupling?.onWindImpulse?.(reducedMotion ? 0.15 : evolved ? 0.75 : 0.46, index === W_PULSE);
    if (evolved && index === W_BLADE) this.opticalCallback?.('tempest_slash', x, z, 0.58, angle);

    switch (weaponId) {
      case 'gale_blade': {
        // Anticipation glint at the blade + trailing wind ribbon(s)
        this.glints.spawn(G_FLASH, anchor.x, anchor.y, anchor.z, 0.4, 1.1, 0.08, evolved ? C_TEMPEST_RIM : C_SLASH_BODY, 1.8 + lv);
        this.spawnTransientRibbon(
          x, y, z, angle, 0.26, Math.max(1.1, radius * 0.52), Math.max(1.6, radius * 0.75),
          '#ffffff', evolved ? '#58ffe8' : '#3df0c2', evolved ? '#ffd95e' : '#168c76', evolved ? 0.9 : 1.1 + 0.3 * lv,
        );
        if (evolved && !reducedMotion) {
          // The 360-degree tempest itself is the projectile; the cast adds a ring of wind sparks
          this.spawnSparkBurst(x, y, z, 10, 6.0, 2.0, -3.0, 0.35, '#fff09a', 1.8);
        }
        break;
      }
      case 'rune_boomerang': {
        const c = evolved ? C_CHAKRAM_GOLD : C_BOOM_WAKE;
        const g = this.glints.spawn(G_STAR, anchor.x, anchor.y, anchor.z, 1.0, 0.3, 0.14, c, 2.0 + lv);
        g.rot = angle;
        break;
      }
      case 'spirit_orbs': {
        this.spawnShockRing(x, z, 0.4, 1.4 + 0.4 * lv, 0.3, evolved ? '#ffd36b' : '#7ff9ff', true, 0.9, 0, RS_CHIME, 1.3);
        break;
      }
      case 'ember_bombs': {
        setHexColor(this.tmpColor2, evolved ? '#ffb02e' : '#ff7b29');
        this.glints.spawn(G_FLASH, anchor.x, anchor.y, anchor.z, 0.3, 0.9, 0.1, this.tmpColor2, 1.8);
        if (!reducedMotion) this.spawnSparkBurst(x, y + 0.5, z, 3, 1.5, 3.0, -6, 0.3, evolved ? '#ffd24d' : '#ff8b38', 1.3);
        break;
      }
      case 'skyfall_arrows': {
        // Sky-call: a rising glint above Aelion's head
        const g = this.glints.spawn(G_STAR, anchor.x, anchor.y, anchor.z, 0.6, 1.4, 0.2, evolved ? C_LANCE_CYAN : C_LANCE_GOLD, 2.2 + lv);
        if (!reducedMotion) g.vy = 6;
        break;
      }
      case 'gale_pulse': {
        // Anticipation: brief inward suction ring + inward-drawn motes
        const r0 = Math.min(3.4, Math.max(1.6, radius * 0.5));
        this.spawnShockRing(x, z, r0, 0.45, 0.15, evolved ? '#d6ff8a' : '#9dfff0', true, 0.5, 0, RS_SUCTION, 1.5);
        if (!reducedMotion) {
          for (let i = 0; i < 10; i++) {
            const a = (i / 10) * TAU + this.rng() * 0.3;
            const ca = Math.cos(a);
            const sa = Math.sin(a);
            const g = this.glints.spawn(G_EMBER, ca * r0, 0.6 + this.rng() * 0.6, sa * r0, 0.28, 0.12, 0.15, evolved ? C_PULSE_GOLD : C_PULSE_WALL, 1.6);
            g.follow = true;
            g.vx = -ca * r0 / 0.15;
            g.vz = -sa * r0 / 0.15;
          }
        }
        if (evolved) {
          // Zephyr Dominion secondary shockwave
          this.spawnShockRing(x, z, 0.8, radius * 1.3, 0.55, '#ffe08a', false, 0.06, 0, RS_SHOCK, 1.6, 0.24);
          this.spawnShockRing(x, z, 0.6, radius * 1.05, 0.5, '#3ff59a', false, 0.12, 0, RS_SHOCK, 1.3, 0.32);
        }
        break;
      }
    }
  }

  private handleEnemyKilled(
    kind: EnemyKind,
    x: number,
    z: number,
    isElite: boolean,
    isBoss: boolean,
    reducedMotion: boolean,
  ): void {
    const gy = getTerrainHeight(x, z);
    const k = isBoss ? 2.4 : isElite ? 1.5 : 1.0;
    const isChuchu = kind === 'chuchu';
    const bodyY = gy + (kind === 'keese' ? 1.35 : isChuchu ? 0.45 : 0.85) * (isBoss ? 2 : 1);

    // Beat 1 (t=0): anticipation pop flash + crisp star glint
    setHexColor(this.tmpColor2, isChuchu ? '#d6fff6' : '#fff4dc');
    this.glints.spawn(G_FLASH, x, bodyY, z, 0.6 * k, 2.0 * k, 0.12, this.tmpColor2, 2.4);
    const star = this.glints.spawn(G_STAR, x, bodyY + 0.05, z, 1.7 * k, 0.4 * k, 0.17, C_WHITE, 2.2);
    star.rot = this.rng() * TAU;
    if (!reducedMotion) star.spin = 5;

    // Beat 2 (+0.04s): burst particles
    if (!reducedMotion) {
      this.spawnSparkBurst(
        x, bodyY, z, isElite || isBoss ? 14 : 7, 5.2, 4.5, -9.5, 0.45,
        isChuchu ? '#7ff5e4' : isElite ? '#ffe066' : '#e36fac', 1.8, 0.04,
      );
    }

    // Beat 3 (+0.06s): expanding cel puff ring + spirit halo
    const puffs = isChuchu ? 0 : isBoss ? 12 : isElite ? 8 : 6;
    for (let p = 0; p < puffs; p++) {
      const ang = (p / puffs) * TAU + this.rng() * 0.5;
      const spd = (3.4 + this.rng() * 1.2) * (0.75 + 0.25 * k);
      this.smoke.spawn(
        x + Math.cos(ang) * 0.2 * k, gy + 0.35 * k + this.rng() * 0.25, z + Math.sin(ang) * 0.2 * k,
        reducedMotion ? 0 : Math.cos(ang) * spd, 0.35 + this.rng() * 0.5, reducedMotion ? 0 : Math.sin(ang) * spd,
        0.06 + p * 0.008, 0.48 + this.rng() * 0.14, 0.36 * k, 1.0 * k,
        '#de95ba', '#513753', '#292434',
        SS_SPIRIT, this.rng,
      );
    }
    this.spawnShockRing(x, z, 0.3 * k, 1.75 * k, 0.4, isChuchu ? '#7ff5e4' : '#c9a2ff', false, 0.08, 0, RS_HALO, 1.0, 0.08);
    if (isElite || isBoss) {
      this.spawnShockRing(x, z, 0.35, 3.2 * k * 0.7, 0.42, '#ffd466', false, 0.04, 0, RS_SHOCK, 1.4, 0.06);
    }

    // Chuchu jelly splat: bouncing translucent droplets + wet teal decal
    if (isChuchu) {
      const drops = reducedMotion ? 3 : isElite ? 11 : 8;
      for (let i = 0; i < drops; i++) {
        const a = (i / drops) * TAU + this.rng() * 0.6;
        const spd = reducedMotion ? 0.4 : 1.6 + this.rng() * 2.6;
        this.jelly.spawn(
          x + Math.cos(a) * 0.15, gy + 0.4, z + Math.sin(a) * 0.15,
          Math.cos(a) * spd, reducedMotion ? 0.5 : 3.6 + this.rng() * 3.2, Math.sin(a) * spd,
          (0.75 + this.rng() * 0.75) * (isElite ? 1.25 : 1), 0.9 + this.rng() * 0.5,
        );
      }
      this.splats.spawn(x, z, (1.1 + this.rng() * 0.35) * (isElite ? 1.4 : 1), 2.6, this.rng);
    }
  }

  private handleEmberExplosion(x: number, y: number, z: number, rad: number, evolved: boolean, reducedMotion: boolean): void {
    const lv = this.weaponLv[W_BOMBS];
    this.opticalCallback?.('heat_haze', x, z, evolved ? 0.64 : 0.38);
    this.spawnFragments(x, y, z, rad, 1, evolved ? 12 : 8);
    this.opticalCallback?.('shockwave', x, z, evolved ? 0.86 : 0.54);
    // Impact climax: white-hot HDR core flash + fiery orange-crimson dome
    setHexColor(this.tmpColor2, '#fffffc');
    this.glints.spawn(G_FLASH, x, y + 0.7, z, rad * 0.3, rad * 0.95, 0.1, this.tmpColor2, 2.4 + 0.4 * lv);
    this.spawnExplosionDome(
      x, y, z, rad * (evolved ? 0.72 : 0.86), evolved ? 0.54 : 0.46, '#fff6dc', evolved ? '#ff8a1f' : '#ff5a1f', '#3a1c1a', 1.25 + 0.25 * lv,
    );
    // Crisp expanding shockwave(s)
    this.spawnShockRing(x, z, 0.4, rad * 1.25, 0.42, '#ffb15c', false, 0.04, 0, RS_SHOCK, 1.7, 0.02);
    if (evolved) {
      // Meteor Volley double-ring magma blast
      this.spawnShockRing(x, z, 0.6, rad * 1.45, 0.55, '#ff4a1f', false, 0.06, 0, RS_SHOCK, 1.7, 0.1);
    }
    // Aftermath: scorch decal + rising dark-rimmed cel smoke puffs
    this.spawnGroundDecal(x, z, rad * 0.92, 2.4, false, '#211714', evolved ? '#ff9a2e' : '#ff7724', 1.0);
    this.spawnFlashLight(x, y + 1.5, z, '#ff8533', 5.5 + lv, 0.38);
    const puffs = 4 + Math.round(lv * 2) + (evolved ? 2 : 0);
    for (let p = 0; p < puffs; p++) {
      const a = (p / puffs) * TAU + this.rng() * 0.6;
      const d = rad * (0.15 + this.rng() * 0.35);
      this.smoke.spawn(
        x + Math.cos(a) * d, y + 0.5 + this.rng() * 0.4, z + Math.sin(a) * d,
        Math.cos(a) * 1.7, reducedMotion ? 0.6 : 2.3 + this.rng() * 1.2, Math.sin(a) * 1.7,
        0.08 + this.rng() * 0.14, 0.85 + this.rng() * 0.3, 0.4 * (rad / 2.5), 1.15 * (rad / 2.5),
        '#ffa246', '#645958', '#332f35', SS_DARK, this.rng,
      );
    }
    if (!reducedMotion) {
      this.spawnSparkBurst(x, y + 0.5, z, 16, 7.5, 6.2, -13.5, 0.55, '#ffb733', 2.2);
      // Lingering ember sparks
      for (let i = 0; i < (evolved ? 12 : 5); i++) {
        const a = this.rng() * TAU;
        const d = this.rng() * rad * 0.8;
        setHexColor(this.tmpColor2, i % 3 === 0 ? '#ffd24d' : '#ff7a22');
        const g = this.glints.spawn(G_EMBER, x + Math.cos(a) * d, y + 0.3 + this.rng() * 0.6, z + Math.sin(a) * d, 0.24, 0.1, 1.1 + this.rng() * 0.6, this.tmpColor2, 2.0);
        g.vy = 0.6 + this.rng() * 0.9;
        g.vx = Math.cos(a) * 0.4;
        g.vz = Math.sin(a) * 0.4;
        g.age = -0.15 - this.rng() * 0.2;
      }
    }
  }

  private handleSkyfallStrike(x: number, z: number, radius: number, evolved: boolean, reducedMotion: boolean): void {
    const y = getTerrainHeight(x, z);
    const rad = Math.max(1.4, radius);
    const lv = this.weaponLv[W_SKYFALL];
    this.spawnFragments(x, y, z, rad, 2, evolved ? 10 : 6);
    // Sharp impact flash + vertical celestial light pillar
    setHexColor(this.tmpColor2, evolved ? '#e8feff' : '#fff6c8');
    this.glints.spawn(G_FLASH, x, y + 0.6, z, rad * 0.5, rad * 1.6, 0.12, this.tmpColor2, 3.0 + 0.6 * lv);
    this.spawnLightPillar(x, y, z, rad * 0.45, 17.5, evolved ? 0.62 : 0.44, '#ffe066', '#ffffff', false, 1.15 + 0.3 * lv);
    if (evolved) {
      this.spawnLightPillar(x, y, z, rad * 0.22, 20.0, 0.7, '#5feeff', '#ffffff', false, 1.3);
      this.spawnShockRing(x, z, 0.5, rad * 1.6, 0.5, '#62f4ff', false, 0.05, 0, RS_SHOCK, 1.15, 0.04);
    }
    // Fading rune aftermath + shock + star sparks
    this.spawnGroundDecal(x, z, rad * 1.05, 1.6, true, '#2b2410', evolved ? '#8ff6ff' : '#ffe47a', 1.3 + 0.3 * lv);
    this.spawnShockRing(x, z, 0.3, rad * 1.18, 0.38, '#ffe985', false, 0.04, 0, RS_SHOCK, 1.5);
    this.spawnFlashLight(x, y + 1.6, z, '#ffe680', 4.8, 0.32);
    const stars = 4 + Math.round(lv * 2) + (evolved ? 3 : 0);
    for (let i = 0; i < stars; i++) {
      const a = (i / stars) * TAU + this.rng();
      const g = this.glints.spawn(
        G_STAR, x + Math.cos(a) * 0.4, y + 0.4 + this.rng() * 0.8, z + Math.sin(a) * 0.4,
        0.8, 0.15, 0.4, evolved && i % 2 === 0 ? C_LANCE_CYAN : C_LANCE_GOLD, 2.2,
      );
      g.rot = a;
      if (!reducedMotion) {
        g.vx = Math.cos(a) * 2.2;
        g.vz = Math.sin(a) * 2.2;
        g.vy = 2.8 + this.rng() * 2;
        g.drag = 2.5;
      }
    }
    if (!reducedMotion) {
      this.spawnSparkBurst(x, y + 0.25, z, 10, 2.2, 5.5, 2.4, 0.62, '#fff099', 2.0);
    }
  }

  private handlePickupCollected(kind: PickupKind, comboIndex: number, reducedMotion: boolean): void {
    // Star-glint burst + subtle chime ring around Aelion; energy scales with combo
    const combo = Math.max(0, Math.min(24, comboIndex || 0));
    const energy = 1 + combo * 0.045;
    const isGold = kind === 'xp_large' || kind === 'chest';
    setHexColor(this.tmpColor, this.getPickupSparkColor(kind));
    const baseCount = kind === 'chest' ? 8 : kind === 'xp_large' || kind === 'heart' ? 4 : kind === 'xp_medium' ? 3 : 2;
    const count = baseCount + Math.floor(combo / 8);
    for (let i = 0; i < count; i++) {
      const a = this.rng() * TAU;
      const r = 0.45 + this.rng() * 0.45;
      const g = this.glints.spawn(
        G_STAR,
        Math.cos(a) * r,
        0.7 + this.rng() * 0.7,
        Math.sin(a) * r,
        (0.42 + this.rng() * 0.2) * Math.min(1.6, energy),
        0.08,
        0.3 + this.rng() * 0.08,
        i % 3 === 2 || isGold ? C_ORB_GOLD : this.tmpColor,
        1.5 * energy,
      );
      g.follow = true;
      g.rot = a;
      if (!reducedMotion) {
        g.vy = 1.2 + this.rng();
        g.vx = Math.cos(a) * 0.6;
        g.vz = Math.sin(a) * 0.6;
        g.spin = 3;
      }
    }
    if (!reducedMotion && this.chimeCooldown <= 0) {
      this.chimeCooldown = CHIME_INTERVAL;
      this.rings.spawn(
        this.px, this.pz, 0.35, 0.95 + 0.35 * (energy - 1), 0.28,
        isGold ? '#ffe066' : kind === 'heart' ? '#ff8aa6' : '#7ff9ff',
        true, 0.75, 0.6, RS_CHIME, 1.2 * energy, 0, this.rng() * TAU,
      );
    }
    if (!reducedMotion && kind === 'chest') {
      this.spawnSparkBurst(this.px, this.py + 0.8, this.pz, 14, 1.8, 3.4, 1.5, 0.45, '#ffe066', 1.4);
    }
  }

  // ============================================================================
  // Transient pool simulation step
  // ============================================================================

  private updateTransientPools(dt: number, animTime: number): void {
    // Small per-pool steps so a rarely-taken branch in one pool can't deoptimize the hot spark loop.
    this.updateDomes(dt);
    this.updateDecals(dt);
    this.updatePillars(dt, animTime);
    this.updateRibbons(dt, animTime);
    this.updateSparks(dt);
    this.updateShards(dt);
    this.updateLights(dt);
  }

  /** 1. Explosion domes */
  private updateDomes(dt: number): void {
    for (let i = 0; i < MAX_DOMES; i++) {
      const d = this.domePool[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.duration) {
        d.active = false;
        d.mesh.visible = false;
        continue;
      }
      const p = d.age / d.duration;
      const easeOut = 1.0 - Math.pow(1.0 - p, 3.2);
      const r = d.maxRadius * (0.22 + 0.78 * easeOut);
      d.mesh.scale.set(r, Math.min(2.15, r * (0.70 + p * 0.22)), r);
      d.mat.uniforms.uProgress.value = p;
    }
  }

  /** 2. Ground scorch & rune decals */
  private updateDecals(dt: number): void {
    for (let i = 0; i < MAX_DECALS; i++) {
      const dec = this.decalPool[i];
      if (!dec.active) continue;
      dec.age += dt;
      if (dec.age >= dec.duration) {
        dec.active = false;
        dec.mesh.visible = false;
        continue;
      }
      dec.mat.uniforms.uProgress.value = dec.age / dec.duration;
    }
  }

  /** 3. Light pillars */
  private updatePillars(dt: number, animTime: number): void {
    for (let i = 0; i < MAX_PILLARS; i++) {
      const pil = this.pillarPool[i];
      if (!pil.active) continue;
      pil.age += dt;
      if (pil.age >= pil.duration) {
        pil.active = false;
        pil.mesh.visible = false;
        continue;
      }
      const p = pil.age / pil.duration;
      if (pil.followPlayer) pil.mesh.position.set(this.px, this.py, this.pz);
      const widthEnv = Math.sin(Math.min(1, p * 1.15) * Math.PI * 0.85 + 0.15);
      const r = pil.baseRadius * (0.82 + 0.18 * widthEnv);
      pil.mesh.scale.set(r, pil.height, r);
      pil.mat.uniforms.uProgress.value = p;
      pil.mat.uniforms.uTime.value = animTime;
    }
  }

  /** 4. Transient slash / dash / spiral wind ribbons */
  private updateRibbons(dt: number, animTime: number): void {
    for (let i = 0; i < MAX_TRANSIENT_RIBBONS; i++) {
      const rib = this.ribbonPool[i];
      if (!rib.active) continue;
      rib.age += dt;
      if (rib.age >= rib.duration) {
        rib.active = false;
        rib.mesh.visible = false;
        continue;
      }
      const p = rib.age / rib.duration;
      const s = THREE.MathUtils.lerp(rib.startScale, rib.endScale, 1.0 - Math.pow(1.0 - p, 2.2));
      rib.mesh.scale.setScalar(s);
      if (rib.spin !== 0) rib.mesh.rotation.y += rib.spin * dt;
      rib.mat.uniforms.uTime.value = animTime;
      const u = rib.mat.uniforms;
      u.uOpacity.value = Math.pow(1.0 - p, 1.3) * (this.bossFight ? 0.34 : 1);
      u.uHead.value = this.bossFight ? 0.40 + 0.25*p : -1;
      u.uSweepFocus.value = this.bossFight ? 1 : 0;
    }
  }

  /** 5. Instanced hit sparks */
  private updateSparks(dt: number): void {
    let activeSparkDraws = 0;
    for (let i = this.activeSparks.next(0); i >= 0; i = this.activeSparks.next(i + 1)) {
      const sp = this.sparks[i];
      sp.age += dt;
      if (sp.age >= sp.duration) {
        this.activeSparks.remove(i);
        continue;
      }
      if (sp.age < 0) continue; // delayed beat
      sp.vy += sp.gravity * dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;

      const floorY = getTerrainHeight(sp.x, sp.z) + 0.05;
      if (sp.y < floorY && sp.vy < 0) {
        sp.y = floorY;
        sp.vy = -sp.vy * 0.35;
      }

      const fade = 1.0 - sp.age / sp.duration;
      const curScale = sp.scale * fade;

      this.tmpDir.set(sp.vx, sp.vy, sp.vz);
      if (this.tmpDir.lengthSq() > 0.001) {
        this.tmpDir.normalize();
        this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
      } else {
        this.tmpQuat.identity();
      }

      this.dummyObj.position.set(sp.x, sp.y, sp.z);
      this.dummyObj.scale.set(curScale, curScale * sp.stretch, curScale);
      this.dummyObj.matrix.compose(this.dummyObj.position, this.tmpQuat, this.dummyObj.scale);
      this.sparkMesh.setMatrixAt(activeSparkDraws, this.dummyObj.matrix);
      this.sparkMesh.setColorAt(activeSparkDraws, sp.color);
      activeSparkDraws++;
    }
    commitInstances(this.sparkMesh, activeSparkDraws);
  }

  /** 6. Instanced ceramic pot shards */
  private updateShards(dt: number): void {
    let activeShardDraws = 0, debrisCount = 0;
    for (let i = this.activeShards.next(0); i >= 0; i = this.activeShards.next(i + 1)) {
      const sh = this.potShards[i];
      sh.age += dt;
      if (sh.age >= sh.duration) {
        this.activeShards.remove(i);
        continue;
      }
      sh.vy -= 16.5 * dt;
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.z += sh.vz * dt;
      sh.rx += sh.vrx * dt;
      sh.ry += sh.vry * dt;

      const floorY = getTerrainHeight(sh.x, sh.z) + 0.04;
      if (sh.y < floorY) {
        sh.y = floorY;
        sh.vy = Math.abs(sh.vy) * 0.38;
        sh.vx *= 0.72;
        sh.vz *= 0.72;
      }

      const shrink = 1.0 - smoothstep(0.65, 1.0, sh.age / sh.duration);
      this.dummyObj.position.set(sh.x, sh.y, sh.z);
      this.dummyObj.rotation.set(sh.rx, sh.ry, sh.rz);
      const size = sh.scale * shrink;
      if (sh.kind === 2) {
        const rise = 0.1 + 0.9 * smoothstep(0, 0.12, sh.age);
        this.dummyObj.scale.set(size * 0.36, size * 2.4 * rise, size * 0.42);
      } else if (sh.kind === 3) this.dummyObj.scale.set(size, size * 0.48, size * 1.6);
      else this.dummyObj.scale.setScalar(size);
      this.dummyObj.updateMatrix();
      if (sh.kind !== 0) {
        this.debrisMesh.setMatrixAt(debrisCount, this.dummyObj.matrix);
        const hue = sh.kind === 3 ? C_MALICE : sh.kind === 2
          ? ((i & 1) === 0 ? C_LANCE_GOLD : C_LANCE_CYAN) : C_BOMB_FUSE;
        this.debrisMesh.setColorAt(debrisCount++, hue);
        continue;
      }
      this.potShardMesh.setMatrixAt(activeShardDraws, this.dummyObj.matrix);
      this.potShardMesh.setColorAt(activeShardDraws, this.shardPalette[sh.colorIdx]);
      activeShardDraws++;
    }
    commitInstances(this.debrisMesh, debrisCount);
    commitInstances(this.potShardMesh, activeShardDraws);
  }

  /** 7. Pooled flash PointLights */
  private updateLights(dt: number): void {
    for (let i = 0; i < POOLED_POINT_LIGHTS; i++) {
      const fl = this.lightPool[i];
      if (!fl.active) continue;
      fl.age += dt;
      if (fl.age >= fl.duration) {
        fl.active = false;
        fl.light.intensity = 0;
        continue;
      }
      const p = fl.age / fl.duration;
      fl.light.intensity = fl.peakIntensity * Math.pow(1.0 - p, 1.8);
    }
  }

  // ============================================================================
  // Pool spawners & allocators
  // ============================================================================

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    mat.forceSinglePass = true;
    this.ownedMaterials.push(mat);
    return mat;
  }

  private makeInstanced(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    count: number,
    withColor = false,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (withColor) {
      // Allocate instanceColor up-front so USE_INSTANCING_COLOR is compiled in
      for (let i = 0; i < count; i++) mesh.setColorAt(i, C_WHITE);
      if (mesh.instanceColor) mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.count = 0;
    mesh.visible = false;
    this.root.add(mesh);
    return mesh;
  }

  /** Writes one rune-batch instance using the current dummyObj matrix. */
  private pushRune(
    mode: number,
    param: number,
    phase: number,
    alpha: number,
    color: THREE.Color,
    intensity: number,
  ): void {
    if (this.runeCount >= MAX_RUNES) return;
    const idx = this.runeCount++;
    this.runeMesh.setMatrixAt(idx, this.dummyObj.matrix);
    const rp = (this.runeGeo.getAttribute('iRune') as THREE.InstancedBufferAttribute).array as Float32Array;
    const rc = (this.runeGeo.getAttribute('iRuneColor') as THREE.InstancedBufferAttribute).array as Float32Array;
    const i4 = idx * 4;
    const i3 = idx * 3;
    rp[i4] = mode;
    rp[i4 + 1] = param;
    rp[i4 + 2] = phase;
    rp[i4 + 3] = alpha;
    rc[i3] = color.r * intensity;
    rc[i3 + 1] = color.g * intensity;
    rc[i3 + 2] = color.b * intensity;
  }

  /** Writes one Fresnel glow-shell instance using the current dummyObj matrix. */
  private pushGlow(color: THREE.Color, intensity: number): void {
    if (this.glowCount >= MAX_GLOW_SHELLS) return;
    const idx = this.glowCount++;
    this.glowShellMesh.setMatrixAt(idx, this.dummyObj.matrix);
    _color.copy(color).multiplyScalar(THREE.MathUtils.clamp(intensity, 0, 3.8));
    this.glowShellMesh.setColorAt(idx, _color);
  }

  private allocateSlashProjectileSlot(): SlashProjectileSlot {
    const group = new THREE.Group();
    group.visible = false;

    // Dark contrast backing (normal blend) -> crisp silhouette without bloom
    const backingMat = this.trackMat(createSlashBackingMaterial('#0b2f2b'));
    const backingMesh = new THREE.Mesh(this.slashGeo, backingMat);
    backingMesh.scale.set(1.05, 1, 1.05);
    backingMesh.renderOrder = 7;
    const oppBackingMesh = new THREE.Mesh(this.slashGeo, backingMat);
    oppBackingMesh.scale.set(1.05, 1, 1.05);
    oppBackingMesh.rotation.y = Math.PI;
    oppBackingMesh.renderOrder = 7;

    const primaryMat = this.trackMat(createWindSlashMaterial(this.textures, '#ffffff', '#35f0be', '#148772'));
    const primaryMesh = new THREE.Mesh(this.slashGeo, primaryMat);
    primaryMesh.renderOrder = 8;
    const oppPrimaryMesh = new THREE.Mesh(this.slashGeo, primaryMat);
    oppPrimaryMesh.rotation.y = Math.PI;
    oppPrimaryMesh.renderOrder = 8;

    // Level layering: trailing inner echo + outer whisper arcs
    const echoMat = this.trackMat(createWindSlashMaterial(this.textures, '#e8fff8', '#2fd8b0', '#0f6e5e'));
    const echoMesh = new THREE.Mesh(this.slashGeo, echoMat);
    echoMesh.scale.set(0.82, 1, 0.82);
    echoMesh.position.y = -0.05;
    echoMesh.renderOrder = 8;
    const whisperMesh = new THREE.Mesh(this.slashGeo, echoMat);
    whisperMesh.scale.set(1.14, 1, 1.14);
    whisperMesh.position.y = 0.06;
    whisperMesh.renderOrder = 8;

    // Evolved Tempest Sever counter-banked golden arcs (twin, 360 degrees)
    const secondaryMat = this.trackMat(createWindSlashMaterial(this.textures, '#dcf7c4', '#49cdb9', '#508c70'));
    const secondaryMesh = new THREE.Mesh(this.slashGeo, secondaryMat);
    secondaryMesh.scale.set(1.18, 1.0, 1.12);
    secondaryMesh.rotation.set(0, 0, -0.32);
    secondaryMesh.position.y = 0.08;
    secondaryMesh.renderOrder = 8;
    const oppSecondaryMesh = new THREE.Mesh(this.slashGeo, secondaryMat);
    oppSecondaryMesh.scale.set(1.18, 1.0, 1.12);
    oppSecondaryMesh.rotation.set(0, Math.PI, 0.32);
    oppSecondaryMesh.position.y = 0.08;
    oppSecondaryMesh.renderOrder = 8;

    group.add(backingMesh, oppBackingMesh, primaryMesh, oppPrimaryMesh, echoMesh, whisperMesh, secondaryMesh, oppSecondaryMesh);
    this.shapes.add(group);
    const slot: SlashProjectileSlot = {
      group, backingMesh, oppBackingMesh, backingMat, primaryMesh, oppPrimaryMesh, primaryMat,
      echoMesh, whisperMesh, echoMat, secondaryMesh, oppSecondaryMesh, secondaryMat,
      lastId: -1, lastAngle: 0, sweepSign: 0,
    };
    this.slashProjPool.push(slot);
    return slot;
  }

  private allocateCycloneProjectileSlot(): CycloneProjectileSlot {
    const group = new THREE.Group();
    group.visible = false;

    const outerRibbon = new THREE.Mesh(this.cycloneOuterGeo, this.cycloneOuterMat);
    outerRibbon.renderOrder = 8;
    const innerRibbon = new THREE.Mesh(this.cycloneInnerGeo, this.cycloneInnerMat);
    innerRibbon.renderOrder = 8;

    const wallMat = this.trackMat(createGustWallMaterial('#5cf5d0', '#ffffff', this.textures, this.depth));
    const wallMesh = new THREE.Mesh(this.gustWallGeo, wallMat);
    wallMesh.renderOrder = 8;
    const innerWallMat = this.trackMat(createGustWallMaterial('#5cf5d0', '#eafff8', this.textures, this.depth));
    const innerWallMesh = new THREE.Mesh(this.gustWallGeo, innerWallMat);
    innerWallMesh.renderOrder = 8;

    group.add(outerRibbon, innerRibbon, wallMesh, innerWallMesh);
    this.shapes.add(group);

    const slot: CycloneProjectileSlot = { group, outerRibbon, innerRibbon, wallMesh, wallMat, innerWallMesh, innerWallMat };
    this.cycloneProjPool.push(slot);
    return slot;
  }

  private spawnExplosionDome(
    x: number,
    y: number,
    z: number,
    maxRadius: number,
    duration: number,
    hotHex: string,
    midHex: string,
    darkHex: string,
    hotBoost = 1,
  ): void {
    const slot = this.domePool[this.domeCursor];
    this.domeCursor = (this.domeCursor + 1) % MAX_DOMES;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.maxRadius = maxRadius;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y - 0.08, z);
    slot.mesh.rotation.y = this.rng() * TAU;
    slot.mesh.scale.setScalar(maxRadius * 0.22);

    const u = slot.mat.uniforms;
    setHexColor(u.uHotColor.value as THREE.Color, hotHex);
    setHexColor(u.uMidColor.value as THREE.Color, midHex);
    setHexColor(u.uDarkColor.value as THREE.Color, darkHex);
    u.uProgress.value = 0;
    u.uSeed.value = this.rng() * 100;
    u.uHotBoost.value = hotBoost;
  }

  private spawnShockRing(
    x: number,
    z: number,
    startRadius: number,
    endRadius: number,
    duration: number,
    colorHex: string,
    followPlayer = false,
    yOffset = 0.04,
    riseSpeed = 0,
    style = RS_SHOCK,
    intensity = 1.2,
    delay = 0,
  ): void {
    this.rings.spawn(x, z, startRadius, endRadius, duration, colorHex, followPlayer, yOffset, riseSpeed, style, intensity, delay, this.rng() * TAU);
  }

  private spawnGroundDecal(
    x: number,
    z: number,
    radius: number,
    duration: number,
    isRune: boolean,
    colorHex: string,
    glowHex: string,
    intensity = 1,
  ): GroundDecalSlot {
    const slot = this.decalPool[this.decalCursor];
    this.decalCursor = (this.decalCursor + 1) % MAX_DECALS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, getTerrainHeight(x, z) + 0.03, z);
    slot.mesh.rotation.y = this.rng() * TAU;
    slot.mesh.scale.set(radius, 1, radius);
    const u = slot.mat.uniforms;
    u.uIsRune.value = isRune ? (this.bossFight ? 2 : 1) : 0;
    setHexColor(u.uColor.value as THREE.Color, colorHex);
    setHexColor(u.uGlowColor.value as THREE.Color, glowHex);
    u.uProgress.value = 0;
    u.uIntensity.value = intensity;
    return slot;
  }

  private spawnLightPillar(
    x: number,
    y: number,
    z: number,
    baseRadius: number,
    height: number,
    duration: number,
    colorHex: string,
    coreHex: string,
    followPlayer: boolean,
    intensity = 1,
  ): void {
    const slot = this.pillarPool[this.pillarCursor];
    this.pillarCursor = (this.pillarCursor + 1) % MAX_PILLARS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    // Arrival and victory helices stay within the playable space even on portrait cameras.
    slot.baseRadius = Math.min(1.30, baseRadius);
    slot.height = Math.min(5.2, height);
    slot.followPlayer = followPlayer;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.scale.set(slot.baseRadius * 0.25, slot.height, slot.baseRadius * 0.25);
    const u = slot.mat.uniforms;
    setHexColor(u.uColor.value as THREE.Color, colorHex);
    setHexColor(u.uCoreColor.value as THREE.Color, coreHex);
    u.uProgress.value = 0;
    u.uIntensity.value = intensity;
  }

  private spawnTransientRibbon(
    x: number,
    y: number,
    z: number,
    yaw: number,
    duration: number,
    startScale: number,
    endScale: number,
    coreHex: string,
    bodyHex: string,
    rimHex: string,
    intensity = 1,
  ): TransientRibbonSlot {
    const slot = this.ribbonPool[this.ribbonCursor];
    this.ribbonCursor = (this.ribbonCursor + 1) % MAX_TRANSIENT_RIBBONS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration * 0.70;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.spin = 0;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.rotation.set(0, yaw, (this.rng() - 0.5) * 0.35);
    slot.mesh.scale.setScalar(startScale);

    const u = slot.mat.uniforms;
    setHexColor(u.uCoreColor.value as THREE.Color, coreHex);
    setHexColor(u.uBodyColor.value as THREE.Color, bodyHex);
    setHexColor(u.uRimColor.value as THREE.Color, rimHex);
    u.uOpacity.value = 1.0;
    u.uIntensity.value = intensity;
    u.uFill.value = 0.85;
    u.uHead.value = -1;
    return slot;
  }

  private spawnSparkBurst(
    x: number,
    y: number,
    z: number,
    count: number,
    horizSpeed: number,
    upSpeed: number,
    gravity: number,
    duration: number,
    colorHex: string,
    stretch: number,
    delay = 0,
    direction?: number,
  ): void {
    setHexColor(this.tmpColor, colorHex);
    for (let i = 0; i < count; i++) {
      const sp = this.sparks[this.sparkCursor];
      this.activeSparks.add(this.sparkCursor);
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;

      const ang = direction === undefined ? this.rng() * TAU : direction + (this.rng() - 0.5) * 1.65;
      const spd = horizSpeed * (0.35 + this.rng() * 0.85);
      sp.age = -delay;
      sp.duration = duration * (0.75 + this.rng() * 0.45);
      sp.x = x + (this.rng() - 0.5) * 0.25;
      sp.y = y + (this.rng() - 0.5) * 0.2;
      sp.z = z + (this.rng() - 0.5) * 0.25;
      sp.vx = Math.cos(ang) * spd;
      sp.vy = upSpeed * (0.5 + this.rng() * 0.8);
      sp.vz = Math.sin(ang) * spd;
      sp.gravity = gravity;
      sp.scale = 0.75 + this.rng() * 0.75;
      sp.stretch = stretch;
      sp.color.copy(this.tmpColor);
    }
  }

  private spawnFragments(x: number, y: number, z: number, radius: number, kind: number, count: number): void {
    const phase = this.rng() * TAU;
    for (let i = 0; i < count; i++) {
      const sh = this.potShards[this.shardCursor];
      this.activeShards.add(this.shardCursor);
      this.shardCursor = (this.shardCursor + 1) % MAX_POT_SHARDS;
      const a = phase + (i + this.rng() * 0.44) * TAU / count;
      const ca = Math.cos(a), sa = Math.sin(a);
      const radial = radius * (kind === 3 ? 0.64 : 0.2 + 0.19 * this.rng());
      const speed = (kind === 2 ? 0.65 : kind === 3 ? 2.9 : 4.1) * (0.75 + this.rng() * 0.65);
      sh.kind = kind;
      sh.age = 0;
      sh.duration = 0.75 + 0.36 * this.rng();
      sh.x = x + ca * radial;
      sh.z = z + sa * radial;
      sh.y = Math.max(y, getTerrainHeight(sh.x, sh.z)) + 0.13;
      sh.vx = ca * speed;
      sh.vz = sa * speed;
      sh.vy = (kind === 2 ? 3.2 : 5) + this.rng() * 2;
      sh.scale = (kind === 2 ? 1.05 : kind === 3 ? 0.85 : 0.37) * (0.7 + this.rng() * 0.66);
      sh.rx = kind === 2 ? sa * 0.34 : this.rng();
      sh.ry = -a;
      sh.rz = kind === 2 ? -ca * 0.34 : this.rng() * 0.35;
      sh.vrx = kind === 2 ? 0 : (this.rng() - 0.5) * 8;
      sh.vry = kind === 2 ? 0.6 : this.rng() * 6;
    }
  }

  private spawnPotShard(x: number, y: number, z: number): void {
    const sh = this.potShards[this.shardCursor];
    this.activeShards.add(this.shardCursor);
    this.shardCursor = (this.shardCursor + 1) % MAX_POT_SHARDS;

    const ang = this.rng() * TAU;
    const spd = 2.4 + this.rng() * 3.8;
    sh.kind = 0;
    sh.age = 0;
    sh.duration = 0.65 + this.rng() * 0.35;
    sh.x = x + Math.cos(ang) * 0.2;
    sh.y = y + this.rng() * 0.3;
    sh.z = z + Math.sin(ang) * 0.2;
    sh.vx = Math.cos(ang) * spd;
    sh.vy = 3.2 + this.rng() * 3.5;
    sh.vz = Math.sin(ang) * spd;
    sh.rx = this.rng() * TAU;
    sh.ry = this.rng() * TAU;
    sh.rz = this.rng() * TAU;
    sh.vrx = (this.rng() - 0.5) * 14.0;
    sh.vry = (this.rng() - 0.5) * 14.0;
    sh.scale = 0.85 + this.rng() * 0.55;
  }

  private spawnFlashLight(
    x: number,
    y: number,
    z: number,
    colorHex: string,
    peakIntensity: number,
    duration: number,
  ): void {
    if (this.compactViewport?.matches) this.lightCursor = 0;
    const slot = this.lightPool[this.lightCursor];
    this.lightCursor = (this.lightCursor + 1) % POOLED_POINT_LIGHTS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.peakIntensity = peakIntensity;
    setHexColor(slot.light.color, colorHex);
    slot.light.position.set(x, y, z);
    slot.light.intensity = peakIntensity;
    slot.light.visible = true;
  }

  private getWeaponSparkColor(weaponId: WeaponId, crit: boolean): string {
    if (crit) return '#fff08a';
    switch (weaponId) {
      case 'gale_blade':
      case 'gale_pulse':
        return '#58ffdc';
      case 'rune_boomerang':
      case 'spirit_orbs':
        return '#4cf2ff';
      case 'ember_bombs':
        return '#ff8b38';
      case 'skyfall_arrows':
        return '#ffe26a';
    }
  }

  private getPickupSparkColor(kind: PickupKind): string {
    switch (kind) {
      case 'xp_small':
        return '#6ff7ff';
      case 'xp_medium':
        return '#4cc2ff';
      case 'xp_large':
      case 'chest':
        return '#ffe066';
      case 'heart':
        return '#ff5277';
      case 'magnet':
        return '#4ef7e8';
    }
  }
}
