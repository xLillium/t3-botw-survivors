import * as THREE from 'three';
import {
  assignSmoothSkinWeights,
  buildLoftedMeshGeometry,
  paintVertexColors,
  smoothstep,
  tagOutline,
  type LoftRing,
} from './HeroSculptUtils';

export interface HeroHandMaterials {
  gloveMat: THREE.MeshToonMaterial;
  leatherGuardMat: THREE.MeshToonMaterial;
  skinMat: THREE.MeshToonMaterial;
  outlineDarkMat: THREE.Material;
}

type Side = -1 | 1;
type HandRow = [height: number, dorsalCenter: number, depth: number, breadth: number, forward: number];
type Tint = Parameters<typeof paintVertexColors>[1];
type SkinWeights = Parameters<typeof assignSmoothSkinWeights>[2];

const wristWeights: SkinWeights = (_x, y, _z, slots, weights) => {
  const hand = smoothstep(0.022, -0.022, y);
  slots[1] = 1;
  weights[0] = 1 - hand;
  weights[1] = hand;
};

function handShell(side: Side, rows: HandRow[], sculpt: (p: THREE.Vector3, angle: number, v: number) => void) {
  const sides = 20;
  const y0 = rows[0][0],
    y1 = rows[rows.length - 1][0];
  return rows.map(([y, center, depth, width, forward]) => {
    const v = (y - y0) / (y1 - y0);
    const points = Array.from({ length: sides }, (_, i) => {
      // Rotate the seam to the underside so the stamp at U=.5 faces outward.
      const a = (i * 2 * Math.PI) / sides - (side * Math.PI) / 2;
      const p = new THREE.Vector3(side * center + depth * Math.sin(a), y, forward + width * Math.cos(a));
      sculpt(p, a, v);
      return p;
    });
    return { points, v };
  });
}

// Dorsal coordinates are positive toward the back of either hand. Convert to
// the tilted socket frame so even the rearmost little finger tracks the grip.
const gripTilt = 0.56 * Math.PI - Math.PI / 2;
function gripPoint(side: Side, dorsal: number, aboveGrip: number, alongGrip: number) {
  return new THREE.Vector3(
    side * dorsal,
    -0.064 + aboveGrip * Math.cos(gripTilt) - alongGrip * Math.sin(gripTilt),
    0.03 + aboveGrip * Math.sin(gripTilt) + alongGrip * Math.cos(gripTilt),
  );
}

function fingerPath(side: Side, index: boolean) {
  const station = index ? 0.006 : -0.029;
  if (side === -1) {
    // At a radius of 27 mm the finger pads touch the 18 mm grip. Roll the
    // tips beyond its inward meridian, leaving the upper quadrant for the thumb.
    return [-0.27, 0.14, 0.67, 1.22, 1.8, 2.34, 2.92, 3.46].map((angle, i) => {
      const radius = i === 0 ? 0.032 : 0.027;
      return gripPoint(side, radius * Math.cos(angle), -radius * Math.sin(angle), station + (0.002 * i) / 7);
    });
  }
  const z = index ? 0.035 : -0.002;
  const extra = index ? 0 : 0.005;
  return [
    [0.017, -0.057, z],
    [0.019, -0.074, z + 0.001],
    [0.017, -0.087 - extra, z + 0.003],
    [0.01, -0.1 - extra, z + 0.004],
    [0.001, -0.109 - extra, z + 0.006],
    [-0.01, -0.113 - extra, z + 0.008],
    [-0.017, -0.111 - extra, z + 0.009],
  ].map(([d, y, f]) => new THREE.Vector3(side * d, y, f));
}

function thumbPath(side: Side) {
  if (side === -1) {
    return [
      [0.018, 0.038, 0.003],
      [0.005, 0.033, 0.016],
      [-0.012, 0.025, 0.023],
      [-0.024, 0.012, 0.024],
      [-0.027, -0.001, 0.02],
      [-0.024, -0.01, 0.012],
      [-0.022, -0.012, 0.006],
    ].map(([d, h, s]) => gripPoint(side, d, h, s));
  }
  return [
    [0.002, -0.021, 0.028],
    [-0.008, -0.034, 0.041],
    [-0.015, -0.046, 0.048],
    [-0.019, -0.059, 0.05],
    [-0.02, -0.071, 0.048],
    [-0.017, -0.081, 0.045],
    [-0.014, -0.085, 0.042],
  ].map(([d, y, z]) => new THREE.Vector3(side * d, y, z));
}

// Use one scalloped envelope for the three smaller fingers. Their pad valleys
// continue through both bends and their common cut edge into the exposed tips.
function digitSection(
  curve: THREE.CatmullRomCurve3,
  t: number,
  depth: number,
  width: number,
  bundle: boolean,
  endShape: number,
): THREE.Vector3[] {
  const tangent = curve.getTangent(t).normalize();
  const lateral = new THREE.Vector3(0, 0, 1);
  lateral.addScaledVector(tangent, -lateral.dot(tangent)).normalize();
  const radial = new THREE.Vector3().crossVectors(tangent, lateral);
  const center = curve.getPoint(t);
  return Array.from({ length: bundle ? 32 : 12 }, (_, i) => {
    const a = (i * 2 * Math.PI) / (bundle ? 32 : 12);
    const across = Math.cos(a);
    const pad = bundle ? 0.67 + 0.33 * Math.cos(1.5 * Math.PI * across) ** 2 : 1;
    const p = center
      .clone()
      .addScaledVector(lateral, width * across)
      .addScaledVector(radial, depth * Math.sin(a) * pad);
    // Shorten the pinky edge and step the free rim at the interdigital clefts.
    if (bundle) p.addScaledVector(tangent, -endShape * (0.003 * smoothstep(-0.1, -0.95, across) + 0.002 * (1 - pad)));
    return p;
  });
}

export function buildHeroHand(
  side: Side,
  forearmBone: THREE.Group,
  handBone: THREE.Group,
  mats: HeroHandMaterials,
): void {
  const gripping = side === -1;
  const suffix = gripping ? ' R' : ' L';
  function add(name: string, rings: LoftRing[], mat: THREE.Material, outline: boolean, tint?: Tint) {
    const geo = buildLoftedMeshGeometry(rings, true, true);
    const n = geo.getAttribute('normal');
    const sides = rings[0].points.length;
    for (let r = 0; r < rings.length; r++) {
      const a = r * (sides + 1),
        b = a + sides;
      const joined = new THREE.Vector3(
        n.getX(a) + n.getX(b),
        n.getY(a) + n.getY(b),
        n.getZ(a) + n.getZ(b),
      ).normalize();
      n.setXYZ(a, joined.x, joined.y, joined.z);
      n.setXYZ(b, joined.x, joined.y, joined.z);
    }
    assignSmoothSkinWeights(geo, [forearmBone, handBone], wristWeights);
    paintVertexColors(geo, tint ?? (() => {}));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name + suffix;
    mesh.castShadow = mesh.receiveShadow = true;
    if (outline) tagOutline(mesh, mats.outlineDarkMat);
    handBone.add(mesh);
  }

  const knuckles = gripping ? 0.031 : 0.013;
  const palm = handShell(
    side,
    [
      [-0.069, knuckles, 0.009, 0.031, 0.009],
      [-0.062, knuckles, 0.013, 0.041, 0.009],
      [-0.051, knuckles * 0.93, 0.016, 0.045, 0.009],
      [-0.038, knuckles * 0.67, 0.02, 0.044, 0.008],
      [-0.024, knuckles * 0.38, 0.023, 0.039, 0.006],
      [-0.009, 0.002, 0.025, 0.034, 0.003],
      [0.005, 0, 0.027, 0.03, 0],
      [0.019, 0, 0.029, 0.031, 0],
      [0.032, 0, 0.028, 0.029, 0],
    ],
    (p, a, v) => {
      const palmward = Math.max(0, -side * Math.sin(a));
      const across = Math.cos(a);
      const pad = Math.exp(-(((across - 0.55) / 0.3) ** 2)) + 0.7 * Math.exp(-(((across + 0.63) / 0.32) ** 2));
      p.x -= side * 0.005 * palmward * pad * Math.sin(Math.PI * v);
      p.y += 0.005 * across ** 2 * (1 - v) ** 3;
    },
  );
  add('Fingerless glove palm', palm, mats.gloveMat, true, (x, y, z, u, v, c) => {
    // Supple leather: worn sheen across the knuckles, pebbled grain and a darker stitched hem.
    const grain = Math.sin(x * 2100 + y * 1300) * Math.sin(z * 1700 - y * 900);
    const hem = smoothstep(0.82, 0.97, v) + smoothstep(0.12, 0.02, v);
    c.setScalar((0.91 + 0.09 * Math.sin(Math.PI * u) ** 2 + 0.035 * Math.sin(Math.PI * v)) * (1 + 0.05 * grain) * (1 - 0.16 * hem));
    c.r *= 1.04;
  });

  const strap = handShell(
    side,
    [
      [-0.006, 0.002, 0.031, 0.035, 0.002],
      [-0.004, 0.002, 0.033, 0.037, 0.002],
      [0.001, 0.001, 0.033, 0.036, 0.001],
      [0.009, 0, 0.035, 0.038, 0],
      [0.011, 0, 0.0345, 0.037, 0],
    ],
    (p, a) => {
      p.y += 0.003 * Math.cos(a);
    },
  );
  add('Bevelled wrist strap', strap, mats.leatherGuardMat, false);

  const plate = handShell(
    side,
    [
      [-0.06, knuckles + 0.01, 0.002, 0.013, 0.01],
      [-0.055, knuckles + 0.012, 0.004, 0.024, 0.009],
      [-0.044, knuckles * 0.81 + 0.017, 0.005, 0.033, 0.009],
      [-0.03, knuckles * 0.54 + 0.021, 0.005, 0.032, 0.007],
      [-0.014, knuckles * 0.21 + 0.025, 0.004, 0.028, 0.005],
      [-0.005, 0.028, 0.003, 0.022, 0.003],
      [-0.003, 0.028, 0.002, 0.017, 0.003],
    ],
    (p, a, v) => {
      const lateral = Math.cos(a);
      // The guard cups the metacarpals and carries a raised lozenge down its ridge.
      const stamp = Math.abs(Math.abs(lateral) * 1.3 + Math.abs(v - 0.54) * 2.5 - 0.64);
      p.x +=
        side *
        (-(0.001 + 0.002 * Math.sin(Math.PI * v)) * lateral ** 2 +
          0.0013 * Math.max(0, side * Math.sin(a)) * Math.exp(-((stamp / 0.18) ** 2)));
    },
  );
  add('Embossed backhand guard', plate, mats.leatherGuardMat, true);

  function addDigit(name: string, points: THREE.Vector3[], depth: number, width: number, bundle = false) {
    const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
    function section(t: number, d: number, w: number, v: number) {
      return { v, points: digitSection(curve, t, depth * d, width * w, bundle, smoothstep(0.35, 1, t)) };
    }
    const cut = gripping ? 0.61 : 0.56;
    function creaseShade(u: number) {
      const across = Math.cos(2 * Math.PI * u);
      return bundle ? 1 - 0.27 * Math.sin(1.5 * Math.PI * across) ** 6 : 1;
    }
    add(
      name + ' glove',
      [
        section(0, 0.82, 0.86, 0),
        section(0.15, 1, 1, 0.25),
        section(0.32, 1.07, 1.03, 0.5),
        section(cut - 0.08, 0.95, 0.98, 0.8),
        section(cut - 0.021, 1.02, 1.015, 0.96),
        section(cut, 0.97, 1, 1),
      ],
      mats.gloveMat,
      true,
      (_x, _y, _z, u, _v, c) => { c.setScalar(creaseShade(u)); },
    );
    add(
      name + ' fingertips',
      [
        section(cut - 0.018, 0.83, 0.93, 0),
        section(cut + 0.03, 0.94, 0.98, 0.12),
        section(0.76, 0.94, 0.96, 0.46),
        section(0.88, 0.85, 0.93, 0.73),
        section(0.97, 0.64, 0.85, 0.94),
        section(1, 0.34, 0.72, 1),
      ],
      mats.skinMat,
      false,
      (_x, _y, _z, u, v, c) => {
        c.setRGB(1, 0.92 + 0.08 * v, 0.88 + 0.12 * v).multiplyScalar(creaseShade(u));
      },
    );
  }
  addDigit('Index', fingerPath(side, true), 0.0095, 0.0105);
  addDigit('Middle, ring and little fingers', fingerPath(side, false), 0.01, 0.028, true);
  addDigit('Opposing thumb', thumbPath(side), 0.012, 0.013);
}
