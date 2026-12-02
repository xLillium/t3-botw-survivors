import * as THREE from 'three';
import {
  assignSmoothSkinWeights,
  buildLoftedMeshGeometry,
  paintVertexColors,
  smoothstep,
  tagOutline,
} from './HeroSculptUtils';

export interface HeroBodyMaterials {
  tunicMat: THREE.MeshToonMaterial;
  tunicSolidMat: THREE.MeshToonMaterial;
  innerSleeveMat: THREE.MeshToonMaterial;
  chainmailMat: THREE.MeshToonMaterial;
  trousersMat: THREE.MeshToonMaterial;
  whiteTrimMat: THREE.MeshToonMaterial;
  outlineDarkMat: THREE.Material;
}

export interface HeroBodyBoneSet {
  pelvis: THREE.Group;
  spineLower: THREE.Group;
  spineUpper: THREE.Group;
  neck: THREE.Group;
  shoulderL: THREE.Group;
  upperArmL: THREE.Group;
  forearmL: THREE.Group;
  handL: THREE.Group;
  shoulderR: THREE.Group;
  upperArmR: THREE.Group;
  forearmR: THREE.Group;
  handR: THREE.Group;
  hipL: THREE.Group;
  shinL: THREE.Group;
  footL: THREE.Group;
  hipR: THREE.Group;
  shinR: THREE.Group;
  footR: THREE.Group;
}

type Section = [height: number, xRadius: number, zRadius: number, xCenter?: number, zCenter?: number];
type Weights = Parameters<typeof assignSmoothSkinWeights>[2];
type Tint = Parameters<typeof paintVertexColors>[1];

function loft(rows: Section[], sides: number, shape?: (p: THREE.Vector3, angle: number, v: number) => void) {
  const first = rows[0][0];
  const height = rows[rows.length - 1][0] - first;
  const rings = rows.map(([y, rx, rz, cx = 0, cz = 0]) => {
    const v = (y - first) / height;
    const points = Array.from({ length: sides }, (_, i) => {
      const a = (i * 2 * Math.PI) / sides;
      const p = new THREE.Vector3(cx + rx * Math.sin(a), y, cz + rz * Math.cos(a));
      shape?.(p, a, v);
      return p;
    });
    return { points, v };
  });
  const geo = buildLoftedMeshGeometry(rings, true, true);
  // The repeated meridian has different U coordinates but shares one cloth normal.
  const normal = geo.getAttribute('normal');
  for (let r = 0; r < rows.length; r++) {
    const a = r * (sides + 1),
      b = a + sides;
    const n = new THREE.Vector3(
      normal.getX(a) + normal.getX(b),
      normal.getY(a) + normal.getY(b),
      normal.getZ(a) + normal.getZ(b),
    ).normalize();
    normal.setXYZ(a, n.x, n.y, n.z);
    normal.setXYZ(b, n.x, n.y, n.z);
  }
  return geo;
}

function dress(
  parent: THREE.Group,
  name: string,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  bones: THREE.Group[],
  weights: Weights,
  outline?: THREE.Material,
  tint?: Tint,
) {
  assignSmoothSkinWeights(geo, bones, weights);
  paintVertexColors(geo, tint ?? (() => {}));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  if (outline) tagOutline(mesh, outline);
  parent.add(mesh);
}

// Each ramp transfers influence between adjacent joints. Disjoint ramps leave
// at most two nonzero weights along a limb, including at the flexion creases.
function bindChain(...ramps: [start: number, end: number][]): Weights {
  return (_x, y, _z, idx, w) => {
    let remaining = 1;
    for (let i = 0; i < ramps.length; i++) {
      const next = smoothstep(ramps[i][0], ramps[i][1], y);
      idx[i] = i;
      w[i] = remaining - next;
      remaining = next;
    }
    idx[ramps.length] = ramps.length;
    w[ramps.length] = remaining;
  };
}

function buildTrunk(b: HeroBodyBoneSet, m: HeroBodyMaterials) {
  const torso = loft(
    [
      [-0.065, 0.145, 0.112],
      [-0.06, 0.146, 0.114],
      [-0.038, 0.148, 0.115],
      [0.02, 0.144, 0.11],
      [0.065, 0.133, 0.102],
      [0.11, 0.128, 0.098],
      [0.15, 0.13, 0.1],
      [0.205, 0.137, 0.103],
      [0.27, 0.142, 0.106],
      [0.315, 0.152, 0.113],
      [0.37, 0.162, 0.116],
      [0.419, 0.168, 0.113],
      [0.46, 0.172, 0.11],
      [0.478, 0.16, 0.099],
      [0.498, 0.124, 0.084],
      [0.513, 0.092, 0.073],
      [0.52, 0.074, 0.066, 0, 0.005],
      [0.525, 0.048, 0.048, 0, 0.005],
    ],
    32,
    (p, a) => {
      const front = Math.max(0, Math.cos(a));
      const chest = Math.exp(-(((p.y - 0.369) / 0.062) ** 2));
      // Paired pectoral planes and a shallow sternum, beneath the painted crest.
      p.z += chest * front * (0.009 * Math.sin(2 * a) ** 2 - 0.003 * front ** 10);
      const collar = smoothstep(0.44, 0.513, p.y);
      p.y -= collar * 0.009 * front ** 3;
    },
  );
  // The canvas crest straddles U=0/1 on +Z. Give its lower tip enough room
  // below the collar instead of pinching it all onto the trapezius.
  const uv = torso.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) {
    const v = uv.getY(i);
    uv.setY(i, v + 0.115 * Math.sin(Math.PI * v));
  }
  dress(
    b.pelvis,
    'Tunic bodice',
    torso,
    m.tunicMat,
    [b.pelvis, b.spineLower, b.spineUpper, b.neck],
    bindChain([0.016, 0.134], [0.171, 0.306], [0.486, 0.554]),
    m.outlineDarkMat,
    (x, y, _z, _u, _v, c) => {
      const waist = Math.exp(-(((y - 0.072) / 0.049) ** 2));
      const armpit = smoothstep(0.095, 0.165, Math.abs(x)) * Math.exp(-(((y - 0.345) / 0.07) ** 2));
      c.setScalar(1 - 0.055 * waist - 0.1 * armpit);
    },
  );

  const seat = loft(
    [
      [-0.135, 0.073, 0.06],
      [-0.12, 0.121, 0.086, 0, -0.006],
      [-0.09, 0.145, 0.105, 0, -0.006],
      [-0.055, 0.14, 0.103, 0, -0.003],
      [-0.02, 0.136, 0.102],
      [0.027, 0.136, 0.099],
    ],
    24,
    (p, a, v) => {
      const midline = Math.cos(a) ** 8;
      p.y += 0.024 * midline * (1 - v) ** 2;
      p.z += 0.007 * midline * Math.max(0, -Math.cos(a)) * Math.sin(Math.PI * v);
    },
  );
  dress(
    b.pelvis,
    'Trouser saddle',
    seat,
    m.trousersMat,
    [b.pelvis, b.hipL, b.hipR],
    (x, y, _z, idx, w) => {
      const thigh = smoothstep(0.025, -0.111, y);
      const left = smoothstep(-0.071, 0.071, x);
      idx[1] = 1;
      idx[2] = 2;
      w[0] = 1 - thigh;
      w[1] = thigh * left;
      w[2] = thigh * (1 - left);
    },
    m.outlineDarkMat,
  );
}

const EMBROIDERY_GOLD = new THREE.Color(0.93, 0.66, 0.24);
const EMBROIDERY_TEAL = new THREE.Color(0.2, 0.55, 0.6);

/** Weight of the sleeve drapery: free between the stitched hem and the shoulder seam. */
function sleeveFoldWeight(y: number): number {
  return smoothstep(-0.134, -0.104, y) * (1 - smoothstep(0.0, 0.05, y));
}

/** 0 in a fold valley, 1 on a ridge: diagonal pulls gathering toward the underarm. */
function sleeveFold(a: number, y: number, side: number): number {
  const twist = side * y * 24;
  const pull = 0.5 + 0.5 * Math.sin(a * 6 + twist + 0.7);
  const fine = 0.5 + 0.5 * Math.sin(a * 13 - twist * 1.6 + 2.1);
  return pull * 0.75 + fine * 0.25;
}

/** Genuine 3D drapery on the tunic sleeve: outward-only ridges so nothing sinks into the arm. */
function sleeveDrape(p: THREE.Vector3, a: number, side: number): void {
  const w = sleeveFoldWeight(p.y);
  if (w <= 0) return;
  const fold = sleeveFold(a, p.y, side);
  // Broad lift under the shoulder seam plus a little sag of loose cloth toward the hem.
  const billow = 0.004 * Math.sin(Math.PI * smoothstep(-0.134, 0.03, p.y));
  const push = w * (0.0085 * fold + billow);
  const r = Math.hypot(p.x, p.z) || 1;
  p.x += (p.x / r) * push;
  p.z += (p.z / r) * push;
  p.y -= w * 0.0025 * (1 - fold);
}

function buildArm(
  side: number,
  upper: THREE.Group,
  elbow: THREE.Group,
  hand: THREE.Group,
  chest: THREE.Group,
  m: HeroBodyMaterials,
) {
  const suffix = side > 0 ? ' L' : ' R';
  const shoulderWeights: Weights = (x, y, _z, idx, w) => {
    // Medial cap stays sewn into the torso even with the sword overhead.
    const anchor = smoothstep(-0.105, 0.016, y) * smoothstep(0.018, -0.073, side * x);
    idx[1] = 1;
    w[0] = anchor;
    w[1] = 1 - anchor;
  };
  const cap = loft(
    [
      [-0.155, 0.069, 0.069],
      [-0.153, 0.076, 0.075],
      [-0.148, 0.079, 0.077],
      [-0.139, 0.079, 0.077],
      [-0.132, 0.075, 0.074],
      [-0.122, 0.074, 0.073],
      [-0.087, 0.07, 0.072],
      [-0.049, 0.068, 0.074],
      [-0.015, 0.073, 0.08, -side * 0.009],
      [0.011, 0.076, 0.078, -side * 0.016],
      [0.03, 0.072, 0.071, -side * 0.025],
      [0.048, 0.059, 0.055, -side * 0.038],
      [0.057, 0.041, 0.039, -side * 0.05],
      [0.06, 0.019, 0.018, -side * 0.06],
    ],
    44,
    (p, a) => sleeveDrape(p, a, side),
  );
  dress(
    upper,
    'Rolled tunic sleeve' + suffix,
    cap,
    m.tunicSolidMat,
    [chest, upper],
    shoulderWeights,
    m.outlineDarkMat,
    (x, y, z, _u, _v, c) => {
      // Fold valleys and the gathered underside sink into cool shade; ridges stay bright.
      const fold = sleeveFold(Math.atan2(x, z), y, side);
      const under = smoothstep(0.02, 0.07, -side * x) * 0.06;
      c.setScalar(1 - 0.3 * (1 - fold) ** 1.5 * sleeveFoldWeight(y) - under);
    },
  );

  // Woven ivory band with gold diamond embroidery and a stitched hem line.
  const edging = loft(
    [
      [-0.1445, 0.0796, 0.0776],
      [-0.1435, 0.0801, 0.0781],
      [-0.141, 0.0803, 0.0783],
      [-0.1385, 0.0801, 0.0781],
      [-0.136, 0.0795, 0.0775],
      [-0.1348, 0.0788, 0.0768],
    ],
    96,
    (p, a, v) => {
      p.y += 0.0032 * v * Math.max(0, Math.cos(6 * a)) ** 4;
    },
  );
  dress(
    upper,
    'Embroidered cuff' + suffix,
    edging,
    m.whiteTrimMat,
    [chest, upper],
    shoulderWeights,
    undefined,
    (x, y, z, _u, _v, c) => {
      const a = Math.atan2(x, z);
      const cell = ((a / (2 * Math.PI)) * 16 + 16) % 1;
      const t = (y + 0.1397) / 0.0049;
      const diamond = Math.abs(cell - 0.5) * 2 + Math.abs(t);
      const gold = 1 - smoothstep(0.62, 0.8, diamond);
      const core = 1 - smoothstep(0.18, 0.3, diamond);
      const stitch = smoothstep(0.85, 1.0, Math.abs(t)) * (((a / (2 * Math.PI)) * 64 + 64) % 1 < 0.55 ? 1 : 0);
      c.setRGB(1, 0.97, 0.9);
      c.lerp(EMBROIDERY_GOLD, gold * 0.9);
      c.lerp(EMBROIDERY_TEAL, core * 0.85);
      c.multiplyScalar(1 - stitch * 0.35);
    },
  );
  const mail = loft(
    [
      [-0.17, 0.064, 0.065],
      [-0.168, 0.069, 0.07],
      [-0.157, 0.071, 0.071],
      [-0.148, 0.07, 0.071],
    ],
    20,
  );
  dress(upper, 'Mail undercuff' + suffix, mail, m.chainmailMat, [chest, upper], shoulderWeights);

  const sleeve = loft(
    [
      [-0.5, 0.03, 0.03],
      [-0.486, 0.033, 0.034],
      [-0.452, 0.034, 0.037],
      [-0.41, 0.041, 0.044],
      [-0.367, 0.048, 0.052, side * 0.002],
      [-0.328, 0.05, 0.051, side * 0.003],
      [-0.299, 0.045, 0.045, 0, -0.003],
      [-0.283, 0.044, 0.044, 0, -0.004],
      [-0.265, 0.046, 0.048, 0, -0.006],
      [-0.246, 0.046, 0.046, 0, -0.003],
      [-0.226, 0.049, 0.049],
      [-0.192, 0.054, 0.056, 0, 0.002],
      [-0.152, 0.057, 0.058],
      [-0.115, 0.054, 0.054],
    ],
    16,
  );
  dress(
    upper,
    'Fitted undersleeve' + suffix,
    sleeve,
    m.innerSleeveMat,
    [upper, elbow, hand],
    bindChain([-0.225, -0.305], [-0.478, -0.522]),
    m.outlineDarkMat,
    (_x, y, z, _u, _v, c) => {
      c.setScalar(1 - 0.12 * Math.exp(-(((y + 0.261) / 0.022) ** 2)) * smoothstep(-0.022, 0.032, z));
    },
  );
}

function buildLeg(side: number, pelvis: THREE.Group, hip: THREE.Group, knee: THREE.Group, m: HeroBodyMaterials) {
  const leg = loft(
    [
      [-0.54, 0.043, 0.045],
      [-0.521, 0.05, 0.051],
      [-0.495, 0.052, 0.054, 0, -0.004],
      [-0.466, 0.052, 0.055, 0, -0.005],
      [-0.444, 0.058, 0.056],
      [-0.43, 0.063, 0.061, 0, 0.002],
      [-0.419, 0.057, 0.056, 0, 0.003],
      [-0.401, 0.062, 0.064, 0, 0.006],
      [-0.383, 0.059, 0.061, 0, 0.007],
      [-0.355, 0.058, 0.06, 0, 0.004],
      [-0.308, 0.061, 0.063],
      [-0.234, 0.068, 0.072],
      [-0.157, 0.074, 0.081, -side * 0.003],
      [-0.09, 0.078, 0.088, -side * 0.006],
      [-0.045, 0.068, 0.085, -side * 0.021],
      [0, 0.067, 0.085, -side * 0.026],
      [0.044, 0.061, 0.084, -side * 0.024],
      [0.085, 0.049, 0.071, -side * 0.021],
    ],
    20,
    (p, a) => {
      // Let the knee fold break diagonally around the leg instead of forming a horizontal hoop.
      p.y += 0.009 * Math.sin(a * side + 0.45) * Math.exp(-(((p.y + 0.426) / 0.028) ** 2));
    },
  );
  dress(
    hip,
    'Trouser leg' + (side > 0 ? ' L' : ' R'),
    leg,
    m.trousersMat,
    [pelvis, hip, knee],
    bindChain([0.065, -0.071], [-0.35, -0.45]),
    m.outlineDarkMat,
    (_x, y, z, _u, _v, c) => {
      const crease = Math.exp(-(((y + 0.419) / 0.012) ** 2));
      c.setScalar(1 - 0.084 * crease - 0.068 * smoothstep(0.02, -0.04, z) * Math.exp(-(((y + 0.4) / 0.047) ** 2)));
    },
  );
}

export function buildHeroBody(bones: HeroBodyBoneSet, mats: HeroBodyMaterials): void {
  buildTrunk(bones, mats);
  buildArm(1, bones.upperArmL, bones.forearmL, bones.handL, bones.spineUpper, mats);
  buildArm(-1, bones.upperArmR, bones.forearmR, bones.handR, bones.spineUpper, mats);
  buildLeg(1, bones.pelvis, bones.hipL, bones.shinL, mats);
  buildLeg(-1, bones.pelvis, bones.hipR, bones.shinR, mats);
}
