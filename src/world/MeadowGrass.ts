import * as THREE from 'three';
import { getTerrainHeight } from '../types/contracts';
import { createSeededRandom } from '../utils/random';
import type { InstanceTransformSource } from './AmbientWildlife';
import {
  MEADOW_CLOUD_SHADOW_GLSL,
  MEADOW_DIR_SHADOW_GLSL,
  MEADOW_NOISE_GLSL,
  MEADOW_PARTING_GLSL,
  MEADOW_SPRING_WIND_GLSL,
  MEADOW_VERTEX_POINT_LIGHTS_GLSL,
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
 * Lush BotW-style meadow carpet: frustum-culled spatial chunks of instanced,
 * curved, tapered, wide-based grass tufts that melt into the terrain colour at their roots,
 * plus meadow herbs and seed heads swaying in the same rolling spring wind and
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

export const HIGH_GRASS_COUNT = 39200;
export const LOW_GRASS_COUNT = 18400;
const PLAZA_RIM_TARGET = 690;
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
const F_HABIT = 5;
const F_STRIDE = 6;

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

/** Two long ribbon blades and two shorter folded blades, with two fine shoots emerging from the crown. */
export function buildStylizedGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Independent roots and alternating twists open the canopy without a hole in the crown.
  const blades = [
    { yaw: 0.3, root: 0.078, width: 0.091, height: 1.0, arc: 0.27, twist: 0.56 },
    { yaw: 2.4, root: 0.11, width: 0.095, height: 0.84, arc: 0.35, twist: -0.42 },
    { yaw: 4.1, root: 0.125, width: 0.087, height: 0.67, arc: 0.33, twist: 0.67 },
    { yaw: 5.5, root: 0.065, width: 0.073, height: 0.78, arc: 0.21, twist: -0.61 },
  ];
  for (const [i, blade] of blades.entries()) {
    const base = positions.length / 3;
    const dx = Math.cos(blade.yaw),
      dz = Math.sin(blade.yaw);
    const vertex = (t: number, side: number, width: number) => {
      const yaw = blade.yaw + t * blade.twist;
      const acrossX = -Math.sin(yaw),
        acrossZ = Math.cos(yaw);
      const along = blade.root + blade.arc * t * t;
      positions.push(
        dx * along + acrossX * side * width * .73,
        t * blade.height,
        dz * along + acrossZ * side * width * .73,
      );
      normals.push(
        dx * (0.25 + 0.43 * t) + acrossX * side * 0.26,
        0.94 - t * 0.34,
        dz * (0.25 + 0.43 * t) + acrossZ * side * 0.26,
      );
      uvs.push(0.5 + 0.5 * side, t);
    };
    vertex(0, -1, blade.width * 0.84);
    vertex(0, 1, blade.width * 0.84);
    vertex(0.51, -1, blade.width * 0.68);
    if (i < 2) {
      vertex(0.48, 1, blade.width * 0.71);
      vertex(1, 0, 0);
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
    } else {
      vertex(1, 0, 0);
      indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
    }
  }

  // Narrow new shoots break up the large fans at the portrait camera distance.
  for (const yaw of [1.32, 3.35]) {
    const base = positions.length / 3;
    const dx = Math.cos(yaw),
      dz = Math.sin(yaw);
    const reach = yaw < 2 ? 0.32 : 0.17;
    positions.push(
      dx * 0.15 - dz * 0.053,
      0,
      dz * 0.15 + dx * 0.053,
      dx * 0.15 + dz * 0.053,
      0,
      dz * 0.15 - dx * 0.053,
      dx * reach + dz * 0.11,
      yaw < 2 ? 0.69 : 0.93,
      dz * reach - dx * 0.11,
    );
    normals.push(dx * 0.24, 0.93, dz * 0.24, dx * 0.24, 0.93, dz * 0.24, dx * 0.56, 0.68, dz * 0.56);
    uvs.push(0, 0, 1, 0, 0.5, 1);
    indices.push(base, base + 1, base + 2);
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

type DetailForm = 'spikes' | 'rosettes' | 'pebbles';
type Point = [number, number, number];

/** Folded leaves, seed husks and lobed leaflets all have a raised midrib.
 * Alternate poses share indices: oat panicles open and droop, and dry leaves
 * settle against the soil. Each pair can be submitted as a single instance batch. */
function buildDetailGeometry(form: DetailForm, alternate = false): THREE.BufferGeometry {
  const pos: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  const vertex = (x: number, y: number, z: number, part: number) => {
    uv.push(part, clamp01(y / (form === 'spikes' ? 0.91 : 0.14)));
    pos.push(x, y, z);
    return pos.length / 3 - 1;
  };
  const leaf = (
    root: Point,
    angle: number,
    length: number,
    width: number,
    rise: number,
    fold: number,
    part: number,
    lobed = false,
  ) => {
    const dx = Math.cos(angle),
      dz = Math.sin(angle);
    const v = (along: number, across: number, lift: number) =>
      vertex(root[0] + dx * along - dz * across, root[1] + lift, root[2] + dz * along + dx * across, part);
    const a = v(0, 0, 0);
    const b = v(length * 0.61, width, rise * 0.65);
    if (form === 'spikes') {
      const d = v(length * 0.45, -width, rise * 0.56 + fold);
      const tip = v(length, 0, rise);
      indices.push(a, b, d, b, tip, d);
      return;
    }
    const c = v(length * 0.52, 0, rise * 0.72 + fold);
    const d = v(length * 0.6, -width, rise * 0.56);
    // A clover blade ends in two rounded lobes with a central notch.
    const tipL = v(length * 0.96, width * (lobed ? 0.63 : 0.16), rise);
    const notch = v(length * (lobed ? 0.83 : 1.06), 0, rise - fold * 0.2);
    const tipR = v(length, -width * (lobed ? 0.62 : 0.12), rise * 0.97);
    indices.push(a, b, c, a, c, d, b, tipL, c, tipL, notch, c, c, notch, tipR, c, tipR, d);
  };

  if (form === 'spikes') {
    // A three-sided culm follows the head; whorls stay attached in both poses.
    const drift = alternate ? 0.23 : 0.053;
    const axis = (t: number): Point => [drift * t * t, t * 0.91, 0.04 * t * t];
    for (let row = 0; row <= 4; row++) {
      const t = row / 4,
        [x, y, z] = axis(t);
      for (let j = 0; j < 3; j++) {
        const a = (j * TAU) / 3;
        const r = 0.012 * (1 - 0.66 * t);
        vertex(x + r * Math.cos(a), y, z + r * Math.sin(a), 0);
        if (row > 0) {
          const lo = (row - 1) * 3 + j,
            next = (row - 1) * 3 + ((j + 1) % 3);
          indices.push(lo, lo + 3, next, next, lo + 3, next + 3);
        }
      }
    }
    for (let i = 0; i < 3; i++)
      leaf(axis(0.13 + i * 0.12), i * 2.39, 0.14 + i * 0.025, 0.021, 0.17 - i * 0.033, 0.012, 0);
    for (let i = 0; i < 12; i++) {
      const t = 0.56 + i * 0.038;
      const a = i * 2.4;
      const root = axis(t);
      const taper = 1.22 - 0.049 * i;
      const reach = alternate ? 0.15 * taper : 0.058 * taper;
      const rise = alternate ? -0.053 : 0.069;
      // Pendulous grains on short awns vs closely spaced upright lavender calyces.
      leaf(root, a, reach, alternate ? 0.015 : 0.026, rise, 0.015, 1);
    }
  } else if (form === 'rosettes') {
    // A moss cushion rises just to the clover petioles. In the litter pose the
    // cushion shrinks back into the soil, leaving the curled leaves on top.
    const crown = vertex(0, alternate ? 0 : 0.072, 0, 0);
    for (let j = 0; j < 5; j++) {
      const angle = (j * TAU) / 5;
      const radius = alternate ? 0.028 : 0.15 + 0.03 * Math.cos(j * 2.4);
      vertex(Math.cos(angle) * radius, -0.024, Math.sin(angle) * radius, 0);
    }
    for (let j = 0; j < 5; j++) indices.push(crown, 1 + ((j + 1) % 5), 1 + j);
    for (let stem = 0; stem < 2; stem++) {
      const yaw = stem * 2.39 + 0.2;
      for (let lobe = -1; lobe <= 1; lobe++) {
        const a = yaw + lobe * 1.63;
        const reach = alternate ? 0.07 + (lobe + 1) * 0.085 : 0.095;
        const x = Math.cos(yaw) * reach,
          z = Math.sin(yaw) * reach;
        const y = alternate ? 0.024 : 0.038 + 0.01 * stem;
        leaf(
          [x, y, z],
          a,
          alternate ? 0.16 : 0.095,
          alternate ? 0.031 : 0.046,
          alternate ? 0.009 : 0.046,
          alternate ? 0.014 : 0.021,
          stem === 0 ? 0.5 : 1,
          !alternate,
        );
      }
    }
  } else {
    // Inset skirt, broken shoulder and off-centre crown of a water-worn chip.
    const sides = 6;
    for (let row = 0; row < 3; row++) {
      for (let j = 0; j < sides; j++) {
        const a = (j * TAU) / sides;
        const r = [0.93, 1, 0.61][row] * (1 + 0.13 * Math.sin(j * 13.7));
        const y = [-0.048, 0.039, 0.094][row] + 0.01 * Math.cos(j * 2.4);
        vertex(Math.cos(a) * r * 0.2 + row * 0.009, y, Math.sin(a) * r * 0.12, row === 0 ? 0 : 1);
        if (row > 0) {
          const lo = (row - 1) * sides + j,
            next = (row - 1) * sides + ((j + 1) % sides);
          indices.push(lo, lo + sides, next, next, lo + sides, next + sides);
        }
      }
    }
    const crown = vertex(0.036, 0.116, 0.013, 1);
    for (let j = 0; j < sides; j++) indices.push(2 * sides + j, crown, 2 * sides + ((j + 1) % sides));
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // UV y encodes vertical light falloff; swaying uses physical height.
  if (!alternate && form !== 'pebbles') {
    const other = buildDetailGeometry(form, true);
    const dest = other.getAttribute('position');
    const delta = pos.map((v, i) => dest.array[i] - v);
    geo.setAttribute('aHabitOffset', new THREE.Float32BufferAttribute(delta, 3));
    geo.setAttribute('aHabitNormal', other.getAttribute('normal'));
    other.dispose();
  }
  return geo;
}

// ============================================================================
// Shaders
// ============================================================================

/**
 * World-scale lighting that varies over metres, evaluated once per vertex
 * instead of per fragment: drifting cloud shadows (3-30m features) and the
 * VFX/shrine point-light sum (12-14m range). Directional shadow-map lookups,
 * root-to-tip albedo, SSS and the shrine canopy dapple stay per fragment.
 * Call after the final world position and world normal are known.
 */
const MEADOW_VERTEX_LIGHTING_PARS = /* glsl */ `
  uniform vec2 uWindScroll;
  uniform float uCloudShadowStrength;
  varying float vMeadowCloudSun;
  #if NUM_POINT_LIGHTS > 0
    varying vec3 vMeadowPointFront;
    varying vec3 vMeadowPointBack;
  #endif
  ${MEADOW_NOISE_GLSL}
  ${MEADOW_CLOUD_SHADOW_GLSL}
  ${MEADOW_VERTEX_POINT_LIGHTS_GLSL}

  void meadowVertexLighting(vec3 worldPos, vec3 worldNormal) {
    vMeadowCloudSun = uCloudShadowStrength > 0.001
      ? mix(1.0, sampleBotwCloudSun(worldPos.xz, uWindScroll), uCloudShadowStrength)
      : 0.86;
    #if NUM_POINT_LIGHTS > 0
      // Same front/back normals the fragment shader derives from the varying.
      vec3 nFront = normalize(worldNormal + vec3(0.0, 1e-5, 0.0));
      vec3 nBack = normalize(vec3(-nFront.x * 0.5, abs(nFront.y) + 0.35, -nFront.z * 0.5));
      vec3 viewFront = normalize((viewMatrix * vec4(nFront, 0.0)).xyz + vec3(0.0, 1e-5, 0.0));
      vec3 viewBack = normalize((viewMatrix * vec4(nBack, 0.0)).xyz + vec3(0.0, 1e-5, 0.0));
      evalMeadowPointLightPair((viewMatrix * vec4(worldPos, 1.0)).xyz, viewFront, viewBack,
        vMeadowPointFront, vMeadowPointBack);
    #endif
  }
`;

const GRASS_VERTEX_PARS = /* glsl */ `
  attribute vec3 aBladeMeta;   // x = hueTint, y = phase, z = bend stiffness
  attribute vec3 aGroundColor; // linear terrain colour under the root
  uniform float uLowQualityWidthBoost;
  uniform vec4 uShrineSpill[3];
  varying float vClearing;
  varying float vMgHeightT;
  varying float vMgWindCrest;
  varying float vMgHueTint;
  varying vec3 vMgGroundColor;
  varying vec3 vMgNormal;
  varying vec3 vMgWorldPos;
  ${MEADOW_SPRING_WIND_GLSL}
  ${MEADOW_PARTING_GLSL}
  ${MEADOW_VERTEX_LIGHTING_PARS}
`;

// These batches span the whole plateau. Skip wind, wakes and shadow transforms for
// off-screen instances. The clip margin encloses the tallest plant at full bend.
const CULL_OFFSCREEN_TUFT = /* glsl */ `
  vec4 tuftClip = projectionMatrix * (modelViewMatrix * vec4(instanceMatrix[3].xyz, 1.0));
  vec2 tuftMargin = 2.6 * (vec2(projectionMatrix[0][0], projectionMatrix[1][1]) + 1.0);
  if (any(greaterThan(abs(tuftClip.xy), vec2(tuftClip.w) + tuftMargin))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
`;

const GRASS_VERTEX_MAIN = /* glsl */ `
  #include <begin_vertex>
  ${CULL_OFFSCREEN_TUFT}
  float mgH = clamp(uv.y, 0.0, 1.0);
  vMgHeightT = mgH;
  vMgHueTint = aBladeMeta.x;
  vMgGroundColor = aGroundColor;

  // Low quality widens blades a touch so a sparser carpet still reads continuous
  transformed.xz *= 1.0 + (uLowQualityWidthBoost - 1.0) * (1.0 - mgH * 0.15);

  mat3 mgInst = mat3(instanceMatrix);
  vec3 mgC0 = mgInst[0];
  vec3 mgC1 = mgInst[1];
  vec3 mgC2 = mgInst[2];
  vec3 mgInvSq = 1.0 / max(vec3(dot(mgC0, mgC0), dot(mgC1, mgC1), dot(mgC2, mgC2)), vec3(1e-6));
  vec3 mgOrigin = instanceMatrix[3].xyz;
  vClearing = 0.;
  for (int i = 0; i < 3; i++) {
    vec2 d = (mgOrigin.xz-uShrineSpill[i].xy)*uShrineSpill[i].z;
    vClearing = max(vClearing, uShrineSpill[i].w*(1.-smoothstep(.15,1.,dot(d,d))));
  }
  transformed.y *= mix(.40, 1., smoothstep(.34,1.35,distance(mgOrigin.xz,uPushers[0].xy)));
  float mgBladeH = max(0.12, length(mgC1));

  // Rolling spring wind + travelling gust wave + per-blade flutter
  vec2 mgWind = evalMeadowSpringWind(mgOrigin.xz, aBladeMeta.y * 0.15915494);
  float mgGust = mgWind.y;
  float mgFlutter = sin(uTime * 5.2 + aBladeMeta.y) * (0.045 + 0.14 * mgGust)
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
  transformed.y *= (1.0 - 0.96 * mgFlat) * (1.0 - 0.43 * mgPart.z);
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
  meadowVertexLighting(vMgWorldPos, vMgNormal);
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
  varying float vMeadowCloudSun;
  #if NUM_POINT_LIGHTS > 0
    varying vec3 vMeadowPointFront;
    varying vec3 vMeadowPointBack;
  #endif
  ${MEADOW_NOISE_GLSL}
  ${MEADOW_CLOUD_SHADOW_GLSL}

  // Same result as evalMeadowPointLights(viewN, albedo) with the light sum
  // hoisted to the vertex stage; back faces use the flipped blade normal.
  vec3 meadowPointLight(vec3 albedo) {
    #if NUM_POINT_LIGHTS > 0
      return (gl_FrontFacing ? vMeadowPointFront : vMeadowPointBack) * (albedo * 0.65 + vec3(0.06));
    #else
      return vec3(0.0);
    #endif
  }
`;

const GRASS_FRAGMENT_PARS = /* glsl */ `
  varying float vClearing;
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
  vec3 midCol = mix(vec3(.065, .180, .078), vec3(.213, .237, .081), vMgHueTint);
  vec3 tipCol = mix(vec3(.224, .272, .067), vec3(.365, .326, .098), vMgHueTint);
  vec3 albedo = mix(rootCol, midCol, smoothstep(0.0, 0.44, h));
  albedo = mix(albedo, tipCol, smoothstep(0.42, 1.0, h));
  float bladeDetail = mix(.53, .23, smoothstep(6., 23., camDist)) * (1.-.7*uClimax);
  albedo = mix(rootCol, albedo, bladeDetail);

  // Shared cloud shadows + real directional cast shadows (identical to terrain)
  float cloudSun = vMeadowCloudSun;
  float dirShadow = sampleMeadowShadowMask();

  // Soft cel sun: roots use the terrain's ground term so the seam disappears
  float NdotL = dot(N, L);
  float bladeLit = smoothstep(-0.22, 0.38, NdotL);
  float groundLit = smoothstep(-0.06, 0.24, L.y);
  float litStep = mix(groundLit, bladeLit, bladeDetail * h) * mix(.035, 1.0, dirShadow);

  vec3 shadowFloor = mix(vec3(0.12, 0.18, 0.26), vec3(0.16, 0.08, 0.11), uClimax);
  vec3 shadowTint = mix(vec3(0.44, 0.55, 0.68), max(uShadowColor * 1.22, shadowFloor), 0.65);
  vec3 shadowTone = albedo * shadowTint;

  float waveHighlight = smoothstep(0.26, 0.90, vMgWindCrest) * smoothstep(0.24, 1.0, h);
  float sunLightMod = mix(.87, mix(1.40, 1.06, uClimax), cloudSun) + vMgWindCrest * 0.072 + waveHighlight * 0.19;
  vec3 litTone = albedo * mix(vec3(1.0), uSunColor, mix(.38, .82, uWarmth)) * sunLightMod;
  litTone = mix(shadowTone * 1.10, litTone, mix(.42, 1.0, cloudSun));
  vec3 col = mix(shadowTone, litTone, litStep) + meadowShadowBounce(dirShadow, uClimax);

  // Root occlusion softens through the lower half of the blade.
  col *= mix(0.96, 1.0, smoothstep(0.0, 0.48, h));

  // Beer-Lambert chlorophyll transmission when the sun shines through blades
  float bladeThick = mix(0.088, 0.020, h);
  vec3 chloroTrans = exp(-vec3(15.0, 6.5, 42.0) * bladeThick / max(abs(NdotL), 0.36));
  float backBase = max(dot(V, -L), 0.0);
  float backWrap = max(dot(-N, L), 0.0) * 0.65 + 0.35 * (backBase * backBase * backBase);
  float sssAmt = (0.62 * backWrap + 0.38 * waveHighlight) * cloudSun * dirShadow * smoothstep(0.08, 0.48, h);
  col += albedo * chloroTrans * uSunColor * sssAmt * bladeDetail;

  // Gust tip catchlight rolling across the meadow
  float hTip = max(0.0001, h);
  col += uRimColor * (hTip * hTip * sqrt(hTip)) * (.024 + .065 * uWarmth + .095 * waveHighlight)
       * cloudSun * dirShadow * bladeDetail;

  // Warden sunset grade (matches terrain; no Blood Moon blackout)
  if (uClimax > 0.001) {
    float wash = dot(rootCol, vec3(.30,.58,.12)) * (.63+.37*cloudSun*dirShadow);
    vec3 twilight = vec3(.025,.015,.033) + wash*vec3(.44,.16,.37);
    col = mix(col, twilight*(.90+.20*h), uClimax);
  }

  // Strictly sub-bloom base clamp, then apply dynamic VFX point lights
  col = clamp(col, vec3(0.0), vec3(0.92));
  col = shadeShrineClearing(col, vMgWorldPos.xz, vClearing, uWindScroll);
  outgoingLight = min(col + meadowPointLight(albedo), vec3(0.98));
  #include <opaque_fragment>
`;

const FLOWER_VERTEX_PARS = /* glsl */ `
  attribute float aHabit;
  #ifdef MEADOW_ALTERNATE_FORM
    attribute vec3 aHabitOffset;
    attribute vec3 aHabitNormal;
  #endif
  uniform float uSway;
  varying float vHabit;
  varying float vFlHeightT;
  varying float vFlPart;
  varying float vFlCrest;
  varying vec3 vFlNormal;
  varying vec3 vFlWorldPos;
  ${MEADOW_SPRING_WIND_GLSL}
  ${MEADOW_PARTING_GLSL}
  ${MEADOW_VERTEX_LIGHTING_PARS}
`;

const FLOWER_VERTEX_MAIN = /* glsl */ `
  #include <begin_vertex>
  ${CULL_OFFSCREEN_TUFT}
  float flH = clamp(uv.y, 0.0, 1.0);
  vFlHeightT = flH;
  vFlPart = uv.x;
  vHabit = aHabit;
  vec3 plantNormal = normal;
  #ifdef MEADOW_ALTERNATE_FORM
    transformed += aHabitOffset * aHabit;
    plantNormal = mix(normal, aHabitNormal, aHabit);
  #endif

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
  float flBend = flH * flH * uSway;
  vec2 flDisp = flAmp * flBend;
  vec3 flDispW = vec3(flDisp.x, -(length(flDisp) * 0.26 + flPart.z * 0.12 * flBend) * (1.0 - flFlat * 0.85), flDisp.y);
  transformed.y *= 1.0 - 0.96 * flFlat;
  transformed += vec3(dot(flDispW, flC0), dot(flDispW, flC1), dot(flDispW, flC2)) * flInvSq;

  vFlNormal = normalize(mat3(modelMatrix) * (flInst * (plantNormal * flInvSq)) + vec3(0.0, 1e-5, 0.0));
  vFlWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
  meadowVertexLighting(vFlWorldPos, vFlNormal);
`;

const FLOWER_FRAGMENT_PARS = /* glsl */ `
  uniform vec3 uPetalColor;
  uniform vec3 uAlternateColor;
  varying float vHabit;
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
  vec3 blade = mix(uPetalColor, uAlternateColor, vHabit);
  albedo = mix(albedo, blade, isPetal);
  albedo *= mix(0.72, 1.06, smoothstep(0.0, 0.82, vFlHeightT));

  float cloudSun = vMeadowCloudSun;
  float dirShadow = sampleMeadowShadowMask();

  float NdotL = dot(N, L);
  float litStep = smoothstep(-0.2, 0.4, NdotL) * mix(.08, 1.0, dirShadow);
  vec3 shadowFloor = mix(vec3(0.12, 0.18, 0.26), vec3(0.16, 0.08, 0.11), uClimax);
  vec3 shadowTone = albedo * mix(vec3(0.44, 0.55, 0.68), max(uShadowColor * 1.22, shadowFloor), 0.65);
  vec3 litTone = albedo * mix(vec3(1.0), uSunColor, mix(0.38, 0.62, uWarmth))
               * (mix(0.84, 1.08, cloudSun) + vFlCrest * 0.06);
  litTone = mix(shadowTone * 1.12, litTone, mix(0.46, 1.0, cloudSun));
  vec3 col = mix(shadowTone, litTone, litStep) + meadowShadowBounce(dirShadow, uClimax);

  // Thin petals glow softly when backlit
  float backBase = max(dot(V, -L), 0.0);
  col += albedo * uSunColor * (backBase * backBase) * 0.22 * isPetal * cloudSun * dirShadow;
  col += uRimColor * 0.035 * isPetal * smoothstep(0.3, 0.9, vFlCrest) * cloudSun;

  if (uClimax > 0.001) {
    vec3 sunsetGrade = col * vec3(1.12, 0.74, 0.62) + vec3(0.024, 0.008, 0.007);
    col = mix(col, sunsetGrade, uClimax * 0.52);
  }

  col = clamp(col, vec3(0.0), vec3(0.92));
  outgoingLight = min(col + meadowPointLight(albedo), vec3(0.98));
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
  shape: FlowerShape | DetailForm;
  alternate?: string;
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
    count: 210,
    seed: 30811,
    shape: { stemH: 0.58, petals: 5, innerR: 0.034, tipR: 0.13, petalHalfAngle: 0.42, petalLift: 0.06, centerR: 0.03 },
    petal: '#d3e6dc',
    center: '#77a9aa',
    stem: '#566a2e',
    minScale: 0.95,
    maxScale: 1.18,
  },
  {
    name: 'Buttercup',
    count: 330,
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
    count: 156,
    seed: 30841,
    shape: { stemH: 0.56, petals: 4, innerR: 0.03, tipR: 0.118, petalHalfAngle: 0.62, petalLift: 0.036, centerR: 0.026 },
    petal: '#b5664b',
    center: '#3a2c1e',
    stem: '#566a2e',
    minScale: 0.9,
    maxScale: 1.1,
  },
  {
    name: 'OxeyeDaisy', count: 390, seed: 31917,
    shape: { stemH: 0.44, petals: 9, innerR: 0.021, tipR: 0.092, petalHalfAngle: 0.20, petalLift: 0.018, centerR: 0.028 },
    petal: '#dddcc4', center: '#bb994d', stem: '#667643', minScale: 0.86, maxScale: 1.21,
  },
  {
    name: 'LavenderAndWildOats', count: 1260, seed: 33692, shape: 'spikes',
    petal: '#a392bc', alternate: '#bdab76', center: '#897b69', stem: '#677447', minScale: 0.77, maxScale: 1.19,
  },
  {
    name: 'CloverAndLeafLitter', count: 1820, seed: 41172, shape: 'rosettes',
    petal: '#769052', alternate: '#99824e', center: '#757a45', stem: '#596c3c', minScale: 0.73, maxScale: 1.42,
  },
  {
    name: 'TrailPebbles', count: 1350, seed: 41807, shape: 'pebbles',
    petal: '#aa9e83', alternate: '#7c796b', center: '#817c66', stem: '#635f4c', minScale: 0.32, maxScale: 0.92,
  },
];

// ============================================================================
// MeadowGrass
// ============================================================================

/**
 * One spatial bucket of an instanced batch. Instances keep the global seeded
 * placement order inside each chunk, so the Low tier (a global prefix) is
 * always a per-chunk prefix of `lowCount` instances: no rebuild on toggle.
 */
interface MeadowChunk {
  readonly mesh: THREE.InstancedMesh;
  readonly attrs: readonly THREE.InstancedBufferAttribute[];
  fill: number;
  lowCount: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/**
 * Grass: a 4x4 grid over the 95m plateau (~23.8m cells). Measured on the seeded
 * scenes, the heroic 3/4 view draws ~10 chunks / ~70% of tufts at 1280x720 and
 * ~6 chunks / ~54% at 390x844; 5x5 and 6x6 add 6-10 draws for no further cut
 * on desktop. Botanicals stay one tight-bounded chunk per species: even 2x2
 * quadrants were 100% in view on desktop, so splitting them only adds draws.
 */
const GRASS_CHUNK_GRID = 4;
const FLOWER_CHUNK_GRID = 1;
/** Bounds padding around instance origins: blade reach x Low width boost plus full gust/parting bend. */
const GRASS_CHUNK_PAD_XZ = 2.4;
const GRASS_CHUNK_PAD_UP = 2.0;
const FLOWER_CHUNK_PAD_XZ = 1.8;
const FLOWER_CHUNK_PAD_UP = 1.6;
const CHUNK_PAD_DOWN = 0.3;

function chunkCell(x: number, z: number, grid: number, extent: number): number {
  const size = (2 * extent) / grid;
  const cx = Math.min(grid - 1, Math.max(0, Math.floor((x + extent) / size)));
  const cz = Math.min(grid - 1, Math.max(0, Math.floor((z + extent) / size)));
  return cz * grid + cx;
}

/** A chunk geometry that shares the base vertex/index buffers (uploaded once). */
function createChunkGeometry(base: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setIndex(base.getIndex());
  for (const name of Object.keys(base.attributes)) {
    const attr = base.getAttribute(name);
    if (!(attr instanceof THREE.InstancedBufferAttribute)) geo.setAttribute(name, attr);
  }
  return geo;
}

function createChunk(
  base: THREE.BufferGeometry,
  material: THREE.Material,
  capacity: number,
  instanced: readonly [name: string, itemSize: number][],
  name: string,
): MeadowChunk {
  const geo = createChunkGeometry(base);
  const attrs = instanced.map(([attrName, itemSize]) => {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * itemSize), itemSize);
    geo.setAttribute(attrName, attr);
    return attr;
  });
  const mesh = new THREE.InstancedMesh(geo, material, capacity);
  mesh.name = name;
  mesh.frustumCulled = true;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.boundingBox = new THREE.Box3();
  mesh.boundingSphere = new THREE.Sphere();
  return { mesh, attrs, fill: 0, lowCount: 0, minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
}

function beginChunk(chunk: MeadowChunk): void {
  chunk.fill = 0;
  chunk.lowCount = 0;
  chunk.minX = chunk.minY = chunk.minZ = Infinity;
  chunk.maxX = chunk.maxY = chunk.maxZ = -Infinity;
}

function growChunk(chunk: MeadowChunk, x: number, y: number, z: number): void {
  if (x < chunk.minX) chunk.minX = x;
  if (y < chunk.minY) chunk.minY = y;
  if (z < chunk.minZ) chunk.minZ = z;
  if (x > chunk.maxX) chunk.maxX = x;
  if (y > chunk.maxY) chunk.maxY = y;
  if (z > chunk.maxZ) chunk.maxZ = z;
}

/** Tight world bounds: padded AABB of instance origins and a sphere through the farthest origin. */
function sealChunk(chunk: MeadowChunk, padXZ: number, padUp: number): void {
  const { mesh } = chunk;
  const box = mesh.boundingBox!;
  const sphere = mesh.boundingSphere!;
  mesh.instanceMatrix.needsUpdate = true;
  for (const attr of chunk.attrs) attr.needsUpdate = true;
  if (chunk.fill === 0) {
    box.makeEmpty();
    sphere.set(sphere.center.set(0, 0, 0), 0);
    return;
  }
  box.min.set(chunk.minX - padXZ, chunk.minY - CHUNK_PAD_DOWN, chunk.minZ - padXZ);
  box.max.set(chunk.maxX + padXZ, chunk.maxY + padUp, chunk.maxZ + padXZ);
  const cx = (chunk.minX + chunk.maxX) * 0.5;
  const cy = (chunk.minY + chunk.maxY) * 0.5;
  const cz = (chunk.minZ + chunk.maxZ) * 0.5;
  const m = mesh.instanceMatrix.array;
  let maxDistSq = 0;
  for (let i = 0; i < chunk.fill; i++) {
    const o = i * 16;
    const dx = m[o + 12] - cx;
    const dy = m[o + 13] - cy;
    const dz = m[o + 14] - cz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d > maxDistSq) maxDistSq = d;
  }
  sphere.center.set(cx, cy, cz);
  sphere.radius = Math.sqrt(maxDistSq) + Math.hypot(padXZ, padUp);
}

function setChunkCount(chunk: MeadowChunk, count: number): void {
  chunk.mesh.count = count;
  chunk.mesh.visible = count > 0;
}

/**
 * Read-only view of the packed grass in global placement order (index i is
 * the i-th accepted tuft, exactly as the former single InstancedMesh), so
 * habitat sampling stays deterministic across chunking.
 */
class MeadowGrassInstances implements InstanceTransformSource {
  /** Tufts drawn at the current quality tier. */
  count = 0;

  private readonly chunks: readonly MeadowChunk[];
  private readonly placedChunk: Uint16Array;
  private readonly placedLocal: Uint32Array;
  private readonly available: () => number;

  constructor(
    chunks: readonly MeadowChunk[],
    placedChunk: Uint16Array,
    placedLocal: Uint32Array,
    available: () => number,
  ) {
    this.chunks = chunks;
    this.placedChunk = placedChunk;
    this.placedLocal = placedLocal;
    this.available = available;
  }

  getMatrixAt(index: number, matrix: THREE.Matrix4): THREE.Matrix4 {
    if (index < 0 || index >= this.available()) return matrix.identity();
    return matrix.fromArray(this.chunks[this.placedChunk[index]].mesh.instanceMatrix.array, this.placedLocal[index] * 16);
  }
}

export class MeadowGrass {
  readonly group: THREE.Group;
  /** Global-order view of every placed tuft (count + getMatrixAt), for habitat sampling. */
  readonly grassMesh: MeadowGrassInstances;
  /** Frustum-culled spatial chunks of the grass carpet (shared geometry buffers + material). */
  readonly grassChunks: readonly THREE.InstancedMesh[];
  /** Every frustum-culled botanical chunk mesh, all species. */
  readonly flowerMeshes: readonly THREE.InstancedMesh[];

  private readonly grassGeometry: THREE.BufferGeometry;
  private readonly grassMaterial: THREE.MeshToonMaterial;
  private readonly grassChunkList: MeadowChunk[] = [];
  private readonly flowerGeometries: THREE.BufferGeometry[] = [];
  private readonly flowerMaterials: THREE.MeshToonMaterial[] = [];
  private readonly flowerChunkLists: MeadowChunk[][] = [];
  private readonly widthBoost = { value: 1.0 };

  /** Candidate records in final (interleaved) placement order. */
  private readonly candidates: Float32Array;
  private readonly candidateCount: number;
  /** Chunk index for each grass candidate / flower slot (fixed by position). */
  private readonly candidateChunk: Uint16Array;
  private readonly flowerSlotChunk: Uint16Array[] = [];
  private readonly placedChunk = new Uint16Array(HIGH_GRASS_COUNT);
  private readonly placedLocal = new Uint32Array(HIGH_GRASS_COUNT);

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
    this.group.matrixAutoUpdate = false;
    this.group.updateMatrix();

    // ---------------------------------------------------------------- grass
    const generated = this.generateGrassCandidates(arenaRadius);
    this.candidates = generated.data;
    this.candidateCount = generated.count;

    this.grassGeometry = buildStylizedGrassTuftGeometry();
    this.grassMaterial = new THREE.MeshToonMaterial({ color: '#ffffff', side: THREE.DoubleSide, fog: true });
    const grassUniforms: Record<string, THREE.IUniform> = {
      ...(uniforms as unknown as Record<string, THREE.IUniform>),
      uLowQualityWidthBoost: this.widthBoost,
    };
    this.grassMaterial.customProgramCacheKey = () => 'wildsong_meadow_grass_v4';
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

    // Bucket candidates by cell (placement order is untouched); only non-empty cells get a mesh.
    const grassExtent = arenaRadius + 1.6;
    const cellCapacity = new Uint32Array(GRASS_CHUNK_GRID * GRASS_CHUNK_GRID);
    const candidateCell = new Uint16Array(this.candidateCount);
    for (let i = 0; i < this.candidateCount; i++) {
      const o = i * C_STRIDE;
      const cell = chunkCell(this.candidates[o + C_X], this.candidates[o + C_Z], GRASS_CHUNK_GRID, grassExtent);
      candidateCell[i] = cell;
      cellCapacity[cell]++;
    }
    const cellChunk = new Int32Array(cellCapacity.length).fill(-1);
    for (let cell = 0; cell < cellCapacity.length; cell++) {
      if (cellCapacity[cell] === 0) continue;
      cellChunk[cell] = this.grassChunkList.length;
      const chunk = createChunk(
        this.grassGeometry,
        this.grassMaterial,
        cellCapacity[cell],
        [['aBladeMeta', 3], ['aGroundColor', 3]],
        `LushMeadowCarpet_${cell % GRASS_CHUNK_GRID}_${Math.floor(cell / GRASS_CHUNK_GRID)}`,
      );
      this.grassChunkList.push(chunk);
      this.group.add(chunk.mesh);
    }
    this.candidateChunk = new Uint16Array(this.candidateCount);
    for (let i = 0; i < this.candidateCount; i++) this.candidateChunk[i] = cellChunk[candidateCell[i]];
    this.grassChunks = this.grassChunkList.map((chunk) => chunk.mesh);
    this.grassMesh = new MeadowGrassInstances(
      this.grassChunkList,
      this.placedChunk,
      this.placedLocal,
      () => this.availableGrass,
    );

    // ------------------------------------------------------------ flowers
    const flowerMeshes: THREE.InstancedMesh[] = [];
    for (const species of FLOWER_SPECIES) {
      const form = species.shape;
      const geo = typeof form === 'string' ? buildDetailGeometry(form) : buildWildflowerGeometry(form);
      const mat = new THREE.MeshToonMaterial({ color: '#ffffff', side: THREE.DoubleSide, fog: true });
      const flowerUniforms: Record<string, THREE.IUniform> = {
        ...(uniforms as unknown as Record<string, THREE.IUniform>),
        uPetalColor: { value: new THREE.Color(species.petal) },
        uAlternateColor: { value: new THREE.Color(species.alternate ?? species.petal) },
        uSway: { value: form === 'rosettes' ? 0.024 : form === 'pebbles' ? 0 : 1 },
        uCenterColor: { value: new THREE.Color(species.center) },
        uStemColor: { value: new THREE.Color(species.stem) },
      };
      if (geo.hasAttribute('aHabitOffset')) mat.defines = { ...mat.defines, MEADOW_ALTERNATE_FORM: 1 };
      mat.customProgramCacheKey = () => 'wildsong_meadow_botanicals_v4';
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

      const slots = this.generateFlowerSlots(species, arenaRadius);
      const slotCount = slots.length / F_STRIDE;
      const grid = FLOWER_CHUNK_GRID;
      const capacity = new Uint32Array(grid * grid);
      const slotCell = new Uint16Array(slotCount);
      for (let i = 0; i < slotCount; i++) {
        const cell = chunkCell(slots[i * F_STRIDE + F_X], slots[i * F_STRIDE + F_Z], grid, arenaRadius);
        slotCell[i] = cell;
        capacity[cell]++;
      }
      const speciesCellChunk = new Int32Array(capacity.length).fill(-1);
      const chunks: MeadowChunk[] = [];
      const baseName = typeof form === 'string' ? species.name : `Wildflower_${species.name}`;
      for (let cell = 0; cell < capacity.length; cell++) {
        if (capacity[cell] === 0) continue;
        speciesCellChunk[cell] = chunks.length;
        const chunk = createChunk(
          geo,
          mat,
          Math.min(capacity[cell], species.count),
          [['aHabit', 1]],
          grid === 1 ? baseName : `${baseName}_${cell % grid}_${Math.floor(cell / grid)}`,
        );
        chunks.push(chunk);
        flowerMeshes.push(chunk.mesh);
        this.group.add(chunk.mesh);
      }
      const slotChunk = new Uint16Array(slotCount);
      for (let i = 0; i < slotCount; i++) slotChunk[i] = speciesCellChunk[slotCell[i]];

      this.flowerGeometries.push(geo);
      this.flowerMaterials.push(mat);
      this.flowerSlots.push(slots);
      this.flowerSlotChunk.push(slotChunk);
      this.flowerChunkLists.push(chunks);
      this.flowerAvailable.push(0);
    }
    this.flowerMeshes = flowerMeshes;

    this.refreshPlacement(options.isClearForDecor);
  }

  /** Re-cull every tuft and flower against obstacle footprints and repack instances. */
  refreshPlacement(isClearForDecor: (x: number, z: number, footprint: number) => boolean): void {
    this.isClear = isClearForDecor;
    const d = this.candidates;
    const dummy = this.dummy;
    const grassChunks = this.grassChunkList;
    for (const chunk of grassChunks) beginChunk(chunk);
    let placed = 0;
    for (let i = 0; i < this.candidateCount && placed < HIGH_GRASS_COUNT; i++) {
      const o = i * C_STRIDE;
      const x = d[o + C_X];
      const z = d[o + C_Z];
      if (!this.isClear(x, z, GRASS_FOOTPRINT)) continue;
      const y = d[o + C_Y];
      dummy.position.set(x, y, z);
      dummy.rotation.set(d[o + C_TILT_X], d[o + C_ROT_Y], d[o + C_TILT_Z], 'XYZ');
      dummy.scale.set(d[o + C_SCALE_XZ], d[o + C_SCALE_Y], d[o + C_SCALE_XZ]);
      dummy.updateMatrix();
      const chunkIndex = this.candidateChunk[i];
      const chunk = grassChunks[chunkIndex];
      const local = chunk.fill++;
      chunk.mesh.setMatrixAt(local, dummy.matrix);
      const meta = chunk.attrs[0].array as Float32Array;
      const ground = chunk.attrs[1].array as Float32Array;
      const l3 = local * 3;
      meta[l3] = d[o + C_HUE];
      meta[l3 + 1] = d[o + C_PHASE];
      meta[l3 + 2] = d[o + C_STIFF];
      ground[l3] = d[o + C_GR];
      ground[l3 + 1] = d[o + C_GG];
      ground[l3 + 2] = d[o + C_GB];
      if (placed < LOW_GRASS_COUNT) chunk.lowCount++;
      growChunk(chunk, x, y, z);
      this.placedChunk[placed] = chunkIndex;
      this.placedLocal[placed] = local;
      placed++;
    }
    this.availableGrass = placed;
    for (const chunk of grassChunks) sealChunk(chunk, GRASS_CHUNK_PAD_XZ, GRASS_CHUNK_PAD_UP);

    for (let s = 0; s < FLOWER_SPECIES.length; s++) {
      const chunks = this.flowerChunkLists[s];
      const slots = this.flowerSlots[s];
      const slotChunk = this.flowerSlotChunk[s];
      const cap = FLOWER_SPECIES[s].count;
      const lowLimit = Math.ceil(cap * LOW_FLOWER_FRACTION);
      const form = FLOWER_SPECIES[s].shape;
      const groundDetail = form === 'rosettes' || form === 'pebbles';
      for (const chunk of chunks) beginChunk(chunk);
      let count = 0;
      for (let o = 0, slot = 0; o < slots.length && count < cap; o += F_STRIDE, slot++) {
        const x = slots[o + F_X];
        const z = slots[o + F_Z];
        if (!this.isClear(x, z, FLOWER_FOOTPRINT)) continue;
        const y = slots[o + F_Y];
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, slots[o + F_ROT_Y], 0, 'XYZ');
        if (groundDetail) {
          // Apply local yaw first, then tilt the whole patch to the terrain.
          dummy.rotation.set(
            -Math.atan((getTerrainHeight(x, z + 0.12) - getTerrainHeight(x, z - 0.12)) / 0.24),
            slots[o + F_ROT_Y],
            Math.atan((getTerrainHeight(x + 0.12, z) - getTerrainHeight(x - 0.12, z)) / 0.24),
            'ZXY',
          );
        }
        dummy.scale.setScalar(slots[o + F_SCALE]);
        if (form === 'pebbles') {
          dummy.scale.z *= 0.66 + 0.55 * slots[o + F_HABIT];
          dummy.scale.y *= 0.73 + 0.19 * Math.cos(slots[o + F_ROT_Y]);
        }
        if (form === 'spikes' && !this.isClear(x, z, 2.2)) dummy.scale.y *= 1.14;
        dummy.updateMatrix();
        const chunk = chunks[slotChunk[slot]];
        const local = chunk.fill++;
        (chunk.attrs[0].array as Float32Array)[local] = slots[o + F_HABIT];
        chunk.mesh.setMatrixAt(local, dummy.matrix);
        if (count < lowLimit) chunk.lowCount++;
        growChunk(chunk, x, y, z);
        count++;
      }
      for (const chunk of chunks) sealChunk(chunk, FLOWER_CHUNK_PAD_XZ, FLOWER_CHUNK_PAD_UP);
      this.flowerAvailable[s] = count;
    }

    this.applyCounts();
  }

  setQuality(quality: 'high' | 'low'): void {
    this.lowQuality = quality === 'low';
    this.widthBoost.value = this.lowQuality ? LOW_QUALITY_WIDTH_BOOST : 1.0;
    this.applyCounts();
  }

  getDepthPrepassExclusions(): THREE.Object3D[] {
    return [...this.grassChunks, ...this.flowerMeshes];
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const mesh of this.grassChunks) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    this.grassGeometry.dispose();
    this.grassMaterial.dispose();
    for (const mesh of this.flowerMeshes) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    for (const geo of this.flowerGeometries) geo.dispose();
    for (const mat of this.flowerMaterials) mat.dispose();
    this.group.clear();
  }

  // --------------------------------------------------------------------------

  /** Quality switches only move each chunk's draw count between its Low prefix and its full fill. */
  private applyCounts(): void {
    const low = this.lowQuality;
    for (const chunk of this.grassChunkList) setChunkCount(chunk, low ? chunk.lowCount : chunk.fill);
    this.grassMesh.count = Math.min(low ? LOW_GRASS_COUNT : HIGH_GRASS_COUNT, this.availableGrass);
    for (const chunks of this.flowerChunkLists) {
      for (const chunk of chunks) setChunkCount(chunk, low ? chunk.lowCount : chunk.fill);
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
      out[o + C_HUE] = clamp01((huePatch - 0.5) * 0.82 + tone * 0.84 + rng() * 0.16 + hueBias);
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
      if (path > 0.84) continue;
      const worn = sampleWornPatchMask(x, z);
      if (worn > 0.83) continue;
      const pathT = smoothstep(0.1, 0.78, path);
      const wornT = smoothstep(0.12, 0.8, worn);
      // Feather the carpet edge so paths and worn patches have soft broken borders
      if (rng() < Math.max(pathT * 0.9, wornT * 0.76)) continue;

      const clump = valueNoise2D(x * 0.55 + 3.3, z * 0.55 - 1.2);
      const bank = valueNoise2D(x * 0.13, z * 0.16) + 0.21 * (1 - Math.abs(pathT * 2 - 1));
      let height = 0.26 + 0.3 * bank + 0.19 * clump + 0.14 * rng();
      height *= (1 - 0.86 * pathT) * (1 - 0.58 * wornT);
      height *= 0.8 + 0.2 * smoothstep(9.0, 11.5, r);
      // Broad tufts so neighbouring clumps overlap into one continuous carpet
      const width = (1.02 + rng() * 0.46) * (1 + 0.2 * smoothstep(30, 46, r));
      const y = getTerrainHeight(x, z);
      computeMeadowGroundColor(x, z, y, tmp, path, worn);
      write(meadow, meadowCount++, x, z, width, height, 0, tmp);
    }

    // 2a. Overgrown plaza rim tufts creeping over the slab edge
    let rimCount = 0;
    attempts = 0;
    while (rimCount < PLAZA_RIM_TARGET && attempts < PLAZA_RIM_TARGET * 40) {
      attempts++;
      const r = 6.15 + rng() * (10.45 - 6.15);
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
    const courseWeights = [0, .36, .54, .95, 1.65, 2.2]; // PLAZA_COURSES[0..5]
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

  /** Elliptical drifts follow meadow banks; leaf litter collects in sheltered
   * seams and stones collect on exposed soil. The same seeds feed both tiers. */
  private generateFlowerSlots(species: FlowerSpecies, arenaRadius: number): Float32Array {
    const rng = createSeededRandom(species.seed);
    const target = Math.ceil(species.count * 1.46);
    const slots = new Float32Array(target * F_STRIDE);
    const form = species.shape;
    const ground = form === 'rosettes' || form === 'pebbles';
    let count = 0;
    for (let attempt = 0; count < target && attempt < target * 12; attempt++) {
      const alongJoint = ground && rng() < (form === 'rosettes' ? 0.031 : 0.008);
      const a = rng() * TAU;
      const r = alongJoint
        ? PLAZA_COURSES[3 + Math.floor(rng() * 4)]
        : Math.sqrt(110 + rng() * (arenaRadius * arenaRadius - 110));
      const cx = Math.cos(a) * r,
        cz = Math.sin(a) * r;
      const path = sampleDirtPathMask(cx, cz),
        worn = sampleWornPatchMask(cx, cz);
      const verge = Math.max(path, worn);
      const pocket = valueNoise2D(cx * 0.21, cz * 0.17);
      if (form === 'pebbles' && !alongJoint && verge < 0.22) continue;
      if (form === 'rosettes' && !alongJoint && verge < 0.08 && pocket < 0.61) continue;
      if (form === 'spikes' && (verge > 0.7 || (verge < 0.04 && r > 13 && pocket < 0.69))) continue;
      if (!ground && form !== 'spikes' && verge > 0.35) continue;

      const dry = form === 'spikes' ? rng() < 0.59 : rng() < (alongJoint ? 0.41 : 0.33);
      const heading = alongJoint ? a + Math.PI * 0.5 : rng() * TAU;
      const dx = Math.cos(heading),
        dz = Math.sin(heading);
      const reach = 0.48 + rng() * 1.9;
      const cluster = 4 + Math.floor(rng() * (form === 'spikes' ? 16 : 12));
      for (let j = 0; j < cluster && count < target; j++) {
        const along = (rng() + rng() - 1) * reach;
        const across = (rng() + rng() - 1) * (alongJoint && form === 'rosettes' ? 0.18 : 0.94);
        const x = cx + dx * along - dz * across,
          z = cz + dz * along + dx * across;
        const radius = Math.hypot(x, z);
        if (radius > arenaRadius - 0.35 || (!ground && radius < 10.1)) continue;
        const localPath = sampleDirtPathMask(x, z);
        if (!ground && localPath > 0.66) continue;
        if (form === 'pebbles' && !alongJoint && Math.max(localPath, sampleWornPatchMask(x, z)) < 0.09)
          continue;
        const o = count++ * F_STRIDE;
        slots[o + F_X] = x;
        slots[o + F_Y] = getTerrainHeight(x, z) - (form === 'pebbles' ? 0.018 : 0.012);
        slots[o + F_Z] = z;
        slots[o + F_ROT_Y] = rng() * TAU;
        slots[o + F_SCALE] = species.minScale + rng() * (species.maxScale - species.minScale);
        slots[o + F_HABIT] = form === 'pebbles' ? rng() : Number(dry);
      }
    }
    return slots.subarray(0, count * F_STRIDE);
  }
}
