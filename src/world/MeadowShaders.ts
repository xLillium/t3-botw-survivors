import * as THREE from 'three';
import { MEADOW_TRAILS, meadowTrailAngle } from './WorldTextures';

/**
 * Shared deterministic meadow math (CPU) and GLSL shader chunks (GPU) so
 * terrain, grass carpet roots, plaza cracks, dirt paths, worn patches,
 * cloud shadows, and rolling spring wind stay mathematically identical.
 */

export const PLAZA_COURSES = [1.92, 3.08, 4.55, 6.05, 7.68, 9.24, 10.12] as const;
export const PLAZA_BLOCKS = [6, 12, 16, 20, 24, 28, 32] as const;
export const PLAZA_INNER_CLEAR_RADIUS = 2.35;
export const PLAZA_OUTER_RADIUS = 10.12;

export const PUSHER_COUNT = 16;
export const TELEGRAPH_ZONE_COUNT = 8;

// Linear RGB meadow palette shared identically between CPU grass root sampling
// and GPU terrain shading so blade bases melt invisibly into the ground.
export const DEEP_MEADOW_LINEAR = new THREE.Color(.071, .142, .076);
export const MID_MEADOW_LINEAR = new THREE.Color(.200, .217, .076);
export const SUNLIT_MEADOW_LINEAR = new THREE.Color(.316, .297, .096);
export const HIGHLAND_SAGE_LINEAR = new THREE.Color(0.168, 0.212, 0.086);
export const PATH_EDGE_TINT_LINEAR = new THREE.Color(0.258, 0.194, 0.080);
export const WORN_PATCH_TINT_LINEAR = new THREE.Color(0.228, 0.188, 0.076);
export const PLAZA_MOSS_TINT_LINEAR = new THREE.Color(0.172, 0.214, 0.068);

export interface MeadowSharedUniforms {
  uTime: { value: number };
  uWindStrength: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uWindScroll: { value: THREE.Vector2 };
  uGustWave: { value: THREE.Vector4 };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uShadowColor: { value: THREE.Color };
  uRimColor: { value: THREE.Color };
  uCloudShadowStrength: { value: number };
  uWarmth: { value: number };
  uClimax: { value: number };
  uShrineSpill: THREE.Uniform<THREE.Vector4[]>;
  uPushers: { value: THREE.Vector4[] };
  uWakeEnds: { value: THREE.Vector2[] };
  uPusherCount: { value: number };
  uPusherBounds: { value: THREE.Vector4 };
  uTelegraphZones: { value: THREE.Vector4[] };
  uTelegraphEnds: { value: THREE.Vector2[] };
  uTelegraphCount: { value: number };
  uTelegraphBounds: { value: THREE.Vector4 };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Fast deterministic 2D hash in [0..1]. */
export function hash2D(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/** Smooth 2D value noise in [0..1]. */
export function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/**
 * Shared macro meadow tone [0..1] calibrated for WILDSONG's 46m plateau
 * so sunlit chartreuse glades and lush deep-green hollows read in every frame.
 */
export function sampleMeadowTone(x: number, z: number, y: number): number {
  const nMacro = valueNoise2D(x * 0.048 + 4.1, z * 0.048 - 2.3);
  const nMid = valueNoise2D(x * 0.115 - 7.5, z * 0.115 + 5.2);
  const elevGlow = Math.max(0, Math.min(1, (y + 0.5) * 0.34));
  const groundFold = valueNoise2D(x * 0.29 - z * 0.07, z * 0.23 + 4.7);
  const tone = nMacro * 0.46 + nMid * 0.29 + groundFold * 0.13 + elevGlow * 0.12;
  return Math.max(0, Math.min(1, (tone - 0.46) * 2.6 + 0.49));
}

/**
 * Returns [0..1] for the winding radial trails and a gentle
 * scenic ring connector trail around r ~ 29m.
 */
export function sampleDirtPathMask(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r < 9.2 || r > 50.0) return 0;

  const theta = Math.atan2(z, x);
  const shoulder = (valueNoise2D(x * 0.73, z * 0.73) - 0.5) * 0.82;
  let best = 0;

  // 1. Winding dirt trails radiating from the central plaza
  for (let i = 0; i < MEADOW_TRAILS.length; i++) {
    const dir = MEADOW_TRAILS[i];
    const trailTheta = meadowTrailAngle(dir, r);
    const dAngle = Math.atan2(Math.sin(theta - trailTheta), Math.cos(theta - trailTheta));
    const lateralDist = Math.abs(dAngle) * r;
    const halfWidth = 3.05 + 0.49 * Math.sin(r * 0.39 + dir * 2.1) + shoulder;
    const mask = 1 - smoothstep(halfWidth * 0.20, halfWidth, lateralDist);
    if (mask > best) best = mask;
  }

  // 2. Gentle broken-edged scenic meadow ring trail around r ~ 29.5m
  const ringR = 29.5 + Math.sin(theta * 3.0 + 0.65) * 3.2 + Math.cos(theta * 5.0 - 1.1) * 1.1;
  const distRing = Math.abs(r - ringR);
  const ringBreak = 0.62 + 0.38 * valueNoise2D(x * 0.11 + 1.9, z * 0.11 - 3.4);
  const ringMask = 0.78 * ringBreak * (1 - smoothstep(0.42, 2.32 + shoulder, distRing));
  if (ringMask > best) best = ringMask;

  const fadeIn = smoothstep(9.5, 12.2, r);
  const fadeOut = 1 - smoothstep(42.5, 48.0, r);
  return best * fadeIn * fadeOut;
}

/**
 * Returns [0..1] for subtle natural worn-earth / trampled meadow patches
 * scattered organically across the plateau (keeps ~88%+ pure lush grass carpet).
 */
export function sampleWornPatchMask(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r < 11.5 || r > 44.5) return 0;

  const warpX = (valueNoise2D(x * 0.09 + 6.4, z * 0.09 - 1.8) - 0.5) * 4.5;
  const warpZ = (valueNoise2D(x * 0.09 - 2.7, z * 0.09 + 8.3) - 0.5) * 4.5;
  const n1 = valueNoise2D((x + warpX) * 0.145 + 12.1, (z + warpZ) * 0.145 - 7.3);
  const n2 = valueNoise2D(x * 0.32 - 4.4, z * 0.32 + 5.9);
  const raw = n1 * 0.72 + n2 * 0.28;
  const patch = smoothstep(0.69, 0.85, raw);
  const ringFade = smoothstep(11.5, 14.5, r) * (1 - smoothstep(40.5, 44.5, r));
  return patch * ringFade;
}

/**
 * Returns [0..1] for the central carved limestone plaza, with organically
 * irregular overgrown outer edges so the meadow creeps naturally over the rim.
 */
export function samplePlazaMask(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r > 11.6) return 0;
  if (r < 5.8) return 1;
  const edgeNoise =
    (valueNoise2D(x * 0.42 + 3.1, z * 0.42 - 2.4) - 0.5) * 1.80 +
    (valueNoise2D(x * 1.15 - 5.2, z * 1.15 + 1.7) - 0.5) * 0.48;
  // Broad grass fingers follow pockets of windblown soil in the outer courses.
  const drift = smoothstep(.34, .70, valueNoise2D(x * .24, z * .24 + 6.1));
  const effectiveR = r + edgeNoise + 2.45 * drift;
  return 1 - smoothstep(9.05, 10.35, effectiveR);
}

/**
 * Computes exact linear RGB underlying ground color at (x, z, y) matching
 * the terrain fragment shader so grass blade roots blend invisibly into terrain.
 */
export function computeMeadowGroundColor(
  x: number,
  z: number,
  y: number,
  out: THREE.Color,
  pathMaskOverride?: number,
  wornMaskOverride?: number,
): THREE.Color {
  const r = Math.hypot(x, z);
  const tone = sampleMeadowTone(x, z, y);
  if (tone < 0.5) {
    out.copy(DEEP_MEADOW_LINEAR).lerp(MID_MEADOW_LINEAR, tone * 2.0);
  } else {
    out.copy(MID_MEADOW_LINEAR).lerp(SUNLIT_MEADOW_LINEAR, (tone - 0.5) * 2.0);
  }

  const outerT = smoothstep(38.0, 50.0, r);
  if (outerT > 0) {
    out.lerp(HIGHLAND_SAGE_LINEAR, outerT * 0.42);
  }

  const pathMask = pathMaskOverride ?? sampleDirtPathMask(x, z);
  if (pathMask > 0.12) {
    out.lerp(PATH_EDGE_TINT_LINEAR, smoothstep(0.12, 0.48, pathMask) * 0.48);
  }

  const wornMask = wornMaskOverride ?? sampleWornPatchMask(x, z);
  if (wornMask > 0.08) {
    out.lerp(WORN_PATCH_TINT_LINEAR, smoothstep(0.08, 0.65, wornMask) * 0.42);
  }

  if (r < 10.65) {
    const rimT = 1 - smoothstep(9.1, 10.65, r);
    out.lerp(PLAZA_MOSS_TINT_LINEAR, rimT * 0.55);
  }

  return out;
}

// ============================================================================
// Shared GLSL Shader Chunks
// ============================================================================

export const MEADOW_NOISE_GLSL = /* glsl */ `
  float botwHash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec2 botwHash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  float botwVNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = botwHash12(i);
    float b = botwHash12(i + vec2(1.0, 0.0));
    float c = botwHash12(i + vec2(0.0, 1.0));
    float d = botwHash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float botwFbm3(vec2 p) {
    float s = 0.0;
    float a = 0.54;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 3; i++) {
      s += a * botwVNoise(p);
      p = rot * p * 2.03 + vec2(17.1, 31.7);
      a *= 0.48;
    }
    return s;
  }

  // One broken limestone fleck per cell with a sunward lip and a cool soil
  // socket. Contained silhouettes let us sample just this cell at both scales.
  float embeddedChip(vec2 p) {
    p.x += fract(floor(p.y) * 0.618034);
    vec2 cell = floor(p);
    vec2 seed = botwHash22(cell);
    vec2 q = fract(p) - (0.24 + seed * 0.52);
    q.x += (seed.y - 0.5) * q.y;
    q *= vec2(0.92, 1.35);
    float edge = max(abs(q.x)*0.84 + abs(q.y)*0.40, abs(q.y) + abs(q.x)*0.20);
    float r = 0.07 + 0.14*seed.x;
    float stone = 1.0 - smoothstep(r * 0.69, r, edge);
    float socket = 1.0 - smoothstep(r, r + 0.048, edge);
    float lip = clamp(0.55 - (q.x + q.y)*4.0, 0.18, 1.0);
    float exposed = smoothstep(0.35, 0.83, botwHash12(cell + 17.4));
    return (2.1 * stone * lip - 0.74 * socket) * exposed;
  }

  float sampleGravelClasts(vec2 p, float fade) {
    if (fade <= 0.005) return 0.0;
    float damp = botwVNoise(p * vec2(0.66, 0.41) + vec2(5.1, 0.3));
    float aggregate = embeddedChip(p * 2.7) + embeddedChip(p * 6.1 + 8.3) * 0.48;
    float silt = botwVNoise(p * vec2(2.6, 4.1) + damp);
    return (aggregate * (0.5 + damp) + 2.8 * (damp - 0.56) + 0.75 * (silt - 0.51)) * fade;
  }
`;

/**
 * Shared domain-warped drifting cumulus cloud shadows used identically across
 * terrain, grass carpet, wildflowers, bracken ferns, and tree canopies.
 * Returns [0..1] (0 = cloud shadow pocket, 1 = full sun).
 */
export const MEADOW_CLOUD_SHADOW_GLSL = /* glsl */ `
  vec3 shadeShrineClearing(vec3 color, vec2 worldXZ, float clearing, vec2 windScroll) {
    if (clearing < .002) return color;
    vec2 p = worldXZ * vec2(1.2, .88) - windScroll * .034;
    float leaves = botwVNoise(p) + .36 * botwVNoise(p * 2.72);
    float opening = smoothstep(.75, .91, leaves);
    vec3 canopy = mix(vec3(.28,.43,.60), vec3(.91,.97,.90), opening);
    return color * mix(vec3(1.), canopy, clearing)
      + vec3(.002,.063,.133) * clearing * clearing * (1.-.58*opening);
  }

  float sampleBotwCloudSun(vec2 worldXZ, vec2 windScroll) {
    vec2 drift = worldXZ * vec2(.058,.034) - windScroll * 0.036;
    float w = botwVNoise(drift * 0.85 + vec2(4.2, -1.7)) - 0.5;
    vec2 q = drift + vec2(w * 0.65, -w * 0.52);
    float c1 = botwVNoise(q);
    float c2 = botwVNoise(mat2(0.80, -0.60, 0.60, 0.80) * q * 2.03 + vec2(17.1, 31.7));
    float cumulus = c1 * 0.68 + c2 * 0.32;
    float dapple = botwVNoise(worldXZ * vec2(.32,.23) - windScroll * .029 + w);
    return mix(.22, 1., smoothstep(.28, .65, cumulus + (dapple-.5)*.24));
  }
`;

/**
 * 4-harmonic damped-spring rolling meadow wind combined with WILDSONG's
 * traveling Gaussian gust wave (uGustWave). Returns vec2(springBend, gustCrest).
 */
export const MEADOW_SPRING_WIND_GLSL = /* glsl */ `
  uniform float uTime;
  uniform float uWindStrength;
  uniform vec2 uWindDir;
  uniform vec4 uGustWave;

  float windSpringHarmonic(vec2 phasor, float n) {
    float ratio = n / 3.35;
    float rp = 1.0 - ratio * ratio;
    float loss = 0.48 * ratio;
    return (rp * phasor.x + loss * phasor.y) / (rp * rp + loss * loss);
  }

  float sampleTravelGust(vec2 worldXZ) {
    if (uGustWave.z <= 0.001) return 0.0;
    float d = (dot(worldXZ, uWindDir) - uGustWave.x) * uGustWave.y;
    return uGustWave.z * exp(-d * d);
  }

  vec2 evalMeadowSpringWind(vec2 worldXZ, float phaseJitter) {
    float strength = clamp(uWindStrength, 0.0, 2.0);
    if (strength <= 0.001) return vec2(0.0);
    float period = 4.9;
    float cycles = mod(uTime, 3.0 * period) / period - dot(worldXZ, uWindDir) * 0.038;
    float env = 0.84 + 0.16 * cos(2.0943951 * cycles);
    float ph = 6.2831853 * fract(cycles - 0.036 * (phaseJitter - 0.5));
    vec2 h1 = vec2(cos(ph), sin(ph));
    vec2 h2 = vec2(2.0*h1.x*h1.x-1.0, 2.0*h1.x*h1.y);
    vec2 h3 = 2.0*h1.x*h2 - h1;
    vec2 h4 = 2.0*h1.x*h3 - h2;
    float bend = (35.0
      - 56.0 * windSpringHarmonic(h1, 1.0)
      + 28.0 * windSpringHarmonic(h2, 2.0)
      - 8.0 * windSpringHarmonic(h3, 3.0)
      + windSpringHarmonic(h4, 4.0)) / 128.0;
    float gustPeak = 0.5 - 0.5 * h1.x;
    gustPeak *= gustPeak;
    float travelGust = sampleTravelGust(worldXZ);
    float strengthScale = mix(0.32, 1.08, clamp(strength, 0.0, 1.25));
    float totalBend = ((0.16 + bend * 1.18) * env * strengthScale) + travelGust * 0.62;
    float totalCrest = clamp(gustPeak * env * strengthScale + travelGust * 0.85, 0.0, 1.0);
    return vec2(totalBend, totalCrest);
  }
`;

/**
 * WILDSONG's 16-slot hero + enemy grass parting with 0.4s exponential wake trail.
 * Returns vec3(pushXZ.x, pushXZ.y, bendAmount).
 */
export const MEADOW_PARTING_GLSL = /* glsl */ `
  uniform vec4 uPushers[16];
  uniform vec4 uPusherBounds;
  uniform vec2 uWakeEnds[16];
  uniform int uPusherCount;
  uniform vec4 uTelegraphZones[8];
  uniform vec2 uTelegraphEnds[8];
  uniform vec4 uTelegraphBounds;
  uniform int uTelegraphCount;

  vec3 plantParting(vec2 anchor) {
    vec3 strongest = vec3(0.0);
    if (uPusherCount <= 0) return strongest;
    if (any(lessThan(anchor, uPusherBounds.xy)) || any(greaterThan(anchor, uPusherBounds.zw))) {
      return strongest;
    }
    for (int i = 0; i < 16; i++) {
      if (i >= uPusherCount) break;
      vec4 p = uPushers[i];
      vec2 delta = anchor - p.xy;
      vec2 trail = uWakeEnds[i] - p.xy;
      float along = clamp(dot(delta, trail) / max(0.0001, dot(trail, trail)), 0.0, 1.0);
      delta -= trail * along;
      float r2 = dot(delta, delta);
      if (r2 >= p.z * p.z) continue;
      float dist = sqrt(r2);
      float bend = (1.0 - smoothstep(0.0, p.z, dist)) * p.w * (1.0 - 0.78 * along);
      if (bend > strongest.z) {
        strongest = vec3((delta / max(0.12, dist)) * bend, bend);
      }
    }
    return strongest;
  }

  // Flattens meadow grass & flowers inside active enemy ground telegraph footprints
  // so warnings stay 100% crisp under hardware depthTest on every tier (High/Low, desktop/mobile).
  // Returns vec3(outwardDirXZ.x, outwardDirXZ.y, flattenAmount 0..1).
  vec3 sampleTelegraphFlatten(vec2 anchor) {
    vec3 strongest = vec3(0.0);
    if (uTelegraphCount <= 0) return strongest;
    if (any(lessThan(anchor, uTelegraphBounds.xy)) || any(greaterThan(anchor, uTelegraphBounds.zw))) {
      return strongest;
    }
    for (int i = 0; i < 8; i++) {
      if (i >= uTelegraphCount) break;
      vec4 z = uTelegraphZones[i];
      if (z.w <= 0.001) continue;
      vec2 delta = anchor - z.xy;
      vec2 seg = uTelegraphEnds[i] - z.xy;
      float segLen2 = dot(seg, seg);
      float along = segLen2 > 0.0001 ? clamp(dot(delta, seg) / segLen2, 0.0, 1.0) : 0.0;
      delta -= seg * along;
      float r2 = dot(delta, delta);
      float outerR = z.z + 0.45;
      if (r2 >= outerR * outerR) continue;
      float dist = sqrt(r2);
      // Full flatten inside z.z, smooth feathered transition over 0.45m border
      float flatten = (1.0 - smoothstep(z.z * 0.92, outerR, dist)) * z.w;
      if (flatten > strongest.z) {
        vec2 dir = dist > 0.001 ? delta / dist : vec2(1.0, 0.0);
        strongest = vec3(dir, flatten);
      }
    }
    return strongest;
  }
`;

/**
 * Real-time directional shadow map sampler compatible with Three r184 MeshToonMaterial
 * (which already includes <shadowmap_pars_fragment>).
 */
export const MEADOW_DIR_SHADOW_GLSL = /* glsl */ `
  float sampleMeadowShadowMask() {
    float shadow = 1.0;
    #ifdef USE_SHADOWMAP
      #if NUM_DIR_LIGHT_SHADOWS > 0
        DirectionalLightShadow dirLightShadow;
        #pragma unroll_loop_start
        for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i++) {
          dirLightShadow = directionalLightShadows[i];
          shadow *= receiveShadow
            ? getShadow(
                directionalShadowMap[i],
                dirLightShadow.shadowMapSize,
                dirLightShadow.shadowIntensity,
                dirLightShadow.shadowBias,
                dirLightShadow.shadowRadius,
                vDirectionalShadowCoord[i]
              )
            : 1.0;
        }
        #pragma unroll_loop_end
      #endif
    #endif
    return shadow;
  }

  // Skylight scattered into cast shadows, in linear RGB.
  vec3 meadowShadowBounce(float visibility, float climax) {
    return mix(vec3(.017,.030,.049), vec3(.020,.018,.036), climax) * (1.0 - visibility);
  }

  vec3 evalMeadowPointLights(vec3 viewN, vec3 albedo) {
    vec3 acc = vec3(0.0);
    #if NUM_POINT_LIGHTS > 0
      PointLight pl;
      vec3 lVec;
      float lDist;
      float atten;
      #pragma unroll_loop_start
      for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
        pl = pointLights[i];
        lVec = pl.position + vViewPosition;
        lDist = length(lVec);
        atten = getDistanceAttenuation(lDist, pl.distance, pl.decay);
        if (atten > 0.001) {
          float ndl = max(dot(viewN, lVec / max(lDist, 1e-4)), 0.0);
          float wrap = 0.35 + 0.65 * ndl;
          acc += pl.color * atten * wrap * (albedo * 0.65 + vec3(0.06));
        }
      }
      #pragma unroll_loop_end
    #endif
    return acc;
  }
`;

/**
 * Vertex-stage form of evalMeadowPointLights for dense foliage. Point lights
 * fall off over metres, so evaluating them per vertex and interpolating the
 * light sum matches the per-fragment result on 0.1-0.4m blades. Because the
 * albedo factor is shared by every light,
 *   evalMeadowPointLights(viewN, albedo) == sum * (albedo * 0.65 + 0.06)
 * where sum is this function's output for the same normal. Both the front
 * normal and the back-face normal are evaluated in one pass; the fragment
 * shader selects one with gl_FrontFacing.
 *
 * Declares pointLights for the vertex stage with the same struct as
 * three's lights_pars_begin, so the uniform links across both stages.
 * Prepend before <common>: it uses no three helpers.
 */
export const MEADOW_VERTEX_POINT_LIGHTS_GLSL = /* glsl */ `
  #if NUM_POINT_LIGHTS > 0
    struct PointLight {
      vec3 position;
      vec3 color;
      float distance;
      float decay;
    };
    uniform PointLight pointLights[ NUM_POINT_LIGHTS ];

    // Identical to three's getDistanceAttenuation (lights_pars_begin).
    float meadowPointAttenuation(float lightDistance, float cutoffDistance, float decayExponent) {
      float distanceFalloff = 1.0 / max(pow(lightDistance, decayExponent), 0.01);
      if (cutoffDistance > 0.0) {
        float q = lightDistance / cutoffDistance;
        q *= q;
        float w = clamp(1.0 - q * q, 0.0, 1.0);
        distanceFalloff *= w * w;
      }
      return distanceFalloff;
    }
  #endif

  void evalMeadowPointLightPair(vec3 viewPos, vec3 viewNFront, vec3 viewNBack, out vec3 front, out vec3 back) {
    front = vec3(0.0);
    back = vec3(0.0);
    #if NUM_POINT_LIGHTS > 0
      PointLight pl;
      vec3 lVec;
      float lDist;
      float atten;
      #pragma unroll_loop_start
      for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
        pl = pointLights[i];
        lVec = pl.position - viewPos;
        lDist = length(lVec);
        atten = meadowPointAttenuation(lDist, pl.distance, pl.decay);
        if (atten > 0.001) {
          vec3 lDir = lVec / max(lDist, 1e-4);
          vec3 lCol = pl.color * atten;
          front += lCol * (0.35 + 0.65 * max(dot(viewNFront, lDir), 0.0));
          back += lCol * (0.35 + 0.65 * max(dot(viewNBack, lDir), 0.0));
        }
      }
      #pragma unroll_loop_end
    #endif
  }
`;
