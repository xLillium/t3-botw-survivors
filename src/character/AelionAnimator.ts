import * as THREE from 'three';
import type { HeroAnimState } from '../types/contracts';
import type { AelionRig } from './AelionRig';
import type { HeroExpression } from './HeroTextures';
import { createSeededRandom } from '../utils/random';

export interface HeroMotionInput {
  speed: number; // world units/sec (0 = idle, ~3 = walk, ~7+ = run)
  maxSpeed: number;
  facingAngle: number; // radians
  isDashing: boolean;
  dashProgress: number; // 0..1
  hurtTimer: number;
  animState: HeroAnimState;
  attackSequence: number;
  attackKind: 'slash_left' | 'slash_right' | 'spin_attack' | 'cast';
  /** Optional explicit preview clip override (used in Hero Studio Showcase!) */
  forcedClip?: ShowcaseClipId | null;
  forcedClipTime?: number;
  reducedMotion?: boolean;
  lowQuality?: boolean;
  windDirX?: number;
  windDirZ?: number;
  windStrength?: number;
  windGust?: number;
  threatBearing?: number | null;
  threatUrgency?: number;
  /**
   * Hero Studio only (0..1): bust-portrait action stance layered over the idle clip — torso in a
   * heroic 3/4 twist with the glowing Relic Blade carried diagonally up through the frame.
   */
  portraitPose?: number;
  /**
   * Hero Studio only (0..1): fierce focused brows and narrowed lids on the idle clip (face and
   * bust close-ups), without the bust stance.
   */
  portraitFocus?: number;
}

export type ShowcaseClipId =
  | 'idle'
  | 'walk'
  | 'run'
  | 'sprint_turn'
  | 'dash'
  | 'slash_left'
  | 'slash_right'
  | 'spin_attack'
  | 'cast'
  | 'hurt'
  | 'levelup'
  | 'victory'
  | 'defeat';

interface Vec3Triple {
  x: number;
  y: number;
  z: number;
}

interface HeroPose {
  scale: Vec3Triple;
  pelvisPos: Vec3Triple;
  pelvisRot: Vec3Triple;
  spineLower: Vec3Triple;
  spineUpper: Vec3Triple;
  neck: Vec3Triple;
  head: Vec3Triple;
  upperArmL: Vec3Triple;
  forearmL: Vec3Triple;
  handL: Vec3Triple;
  upperArmR: Vec3Triple;
  forearmR: Vec3Triple;
  handR: Vec3Triple;
  hipL: Vec3Triple;
  shinL: Vec3Triple;
  footL: Vec3Triple;
  hipR: Vec3Triple;
  shinR: Vec3Triple;
  footR: Vec3Triple;
}

/** Bust portrait stance targets (radians, bone-local XYZ Euler). */
const PORTRAIT = {
  /** Upper torso twisted hard into the guard so the right (sword) shoulder leads at the lens. */
  chestYaw: 0.56,
  /** Forward lean and side drop of the leading shoulder: a diagonal action line, not an upright chest. */
  chestLean: 0.12,
  chestTilt: 0.13,
  /** Neck + head counter-turn back over the leading shoulder, tipped into the action line. */
  neckYaw: -0.3,
  headYaw: -0.6,
  headTilt: 0.11,
  headPitch: 0.04,
  /** Both irises cut toward the camera-left focus point (eye yaw/pitch input, -0.75..0.75). */
  gazeX: -0.62,
  gazeY: 0.06,
  uaR: [-0.3, 0.3, -0.55] as const,
  faR: [-0.8, 0.0, 0.0] as const,
  hR: [-0.6, 0.5, -0.6] as const,
} as const;

function mixPoseRotation(v: Vec3Triple, x: number, y: number, z: number, w: number): void {
  v.x += (x - v.x) * w;
  v.y += (y - v.y) * w;
  v.z += (z - v.z) * w;
}

function zero3(): Vec3Triple {
  return { x: 0, y: 0, z: 0 };
}

function createEmptyPose(): HeroPose {
  return {
    scale: { x: 1, y: 1, z: 1 },
    pelvisPos: { x: 0, y: 0.92, z: 0 },
    pelvisRot: zero3(),
    spineLower: zero3(),
    spineUpper: zero3(),
    neck: zero3(),
    head: zero3(),
    upperArmL: zero3(),
    forearmL: zero3(),
    handL: zero3(),
    upperArmR: zero3(),
    forearmR: zero3(),
    handR: zero3(),
    hipL: zero3(),
    shinL: zero3(),
    footL: zero3(),
    hipR: zero3(),
    shinR: zero3(),
    footR: zero3(),
  };
}

// Hoisted so resetPose() never allocates a key array per frame.
const ROTATION_KEYS = [
  'pelvisRot',
  'spineLower',
  'spineUpper',
  'neck',
  'head',
  'upperArmL',
  'forearmL',
  'handL',
  'upperArmR',
  'forearmR',
  'handR',
  'hipL',
  'shinL',
  'footL',
  'hipR',
  'shinR',
  'footR',
] as const;

function resetPose(p: HeroPose): void {
  p.scale.x = 1;
  p.scale.y = 1;
  p.scale.z = 1;
  p.pelvisPos.x = 0;
  p.pelvisPos.y = 0.92;
  p.pelvisPos.z = 0;
  for (let i = 0; i < ROTATION_KEYS.length; i++) {
    const v = p[ROTATION_KEYS[i]];
    v.x = 0;
    v.y = 0;
    v.z = 0;
  }
}

interface ShowcaseClipResult {
  expression: HeroExpression;
  bladeGlow: number;
  trailEmitting: boolean;
  compassBoost: number;
  blendRate: number;
  spinWhip: number;
}

function lerp3(out: Vec3Triple, target: Vec3Triple, alpha: number): void {
  out.x += (target.x - out.x) * alpha;
  out.y += (target.y - out.y) * alpha;
  out.z += (target.z - out.z) * alpha;
}

function easeOutCubic(t: number): number {
  const u = 1 - Math.min(1, Math.max(0, t));
  return 1 - u * u * u;
}

function easeInOutQuad(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** One axis of a non-uniform (centripetal) Catmull-Rom segment, identical to three's CubicPoly. */
function centripetalAxis(
  x0: number,
  x1: number,
  x2: number,
  x3: number,
  dt0: number,
  dt1: number,
  dt2: number,
  t: number,
): number {
  const t1 = ((x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1) * dt1;
  const t2 = ((x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2) * dt1;
  const c2 = -3 * x1 + 3 * x2 - 2 * t1 - t2;
  const c3 = 2 * x1 - 2 * x2 + t1 + t2;
  const tt = t * t;
  return x1 + t1 * t + c2 * tt + c3 * tt * t;
}

/**
 * Zero-allocation centripetal Catmull-Rom sample (same maths as
 * THREE.CatmullRomCurve3(points, false, 'centripetal').getPoint(u)), writing into `out`.
 * `scratchA` / `scratchB` hold the mirrored phantom end points.
 */
function sampleCentripetalInto(
  out: THREE.Vector3,
  pts: readonly THREE.Vector3[],
  u: number,
  scratchA: THREE.Vector3,
  scratchB: THREE.Vector3,
): THREE.Vector3 {
  const l = pts.length;
  if (l < 2) return out.copy(pts[0]);
  const p = (l - 1) * clamp(u, 0, 1);
  let seg = Math.floor(p);
  let w = p - seg;
  if (seg >= l - 1) {
    seg = l - 2;
    w = 1;
  }
  const p1 = pts[seg];
  const p2 = pts[seg + 1];
  const p0 = seg > 0 ? pts[seg - 1] : scratchA.subVectors(p1, p2).add(p1);
  const p3 = seg + 2 < l ? pts[seg + 2] : scratchB.subVectors(p2, p1).add(p2);

  let dt0 = Math.pow(p0.distanceToSquared(p1), 0.25);
  let dt1 = Math.pow(p1.distanceToSquared(p2), 0.25);
  let dt2 = Math.pow(p2.distanceToSquared(p3), 0.25);
  if (dt1 < 1e-4) dt1 = 1.0;
  if (dt0 < 1e-4) dt0 = dt1;
  if (dt2 < 1e-4) dt2 = dt1;

  return out.set(
    centripetalAxis(p0.x, p1.x, p2.x, p3.x, dt0, dt1, dt2, w),
    centripetalAxis(p0.y, p1.y, p2.y, p3.y, dt0, dt1, dt2, w),
    centripetalAxis(p0.z, p1.z, p2.z, p3.z, dt0, dt1, dt2, w),
  );
}

/**
 * Dynamic world-space blade smear ribbon attached to Aelion's Runic Wind-Blade.
 * Centripetal Catmull-Rom subdivision (inline, zero per-frame allocation) paints a
 * calligraphic 3-value wind crescent: deep teal-ink trailing rim -> saturated turquoise
 * body -> razor white-cyan leading edge (the only HDR part, so only the tip blooms).
 */
class BladeTrailRibbon {
  readonly mesh: THREE.Mesh;
  private readonly rawSamples = 8;
  private readonly renderSamples = 28;
  private readonly tipHistory: THREE.Vector3[] = [];
  private readonly baseHistory: THREE.Vector3[] = [];
  private readonly positions: Float32Array;
  private readonly geometry: THREE.BufferGeometry;
  private readonly positionAttr: THREE.BufferAttribute;
  private readonly material: THREE.ShaderMaterial;
  private readonly tmpTipPt = new THREE.Vector3();
  private readonly tmpBasePt = new THREE.Vector3();
  private readonly tmpPhantomA = new THREE.Vector3();
  private readonly tmpPhantomB = new THREE.Vector3();
  private activeStrength = 0;

  constructor() {
    for (let i = 0; i < this.rawSamples; i++) {
      this.tipHistory.push(new THREE.Vector3());
      this.baseHistory.push(new THREE.Vector3());
    }
    this.positions = new Float32Array(this.renderSamples * 2 * 3);
    // Static (edge, along) coordinates: edge 0 = inner trailing rim, 1 = outer leading edge;
    // along 0 = head at the blade, 1 = oldest tail sample.
    const edgeU = new Float32Array(this.renderSamples * 2 * 2);
    const indices: number[] = [];
    for (let i = 0; i < this.renderSamples; i++) {
      const u = i / (this.renderSamples - 1);
      edgeU[i * 4 + 0] = 0;
      edgeU[i * 4 + 1] = u;
      edgeU[i * 4 + 2] = 1;
      edgeU[i * 4 + 3] = u;
      if (i < this.renderSamples - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    this.geometry = new THREE.BufferGeometry();
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positionAttr);
    this.geometry.setAttribute('aEdgeU', new THREE.BufferAttribute(edgeU, 2));
    this.geometry.setIndex(indices);

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
      uniforms: {
        uInk: { value: new THREE.Color('#0D3A3C') },
        uBody: { value: new THREE.Color('#1FD6C2') },
        uEdge: { value: new THREE.Color('#E8FFFD') },
        uEdgeHdr: { value: 1.45 },
        uOpacity: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aEdgeU;
        varying vec2 vEdgeU;
        void main() {
          vEdgeU = aEdgeU;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uInk;
        uniform vec3 uBody;
        uniform vec3 uEdge;
        uniform float uEdgeHdr;
        uniform float uOpacity;
        varying vec2 vEdgeU;
        void main() {
          float e = clamp(vEdgeU.x, 0.0, 1.0);
          float u = clamp(vEdgeU.y, 0.0, 1.0);
          // Tapered calligraphic stroke: soft lead-in at the blade, long brush decay to the tail.
          float head = smoothstep(0.0, 0.07, u);
          float tail = pow(max(0.0001, 1.0 - u), 1.6);
          // Leading band is widest at the head and thins to a hairline toward the tail.
          float leadW = mix(0.17, 0.045, u);
          float lead = smoothstep(1.0 - leadW - 0.05, 1.0 - leadW * 0.3, e);
          float body = smoothstep(0.16, 0.44, e);
          // Dry-brush streaks so the smear reads painted, not plastic.
          float streak = 0.86 + 0.14 * sin(e * 41.0 + u * 7.0);
          vec3 col = mix(uInk, uBody * streak, body);
          // HDR only on the razor edge near the head; the tail edge stays LDR.
          float hot = head * (1.0 - smoothstep(0.12, 0.55, u));
          vec3 edgeCol = uEdge * mix(0.95, uEdgeHdr, hot);
          col = mix(col, edgeCol, lead * (1.0 - u * 0.75));
          float inkFeather = smoothstep(0.0, 0.10, e);
          float alpha = uOpacity * head * tail * mix(0.6, 1.0, body) * inkFeather;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
  }

  reset(tip: THREE.Vector3, base: THREE.Vector3): void {
    for (let i = 0; i < this.rawSamples; i++) {
      this.tipHistory[i].copy(tip);
      this.baseHistory[i].copy(base);
    }
    this.activeStrength = 0;
    this.material.uniforms.uOpacity.value = 0;
  }

  sample(tip: THREE.Vector3, base: THREE.Vector3, emitting: boolean, dt: number): void {
    for (let i = this.rawSamples - 1; i > 0; i--) {
      this.tipHistory[i].copy(this.tipHistory[i - 1]);
      this.baseHistory[i].copy(this.baseHistory[i - 1]);
    }
    this.tipHistory[0].copy(tip);
    this.baseHistory[0].copy(base);

    const target = emitting ? 0.92 : 0;
    const rate = emitting ? 28 : 16;
    this.activeStrength += (target - this.activeStrength) * (1 - Math.exp(-rate * dt));
    this.material.uniforms.uOpacity.value = this.activeStrength;

    if (this.activeStrength < 0.005) return;

    const tp = this.tmpTipPt;
    const b = this.tmpBasePt;
    for (let i = 0; i < this.renderSamples; i++) {
      const u = i / (this.renderSamples - 1);
      sampleCentripetalInto(b, this.baseHistory, u, this.tmpPhantomA, this.tmpPhantomB);
      sampleCentripetalInto(tp, this.tipHistory, u, this.tmpPhantomA, this.tmpPhantomB);
      // Taper inner edge toward tip at the tail end so the smear ends in a sharp crescent!
      b.lerp(tp, 0.28 + u * 0.52);

      const idx = i * 6;
      this.positions[idx + 0] = b.x;
      this.positions[idx + 1] = b.y;
      this.positions[idx + 2] = b.z;
      this.positions[idx + 3] = tp.x;
      this.positions[idx + 4] = tp.y;
      this.positions[idx + 5] = tp.z;
    }

    this.positionAttr.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

class DashSpring {
  position = 0;
  velocity = 0;

  reset(): void {
    this.position = this.velocity = 0;
  }

  update(dt: number, target: number, frequency: number, released: boolean, calm: boolean): void {
    if (released && !calm) this.velocity -= frequency * 0.62;
    // Short substeps keep the damping stable through a 20 fps frame.
    const steps = Math.ceil(dt * 120);
    const h = dt / steps;
    const damping = (calm ? 2.2 : 0.82) * frequency;
    for (let i = 0; i < steps; i++) {
      this.velocity += ((target - this.position) * frequency * frequency - damping * this.velocity) * h;
      this.position += this.velocity * h;
    }
  }
}

export class AelionAnimator {
  readonly bladeTrail = new BladeTrailRibbon();

  private readonly currentPose = createEmptyPose();
  private readonly targetPose = createEmptyPose();

  private gaitPhase = 0;
  private idleTime = 0;
  private smoothSpeed = 0;
  private prevFacing = 0;
  private smoothTurnRate = 0;

  // One-shot action layer state
  private lastAttackSeq = -1;
  private activeAction: 'none' | 'slash_left' | 'slash_right' | 'spin_attack' | 'cast' | 'levelup' = 'none';
  private actionTime = 0;
  private actionDuration = 0.45;

  // Blinking & gaze soul state
  private blinkTimer = 2.4;
  private blinkProgress = 0;
  private doubleBlinkQueued = false;
  private gazeX = 0;
  private gazeY = 0;
  private seed = 0x41454c;
  private random = createSeededRandom(this.seed);
  private earDelay = 2.8 + this.random() * 2.7;
  private earAge = 1;
  private earSide = 0;
  private hitEarAge = 1;
  private lastHurt = 0;
  private glanceHold = 0;
  private glanceRest = 0;
  private glanceYaw = 0;
  private glanceBearing = 0;
  private lastUrgency = 0;
  private footstep: 'left' | 'right' | null = null;
  private lastClip?: ShowcaseClipId;
  private lastClipTime = 0;
  private wasDashing = false;
  private windSide = 0;
  private windForward = 0;
  private readonly scarfWhip = new DashSpring();
  private readonly ponyWhip = new DashSpring();
  private readonly ahogeWhip = new DashSpring();

  // Secondary physics springs (6-node chains driving silky continuous ribbons!)
  private scarfAnglesA = [0, 0, 0, 0, 0, 0];
  private scarfPitchA = [0, 0, 0, 0, 0, 0];
  private scarfAnglesB = [0, 0, 0, 0, 0, 0];
  private scarfPitchB = [0, 0, 0, 0, 0, 0];
  private scarfPitchVelA = [0, 0, 0, 0, 0, 0];
  private scarfSwayVelA = [0, 0, 0, 0, 0, 0];
  private scarfPitchVelB = [0, 0, 0, 0, 0, 0];
  private scarfSwayVelB = [0, 0, 0, 0, 0, 0];
  private scarfPrimed = false;
  private readonly clothQ = new THREE.Quaternion();
  private readonly clothQInv = new THREE.Quaternion();
  private readonly clothAccum = new THREE.Quaternion();
  private readonly clothRootQ = new THREE.Quaternion();
  private readonly clothTmpQ = new THREE.Quaternion();
  private readonly clothPos = new THREE.Vector3();
  private readonly clothScale = new THREE.Vector3();
  private readonly clothDir = new THREE.Vector3();
  private readonly clothGravity = new THREE.Vector3();
  private readonly clothDown = new THREE.Vector3(0, -1, 0);
  private ponyPitch = [0, 0, 0];
  private ponyYaw = [0, 0, 0];
  private compassRoll = 0;
  private compassPitch = 0;
  private compassRollVel = 0;
  private compassPitchVel = 0;
  private prevPelvisY = 0.92;

  private readonly tmpTip = new THREE.Vector3();
  private readonly tmpBase = new THREE.Vector3();
  private trailInitialized = false;

  // Reusable showcase clip result (no per-frame object literals).
  private readonly clipOut: ShowcaseClipResult = {
    expression: 'cheerful',
    bladeGlow: 0,
    trailEmitting: false,
    compassBoost: 0,
    blendRate: 12,
    spinWhip: 0,
  };

  // Character <-> VFX reactive coupling.
  // windImpulse > 0 whips scarf/ponytail outward (blasts, slashes); < 0 pulls them inward (suction).
  private windImpulse = 0;
  private windWhipPhase = 0;
  private castFlashHex = 0x000000;
  private castFlashIntensity = 0;
  private castFlashDuration = 0;
  private castFlashTime = 0;
  private portraitWeight = 0;
  private portraitFocus = 0;
  private snapNextPose = false;

  constructor(private readonly rig: AelionRig) {
    // Initialize pose cleanly at standing idle
    this.evaluateIdle(this.currentPose, 0);
    this.applyPoseToBones(this.currentPose);
  }

  /** Jump straight to the next target pose (no easing) — used when a camera preset snaps. */
  snapPose(): void {
    this.snapNextPose = true;
  }

  setSeed(seed: number): void {
    this.seed = seed >>> 0;
    this.reset();
  }

  consumeFootstep(): 'left' | 'right' | null {
    const contact = this.footstep;
    this.footstep = null;
    return contact;
  }

  reset(): void {
    this.random = createSeededRandom(this.seed);
    this.earDelay = 2.8 + this.random() * 2.7;
    this.earAge = this.hitEarAge = 1;
    this.lastHurt = this.glanceHold = this.glanceRest = this.glanceYaw = this.lastUrgency = 0;
    this.footstep = null;
    this.wasDashing = false;
    this.lastClip = undefined;
    this.windSide = this.windForward = 0;
    this.scarfWhip.reset();
    this.ponyWhip.reset();
    this.ahogeWhip.reset();
    this.scarfAnglesA.fill(0);
    this.scarfAnglesB.fill(0);
    this.scarfPitchA.fill(0);
    this.scarfPitchB.fill(0);
    this.scarfPitchVelA.fill(0);
    this.scarfSwayVelA.fill(0);
    this.scarfPitchVelB.fill(0);
    this.scarfSwayVelB.fill(0);
    this.scarfPrimed = false;
    this.ponyPitch.fill(0);
    this.ponyYaw.fill(0);
    this.prevFacing = this.compassRoll = this.compassPitch = 0;
    this.compassRollVel = this.compassPitchVel = 0;
    this.prevPelvisY = 0.92;
    this.blinkTimer = 2.4;
    this.blinkProgress = this.gazeX = this.gazeY = 0;
    this.doubleBlinkQueued = false;
    resetPose(this.currentPose);
    this.evaluateIdle(this.currentPose, 0);
    this.gaitPhase = 0;
    this.idleTime = 0;
    this.smoothSpeed = 0;
    this.smoothTurnRate = 0;
    this.lastAttackSeq = -1;
    this.activeAction = 'none';
    this.actionTime = 0;
    this.trailInitialized = false;
    this.clearReactiveCoupling();
    this.rig.setSwordDrawn(true);
    this.rig.setEmissiveOverlay(0x000000, 0);
  }

  triggerLevelUp(): void {
    this.activeAction = 'levelup';
    this.actionTime = 0;
    this.actionDuration = 0.85;
  }

  /**
   * Injects a decaying wind impulse into the scarf / ponytail / tunic / compass springs.
   * `inward = true` (e.g. Gale Pulse suction) briefly pulls the cloth in toward Aelion;
   * otherwise (explosions, slashes) the terracotta scarf and ponytail whip outward.
   * Strength is clamped to 0..1.6 and the strongest live impulse wins.
   */
  triggerWindImpulse(strength: number, inward = false): void {
    if (!Number.isFinite(strength) || strength <= 0) return;
    const s = clamp(strength, 0, 1.6);
    if (inward) {
      this.windImpulse = Math.max(-1.6, Math.min(this.windImpulse, -s));
    } else {
      this.windImpulse = Math.min(1.6, Math.max(this.windImpulse, s));
    }
  }

  /**
   * Brief reactive emissive rim pulse on Aelion's body, seating him into his own relic casts.
   * Fast ~35 ms attack, quadratic decay over `duration` seconds. Hurt flash and level-up
   * glow take priority; a weaker flash never cuts a stronger one short.
   */
  triggerCastRimFlash(hexColor: number, intensity: number, duration = 0.24): void {
    if (!Number.isFinite(intensity) || intensity <= 0) return;
    const level = clamp(intensity, 0, 0.65);
    const remaining = this.castFlashLevel();
    if (level < remaining) return;
    this.castFlashHex = (Number.isFinite(hexColor) ? hexColor : 0xffffff) & 0xffffff;
    this.castFlashIntensity = level;
    this.castFlashDuration = clamp(Number.isFinite(duration) ? duration : 0.24, 0.06, 1.2);
    // Continue from the current brightness instead of dipping back through the attack ramp.
    this.castFlashTime = remaining > 0 ? 0.035 * clamp(remaining / level, 0, 1) : 0;
  }

  private castFlashLevel(): number {
    if (this.castFlashIntensity <= 0 || this.castFlashTime >= this.castFlashDuration) return 0;
    const u = clamp(this.castFlashTime / Math.max(1e-4, this.castFlashDuration), 0, 1);
    const attack = clamp(this.castFlashTime / 0.035, 0, 1);
    const decay = (1 - u) * (1 - u);
    return this.castFlashIntensity * attack * decay;
  }

  private clearReactiveCoupling(): void {
    this.windImpulse = 0;
    this.windWhipPhase = 0;
    this.castFlashIntensity = 0;
    this.castFlashDuration = 0;
    this.castFlashTime = 0;
  }

  update(dt: number, elapsed: number, input: HeroMotionInput): void {
    const safeDt = clamp(dt, 0.0001, 0.05);
    this.footstep = null;
    if (input.reducedMotion) {
      this.lastClip = undefined;
      if (this.castFlashIntensity > 0) this.rig.setEmissiveOverlay(0x000000, 0);
      this.clearReactiveCoupling();
      resetPose(this.targetPose);
      this.evaluateIdle(this.targetPose, 0.4);
      this.applyPoseToBones(this.targetPose);
      this.updateSecondaryPhysics(safeDt, 0, 0, 0, 0, input);
      this.glanceYaw = this.glanceHold = this.glanceRest = 0;
      this.rig.updateScarfRibbons();
      this.rig.setFaceExpression('cheerful', 0, 0, 0);
      this.sampleBladeMarkers();
      this.bladeTrail.reset(this.tmpTip, this.tmpBase);
      return;
    }

    // Track turning rate for athletic banking & scarf whip!
    const dAngle = angleDiff(input.facingAngle, this.prevFacing);
    this.prevFacing = input.facingAngle;
    const rawTurnRate = clamp(dAngle / safeDt, -10, 10);
    this.smoothTurnRate += (rawTurnRate - this.smoothTurnRate) * (1 - Math.exp(-10 * safeDt));

    // Handle explicit showcase clip override vs live gameplay state
    let expression: HeroExpression = 'cheerful';
    let bladeGlow = 0;
    let trailEmitting = false;
    let compassBoost = 0;
    let blendRate = 14;
    let spinWhip = 0;

    resetPose(this.targetPose);

    this.portraitWeight = input.forcedClip === 'idle' ? clamp(input.portraitPose ?? 0, 0, 1) : 0;
    this.portraitFocus = input.forcedClip === 'idle'
      ? Math.max(this.portraitWeight, clamp(input.portraitFocus ?? 0, 0, 1)) : 0;
    if (input.forcedClip) {
      const t = input.forcedClipTime ?? elapsed;
      const previousTime = this.lastClip === input.forcedClip && t >= this.lastClipTime
        && t - this.lastClipTime <= 0.051 ? this.lastClipTime : t;
      const res = this.evaluateShowcaseClip(input.forcedClip, t, previousTime);
      this.lastClip = input.forcedClip;
      this.lastClipTime = t;
      expression = res.expression;
      bladeGlow = res.bladeGlow;
      trailEmitting = res.trailEmitting;
      compassBoost = res.compassBoost;
      blendRate = res.blendRate;
      spinWhip = res.spinWhip;
    } else {
      // Live Gameplay Animation State Machine
      this.lastClip = undefined;
      const normSpeed = clamp(input.speed / Math.max(1, input.maxSpeed), 0, 1.45);
      this.smoothSpeed += (normSpeed - this.smoothSpeed) * (1 - Math.exp(-12 * safeDt));

      // Detect new weapon cast / attack trigger
      if (input.attackSequence !== this.lastAttackSeq && input.attackSequence > 0) {
        this.lastAttackSeq = input.attackSequence;
        if (this.activeAction !== 'levelup') {
          this.activeAction = input.attackKind;
          this.actionTime = 0;
          this.actionDuration =
            input.attackKind === 'spin_attack'
              ? 0.56
              : input.attackKind === 'cast'
                ? 0.42
                : 0.38;
        }
      }

      if (this.activeAction !== 'none') {
        this.actionTime += safeDt;
        if (this.actionTime >= this.actionDuration) {
          this.activeAction = 'none';
        }
      }

      // Base full-body state selection
      if (input.animState === 'defeat') {
        this.rig.setSwordDrawn(true);
        this.evaluateDefeat(this.targetPose, elapsed);
        expression = 'exhausted';
        blendRate = 7;
      } else if (input.animState === 'victory') {
        this.rig.setSwordDrawn(true);
        this.evaluateVictory(this.targetPose, elapsed);
        expression = 'triumphant';
        compassBoost = 0.7;
        blendRate = 9;
      } else if (input.isDashing) {
        this.rig.setSwordDrawn(true);
        this.evaluateDash(this.targetPose, input.dashProgress);
        expression = 'fierce';
        bladeGlow = 0.55;
        trailEmitting = true;
        blendRate = 24;
      } else if (input.hurtTimer > 0.08) {
        this.rig.setSwordDrawn(true);
        const hurtT = clamp(1 - input.hurtTimer / 0.35, 0, 1);
        this.evaluateHurt(this.targetPose, hurtT);
        expression = 'wince';
        blendRate = 24;
      } else {
        // Locomotion base (Idle <-> Walk <-> Run)
        this.rig.setSwordDrawn(true);
        if (this.smoothSpeed < 0.08) {
          this.idleTime += safeDt;
          this.evaluateIdle(this.targetPose, this.idleTime);
          expression = 'cheerful';
          blendRate = 10;
        } else {
          const strideRate = 5.4 + this.smoothSpeed * 5.8;
          const previousPhase = this.gaitPhase;
          this.gaitPhase += safeDt * strideRate;
          const runWeight = clamp((this.smoothSpeed - 0.15) / 0.65, 0, 1);
          this.evaluateLocomotion(this.targetPose, this.gaitPhase, runWeight, this.smoothTurnRate,
            input.speed > 0.05 && input.animState !== 'idle' && this.activeAction !== 'spin_attack' && this.activeAction !== 'levelup'
              ? previousPhase : undefined);
          expression = runWeight > 0.5 ? 'determined' : 'cheerful';
          blendRate = 15;
        }

        // Layer active combat/celebration action cleanly over locomotion!
        if (this.activeAction !== 'none') {
          const u = clamp(this.actionTime / this.actionDuration, 0, 1);
          if (this.activeAction === 'slash_left') {
            this.layerSlash(this.targetPose, u, 1, this.smoothSpeed > 0.12);
            expression = u > 0.18 && u < 0.72 ? 'fierce' : 'determined';
            bladeGlow = Math.sin(u * Math.PI) * 0.95;
            trailEmitting = u > 0.18 && u < 0.68;
            blendRate = 26;
          } else if (this.activeAction === 'slash_right') {
            this.layerSlash(this.targetPose, u, -1, this.smoothSpeed > 0.12);
            expression = u > 0.18 && u < 0.72 ? 'fierce' : 'determined';
            bladeGlow = Math.sin(u * Math.PI) * 0.95;
            trailEmitting = u > 0.18 && u < 0.68;
            blendRate = 26;
          } else if (this.activeAction === 'spin_attack') {
            this.evaluateSpinAttack(this.targetPose, u);
            expression = 'fierce';
            bladeGlow = Math.sin(u * Math.PI) * 1.15;
            trailEmitting = u > 0.14 && u < 0.84;
            spinWhip = u > 0.14 && u < 0.8 ? 1.0 : 0;
            blendRate = 28;
          } else if (this.activeAction === 'cast') {
            this.layerCast(this.targetPose, u);
            expression = 'determined';
            compassBoost = Math.sin(u * Math.PI) * 1.6;
            blendRate = 20;
          } else if (this.activeAction === 'levelup') {
            this.evaluateLevelUp(this.targetPose, u);
            expression = 'triumphant';
            bladeGlow = Math.sin(u * Math.PI) * 0.9;
            compassBoost = Math.sin(u * Math.PI) * 1.8;
            blendRate = 18;
          }
        }
      }
    }

    this.updateThreatGlance(safeDt, input);
    // Smoothly damp current pose toward target pose (zero mechanical snapping!)
    const alpha = this.snapNextPose ? 1 : 1 - Math.exp(-blendRate * safeDt);
    this.snapNextPose = false;
    lerp3(this.currentPose.scale, this.targetPose.scale, alpha);
    lerp3(this.currentPose.pelvisPos, this.targetPose.pelvisPos, alpha);
    lerp3(this.currentPose.pelvisRot, this.targetPose.pelvisRot, alpha);
    lerp3(this.currentPose.spineLower, this.targetPose.spineLower, alpha);
    lerp3(this.currentPose.spineUpper, this.targetPose.spineUpper, alpha);
    lerp3(this.currentPose.neck, this.targetPose.neck, alpha);
    lerp3(this.currentPose.head, this.targetPose.head, alpha);
    lerp3(this.currentPose.upperArmL, this.targetPose.upperArmL, alpha);
    lerp3(this.currentPose.forearmL, this.targetPose.forearmL, alpha);
    lerp3(this.currentPose.handL, this.targetPose.handL, alpha);
    lerp3(this.currentPose.upperArmR, this.targetPose.upperArmR, alpha);
    lerp3(this.currentPose.forearmR, this.targetPose.forearmR, alpha);
    lerp3(this.currentPose.handR, this.targetPose.handR, alpha);
    lerp3(this.currentPose.hipL, this.targetPose.hipL, alpha);
    lerp3(this.currentPose.shinL, this.targetPose.shinL, alpha);
    lerp3(this.currentPose.footL, this.targetPose.footL, alpha);
    lerp3(this.currentPose.hipR, this.targetPose.hipR, alpha);
    lerp3(this.currentPose.shinR, this.targetPose.shinR, alpha);
    lerp3(this.currentPose.footR, this.targetPose.footR, alpha);

    this.applyPoseToBones(this.currentPose);

    // Update living secondary physics (scarf ribbons, ponytail, ahoge, ears, tunic flaps, hip compass!)
    const effectiveSpeed = input.forcedClip
      ? input.forcedClip === 'run' || input.forcedClip === 'sprint_turn'
        ? 1.05
        : input.forcedClip === 'dash'
          ? 1.65
          : input.forcedClip === 'walk'
            ? 0.45
            : 0.05
      : this.smoothSpeed;

    const effectiveTurn =
      input.forcedClip === 'sprint_turn'
        ? Math.sin((input.forcedClipTime ?? elapsed) * 2.2) * 3.8
        : this.smoothTurnRate;

    this.updateSecondaryPhysics(safeDt, elapsed, effectiveSpeed, effectiveTurn, spinWhip, input);

    // Advance the reactive cast rim flash envelope
    let castLevel = 0;
    if (this.castFlashIntensity > 0) {
      this.castFlashTime += safeDt;
      castLevel = this.castFlashLevel();
      if (this.castFlashTime >= this.castFlashDuration) this.castFlashIntensity = 0;
    }
    // The hip relic compass answers the cast too
    compassBoost += castLevel * 1.4;

    // Update glowing relic materials & hurt flash
    this.rig.bladeGlowMat.opacity = clamp(bladeGlow * 0.62, 0, 0.72);
    this.rig.bladeMat.emissiveIntensity = 0.25 + bladeGlow * 0.9;
    this.rig.compassCoreMat.emissiveIntensity = 0.85 + Math.sin(elapsed * 3.2) * 0.18 + compassBoost;

    // Emissive overlay priority: hurt flash > level-up glow > cast rim flash > off
    if (input.hurtTimer > 0) {
      const pulse = Math.sin(elapsed * 36) * 0.5 + 0.5;
      this.rig.setEmissiveOverlay(0xff4433, clamp(input.hurtTimer * 1.4 * pulse, 0, 0.55));
    } else if (this.activeAction === 'levelup') {
      this.rig.setEmissiveOverlay(0xffe07d, 0.22);
    } else if (castLevel > 0.002) {
      this.rig.setEmissiveOverlay(this.castFlashHex, castLevel);
    } else {
      this.rig.setEmissiveOverlay(0x000000, 0);
    }

    // Update expressive blinking & subtle gaze tracking
    this.updateFaceExpression(safeDt, elapsed, expression, effectiveTurn);

    // Update world-space continuous scarf ribbons + blade smear trail
    this.rig.updateScarfRibbons();
    this.sampleBladeMarkers();
    if (!this.trailInitialized) {
      this.bladeTrail.reset(this.tmpTip, this.tmpBase);
      this.trailInitialized = true;
    } else {
      this.bladeTrail.sample(this.tmpTip, this.tmpBase, trailEmitting, safeDt);
    }
  }

  private sampleBladeMarkers(): void {
    const { swordGroup, swordTipMarker, swordBaseMarker } = this.rig.bones;
    swordGroup.updateWorldMatrix(true, false);
    swordTipMarker.updateWorldMatrix(false, false);
    swordBaseMarker.updateWorldMatrix(false, false);
    this.tmpTip.setFromMatrixPosition(swordTipMarker.matrixWorld);
    this.tmpBase.setFromMatrixPosition(swordBaseMarker.matrixWorld);
  }

  private clip(
    expression: HeroExpression,
    bladeGlow: number,
    trailEmitting: boolean,
    compassBoost: number,
    blendRate: number,
    spinWhip: number,
  ): ShowcaseClipResult {
    const out = this.clipOut;
    out.expression = expression;
    out.bladeGlow = bladeGlow;
    out.trailEmitting = trailEmitting;
    out.compassBoost = compassBoost;
    out.blendRate = blendRate;
    out.spinWhip = spinWhip;
    return out;
  }

  private evaluateShowcaseClip(clip: ShowcaseClipId, t: number, previousTime: number): ShowcaseClipResult {
    this.rig.setSwordDrawn(clip !== 'idle' || Math.floor(t / 4) % 2 === 1);
    switch (clip) {
      case 'idle':
        this.rig.setSwordDrawn(true);
        this.evaluateIdle(this.targetPose, t);
        if (this.portraitWeight > 0) {
          this.layerPortraitStance(this.targetPose, t, this.portraitWeight);
          return this.clip('determined', 0.5 * this.portraitWeight, false, 0.25, 12, 0);
        }
        // Studio idle wears the focused, resolute hero look (gameplay idle stays cheerful).
        return this.clip('determined', 0, false, 0.1, 12, 0);
      case 'walk':
        this.rig.setSwordDrawn(true);
        this.evaluateLocomotion(this.targetPose, t * 6.4, 0.22, 0, previousTime * 6.4);
        return this.clip('cheerful', 0, false, 0, 14, 0);
      case 'run':
        this.rig.setSwordDrawn(true);
        this.evaluateLocomotion(this.targetPose, t * 11.2, 1.0, 0, previousTime * 11.2);
        return this.clip('determined', 0.1, false, 0, 16, 0);
      case 'sprint_turn': {
        this.rig.setSwordDrawn(true);
        const turn = Math.sin(t * 2.4) * 3.8;
        this.evaluateLocomotion(this.targetPose, t * 11.6, 1.05, turn, previousTime * 11.6);
        return this.clip('determined', 0.12, false, 0, 16, 0);
      }
      case 'dash': {
        this.rig.setSwordDrawn(true);
        const u = (t % 1.05) / 0.72;
        if (u <= 1) {
          this.evaluateDash(this.targetPose, u);
          return this.clip('fierce', 0.65, true, 0.3, 26, 0);
        }
        this.evaluateLocomotion(this.targetPose, t * 11, 0.85, 0);
        return this.clip('determined', 0.1, false, 0, 14, 0);
      }
      case 'slash_left': {
        this.rig.setSwordDrawn(true);
        this.evaluateIdle(this.targetPose, t);
        const cycle = (t % 0.68) / 0.56;
        const u = clamp(cycle, 0, 1);
        if (cycle < 1) {
          this.layerSlash(this.targetPose, u, 1, false);
          return this.clip(u > 0.18 && u < 0.72 ? 'fierce' : 'determined', Math.sin(u * Math.PI) * 1.0, u > 0.18 && u < 0.7, 0.2, 26, 0);
        }
        return this.clip('determined', 0, false, 0, 12, 0);
      }
      case 'slash_right': {
        this.rig.setSwordDrawn(true);
        this.evaluateIdle(this.targetPose, t);
        const cycle = (t % 0.68) / 0.56;
        const u = clamp(cycle, 0, 1);
        if (cycle < 1) {
          this.layerSlash(this.targetPose, u, -1, false);
          return this.clip(u > 0.18 && u < 0.72 ? 'fierce' : 'determined', Math.sin(u * Math.PI) * 1.0, u > 0.18 && u < 0.7, 0.2, 26, 0);
        }
        return this.clip('determined', 0, false, 0, 12, 0);
      }
      case 'spin_attack': {
        this.rig.setSwordDrawn(true);
        const cycle = (t % 0.92) / 0.80;
        if (cycle < 1) {
          this.evaluateSpinAttack(this.targetPose, cycle);
          return this.clip('fierce', Math.sin(cycle * Math.PI) * 1.2, cycle > 0.15 && cycle < 0.85, 0.8, 28, cycle > 0.16 && cycle < 0.78 ? 1.0 : 0);
        }
        this.evaluateIdle(this.targetPose, t);
        return this.clip('determined', 0, false, 0, 12, 0);
      }
      case 'cast': {
        this.rig.setSwordDrawn(true);
        this.evaluateIdle(this.targetPose, t);
        const cycle = (t % 1.15) / 0.72;
        if (cycle < 1) {
          this.layerCast(this.targetPose, cycle);
          return this.clip('determined', 0.2, false, Math.sin(cycle * Math.PI) * 2.0, 20, 0);
        }
        return this.clip('cheerful', 0, false, 0.3, 12, 0);
      }
      case 'hurt': {
        this.rig.setSwordDrawn(true);
        const u = clamp((t % 0.9) / 0.55, 0, 1);
        this.evaluateHurt(this.targetPose, u);
        return this.clip('wince', 0, false, 0, 24, 0);
      }
      case 'levelup': {
        this.rig.setSwordDrawn(true);
        const u = clamp((t % 1.35) / 1.05, 0, 1);
        this.evaluateLevelUp(this.targetPose, u);
        return this.clip('triumphant', Math.sin(u * Math.PI) * 1.1, u > 0.15 && u < 0.65, 1.8, 18, 0);
      }
      case 'victory':
        this.rig.setSwordDrawn(true);
        this.evaluateVictory(this.targetPose, t);
        return this.clip('triumphant', 0.35, false, 0.9, 10, 0);
      case 'defeat':
        this.rig.setSwordDrawn(true);
        this.evaluateDefeat(this.targetPose, t);
        return this.clip('exhausted', 0, false, -0.5, 8, 0);
    }
  }

  // ==================== HEROIC ORGANIC MOTION EVALUATORS ====================

  private evaluateIdle(p: HeroPose, t: number): void {
    // Warm rhythmic breathing + subtle relaxed contrapposto weight shift (NEVER statue-stiff!)
    const breath = Math.sin(t * 2.15);
    const sway = Math.sin(t * 0.95);
    const glance = Math.sin(t * 0.55) * 0.22 + Math.sin(t * 1.15) * 0.06;

    // Gentle periodic fidget: every ~5.5s, Aelion glances proudly down at his compass or takes a deep heroic breath!
    const fidgetCycle = t % 6.2;
    const fidgetWeight =
      fidgetCycle > 3.2 && fidgetCycle < 5.0
        ? Math.sin(((fidgetCycle - 3.2) / 1.8) * Math.PI)
        : 0;

    // BotW hero stance: weight settled on the left leg (its hip rides up and out), hips opened
    // toward the sword side, shoulders counter-twisted and tilted (sword shoulder dropped,
    // guard shoulder high) so the silhouette carries a clear S-shaped action line.
    p.pelvisPos.x = 0.05 + sway * 0.012;
    p.pelvisPos.y = 0.91 + breath * 0.008;
    p.pelvisRot.y = -0.3 + sway * 0.04;
    p.pelvisRot.z = 0.05 - sway * 0.012;

    // Counter-twisted spine + chest breathing (chest proud, shoulders back).
    p.spineLower.x = 0.03 + breath * 0.016;
    p.spineLower.y = 0.1;
    p.spineLower.z = -0.06 + sway * 0.012;
    p.spineUpper.x = -0.08 + breath * 0.024;
    p.spineUpper.y = 0.12 - sway * 0.035;
    p.spineUpper.z = -0.09;

    // Determined gaze turned toward the lens, chin level, a slight counter-tilt.
    p.neck.x = -0.03 - breath * 0.012;
    p.head.y = -0.14 + glance * 0.35 + fidgetWeight * 0.3;
    p.head.x = 0.04 + Math.sin(t * 0.72) * 0.03 + fidgetWeight * 0.14;
    p.head.z = 0.06 + Math.sin(t * 0.6) * 0.025 - fidgetWeight * 0.06;

    // Guard hand planted on the belt by the relic compass, elbow cocked out.
    p.upperArmL.x = -0.05 + breath * 0.02 - fidgetWeight * 0.08;
    p.upperArmL.z = 0.24 + breath * 0.02;
    p.forearmL.x = -1.2 - breath * 0.03 - fidgetWeight * 0.1;
    p.forearmL.y = -0.35;
    p.handL.x = 0.2;
    p.handL.z = -0.1;

    // Sword arm forward at the hip, Relic Blade raised at a crisp heroic diagonal, tip out and up.
    p.upperArmR.x = -0.15 - breath * 0.02;
    p.upperArmR.y = -0.1;
    p.upperArmR.z = -0.3 - breath * 0.015;
    p.forearmR.x = -0.95 + breath * 0.02;
    p.forearmR.y = 0;
    p.handR.x = 0.6 + Math.sin(t * 0.8) * 0.03;
    p.handR.z = -0.5;

    // Weight leg straight and planted under the hips.
    p.hipL.x = -0.02;
    p.hipL.z = 0.015;
    p.hipL.y = 0.1;
    p.shinL.x = 0.05;
    p.footL.x = -0.03;
    p.footL.z = -0.05;

    // Free leg: stepped out with an eased knee, toe turned out.
    p.hipR.x = -0.18;
    p.hipR.z = -0.16;
    p.hipR.y = -0.35;
    p.shinR.x = 0.3;
    p.footR.x = -0.2;
    p.footR.z = 0.06;
  }

  /**
   * Bust-portrait action stance (Hero Studio only): chest twisted into a heroic 3/4 so the sword
   * shoulder leads, guard arm cocked, and the Relic Blade carried up across the foreground on a
   * crisp diagonal while the head turns back to the lens with a level, determined gaze.
   */
  private layerPortraitStance(p: HeroPose, t: number, w: number): void {
    const breath = Math.sin(t * 2.15);
    mixPoseRotation(p.spineLower, 0.06 + breath * 0.012, 0.2, 0.04, w);
    mixPoseRotation(p.spineUpper, PORTRAIT.chestLean + breath * 0.02, PORTRAIT.chestYaw, PORTRAIT.chestTilt, w);
    mixPoseRotation(p.neck, 0.02, PORTRAIT.neckYaw, 0.02, w);
    mixPoseRotation(p.head, PORTRAIT.headPitch + Math.sin(t * 0.72) * 0.012, PORTRAIT.headYaw, PORTRAIT.headTilt, w);
    mixPoseRotation(p.upperArmR, PORTRAIT.uaR[0] - breath * 0.015, PORTRAIT.uaR[1], PORTRAIT.uaR[2], w);
    mixPoseRotation(p.forearmR, PORTRAIT.faR[0], PORTRAIT.faR[1], PORTRAIT.faR[2], w);
    mixPoseRotation(p.handR, PORTRAIT.hR[0], PORTRAIT.hR[1], PORTRAIT.hR[2], w);
    mixPoseRotation(p.upperArmL, -0.12 + breath * 0.02, 0.0, 0.34, w);
    mixPoseRotation(p.forearmL, -1.25, -0.3, 0.0, w);
    mixPoseRotation(p.handL, 0.2, 0.0, -0.1, w);
  }

  private evaluateLocomotion(
    p: HeroPose,
    phase: number,
    runWeight: number, // 0 = brisk walk, 1 = athletic BotW hero sprint!
    turnRate: number,
    previousPhase?: number,
  ): void {
    // Asymmetric warped gait phase: quicker forward leg snap, strong grounded push-back!
    const pL = phase + 0.22 * Math.sin(phase);
    const pR = phase + Math.PI + 0.22 * Math.sin(phase + Math.PI);

    const sL = Math.sin(pL);
    const cL = Math.cos(pL);
    const sR = Math.sin(pR);
    const cR = Math.cos(pR);
    // The leg's lift term below reaches zero on its warped cosine's falling crossing.
    if (previousPhase !== undefined) {
      const previousWarp = 0.22 * Math.sin(previousPhase);
      if (cL <= 0 && Math.cos(previousPhase + previousWarp) > 0) this.footstep = 'left';
      if (cR <= 0 && Math.cos(previousPhase + Math.PI - previousWarp) > 0) this.footstep = 'right';
    }

    // Double-frequency vertical bounce: dips at contact absorption, lifts smoothly on push-off
    const bounceWave = Math.cos(phase * 2 - 0.35);
    const drop = 0.025 + runWeight * 0.055;
    const bounceAmp = 0.035 + runWeight * 0.065;

    // Athletic forward sprint lean & banking into turns
    const bank = clamp(-turnRate * 0.085, -0.30, 0.30);
    const forwardLean = 0.12 + runWeight * 0.26;

    // Subtle squash & stretch synced to stride impact/push-off!
    p.scale.y = 1 + bounceWave * (0.018 + runWeight * 0.028);
    p.scale.x = 1 - bounceWave * (0.010 + runWeight * 0.016);
    p.scale.z = p.scale.x;

    // Pelvis bounce, lateral weight shift toward planted foot, hip twist, and turn bank
    p.pelvisPos.y = 0.92 - drop + bounceWave * bounceAmp;
    p.pelvisPos.x = Math.sin(phase) * (0.025 + runWeight * 0.02);
    p.pelvisRot.x = forwardLean * 0.45;
    p.pelvisRot.y = Math.sin(phase) * (0.14 + runWeight * 0.14);
    p.pelvisRot.z = Math.sin(phase) * (0.05 + runWeight * 0.04) + bank * 0.55;

    // Spine counter-rotation & dynamic S-curve forward drive
    p.spineLower.x = forwardLean * 0.48 + Math.cos(phase * 2) * 0.03;
    p.spineLower.y = -p.pelvisRot.y * 0.65;
    p.spineLower.z = bank * 0.45;

    p.spineUpper.x = forwardLean * 0.35;
    p.spineUpper.y = -p.pelvisRot.y * 0.85;
    p.spineUpper.z = bank * 0.35;

    // Head stays level & looks eagerly forward into the turn!
    p.neck.x = -forwardLean * 0.55;
    p.head.x = -forwardLean * 0.32 + Math.cos(phase * 2) * 0.025;
    p.head.y = clamp(turnRate * 0.12, -0.35, 0.35);
    p.head.z = -bank * 0.42;

    // Legs: High athletic knee drive on forward swing, strong extension on push-off, natural foot roll
    const strideAmp = 0.50 + runWeight * 0.42;
    const kneeFlexBase = 0.14 + runWeight * 0.24;

    // Left leg
    p.hipL.x = -sL * strideAmp - runWeight * 0.08;
    p.hipL.z = 0.04;
    // Knee bends deeply when passing/lifting (cL > 0) and softens on landing!
    const liftL = Math.max(0, cL);
    const landL = Math.max(0, -sL) * 0.22;
    p.shinL.x = kneeFlexBase + liftL * (0.72 + runWeight * 0.58) + landL;
    // Foot rolls: dorsiflexes on heel strike, points gracefully during toe-off!
    p.footL.x = clamp(-p.hipL.x * 0.35 - liftL * 0.35 + Math.max(0, sL) * 0.42, -0.45, 0.58);

    // Right leg
    p.hipR.x = -sR * strideAmp - runWeight * 0.08;
    p.hipR.z = -0.04;
    const liftR = Math.max(0, cR);
    const landR = Math.max(0, -sR) * 0.22;
    p.shinR.x = kneeFlexBase + liftR * (0.72 + runWeight * 0.58) + landR;
    p.footR.x = clamp(-p.hipR.x * 0.35 - liftR * 0.35 + Math.max(0, sR) * 0.42, -0.45, 0.58);

    // Arms: Asymmetric pumping left arm + ergonomic swept-back blade carry on right arm (pure BotW Link run!)
    const armAmp = 0.52 + runWeight * 0.45;
    p.upperArmL.x = sL * armAmp + 0.08;
    p.upperArmL.z = 0.16 + runWeight * 0.14;
    // Elbow tightens on forward swing, opens slightly on back swing!
    p.forearmL.x = -(0.52 + runWeight * 0.58 + Math.max(0, -sL) * 0.38);
    p.forearmL.y = 0.18;

    // Right sword arm trails the Runic Wind-Blade heroically back & outward behind his hip (pure BotW sprint!)
    p.upperArmR.x = sR * (armAmp * 0.45) + 0.42 + runWeight * 0.28;
    p.upperArmR.z = -(0.32 + runWeight * 0.22);
    p.upperArmR.y = -0.28;
    p.forearmR.x = -(0.26 + runWeight * 0.22 + Math.max(0, -sR) * 0.16);
    p.forearmR.y = -0.22;
    p.handR.x = 0.85 + runWeight * 0.25; // sweeps blade tip gracefully back-and-down, zero thigh clip!
    p.handR.z = -0.16;
  }

  private evaluateDash(p: HeroPose, uRaw: number): void {
    // Sleek BotW Wind-Step Aero-Lunge Dash! Low horizontal surge cutting the wind,
    // sword swept dramatically behind him, left hand slicing forward, scarf streaming!
    const u = clamp(uRaw, 0, 1);

    if (u < 0.14) {
      // Crisp athletic launch crouch
      const a = easeOutCubic(u / 0.14);
      p.scale.y = 1 - a * 0.13;
      p.scale.x = 1 + a * 0.09;
      p.scale.z = 1 + a * 0.09;
      p.pelvisPos.y = 0.92 - a * 0.22;
      p.pelvisRot.x = a * 0.48;
      p.spineUpper.x = a * 0.32;
      p.head.x = -a * 0.42;
      p.hipL.x = -a * 0.82;
      p.shinL.x = a * 1.15;
      p.hipR.x = a * 0.58;
      p.shinR.x = a * 0.48;
      p.upperArmR.x = 0.72 * a;
      p.upperArmR.z = -0.45 * a;
      p.handR.x = 0.85;
      p.upperArmL.x = -0.55 * a;
      p.forearmL.x = -0.8 * a;
      return;
    }

    if (u < 0.80) {
      // High-speed ergonomic wind-glide surge (hover-skimming slightly above meadow!)
      const m = (u - 0.14) / 0.66;
      const arch = Math.sin(m * Math.PI);
      p.scale.z = 1 + arch * 0.15;
      p.scale.y = 1 - arch * 0.07;
      p.scale.x = 1 - arch * 0.05;

      p.pelvisPos.y = 0.78 + arch * 0.24;
      p.pelvisRot.x = 0.76 + arch * 0.12;
      p.pelvisRot.y = -0.26;
      p.spineLower.x = 0.24;
      p.spineUpper.x = 0.22;
      p.spineUpper.y = 0.32;
      // Head stays laser-focused forward!
      p.neck.x = -0.52;
      p.head.x = -0.48;
      p.head.y = -0.06;

      // Dynamic flying-knee lead leg & trailing aerodynamic back leg!
      p.hipL.x = -1.05;
      p.shinL.x = 1.38;
      p.footL.x = 0.35;

      p.hipR.x = 0.72;
      p.shinR.x = 0.55;
      p.footR.x = 0.48;

      // Left arm reaches forward cutting the air; right arm sweeps Runic Wind-Blade dramatically behind!
      p.upperArmL.x = -1.12;
      p.upperArmL.z = 0.28;
      p.forearmL.x = -0.52;

      p.upperArmR.x = 0.96;
      p.upperArmR.z = -0.58;
      p.upperArmR.y = -0.25;
      p.forearmR.x = -0.18;
      p.handR.x = 0.82;
      return;
    }

    // Springy heroic slide-plant recovery
    const r = (u - 0.80) / 0.20;
    const bounce = Math.sin(r * Math.PI);
    const inv = 1 - easeInOutQuad(r);
    p.scale.y = 1 - bounce * 0.11;
    p.scale.x = 1 + bounce * 0.07;
    p.scale.z = 1 + bounce * 0.07;
    p.pelvisPos.y = 0.92 - inv * 0.16;
    p.pelvisRot.x = inv * 0.42;
    p.spineUpper.x = inv * 0.24;
    p.head.x = -inv * 0.35;
    p.hipL.x = -0.58 * inv;
    p.shinL.x = 0.88 * inv;
    p.hipR.x = 0.42 * inv;
    p.shinR.x = 0.52 * inv;
    p.upperArmL.z = 0.38;
    p.upperArmR.z = -0.42;
    p.upperArmR.x = 0.35;
    p.forearmR.x = -0.35;
    p.handR.x = 0.75;
  }

  /**
   * 5-beat sword cleave layered cleanly onto upper body (and athletic lunge stance when stationary!).
   * dir = +1: Forehand right-to-left diagonal cleave
   * dir = -1: Reverse backhand left-to-right rising cleave
   */
  private layerSlash(p: HeroPose, uRaw: number, dir: 1 | -1, isMoving: boolean): void {
    const u = clamp(uRaw, 0, 1);

    // 5-beat timing curve:
    // 0.00..0.22: Wind-up anticipation (coil shoulder & torso back)
    // 0.22..0.52: Explosive strike sweep (fast whip!)
    // 0.52..0.78: Follow-through hold & slight overshoot settle
    // 0.78..1.00: Athletic recovery back to base
    let swing = 0; // -1 coiled -> +1 full follow-through
    let weight = 1;
    if (u < 0.22) {
      swing = -easeOutCubic(u / 0.22);
    } else if (u < 0.52) {
      const s = (u - 0.22) / 0.30;
      swing = -1 + easeOutCubic(s) * 2.12; // slight 12% overshoot!
    } else if (u < 0.78) {
      const f = (u - 0.52) / 0.26;
      swing = 1.12 - f * 0.14;
    } else {
      const r = (u - 0.78) / 0.22;
      swing = 0.98 * (1 - easeInOutQuad(r));
      weight = 1 - easeInOutQuad(r);
    }

    // Torso whip & heroic forward commitment
    p.spineLower.y += dir * swing * 0.38;
    p.spineUpper.y += dir * swing * 0.62;
    p.spineUpper.x += weight * 0.16 + Math.max(0, swing) * 0.10;
    p.spineUpper.z += -dir * swing * 0.10;

    // Head stays locked onto target ahead while body twists!
    p.head.y = -dir * swing * 0.52;
    p.head.x = -0.06;

    // Right sword arm — sweeping huge, unmistakable diagonal crescent arc!
    if (dir > 0) {
      // Forehand: coils high-right, cleaves fiercely across front to low-left
      p.upperArmR.x = -0.95 - swing * 0.55;
      p.upperArmR.y = -0.75 + swing * 1.45;
      p.upperArmR.z = -0.68 + Math.max(0, swing) * 0.95;
      p.forearmR.x = -0.58 + Math.abs(swing) * 0.32;
      p.forearmR.y = -0.2 + swing * 0.4;
      p.handR.x = 0.15 + swing * 0.32;
      p.handR.z = -0.25 + swing * 0.45;
    } else {
      // Backhand rising cleave: coils low-left across chest, whips out high-right!
      p.upperArmR.x = -0.75 - swing * 0.55;
      p.upperArmR.y = 0.75 - swing * 1.55;
      p.upperArmR.z = 0.35 - swing * 1.05;
      p.forearmR.x = -0.62 + Math.max(0, swing) * 0.44;
      p.forearmR.y = 0.25 - swing * 0.55;
      p.handR.x = 0.25 - swing * 0.18;
      p.handR.z = 0.35 - swing * 0.55;
    }

    // Left counter-balance arm sweeps gracefully opposite the sword!
    p.upperArmL.x = 0.15 + dir * swing * 0.55;
    p.upperArmL.z = 0.36 + weight * 0.35;
    p.forearmL.x = -0.68;

    // Subtle squash-stretch pop at impact beat!
    if (u > 0.28 && u < 0.50) {
      const pop = Math.sin(((u - 0.28) / 0.22) * Math.PI);
      p.scale.y *= 1 - pop * 0.05;
      p.scale.x *= 1 + pop * 0.04;
      p.scale.z *= 1 + pop * 0.04;
    }

    // When stationary, plant legs in a grounded heroic fencing lunge!
    if (!isMoving) {
      p.pelvisPos.y = 0.91 - weight * 0.08;
      p.pelvisPos.z = weight * 0.12 * Math.max(0, swing);
      p.pelvisRot.y = dir * swing * 0.24;
      p.hipL.x = -0.34 * weight;
      p.shinL.x = 0.44 * weight;
      p.footL.x = -0.10 * weight;
      p.hipR.x = 0.28 * weight;
      p.shinR.x = 0.22 * weight;
      p.footR.x = -0.35 * weight;
    }
  }

  private evaluateSpinAttack(p: HeroPose, uRaw: number): void {
    // Classic Zelda Charged Hurricane Spin Slash!
    const u = clamp(uRaw, 0, 1);

    if (u < 0.18) {
      // Deep heroic anticipation coil!
      const a = easeOutCubic(u / 0.18);
      p.scale.y = 1 - a * 0.10;
      p.scale.x = 1 + a * 0.07;
      p.scale.z = 1 + a * 0.07;
      p.pelvisPos.y = 0.92 - a * 0.16;
      p.pelvisRot.y = -a * 0.65;
      p.spineUpper.y = -a * 0.72;
      p.spineUpper.x = a * 0.26;
      p.upperArmR.x = -0.85 * a;
      p.upperArmR.z = -0.95 * a;
      p.forearmR.x = -0.45 * a;
      p.upperArmL.x = -0.45 * a;
      p.upperArmL.z = 0.55 * a;
      p.hipL.x = -0.45 * a;
      p.shinL.x = 0.75 * a;
      p.hipR.x = 0.35 * a;
      p.shinR.x = 0.62 * a;
      return;
    }

    if (u < 0.80) {
      // Blazing 360-degree horizontal blade pirouette!
      const s = (u - 0.18) / 0.62;
      const spinAngle = -0.65 + easeOutCubic(s) * (Math.PI * 2 + 0.85);
      const lift = Math.sin(s * Math.PI);

      p.pelvisPos.y = 0.82 + lift * 0.14;
      p.pelvisRot.y = spinAngle;
      p.pelvisRot.x = 0.16;
      p.spineUpper.x = 0.22;
      p.spineUpper.y = 0.25;
      p.head.y = 0.2;

      // Sword arm extended straight out horizontally — sweeping a massive glowing turquoise ring!
      p.upperArmR.x = -0.15;
      p.upperArmR.z = -1.48;
      p.upperArmR.y = 0.2;
      p.forearmR.x = -0.10;
      p.handR.z = -0.25;

      // Left arm extended opposite for graceful aerodynamic balance
      p.upperArmL.x = 0.12;
      p.upperArmL.z = 1.25;
      p.forearmL.x = -0.25;

      // Agile sweeping legs
      p.hipL.x = -0.35;
      p.hipL.z = 0.25;
      p.shinL.x = 0.58;
      p.hipR.x = 0.28;
      p.hipR.z = -0.22;
      p.shinR.x = 0.45;
      return;
    }

    // Crisp wide-stance hero settle with subtle bounce
    const r = (u - 0.80) / 0.20;
    const inv = 1 - easeInOutQuad(r);
    p.pelvisPos.y = 0.92 - inv * 0.12;
    p.pelvisRot.y = inv * 0.20;
    p.spineUpper.x = inv * 0.18;
    p.upperArmR.z = -0.24 - inv * 0.95;
    p.upperArmR.x = 0.16 - inv * 0.4;
    p.forearmR.x = -0.45;
    p.upperArmL.z = 0.2 + inv * 0.7;
    p.hipL.x = -0.25 * inv;
    p.shinL.x = 0.45 * inv;
    p.hipR.x = 0.2 * inv;
    p.shinR.x = 0.35 * inv;
  }

  private layerCast(p: HeroPose, uRaw: number): void {
    // Channels Ancient Relic magic with left hand raised & glowing hip compass flaring!
    const u = clamp(uRaw, 0, 1);
    const arc = Math.sin(u * Math.PI);

    p.spineUpper.x -= arc * 0.16;
    p.spineUpper.y -= arc * 0.22;
    p.head.x -= arc * 0.14;

    // Left hand sweeps gracefully up & forward releasing ancient cyan rune energy
    p.upperArmL.x = -arc * 1.95;
    p.upperArmL.z = 0.22 + arc * 0.42;
    p.forearmL.x = -0.28 - (1 - arc) * 0.4;
    p.handL.x = -arc * 0.45;

    // Right blade dips heroically into guard
    p.upperArmR.x = 0.28 + arc * 0.25;
    p.upperArmR.z = -0.35 - arc * 0.2;
    p.forearmR.x = -0.55;
  }

  private evaluateHurt(p: HeroPose, uRaw: number): void {
    const u = clamp(uRaw, 0, 1);
    const recoil = Math.sin(Math.min(1, u * 1.25) * Math.PI);
    p.scale.y = 1 - recoil * 0.08;
    p.scale.x = 1 + recoil * 0.06;
    p.scale.z = 1 + recoil * 0.06;

    p.pelvisPos.y = 0.91 - recoil * 0.10;
    p.pelvisPos.z = -recoil * 0.16;
    p.pelvisRot.x = -recoil * 0.26;
    p.spineLower.x = -recoil * 0.22;
    p.spineUpper.x = -recoil * 0.24;
    p.spineUpper.y = recoil * 0.25;
    p.head.x = -recoil * 0.22;
    p.head.z = recoil * 0.18;

    // Left arm snaps up defensively across chest
    p.upperArmL.x = -recoil * 1.15;
    p.upperArmL.z = 0.15;
    p.forearmL.x = -recoil * 1.35;
    p.forearmL.y = recoil * 0.65;

    // Right arm thrown outward slightly
    p.upperArmR.x = recoil * 0.45;
    p.upperArmR.z = -0.55 - recoil * 0.45;
    p.forearmR.x = -0.35;

    // Staggered feet
    p.hipL.x = -0.25 * recoil;
    p.shinL.x = 0.42 * recoil;
    p.hipR.x = 0.32 * recoil;
    p.shinR.x = 0.35 * recoil;
  }

  private evaluateLevelUp(p: HeroPose, uRaw: number): void {
    // Joyful Zelda Relic-Raise Flourish with energetic celebratory hop!
    const u = clamp(uRaw, 0, 1);
    const hop = u < 0.65 ? Math.sin((u / 0.65) * Math.PI) : 0;
    const raise = Math.sin(Math.min(1, u * 1.15) * Math.PI);

    p.scale.y = 1 + hop * 0.09 - (u > 0.65 ? Math.sin(((u - 0.65) / 0.35) * Math.PI) * 0.08 : 0);
    p.scale.x = 1 / Math.sqrt(p.scale.y);
    p.scale.z = p.scale.x;

    p.pelvisPos.y = 0.92 + hop * 0.32;
    p.pelvisRot.y = Math.sin(u * Math.PI) * 0.25;
    p.spineUpper.x = -raise * 0.18;
    p.head.x = -raise * 0.22;

    // Right arm hoists glowing Runic Wind-Blade high into the sunlit sky!
    p.upperArmR.x = -raise * 2.85;
    p.upperArmR.z = -0.22 - raise * 0.12;
    p.forearmR.x = -0.18;
    p.handR.x = -0.15;

    // Left arm pumps outward enthusiastically
    p.upperArmL.x = -raise * 0.75;
    p.upperArmL.z = 0.45 + raise * 0.45;
    p.forearmL.x = -0.85 * raise;

    // Joyful mid-air bent knee tuck!
    p.hipL.x = -hop * 0.62;
    p.shinL.x = hop * 0.95;
    p.hipR.x = hop * 0.25;
    p.shinR.x = hop * 0.45;
  }

  private evaluateVictory(p: HeroPose, t: number): void {
    // Heartfelt joyful heroic victory pose: slight rhythmic triumphant bounce, sword held high, warm smile!
    const beat = Math.sin(t * 3.4);
    const slow = Math.sin(t * 1.3);

    p.pelvisPos.y = 0.92 + Math.abs(beat) * 0.055;
    p.pelvisRot.y = -0.18 + slow * 0.12;
    p.spineUpper.x = -0.10 - Math.abs(beat) * 0.05;
    p.spineUpper.y = 0.16;
    p.head.x = -0.12 + slow * 0.06;
    p.head.y = slow * 0.18;
    p.head.z = Math.sin(t * 1.7) * 0.07;

    // Right arm proudly raises blade diagonally skyward with energetic wrist flourish
    p.upperArmR.x = -2.45 + beat * 0.18;
    p.upperArmR.z = -0.35;
    p.forearmR.x = -0.25 + beat * 0.12;
    p.handR.x = -0.15;

    // Left hand rests proudly on hip!
    p.upperArmL.x = 0.15;
    p.upperArmL.z = 0.62;
    p.forearmL.x = -1.25;
    p.forearmL.y = 0.55;

    // Confident heroic wide stance
    p.hipL.x = -0.12;
    p.hipL.z = 0.12;
    p.shinL.x = 0.18;
    p.hipR.x = 0.10;
    p.hipR.z = -0.12;
    p.shinR.x = 0.16;
  }

  private evaluateDefeat(p: HeroPose, t: number): void {
    // Respectful heroic kneel on one knee, leaning on planted Runic Wind-Blade, steady weary breathing
    const breath = Math.sin(t * 2.4);

    p.pelvisPos.y = 0.54 + breath * 0.012;
    p.pelvisRot.x = 0.24;
    p.pelvisRot.y = 0.12;
    p.spineLower.x = 0.20 + breath * 0.03;
    p.spineUpper.x = 0.18 + breath * 0.04;
    p.head.x = 0.20 + breath * 0.03;
    p.head.z = 0.08;

    // Right hand leans forward planting sword tip near ground
    p.upperArmR.x = -0.52;
    p.upperArmR.z = -0.22;
    p.forearmR.x = -0.38;
    p.handR.x = 0.85;

    // Left forearm rests wearily on bent left knee
    p.upperArmL.x = -0.78;
    p.upperArmL.z = 0.12;
    p.forearmL.x = -0.85;

    // Left foot planted forward, right knee resting near meadow floor!
    p.hipL.x = -1.18;
    p.shinL.x = 1.32;
    p.footL.x = -0.14;

    p.hipR.x = 0.25;
    p.shinR.x = 1.48;
    p.footR.x = 0.45;
  }

  // ==================== LIVING SECONDARY SPRING DYNAMICS ====================

  private updateThreatGlance(dt: number, input: HeroMotionInput): void {
    const bearing = input.threatBearing;
    const urgency = clamp(input.threatUrgency ?? 0, 0, 1);
    const state = input.forcedClip ?? input.animState;
    const attentive = (state === 'idle' || state === 'walk') && this.activeAction === 'none'
      && !input.isDashing && input.hurtTimer <= 0 && bearing != null;
    let yaw = 0;
    if (attentive) {
      this.glanceHold -= dt;
      this.glanceRest -= dt;
      const newThreat = urgency > this.lastUrgency + 0.18
        || Math.abs(angleDiff(bearing, this.glanceBearing)) > 0.85;
      if (this.glanceRest <= 0 || newThreat) {
        this.glanceBearing = bearing;
        this.glanceHold = 1.1 + this.random() * 0.5;
        this.glanceRest = this.glanceHold + 1.2 + this.random() * 1.5;
      }
      if (this.glanceHold > 0) {
        yaw = clamp(angleDiff(bearing, input.facingAngle), -0.48, 0.48) * (0.78 + 0.22 * urgency);
      }
    } else {
      this.glanceRest = this.glanceHold = 0;
    }
    this.lastUrgency = urgency;
    if (input.lowQuality) yaw *= 0.75;
    this.glanceYaw += (yaw - this.glanceYaw) * (1 - Math.exp(-8 * dt));
    if (attentive) {
      this.targetPose.head.y = this.glanceYaw * 0.73;
      this.targetPose.neck.y = this.glanceYaw * 0.27;
    }
  }

  private updateSecondaryPhysics(
    dt: number,
    elapsed: number,
    speedNorm: number,
    turnRate: number,
    spinWhip: number,
    input: HeroMotionInput,
  ): void {
    const b = this.rig.bones;
    const calm = !!input.reducedMotion;
    const detail = calm ? 0.12 : input.lowQuality ? 0.65 : 1;
    const sin = Math.sin(input.facingAngle), cos = Math.cos(input.facingAngle);
    const wx = input.windDirX ?? 0.8, wz = input.windDirZ ?? 0.6;
    const gust = clamp(input.windGust ?? 0, 0, 1);
    const wind = detail * (clamp(input.windStrength ?? 0.3, 0, 2)
      + gust * (0.35 + 0.15 * Math.sin(elapsed * 6)));
    const follow = 1 - Math.exp(-8 * dt);
    this.windSide += ((wx * cos - wz * sin) * wind - this.windSide) * follow;
    this.windForward += ((wx * sin + wz * cos) * wind - this.windForward) * follow;
    const dashing = !calm && (input.forcedClip === 'dash'
      ? ((input.forcedClipTime ?? elapsed) % 1.05) <= 0.72 : input.isDashing);
    const released = this.wasDashing && !dashing;
    const sweep = dashing ? detail : 0;
    this.scarfWhip.update(dt, sweep * 0.36, 16, released, calm);
    this.ponyWhip.update(dt, sweep * 0.42, 18, released, calm);
    this.ahogeWhip.update(dt, sweep * 0.47, 21, released, calm);
    this.wasDashing = dashing;
    const pelvisVelY = (this.currentPose.pelvisPos.y - this.prevPelvisY) / Math.max(0.004, dt);
    this.prevPelvisY = this.currentPose.pelvisPos.y;

    // Reactive VFX wind impulse: decays over ~0.5 s, drives a fast deterministic whip phase.
    const impulseMag = Math.abs(this.windImpulse);
    const windOut = Math.max(0, this.windImpulse);
    const windIn = Math.max(0, -this.windImpulse);
    this.windWhipPhase += dt * (9 + impulseMag * 18);
    if (this.windWhipPhase > 6283.1853) this.windWhipPhase -= 6283.1853; // 1000 * 2PI keeps phase continuous
    const inwardHold = 1 - clamp(windIn * 0.7, 0, 0.85);

    // 1. Knotted woven scarf tails: gravity-solved hanging chains with silky follow-through.
    this.solveScarfTails(dt, elapsed, speedNorm, turnRate, spinWhip, detail, windOut, windIn, inwardHold);

    // 2. Bouncing Tied Ponytail + Jaunty Ahoge + Expressive Ears!
    const ponyK = 1 - Math.exp(-(13 + impulseMag * 14) * dt);
    for (let i = 0; i < 3; i++) {
      const targetP =
        0.18 - this.windForward * 0.12 +
        speedNorm * 0.32 +
        Math.sin(elapsed * (6 + speedNorm * 5) - i * 0.7) * (0.08 + speedNorm * 0.08) * inwardHold -
        clamp(pelvisVelY * 0.12, -0.35, 0.35) +
        windOut * (0.40 + i * 0.05) -
        windIn * (0.30 + i * 0.04);
      const targetY =
        (-clamp(turnRate * 0.09, -0.38, 0.38) + spinWhip * 0.45 - this.windSide * 0.18) * inwardHold +
        Math.sin(this.windWhipPhase * 0.8 - i * 0.9) * windOut * 0.26;
      this.ponyPitch[i] += (targetP - this.ponyPitch[i]) * ponyK;
      this.ponyYaw[i] += (targetY - this.ponyYaw[i]) * ponyK;
      b.ponytail[i].rotation.set(this.ponyPitch[i] + this.ponyWhip.position / (1 + i * 0.5), this.ponyYaw[i], 0);
    }

    b.ahoge.rotation.z = Math.sin(elapsed * 4.4) * 0.10 - clamp(pelvisVelY * 0.08, -0.22, 0.22) - this.windSide * 0.23;
    b.ahoge.rotation.x = speedNorm * 0.18 + this.windForward * 0.16 - this.ahogeWhip.position;

    const earPerk = Math.sin(elapsed * 2.2) * 0.04 + (speedNorm > 0.5 ? -0.08 : 0.03);
    this.earAge += dt;
    this.hitEarAge += dt;
    if (!calm && input.hurtTimer > this.lastHurt) this.hitEarAge = 0;
    this.lastHurt = input.hurtTimer;
    if (!calm && speedNorm < 0.28 && !dashing && input.hurtTimer <= 0) {
      this.earDelay -= dt;
      if (this.earDelay <= 0) {
        this.earSide = Math.floor(this.random() * 3);
        this.earAge = 0;
        this.earDelay = 2.8 + this.random() * 2.7;
      }
    }
    const twitch = Math.sin(Math.PI * Math.min(1, this.earAge / 0.22)) ** 2 * 0.16 * detail;
    const hitPin = (1 - Math.min(1, this.hitEarAge / 0.26)) ** 2 * 0.32 * detail;
    b.earL.rotation.z = earPerk + (this.earSide === 1 ? 0 : twitch) - hitPin;
    b.earR.rotation.z = -earPerk - (this.earSide === 0 ? 0 : twitch) + hitPin;

    // 3. Tunic Skirt Flaps (lift organically with thigh clearance + flare out during spin & dash!)
    const maxLegForward = Math.max(0, -this.currentPose.hipL.x, -this.currentPose.hipR.x);
    const maxLegBack = Math.max(0, this.currentPose.hipL.x, this.currentPose.hipR.x);
    const windFlutter = Math.sin(elapsed * (6.2 + speedNorm * 4)) * (0.035 + speedNorm * 0.04);
    const spinFlare = spinWhip * 0.58 + windOut * 0.32;

    b.tunicFlapFront.rotation.x = -(0.06 + maxLegForward * 0.58 + spinFlare * 0.7 + windFlutter * 0.5);
    b.tunicFlapBack.rotation.x = -(0.08 + maxLegBack * 0.52 + speedNorm * 0.28 + spinFlare + windFlutter);
    b.tunicFlapL.rotation.x = -(0.08 + Math.max(0, -this.currentPose.hipL.x) * 0.32 + spinFlare + windFlutter * 0.6);
    b.tunicFlapR.rotation.x = -(0.08 + Math.max(0, -this.currentPose.hipR.x) * 0.32 + spinFlare - windFlutter * 0.6);
    b.tunicFlapFront.rotation.x -= this.windForward * 0.09;
    b.tunicFlapBack.rotation.x -= this.windForward * 0.13;
    b.tunicFlapL.rotation.z = this.windSide * 0.12;
    b.tunicFlapR.rotation.z = this.windSide * 0.12;

    // 4. Left Hip Glowing Relic Compass (real damped 2-axis pendulum!)
    const targetCompassRoll =
      0.08 + speedNorm * 0.22 + spinWhip * 0.65 - clamp(turnRate * 0.05, -0.25, 0.25) + this.windImpulse * 0.28;
    const targetCompassPitch = -speedNorm * 0.34 - clamp(pelvisVelY * 0.08, -0.3, 0.3);
    const kSpring = 42;
    const damping = 7.5;
    this.compassRollVel += ((targetCompassRoll - this.compassRoll) * kSpring - this.compassRollVel * damping) * dt;
    this.compassPitchVel += ((targetCompassPitch - this.compassPitch) * kSpring - this.compassPitchVel * damping) * dt;
    this.compassRoll += this.compassRollVel * dt;
    this.compassPitch += this.compassPitchVel * dt;
    b.compassPivot.rotation.set(this.compassPitch, 0, this.compassRoll);

    // Decay the reactive wind impulse (frame-rate independent)
    this.windImpulse *= Math.exp(-4.2 * dt);
    if (Math.abs(this.windImpulse) < 1e-3) this.windImpulse = 0;
  }

  /**
   * Hanging cloth solver for both scarf tails. Each segment gets a target swing angle
   * measured against the spine (pitch back, sway sideways); springs with growing lag give
   * a travelling wave down the cloth. Targets are clamped against the spine (never into the
   * back) AND against gravity (never above horizontal), so the tails can't stand up like a fin.
   */
  private solveScarfTails(
    dt: number,
    elapsed: number,
    speedNorm: number,
    turnRate: number,
    spinWhip: number,
    detail: number,
    windOut: number,
    windIn: number,
    inwardHold: number,
  ): void {
    const b = this.rig.bones;
    const collarParent = b.scarfTailA[0].parent;
    if (!collarParent) return;
    // Spine orientation relative to the (upright) rig root, scale stripped.
    collarParent.updateWorldMatrix(true, false);
    b.root.matrixWorld.decompose(this.clothPos, this.clothRootQ, this.clothScale);
    collarParent.matrixWorld.decompose(this.clothPos, this.clothQ, this.clothScale);
    this.clothQ.premultiply(this.clothRootQ.invert());
    this.clothQInv.copy(this.clothQ).invert();
    // World gravity expressed in spine space -> its swing angles relative to the spine's -Y.
    this.clothGravity.set(0, -1, 0).applyQuaternion(this.clothQInv);
    const gPitch = Math.atan2(-this.clothGravity.z, Math.max(1e-4, -this.clothGravity.y));
    const gSway = Math.asin(clamp(this.clothGravity.x, -1, 1));

    const sprint = clamp(speedNorm, 0, 1.7);
    const whip = this.scarfWhip.position;
    for (let chain = 0; chain < 2; chain++) {
      const nodes = chain === 0 ? b.scarfTailA : b.scarfTailB;
      const pitch = chain === 0 ? this.scarfPitchA : this.scarfPitchB;
      const sway = chain === 0 ? this.scarfAnglesA : this.scarfAnglesB;
      const pVel = chain === 0 ? this.scarfPitchVelA : this.scarfPitchVelB;
      const sVel = chain === 0 ? this.scarfSwayVelA : this.scarfSwayVelB;
      const side = chain === 0 ? -1 : 1;
      const count = nodes.length;
      this.clothAccum.identity();
      for (let i = 0; i < count; i++) {
        const along = i / Math.max(1, count - 1);
        const lag = i * 0.62 + chain * 0.9;
        // Rest drape: clears the shoulder mantle, then falls nearly plumb.
        const minBody = (chain === 0 ? 0.3 : 0.36) - along * 0.17;
        const flutterAmp = (0.035 + sprint * 0.085 + windOut * 0.16) * (0.25 + along) * detail * inwardHold;
        const flutter = Math.sin(elapsed * (4.6 + sprint * 5.2) - lag) * flutterAmp
          + Math.sin(elapsed * (7.9 + sprint * 3.1) - lag * 1.7) * flutterAmp * 0.35;
        const lift = sprint * (0.5 + along * 0.32) + spinWhip * (0.55 + along * 0.2)
          + windOut * (0.42 + along * 0.2) - windIn * 0.3 - this.windForward * 0.12
          + (whip + this.ponyWhip.position * 0.3) * 0.6 * (0.5 + along);
        let targetPitch = gPitch + 0.08 + lift + flutter;
        // Never into the back, never above horizontal in the world.
        targetPitch = clamp(targetPitch, minBody, Math.min(1.42, gPitch + 1.22));
        let targetSway = gSway * 0.85 + (chain === 0 ? -0.035 : 0.11)
          + (-this.windSide * 0.22 - clamp(turnRate * 0.075, -0.42, 0.42) + side * 0.04) * (0.6 + along)
          + spinWhip * side * 0.12
          + Math.cos(elapsed * (3.3 + sprint * 2.4) - lag) * flutterAmp * 0.9;
        targetSway = clamp(targetSway, -0.85, 0.85);

        if (!this.scarfPrimed) {
          pitch[i] = targetPitch;
          sway[i] = targetSway;
          pVel[i] = sVel[i] = 0;
        } else {
          // Under-damped springs, softer toward the tip for follow-through.
          const stiff = (78 - along * 46) * (1 + windOut * 0.6);
          const damp = 2 * Math.sqrt(stiff) * 0.58;
          pVel[i] += ((targetPitch - pitch[i]) * stiff - pVel[i] * damp) * dt;
          sVel[i] += ((targetSway - sway[i]) * stiff - sVel[i] * damp) * dt;
          pitch[i] += pVel[i] * dt;
          sway[i] += sVel[i] * dt;
          pitch[i] = clamp(pitch[i], minBody, 1.5);
          sway[i] = clamp(sway[i], -0.95, 0.95);
        }

        // Desired segment direction in spine space -> local rotation relative to the parent node.
        const cs = Math.cos(sway[i]);
        this.clothDir.set(Math.sin(sway[i]), -Math.cos(pitch[i]) * cs, -Math.sin(pitch[i]) * cs);
        this.clothTmpQ.copy(this.clothAccum).invert();
        this.clothDir.applyQuaternion(this.clothTmpQ);
        nodes[i].quaternion.setFromUnitVectors(this.clothDown, this.clothDir);
        this.clothAccum.multiply(nodes[i].quaternion);
      }
    }
    this.scarfPrimed = true;
  }

  private updateFaceExpression(
    dt: number,
    elapsed: number,
    expression: HeroExpression,
    turnRate: number,
  ): void {
    // Natural organic blinking (every 2.4..4.8 seconds, with occasional charming double-blink!)
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0 && this.blinkProgress <= 0) {
      this.blinkProgress = 0.001;
    }

    let blinkAmount = 0;
    if (this.blinkProgress > 0) {
      this.blinkProgress += dt / 0.16; // crisp 160ms natural blink
      if (this.blinkProgress >= 1) {
        this.blinkProgress = 0;
        if (this.doubleBlinkQueued) {
          this.doubleBlinkQueued = false;
          this.blinkTimer = 0.12;
        } else {
          const pseudo = Math.abs(Math.sin(elapsed * 12.9898) * 43758.5453) % 1;
          this.doubleBlinkQueued = pseudo > 0.78;
          this.blinkTimer = 2.4 + pseudo * 2.5;
        }
      } else {
        blinkAmount = Math.sin(this.blinkProgress * Math.PI);
      }
    }

    // Subtle lively gaze tracking into turns / around meadow
    let targetGazeX = clamp(this.glanceYaw * 1.35 + turnRate * 0.25 + Math.sin(elapsed * 0.85) * 0.12, -0.75, 0.75);
    let targetGazeY = Math.sin(elapsed * 0.6) * 0.12;
    const pw = this.portraitWeight;
    if (pw > 0) {
      // Portrait: a held, focused glance toward the camera-left focus point (tiny micro-saccade).
      targetGazeX += (PORTRAIT.gazeX + Math.sin(elapsed * 1.3) * 0.015 - targetGazeX) * pw;
      targetGazeY += (PORTRAIT.gazeY - targetGazeY) * pw;
    }
    const gazeRate = pw > 0 ? 1 : 1 - Math.exp(-8 * dt);
    this.gazeX += (targetGazeX - this.gazeX) * gazeRate;
    this.gazeY += (targetGazeY - this.gazeY) * gazeRate;

    // The held portrait glance never catches a half-blink; the lids settle into a focused squint.
    if (pw > 0) blinkAmount = blinkAmount * (1 - pw) + 0.16 * pw;
    this.rig.setFaceExpression(expression, blinkAmount, this.gazeX, this.gazeY, this.portraitFocus);
    // The empty back scabbard tucks behind the shoulder blades in the bust portrait.
    this.rig.setScabbardTuck(pw);
  }

  private applyPoseToBones(p: HeroPose): void {
    const b = this.rig.bones;
    b.bodyScale.scale.set(p.scale.x, p.scale.y, p.scale.z);
    b.pelvis.position.set(p.pelvisPos.x, p.pelvisPos.y, p.pelvisPos.z);
    b.pelvis.rotation.set(p.pelvisRot.x, p.pelvisRot.y, p.pelvisRot.z);
    b.spineLower.rotation.set(p.spineLower.x, p.spineLower.y, p.spineLower.z);
    b.spineUpper.rotation.set(p.spineUpper.x, p.spineUpper.y, p.spineUpper.z);
    b.neck.rotation.set(p.neck.x, p.neck.y, p.neck.z);
    b.head.rotation.set(p.head.x, p.head.y, p.head.z);

    b.upperArmL.rotation.set(p.upperArmL.x, p.upperArmL.y, p.upperArmL.z);
    b.forearmL.rotation.set(p.forearmL.x, p.forearmL.y, p.forearmL.z);
    b.handL.rotation.set(p.handL.x, p.handL.y, p.handL.z);

    b.upperArmR.rotation.set(p.upperArmR.x, p.upperArmR.y, p.upperArmR.z);
    b.forearmR.rotation.set(p.forearmR.x, p.forearmR.y, p.forearmR.z);
    b.handR.rotation.set(p.handR.x, p.handR.y, p.handR.z);

    b.hipL.rotation.set(p.hipL.x, p.hipL.y, p.hipL.z);
    b.shinL.rotation.set(p.shinL.x, p.shinL.y, p.shinL.z);
    b.footL.rotation.set(p.footL.x, p.footL.y, p.footL.z);

    b.hipR.rotation.set(p.hipR.x, p.hipR.y, p.hipR.z);
    b.shinR.rotation.set(p.shinR.x, p.shinR.y, p.shinR.z);
    b.footR.rotation.set(p.footR.x, p.footR.y, p.footR.z);
  }

  dispose(): void {
    this.bladeTrail.dispose();
  }
}
