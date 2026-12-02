import * as THREE from 'three';
import { getTerrainHeight } from '../types/contracts';
import { createSeededRandom } from '../utils/random';
import {
  MEADOW_CLOUD_SHADOW_GLSL,
  MEADOW_DIR_SHADOW_GLSL,
  MEADOW_NOISE_GLSL,
  MEADOW_PARTING_GLSL,
  MEADOW_SPRING_WIND_GLSL,
  PLAZA_BLOCKS,
  PLAZA_COURSES,
  PLAZA_INNER_CLEAR_RADIUS,
  computeMeadowGroundColor,
  sampleDirtPathMask,
  sampleMeadowTone,
  samplePlazaMask,
  sampleWornPatchMask,
  valueNoise2D,
  type MeadowSharedUniforms,
} from './MeadowShaders';

/**
 * Lush BotW-style meadow carpet: one instanced draw call of curved, tapered,
 * wide-based grass tufts that melt into the terrain colour at their roots,
 * plus three wildflower species swaying in the same rolling spring wind and
 * parting around the hero and enemies through WILDSONG's 16-slot pushers.
 *
 * All placement is deterministic (createSeededRandom) and both quality tiers
 * render a prefix of one interleaved candidate order, so Low quality still
 * covers the whole playable meadow and the overgrown plaza rim/cracks.
 */

export interface MeadowGrassOptions {
  uniforms: MeadowSharedUniforms;
  arenaRadius: number;
  isClearForDecor: (x: number, z: number, footprint: number) => boolean;
}

const TAU = Math.PI * 2;

export const HIGH_GRASS_COUNT = 26000;
export const LOW_GRASS_COUNT = 13800;
const PLAZA_RIM_TARGET = 280;
const PLAZA_CRACK_TARGET = 370;
const MEADOW_SPARE_FACTOR = 1.12;
/** Plaza candidates spread over this leading fraction of the candidate order. */
const PLAZA_ORDER_SPAN = 0.86;
const GRASS_FOOTPRINT = 0.36;
const FLOWER_FOOTPRINT = 0.34;
const LOW_FLOWER_FRACTION = 0.55;
const LOW_QUALITY_WIDTH_BOOST = 1.28;

// Candidate record layout (floats per slot)
const C_X = 0;
const C_Y = 1;
const C_Z = 2;
const C_ROT_Y = 3;
const C_TILT_X = 4;
const C_TILT_Z = 5;
const C_SCALE_XZ = 6;
const C_SCALE_Y = 7;
const C_HUE = 8;
const C_PHASE = 9;
const C_STIFF = 10;
const C_GR = 11;
const C_GG = 12;
const C_GB = 13;
const C_STRIDE = 14;

// Flower slot layout
const F_X = 0;
const F_Y = 1;
const F_Z = 2;
const F_ROT_Y = 3;
const F_SCALE = 4;
const F_STRIDE = 5;

const PLAZA_CRACK_MOSS = new THREE.Color(0.142, 0.188, 0.048);

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// ============================================================================
// Geometry
// ============================================================================

/**
 * 3 fuller fanned, curved, tapered blades per tuft (4 rows / 7 verts / 5 tris
 * per blade = 15 tris per tuft). Wide bases, V-fold outward normals and
 * skyward roots so tufts read as soft painterly clumps, not spikes.
 * Unit height: the tallest blade is 1.0, instance scale Y sets metres.
 */
export function buildStylizedGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const bladeConfigs = [
    { rotY: 0.0, lean: 0.17, width: 0.195, height: 1.0, offsetX: -0.074, offsetZ: 0.012 },
    { rotY: 2.12, lean: 0.22, width: 0.18, height: 0.9, offsetX: 0.076, offsetZ: 0.044 },
    { rotY: 4.16, lean: 0.15, width: 0.165, height: 0.8, offsetX: 0.004, offsetZ: -0.072 },
  ];

  let vertOffset = 0;
  for (const cfg of bladeConfigs) {
    const c = Math.cos(cfg.rotY);
    const s = Math.sin(cfg.rotY);
    const pushVert = (
      lx: number,
      ly: number,
      lz: number,
      u: number,
      v: number,
      nx: number,
      ny: number,
      nz: number,
    ): void => {
      positions.push(lx * c + lz * s + cfg.offsetX, ly, -lx * s + lz * c + cfg.offsetZ);
      uvs.push(u, v);
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const ux = nx / nLen;
      const uy = ny / nLen;
      const uz = nz / nLen;
      normals.push(ux * c + uz * s, uy, -ux * s + uz * c);
    };

    const h = cfg.height;
    const w0 = cfg.width * 0.5;
    const w1 = cfg.width * 0.39;
    const w2 = cfg.width * 0.2;
    // Outward lean follows a soft quadratic arc so blades curve, not kink
    const lean = cfg.lean * h;

    // Row 0: root (skyward normal so the base shades like the ground)
    pushVert(-w0, 0, 0, 0, 0, -0.22, 0.92, 0.3);
    pushVert(w0, 0, 0, 1, 0, 0.22, 0.92, 0.3);
    // Row 1: lower body with V-fold across width
    pushVert(-w1, h * 0.36, lean * 0.16, 0, 0.36, -0.32, 0.78, 0.52);
    pushVert(w1, h * 0.36, lean * 0.16, 1, 0.36, 0.32, 0.78, 0.52);
    // Row 2: upper body
    pushVert(-w2, h * 0.72, lean * 0.56, 0, 0.72, -0.28, 0.62, 0.72);
    pushVert(w2, h * 0.72, lean * 0.56, 1, 0.72, 0.28, 0.62, 0.72);
    // Row 3: tapered tip
    pushVert(0, h, lean, 0.5, 1.0, 0.0, 0.52, 0.85);

    const o = vertOffset;
    indices.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    indices.push(o + 2, o + 3, o + 4, o + 3, o + 5, o + 4);
    indices.push(o + 4, o + 5, o + 6);
    vertOffset += 7;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

interface FlowerShape {
  stemH: number;
  petals: number;
  innerR: number;
  tipR: number;
  petalHalfAngle: number;
  petalLift: number;
  centerR: number;
}

/**
 * Slender curved stem + two leaves + cupped petal crown. uv.x tags the part
 * (0 stem/leaf, 0.5 blossom centre, 1 petal); uv.y is the height fraction.
 */
function buildWildflowerGeometry(shape: FlowerShape): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const topH = shape.stemH + shape.petalLift + 0.02;
  const lean = 0.035;

  const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number, part: number): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    const nLen = Math.hypot(nx, ny, nz) || 1;
    normals.push(nx / nLen, ny / nLen, nz / nLen);
    uvs.push(part, Math.min(1, Math.max(0, y / topH)));
    return idx;
  };

  // Stem ribbon, 2 segments, gentle curve toward +z
  const stemRows: number[] = [];
  for (let s = 0; s <= 2; s++) {
    const t = s / 2;
    const hw = 0.016 * (1 - 0.35 * t);
    const z = lean * t * t;
    stemRows.push(push(-hw, t * shape.stemH, z, 0, 0.35, 1, 0));
    stemRows.push(push(hw, t * shape.stemH, z, 0, 0.35, 1, 0));
  }
  for (let s = 0; s < 2; s++) {
    const a = stemRows[s * 2];
    const b = stemRows[s * 2 + 1];
    const c = stemRows[s * 2 + 2];
    const d = stemRows[s * 2 + 3];
    indices.push(a, b, c, b, d, c);
  }

  // Two lanceolate leaves near the base
  const leaves = [
    { y: shape.stemH * 0.16, yaw: 0.5, len: 0.15 },
    { y: shape.stemH * 0.32, yaw: 0.5 + Math.PI * 0.92, len: 0.12 },
  ];
  for (const leaf of leaves) {
    const dx = Math.cos(leaf.yaw);
    const dz = Math.sin(leaf.yaw);
    const px = -dz;
    const pz = dx;
    const z0 = lean * (leaf.y / shape.stemH) ** 2;
    const base = push(0, leaf.y, z0, 0, 1, 0, 0);
    const mid = leaf.len * 0.45;
    const l = push(dx * mid + px * 0.026, leaf.y + 0.035, z0 + dz * mid + pz * 0.026, dx * 0.3, 0.9, dz * 0.3, 0);
    const r = push(dx * mid - px * 0.026, leaf.y + 0.035, z0 + dz * mid - pz * 0.026, dx * 0.3, 0.9, dz * 0.3, 0);
    const tip = push(dx * leaf.len, leaf.y + 0.05, z0 + dz * leaf.len, dx * 0.4, 0.85, dz * 0.4, 0);
    indices.push(base, r, l, l, r, tip);
  }

  // Blossom centre disc
  const cy = shape.stemH + 0.008;
  const cz = lean;
  const centre = push(0, cy + 0.012, cz, 0, 1, 0, 0.5);
  const ring: number[] = [];
  const ringN = Math.max(5, shape.petals);
  for (let i = 0; i < ringN; i++) {
    const a = (i / ringN) * TAU;
    ring.push(push(Math.cos(a) * shape.centerR, cy + 0.004, cz + Math.sin(a) * shape.centerR, 0, 1, 0, 0.5));
  }
  for (let i = 0; i < ringN; i++) {
    indices.push(centre, ring[(i + 1) % ringN], ring[i]);
  }

  // Cupped petals
  for (let p = 0; p < shape.petals; p++) {
    const a = (p / shape.petals) * TAU + 0.3;
    const aL = a - shape.petalHalfAngle;
    const aR = a + shape.petalHalfAngle;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const i0 = push(Math.cos(aL) * shape.innerR, cy, cz + Math.sin(aL) * shape.innerR, 0, 1, 0, 1);
    const i1 = push(Math.cos(aR) * shape.innerR, cy, cz + Math.sin(aR) * shape.innerR, 0, 1, 0, 1);
    const wide = shape.tipR * 0.72;
    const m0 = push(
      Math.cos(a - shape.petalHalfAngle * 1.15) * wide,
      cy + shape.petalLift * 0.55,
      cz + Math.sin(a - shape.petalHalfAngle * 1.15) * wide,
      -ca * 0.35, 0.92, -sa * 0.35, 1,
    );
    const m1 = push(
      Math.cos(a + shape.petalHalfAngle * 1.15) * wide,
      cy + shape.petalLift * 0.55,
      cz + Math.sin(a + shape.petalHalfAngle * 1.15) * wide,
      -ca * 0.35, 0.92, -sa * 0.35, 1,
    );
    const tip = push(ca * shape.tipR, cy + shape.petalLift, cz + sa * shape.tipR, -ca * 0.45, 0.88, -sa * 0.45, 1);
    indices.push(i0, i1, m0, i1, m1, m0, m0, m1, tip);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// ============================================================================
// Shaders
// ============================================================================

const GRASS_VERTEX_PARS = /* glsl */ `
  attribute vec3 aBladeMeta;   // x = hueTint, y = phase, z = bend stiffness
  attribute vec3 aGroundColor; // linear terrain colour under the root
  uniform float uLowQualityWidthBoost;
  varying float vMgHeightT;
  varying float vMgWindCrest;
  varying float vMgHueTint;
  varying vec3 vMgGroundColor;
  varying vec3 vMgNormal;
  varying vec3 vMgWorldPos;
  ${MEADOW_SPRING_WIND_GLSL}
  ${MEADOW_PARTING_GLSL}
`;

const GRASS_VERTEX_MAIN = /* glsl */ `
  #include <begin_vertex>
  float mgH = clamp(uv.y, 0.0, 1.0);
  vMgHeightT = mgH;
  vMgHueTint = aBladeMeta.x;
  vMgGroundColor = aGroundColor;

  // Low quality widens blades a touch so a sparser carpet still reads continuous
  transformed.x *= 1.0 + (uLowQualityWidthBoost - 1.0) * (1.0 - mgH * 0.15);

  mat3 mgInst = mat3(instanceMatrix);
  vec3 mgC0 = mgInst[0];
  vec3 mgC1 = mgInst[1];
  vec3 mgC2 = mgInst[2];
  vec3 mgInvSq = 1.0 / max(vec3(dot(mgC0, mgC0), dot(mgC1, mgC1), dot(mgC2, mgC2)), vec3(1e-6));
  vec3 mgOrigin = instanceMatrix[3].xyz;
  float mgBladeH = max(0.12, length(mgC1));

  // Rolling spring wind + travelling gust wave + per-blade flutter
  vec2 mgWind = evalMeadowSpringWind(mgOrigin.xz, aBladeMeta.y * 0.15915494);
  float mgGust = mgWind.y;
  float mgFlutter = sin(uTime * 5.2 + aBladeMeta.y * 6.2831853) * (0.045 + 0.14 * mgGust)
                  * clamp(uWindStrength, 0.0, 1.5);
  float mgTotal = (mgWind.x + mgFlutter) * aBladeMeta.z;
  vMgWindCrest = clamp(mgGust * 0.82 + mgWind.x * 0.25, 0.0, 1.0);

  // Hero + enemy parting with wake trail, plus active ground telegraph flattening
  vec3 mgPart = plantParting(mgOrigin.xz);
  vec3 mgTele = sampleTelegraphFlatten(mgOrigin.xz);
  float mgFlat = mgTele.z;
  vec2 mgAmp = (uWindDir * (mgTotal * 0.56 * mgBladeH) + mgPart.xy * (0.62 * min(1.0, mgBladeH * 1.6))) * (1.0 - mgFlat * 0.85)
             + mgTele.xy * (0.34 * mgFlat * mgBladeH);

  float mgBendW = mgH * mgH;
  vec2 mgDispXZ = mgAmp * mgBendW;
  float mgDispY = -(length(mgDispXZ) * 0.28 + mgPart.z * 0.2 * mgBladeH * mgBendW) * (1.0 - mgFlat * 0.85);
  vec3 mgDispW = vec3(mgDispXZ.x, mgDispY, mgDispXZ.y);
  // Press blades cleanly below the ground telegraph plane (y = ground + 0.085m) when inside a warning footprint
  transformed.y *= 1.0 - 0.96 * mgFlat;
  // World displacement -> instance-local (columns of R*S are orthogonal)
  transformed += vec3(dot(mgDispW, mgC0), dot(mgDispW, mgC1), dot(mgDispW, mgC2)) * mgInvSq;

  // Analytical Jacobian normal: D(y) = A * (y/H)^2 -> n.y -= f'(y) * dot(A, n.xz)
  vec3 mgN = mat3(modelMatrix) * (mgInst * (normal * mgInvSq));
  mgN = normalize(mgN + vec3(0.0, 1e-5, 0.0));
  float mgDBend = 2.0 * mgH / mgBladeH;
  mgN.y -= clamp(dot(mgN.xz, mgAmp * mgDBend) * 0.62, -0.9, 0.9);
  mgN = normalize(mgN + vec3(0.0, 1e-5, 0.0));
  vMgNormal = normalize(mix(mgN, vec3(0.0, 1.0, 0.0), 0.28));
  vMgWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
`;

const MEADOW_FRAGMENT_PARS = /* glsl */ `
  uniform vec2 uWindScroll;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uShadowColor;
  uniform vec3 uRimColor;
  uniform float uCloudShadowStrength;
  uniform float uWarmth;
  uniform float uClimax;
  ${MEADOW_NOISE_GLSL}
  ${MEADOW_CLOUD_SHADOW_GLSL}
`;

const GRASS_FRAGMENT_PARS = /* glsl */ `
  varying float vMgHeightT;
  varying float vMgWindCrest;
  varying float vMgHueTint;
  varying vec3 vMgGroundColor;
  varying vec3 vMgNormal;
  varying vec3 vMgWorldPos;
  ${MEADOW_FRAGMENT_PARS}
`;

const GRASS_FRAGMENT_MAIN = /* glsl */ `
  float h = clamp(vMgHeightT, 0.0, 1.0);
  vec3 N = normalize(vMgNormal + vec3(0.0, 1e-5, 0.0));
  if (!gl_FrontFacing) {
    N = normalize(vec3(-N.x * 0.5, abs(N.y) + 0.35, -N.z * 0.5));
  }
  vec3 L = normalize(uSunDir + vec3(0.0, 1e-5, 0.0));
  vec3 toCam = cameraPosition - vMgWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);

  // Root takes the exact ground colour, rich emerald-olive body, sunlit golden-chartreuse tips
  vec3 rootCol = vMgGroundColor * 0.98;
  vec3 midCol = mix(vec3(0.148, 0.214, 0.036), vec3(0.228, 0.284, 0.048), vMgHueTint);
  vec3 tipCol = mix(vec3(0.320, 0.376, 0.056), vec3(0.455, 0.462, 0.072), vMgHueTint);
  vec3 albedo = mix(rootCol, midCol, smoothstep(0.0, 0.44, h));
  albedo = mix(albedo, tipCol, smoothstep(0.42, 1.0, h));

  // Shared cloud shadows + real directional cast shadows (identical to terrain)
  // On Low quality (uCloudShadowStrength == 0), hold a balanced 0.86 sun factor so tips stay lush, not pale.
  float cloudSun = uCloudShadowStrength > 0.001
    ? mix(1.0, sampleBotwCloudSun(vMgWorldPos.xz, uWindScroll), uCloudShadowStrength)
    : 0.86;
  float dirShadow = sampleMeadowShadowMask();

  // Soft cel sun: roots use the terrain's ground term so the seam disappears
  float NdotL = dot(N, L);
  float bladeLit = smoothstep(-0.22, 0.38, NdotL);
  float groundLit = smoothstep(-0.06, 0.24, L.y);
  float litStep = mix(groundLit, bladeLit, smoothstep(0.0, 0.35, h)) * mix(0.32, 1.0, dirShadow);

  vec3 shadowFloor = mix(vec3(0.12, 0.18, 0.26), vec3(0.16, 0.08, 0.11), uClimax);
  vec3 shadowTint = mix(vec3(0.44, 0.55, 0.68), max(uShadowColor * 1.22, shadowFloor), 0.65);
  vec3 shadowTone = albedo * shadowTint;

  float waveHighlight = smoothstep(0.26, 0.90, vMgWindCrest) * smoothstep(0.24, 1.0, h);
  float sunLightMod = mix(0.80, 1.08, cloudSun) + vMgWindCrest * 0.072 + waveHighlight * 0.19;
  vec3 litTone = albedo * mix(vec3(1.0), uSunColor, mix(0.46, 0.70, uWarmth)) * sunLightMod;
  litTone = mix(shadowTone * 1.10, litTone, mix(0.44, 1.0, cloudSun));
  vec3 col = mix(shadowTone, litTone, litStep);

  // Gentle turf-base occlusion (stays close to 1.0 at soil line so roots melt seamlessly into ground)
  col *= mix(0.94, 1.0, smoothstep(0.0, 0.25, h));

  // Beer-Lambert chlorophyll transmission when the sun shines through blades
  float bladeThick = mix(0.088, 0.020, h);
  vec3 chloroTrans = exp(-vec3(15.0, 6.5, 42.0) * bladeThick / max(abs(NdotL), 0.36));
  float backBase = max(dot(V, -L), 0.0);
  float backWrap = max(dot(-N, L), 0.0) * 0.65 + 0.35 * (backBase * backBase * backBase);
  float sssAmt = (0.62 * backWrap + 0.38 * waveHighlight) * cloudSun * dirShadow * smoothstep(0.08, 0.48, h);
  col += albedo * chloroTrans * uSunColor * sssAmt;

  // Gust tip catchlight rolling across the meadow
  col += uRimColor * pow(max(0.0001, h), 2.5) * (0.024 + 0.095 * waveHighlight)
       * cloudSun * mix(0.45, 1.0, dirShadow);

  // Warden sunset grade (matches terrain; no Blood Moon blackout)
  if (uClimax > 0.001) {
    vec3 sunsetGrade = col * vec3(1.12, 0.74, 0.62) + vec3(0.028, 0.009, 0.008) * (0.4 + 0.6 * vMgWindCrest);
    col = mix(col, sunsetGrade, uClimax * 0.52);
  }

  // Strictly sub-bloom base clamp, then apply dynamic VFX point lights
  col = clamp(col, vec3(0.0), vec3(0.92));
  vec3 viewN = normalize((viewMatrix * vec4(N, 0.0)).xyz + vec3(0.0, 1e-5, 0.0));
  outgoingLight = min(col + evalMeadowPointLights(viewN, albedo), vec3(0.98));
  #include <opaque_fragment>
`;

const FLOWER_VERTEX_PARS = /* glsl */ `
  varying float vFlHeightT;
  varying float vFlPart;
  varying float vFlCrest;
  varying vec3 vFlNormal;
  varying vec3 vFlWorldPos;
  ${MEADOW_SPRING_WIND_GLSL}
  ${MEADOW_PARTING_GLSL}
`;

const FLOWER_VERTEX_MAIN = /* glsl */ `
  #include <begin_vertex>
  float flH = clamp(uv.y, 0.0, 1.0);
  vFlHeightT = flH;
  vFlPart = uv.x;

  mat3 flInst = mat3(instanceMatrix);
  vec3 flC0 = flInst[0];
  vec3 flC1 = flInst[1];
  vec3 flC2 = flInst[2];
  vec3 flInvSq = 1.0 / max(vec3(dot(flC0, flC0), dot(flC1, flC1), dot(flC2, flC2)), vec3(1e-6));
  vec3 flOrigin = instanceMatrix[3].xyz;
  float flScale = max(0.1, length(flC1));
  float flPhase = fract(sin(dot(flOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453);

  vec2 flWind = evalMeadowSpringWind(flOrigin.xz, flPhase);
  float flFlutter = sin(uTime * 4.6 + flPhase * 6.2831853) * (0.05 + 0.12 * flWind.y)
                  * clamp(uWindStrength, 0.0, 1.5);
  vFlCrest = clamp(flWind.y * 0.82 + flWind.x * 0.25, 0.0, 1.0);

  vec3 flPart = plantParting(flOrigin.xz);
  vec3 flTele = sampleTelegraphFlatten(flOrigin.xz);
  float flFlat = flTele.z;
  vec2 flAmp = (uWindDir * ((flWind.x + flFlutter) * 0.42 * flScale) + flPart.xy * 0.45) * (1.0 - flFlat * 0.85)
             + flTele.xy * (0.28 * flFlat * flScale);
  float flBend = flH * flH;
  vec2 flDisp = flAmp * flBend;
  vec3 flDispW = vec3(flDisp.x, -(length(flDisp) * 0.26 + flPart.z * 0.12 * flBend) * (1.0 - flFlat * 0.85), flDisp.y);
  transformed.y *= 1.0 - 0.96 * flFlat;
  transformed += vec3(dot(flDispW, flC0), dot(flDispW, flC1), dot(flDispW, flC2)) * flInvSq;

  vFlNormal = normalize(mat3(modelMatrix) * (flInst * (normal * flInvSq)) + vec3(0.0, 1e-5, 0.0));
  vFlWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
`;

const FLOWER_FRAGMENT_PARS = /* glsl */ `
  uniform vec3 uPetalColor;
  uniform vec3 uCenterColor;
  uniform vec3 uStemColor;
  varying float vFlHeightT;
  varying float vFlPart;
  varying float vFlCrest;
  varying vec3 vFlNormal;
  varying vec3 vFlWorldPos;
  ${MEADOW_FRAGMENT_PARS}
`;

const FLOWER_FRAGMENT_MAIN = /* glsl */ `
  vec3 N = normalize(vFlNormal + vec3(0.0, 1e-5, 0.0));
  if (!gl_FrontFacing) N = normalize(vec3(-N.x * 0.5, abs(N.y) + 0.35, -N.z * 0.5));
  vec3 L = normalize(uSunDir + vec3(0.0, 1e-5, 0.0));
  vec3 toCam = cameraPosition - vFlWorldPos;
  vec3 V = toCam / max(length(toCam), 1e-4);

  float isPetal = step(0.75, vFlPart);
  float isCenter = step(0.25, vFlPart) * (1.0 - isPetal);
  vec3 stem = uStemColor * mix(0.78, 1.0, smoothstep(0.0, 0.5, vFlHeightT));
  vec3 albedo = mix(stem, uCenterColor, isCenter);
  albedo = mix(albedo, uPetalColor, isPetal);

  float cloudSun = uCloudShadowStrength > 0.001
    ? mix(1.0, sampleBotwCloudSun(vFlWorldPos.xz, uWindScroll), uCloudShadowStrength)
    : 0.86;
  float dirShadow = sampleMeadowShadowMask();

  float NdotL = dot(N, L);
  float litStep = smoothstep(-0.2, 0.4, NdotL) * mix(0.32, 1.0, dirShadow);
  vec3 shadowFloor = mix(vec3(0.12, 0.18, 0.26), vec3(0.16, 0.08, 0.11), uClimax);
  vec3 shadowTone = albedo * mix(vec3(0.44, 0.55, 0.68), max(uShadowColor * 1.22, shadowFloor), 0.65);
  vec3 litTone = albedo * mix(vec3(1.0), uSunColor, mix(0.38, 0.62, uWarmth))
               * (mix(0.84, 1.08, cloudSun) + vFlCrest * 0.06);
  litTone = mix(shadowTone * 1.12, litTone, mix(0.46, 1.0, cloudSun));
  vec3 col = mix(shadowTone, litTone, litStep);

  // Thin petals glow softly when backlit
  float backBase = max(dot(V, -L), 0.0);
  col += albedo * uSunColor * (backBase * backBase) * 0.22 * isPetal * cloudSun * dirShadow;
  col += uRimColor * 0.035 * isPetal * smoothstep(0.3, 0.9, vFlCrest) * cloudSun;

  if (uClimax > 0.001) {
    vec3 sunsetGrade = col * vec3(1.12, 0.74, 0.62) + vec3(0.024, 0.008, 0.007);
    col = mix(col, sunsetGrade, uClimax * 0.52);
  }

  col = clamp(col, vec3(0.0), vec3(0.92));
  vec3 viewN = normalize((viewMatrix * vec4(N, 0.0)).xyz + vec3(0.0, 1e-5, 0.0));
  outgoingLight = min(col + evalMeadowPointLights(viewN, albedo), vec3(0.98));
  #include <opaque_fragment>
`;

function injectMeadowShader(
  shader: THREE.WebGLProgramParametersWithUniforms,
  uniforms: Record<string, THREE.IUniform>,
  vertexPars: string,
  vertexMain: string,
  fragmentPars: string,
  fragmentMain: string,
): void {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = vertexPars + shader.vertexShader.replace('#include <begin_vertex>', vertexMain);
  shader.fragmentShader = fragmentPars + shader.fragmentShader
    // Three r184: DirectionalLightShadow is declared inside shadowmap_pars_fragment,
    // so the sampler must come right AFTER it.
    .replace('#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>\n${MEADOW_DIR_SHADOW_GLSL}`)
    .replace('#include <opaque_fragment>', fragmentMain);
}

// ============================================================================
// Wildflower species
// ============================================================================

interface FlowerSpecies {
  name: string;
  count: number;
  seed: number;
  shape: FlowerShape;
  petal: string;
  center: string;
  stem: string;
  minScale: number;
  maxScale: number;
}

// Muted BotW meadow tones so blossoms never compete with pickups, gems or telegraphs.
const FLOWER_SPECIES: readonly FlowerSpecies[] = [
  {
    name: 'SilentPrincess',
    count: 75,
    seed: 30811,
    shape: { stemH: 0.58, petals: 5, innerR: 0.034, tipR: 0.13, petalHalfAngle: 0.42, petalLift: 0.06, centerR: 0.03 },
    petal: '#a9c2ba',
    center: '#3e7872',
    stem: '#566a2e',
    minScale: 0.95,
    maxScale: 1.18,
  },
  {
    name: 'Buttercup',
    count: 105,
    seed: 30827,
    shape: { stemH: 0.52, petals: 5, innerR: 0.024, tipR: 0.086, petalHalfAngle: 0.5, petalLift: 0.045, centerR: 0.022 },
    petal: '#c6ad58',
    center: '#8a6a24',
    stem: '#5d6d2c',
    minScale: 0.84,
    maxScale: 1.04,
  },
  {
    name: 'Poppy',
    count: 70,
    seed: 30841,
    shape: { stemH: 0.56, petals: 4, innerR: 0.03, tipR: 0.118, petalHalfAngle: 0.62, petalLift: 0.036, centerR: 0.026 },
    petal: '#b5664b',
    center: '#3a2c1e',
    stem: '#566a2e',
    minScale: 0.9,
    maxScale: 1.1,
  },
];

// ============================================================================
// MeadowGrass
// ============================================================================

export class MeadowGrass {
  readonly group: THREE.Group;
  readonly grassMesh: THREE.InstancedMesh;
  readonly flowerMeshes: readonly THREE.InstancedMesh[];

  private readonly grassGeometry: THREE.BufferGeometry;
  private readonly grassMaterial: THREE.MeshToonMaterial;
  private readonly flowerMaterials: THREE.MeshToonMaterial[] = [];
  private readonly widthBoost = { value: 1.0 };

  /** Candidate records in final (interleaved) placement order. */
  private readonly candidates: Float32Array;
  private readonly candidateCount: number;
  private readonly bladeMeta: Float32Array;
  private readonly groundColors: Float32Array;
  private readonly bladeMetaAttr: THREE.InstancedBufferAttribute;
  private readonly groundColorAttr: THREE.InstancedBufferAttribute;

  private readonly flowerSlots: Float32Array[] = [];
  private readonly flowerAvailable: number[] = [];

  private availableGrass = 0;
  private lowQuality = false;
  private isClear: (x: number, z: number, footprint: number) => boolean;

  private readonly dummy = new THREE.Object3D();

  constructor(options: MeadowGrassOptions) {
    const { uniforms, arenaRadius } = options;
    this.isClear = options.isClearForDecor;

    this.group = new THREE.Group();
    this.group.name = 'MeadowGrass';

    // ---------------------------------------------------------------- grass
    const generated = this.generateGrassCandidates(arenaRadius);
    this.candidates = generated.data;
    this.candidateCount = generated.count;

    this.grassGeometry = buildStylizedGrassTuftGeometry();
    this.bladeMeta = new Float32Array(HIGH_GRASS_COUNT * 3);
    this.groundColors = new Float32Array(HIGH_GRASS_COUNT * 3);
    this.bladeMetaAttr = new THREE.InstancedBufferAttribute(this.bladeMeta, 3);
    this.groundColorAttr = new THREE.InstancedBufferAttribute(this.groundColors, 3);
    this.grassGeometry.setAttribute('aBladeMeta', this.bladeMetaAttr);
    this.grassGeometry.setAttribute('aGroundColor', this.groundColorAttr);

    this.grassMaterial = new THREE.MeshToonMaterial({ color: '#ffffff', side: THREE.DoubleSide, fog: true });
    const grassUniforms: Record<string, THREE.IUniform> = {
      ...(uniforms as unknown as Record<string, THREE.IUniform>),
      uLowQualityWidthBoost: this.widthBoost,
    };
    this.grassMaterial.customProgramCacheKey = () => 'wildsong_meadow_grass_v2';
    this.grassMaterial.onBeforeCompile = (shader) => {
      injectMeadowShader(
        shader,
        grassUniforms,
        GRASS_VERTEX_PARS,
        GRASS_VERTEX_MAIN,
        GRASS_FRAGMENT_PARS,
        GRASS_FRAGMENT_MAIN,
      );
    };

    this.grassMesh = new THREE.InstancedMesh(this.grassGeometry, this.grassMaterial, HIGH_GRASS_COUNT);
    this.grassMesh.name = 'LushMeadowCarpet';
    this.grassMesh.frustumCulled = false;
    this.grassMesh.castShadow = false;
    this.grassMesh.receiveShadow = true;
    this.group.add(this.grassMesh);

    // ------------------------------------------------------------ flowers
    const flowerMeshes: THREE.InstancedMesh[] = [];
    for (const species of FLOWER_SPECIES) {
      const geo = buildWildflowerGeometry(species.shape);
      const mat = new THREE.MeshToonMaterial({ color: '#ffffff', side: THREE.DoubleSide, fog: true });
      const flowerUniforms: Record<string, THREE.IUniform> = {
        ...(uniforms as unknown as Record<string, THREE.IUniform>),
        uPetalColor: { value: new THREE.Color(species.petal) },
        uCenterColor: { value: new THREE.Color(species.center) },
        uStemColor: { value: new THREE.Color(species.stem) },
      };
      mat.customProgramCacheKey = () => 'wildsong_meadow_flower_v2';
      mat.onBeforeCompile = (shader) => {
        injectMeadowShader(
          shader,
          flowerUniforms,
          FLOWER_VERTEX_PARS,
          FLOWER_VERTEX_MAIN,
          FLOWER_FRAGMENT_PARS,
          FLOWER_FRAGMENT_MAIN,
        );
      };
      const mesh = new THREE.InstancedMesh(geo, mat, species.count);
      mesh.name = `Wildflower_${species.name}`;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.flowerMaterials.push(mat);
      this.flowerSlots.push(this.generateFlowerSlots(species, arenaRadius));
      this.flowerAvailable.push(0);
      flowerMeshes.push(mesh);
      this.group.add(mesh);
    }
    this.flowerMeshes = flowerMeshes;

    this.refreshPlacement(options.isClearForDecor);
  }

  /** Re-cull every tuft and flower against obstacle footprints and repack instances. */
  refreshPlacement(isClearForDecor: (x: number, z: number, footprint: number) => boolean): void {
    this.isClear = isClearForDecor;
    const d = this.candidates;
    const dummy = this.dummy;
    let placed = 0;
    for (let i = 0; i < this.candidateCount && placed < HIGH_GRASS_COUNT; i++) {
      const o = i * C_STRIDE;
      const x = d[o + C_X];
      const z = d[o + C_Z];
      if (!this.isClear(x, z, GRASS_FOOTPRINT)) continue;
      dummy.position.set(x, d[o + C_Y], z);
      dummy.rotation.set(d[o + C_TILT_X], d[o + C_ROT_Y], d[o + C_TILT_Z]);
      dummy.scale.set(d[o + C_SCALE_XZ], d[o + C_SCALE_Y], d[o + C_SCALE_XZ]);
      dummy.updateMatrix();
      this.grassMesh.setMatrixAt(placed, dummy.matrix);
      const p3 = placed * 3;
      this.bladeMeta[p3] = d[o + C_HUE];
      this.bladeMeta[p3 + 1] = d[o + C_PHASE];
      this.bladeMeta[p3 + 2] = d[o + C_STIFF];
      this.groundColors[p3] = d[o + C_GR];
      this.groundColors[p3 + 1] = d[o + C_GG];
      this.groundColors[p3 + 2] = d[o + C_GB];
      placed++;
    }
    this.availableGrass = placed;
    this.grassMesh.instanceMatrix.needsUpdate = true;
    this.bladeMetaAttr.needsUpdate = true;
    this.groundColorAttr.needsUpdate = true;

    for (let s = 0; s < this.flowerMeshes.length; s++) {
      const mesh = this.flowerMeshes[s];
      const slots = this.flowerSlots[s];
      const cap = FLOWER_SPECIES[s].count;
      let count = 0;
      for (let o = 0; o < slots.length && count < cap; o += F_STRIDE) {
        const x = slots[o + F_X];
        const z = slots[o + F_Z];
        if (!this.isClear(x, z, FLOWER_FOOTPRINT)) continue;
        dummy.position.set(x, slots[o + F_Y], z);
        dummy.rotation.set(0, slots[o + F_ROT_Y], 0);
        dummy.scale.setScalar(slots[o + F_SCALE]);
        dummy.updateMatrix();
        mesh.setMatrixAt(count++, dummy.matrix);
      }
      this.flowerAvailable[s] = count;
      mesh.instanceMatrix.needsUpdate = true;
    }

    this.applyCounts();
  }

  setQuality(quality: 'high' | 'low'): void {
    this.lowQuality = quality === 'low';
    this.widthBoost.value = this.lowQuality ? LOW_QUALITY_WIDTH_BOOST : 1.0;
    this.applyCounts();
  }

  getDepthPrepassExclusions(): THREE.Object3D[] {
    return [this.grassMesh, ...this.flowerMeshes];
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.grassMesh.dispose();
    this.grassGeometry.dispose();
    this.grassMaterial.dispose();
    for (const mesh of this.flowerMeshes) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    for (const mat of this.flowerMaterials) mat.dispose();
    this.group.clear();
  }

  // --------------------------------------------------------------------------

  private applyCounts(): void {
    const grassLimit = this.lowQuality ? LOW_GRASS_COUNT : HIGH_GRASS_COUNT;
    this.grassMesh.count = Math.min(grassLimit, this.availableGrass);
    for (let s = 0; s < this.flowerMeshes.length; s++) {
      const available = this.flowerAvailable[s];
      this.flowerMeshes[s].count = this.lowQuality
        ? Math.min(available, Math.ceil(FLOWER_SPECIES[s].count * LOW_FLOWER_FRACTION))
        : available;
    }
  }

  /**
   * Generates meadow, plaza-rim and plaza-crack candidates, then interleaves
   * them deterministically so any prefix (Low quality) samples all three
   * uniformly. Spare meadow candidates refill obstacle cut-outs.
   */
  private generateGrassCandidates(arenaRadius: number): { data: Float32Array; count: number } {
    const rng = createSeededRandom(0x5eed_4a11);
    const tmp = new THREE.Color();
    const meadowTarget = Math.ceil((HIGH_GRASS_COUNT - PLAZA_RIM_TARGET - PLAZA_CRACK_TARGET) * MEADOW_SPARE_FACTOR);

    const meadow = new Float32Array(meadowTarget * C_STRIDE);
    const rim = new Float32Array(PLAZA_RIM_TARGET * C_STRIDE);
    const crack = new Float32Array(PLAZA_CRACK_TARGET * C_STRIDE);

    const write = (
      out: Float32Array,
      index: number,
      x: number,
      z: number,
      scaleXZ: number,
      scaleY: number,
      hueBias: number,
      ground: THREE.Color,
    ): void => {
      const o = index * C_STRIDE;
      const y = getTerrainHeight(x, z);
      const tone = sampleMeadowTone(x, z, y);
      const huePatch = valueNoise2D(x * 0.05 - 3.1, z * 0.05 + 7.4);
      out[o + C_X] = x;
      out[o + C_Y] = y - 0.04;
      out[o + C_Z] = z;
      out[o + C_ROT_Y] = rng() * TAU;
      out[o + C_TILT_X] = (rng() - 0.5) * 0.16;
      out[o + C_TILT_Z] = (rng() - 0.5) * 0.16;
      out[o + C_SCALE_XZ] = scaleXZ;
      out[o + C_SCALE_Y] = scaleY;
      out[o + C_HUE] = clamp01(huePatch * 0.72 + tone * 0.18 + rng() * 0.1 + hueBias);
      out[o + C_PHASE] = rng() * TAU;
      out[o + C_STIFF] = 0.72 + rng() * 0.55;
      out[o + C_GR] = ground.r;
      out[o + C_GG] = ground.g;
      out[o + C_GB] = ground.b;
    };

    // 1. Continuous meadow carpet (half concentrated in the core playable ring)
    const outerR = arenaRadius + 1.6;
    let meadowCount = 0;
    let attempts = 0;
    while (meadowCount < meadowTarget && attempts < meadowTarget * 8) {
      attempts++;
      const core = rng() < 0.5;
      const r0 = core ? 9.2 : 9.0;
      const r1 = core ? 36.0 : outerR;
      const r = Math.sqrt(r0 * r0 + rng() * (r1 * r1 - r0 * r0));
      const theta = rng() * TAU;
      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      if (r < 10.8 && samplePlazaMask(x, z) > 0.74) continue;
      const path = sampleDirtPathMask(x, z);
      if (path > 0.44) continue;
      const worn = sampleWornPatchMask(x, z);
      if (worn > 0.54) continue;
      const pathT = smoothstep(0.16, 0.44, path);
      const wornT = smoothstep(0.12, 0.54, worn);
      // Feather the carpet edge so paths and worn patches have soft broken borders
      if (rng() < pathT * 0.45 + wornT * 0.4) continue;

      const clump = valueNoise2D(x * 0.55 + 3.3, z * 0.55 - 1.2);
      let height = 0.46 + 0.23 * (clump * 0.55 + rng() * 0.45);
      height *= (1 - 0.5 * pathT) * (1 - 0.45 * wornT);
      height *= 0.8 + 0.2 * smoothstep(9.0, 11.5, r);
      // Broad tufts so neighbouring clumps overlap into one continuous carpet
      const width = (1.22 + rng() * 0.36) * (1 + 0.2 * smoothstep(30, 46, r));
      const y = getTerrainHeight(x, z);
      computeMeadowGroundColor(x, z, y, tmp, path, worn);
      write(meadow, meadowCount++, x, z, width, height, 0, tmp);
    }

    // 2a. Overgrown plaza rim tufts creeping over the slab edge
    let rimCount = 0;
    attempts = 0;
    while (rimCount < PLAZA_RIM_TARGET && attempts < PLAZA_RIM_TARGET * 40) {
      attempts++;
      const r = 8.7 + rng() * (10.45 - 8.7);
      const theta = rng() * TAU;
      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      const plaza = samplePlazaMask(x, z);
      if (plaza >= 0.74) continue;
      if (sampleDirtPathMask(x, z) > 0.44) continue;
      if (rng() > 0.35 + 0.65 * (1 - plaza)) continue;
      const height = 0.30 + 0.20 * clamp01((1 - plaza) * 0.6 + rng() * 0.4);
      const width = 0.96 + rng() * 0.28;
      computeMeadowGroundColor(x, z, getTerrainHeight(x, z), tmp);
      write(rim, rimCount++, x, z, width, height, -0.06, tmp);
    }

    // 2b. Short delicate tufts sprouting along slab joints (concentric courses + radial seams)
    const courseWeights = [0, 0.08, 0.32, 0.95, 1.85, 2.5]; // PLAZA_COURSES[0..5]
    const rowWeights = [0, 0.06, 0.28, 0.85, 1.55, 2.2, 1.4]; // rows 0..6
    const pickWeighted = (weights: readonly number[]): number => {
      let total = 0;
      for (const w of weights) total += w;
      let t = rng() * total;
      for (let i = 0; i < weights.length; i++) {
        t -= weights[i];
        if (t <= 0 && weights[i] > 0) return i;
      }
      return weights.length - 1;
    };
    let crackCount = 0;
    attempts = 0;
    while (crackCount < PLAZA_CRACK_TARGET && attempts < PLAZA_CRACK_TARGET * 40) {
      attempts++;
      let r: number;
      let theta: number;
      if (rng() < 0.58) {
        r = PLAZA_COURSES[pickWeighted(courseWeights)] + (rng() - 0.5) * 0.04;
        theta = rng() * TAU;
      } else {
        const row = pickWeighted(rowWeights);
        const blocks = PLAZA_BLOCKS[row];
        const step = TAU / blocks;
        const n = Math.floor(rng() * blocks);
        const rIn = PLAZA_COURSES[row - 1];
        const rOut = PLAZA_COURSES[row];
        r = rIn + 0.08 + rng() * Math.max(0.01, rOut - rIn - 0.16);
        theta = (n + (row % 2) * 0.48) * step + 0.073 * row + ((rng() - 0.5) * 0.04) / r;
      }
      if (r <= PLAZA_INNER_CLEAR_RADIUS + 0.25) continue;
      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      const moss = valueNoise2D(x * 0.8 + 2.1, z * 0.8 - 3.7);
      if (rng() > 0.22 + 0.78 * smoothstep(0.32, 0.72, moss)) continue;
      const outerBoost = smoothstep(3.5, 9.4, r);
      const height = (0.16 + rng() * 0.15) * (0.78 + 0.34 * outerBoost);
      const width = (0.44 + rng() * 0.22) * (0.85 + 0.25 * outerBoost);
      computeMeadowGroundColor(x, z, getTerrainHeight(x, z), tmp).lerp(PLAZA_CRACK_MOSS, 0.65);
      write(crack, crackCount++, x, z, width, height, -0.1, tmp);
    }

    // 3. Deterministic interleave: every list spreads evenly along the order.
    const total = meadowCount + rimCount + crackCount;
    const keys = new Float64Array(total);
    const order = new Uint32Array(total);
    for (let i = 0; i < meadowCount; i++) keys[i] = (i + 0.5) / meadowCount;
    for (let j = 0; j < rimCount; j++) keys[meadowCount + j] = ((j + 0.5) / rimCount) * PLAZA_ORDER_SPAN;
    for (let k = 0; k < crackCount; k++) {
      keys[meadowCount + rimCount + k] = ((k + 0.37) / crackCount) * PLAZA_ORDER_SPAN;
    }
    for (let i = 0; i < total; i++) order[i] = i;
    order.sort((a, b) => keys[a] - keys[b]);

    const data = new Float32Array(total * C_STRIDE);
    for (let i = 0; i < total; i++) {
      const src = order[i];
      let list: Float32Array;
      let local: number;
      if (src < meadowCount) {
        list = meadow;
        local = src;
      } else if (src < meadowCount + rimCount) {
        list = rim;
        local = src - meadowCount;
      } else {
        list = crack;
        local = src - meadowCount - rimCount;
      }
      data.set(list.subarray(local * C_STRIDE, local * C_STRIDE + C_STRIDE), i * C_STRIDE);
    }
    return { data, count: total };
  }

  /** Clustered bouquets in the open meadow, away from trails and worn earth. */
  private generateFlowerSlots(species: FlowerSpecies, arenaRadius: number): Float32Array {
    const rng = createSeededRandom(species.seed);
    const target = Math.ceil(species.count * 1.3);
    const slots = new Float32Array(target * F_STRIDE);
    let count = 0;
    let attempts = 0;
    let cx = 0;
    let cz = 0;
    let clusterLeft = 0;
    while (count < target && attempts < target * 30) {
      attempts++;
      if (clusterLeft <= 0) {
        const a = rng() * TAU;
        const rad = 11.8 + rng() * Math.max(1, arenaRadius - 13.5);
        cx = Math.cos(a) * rad;
        cz = Math.sin(a) * rad;
        clusterLeft = 5 + Math.floor(rng() * 4);
        if (sampleDirtPathMask(cx, cz) > 0.3 || sampleWornPatchMask(cx, cz) > 0.3) {
          clusterLeft = 0;
          continue;
        }
      }
      clusterLeft--;
      const spread = 0.4 + rng() * 1.4;
      const ang = rng() * TAU;
      const x = cx + Math.cos(ang) * spread;
      const z = cz + Math.sin(ang) * spread;
      const r = Math.hypot(x, z);
      if (r < 10.8 || r > arenaRadius - 0.6) continue;
      if (sampleDirtPathMask(x, z) > 0.35 || sampleWornPatchMask(x, z) > 0.4) continue;
      const o = count * F_STRIDE;
      slots[o + F_X] = x;
      slots[o + F_Y] = getTerrainHeight(x, z) - 0.02;
      slots[o + F_Z] = z;
      slots[o + F_ROT_Y] = rng() * TAU;
      slots[o + F_SCALE] = species.minScale + rng() * (species.maxScale - species.minScale);
      count++;
    }
    return slots.subarray(0, count * F_STRIDE);
  }
}
