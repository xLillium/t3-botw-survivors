import * as THREE from 'three';
import {
  assignSmoothSkinWeights, buildLoftedMeshGeometry, buildThickClothPanelGeometry,
  buildVolumetricClumpGeometry, paintVertexColors, smoothstep, tagOutline,
} from './HeroSculptUtils';

export interface HeroClothingMaterials {
  tunicMat: THREE.MeshToonMaterial;
  chainmailMat: THREE.MeshToonMaterial;
  scarfMat: THREE.MeshToonMaterial;
  leatherMat: THREE.MeshToonMaterial;
  embossedLeatherMat: THREE.MeshToonMaterial;
  cuffMat: THREE.MeshToonMaterial;
  darkLeatherMat: THREE.MeshToonMaterial;
  metalMat: THREE.MeshToonMaterial;
  goldMat: THREE.MeshToonMaterial;
  compassCoreMat: THREE.MeshToonMaterial;
  swordLeatherMat: THREE.MeshToonMaterial;
  swordDarkLeatherMat: THREE.MeshToonMaterial;
  swordGoldMat: THREE.MeshToonMaterial;
  swordGemMat: THREE.MeshToonMaterial;
  swordOutlineMat: THREE.Material;
  bladeMat: THREE.MeshToonMaterial;
  bladeGlowMat: THREE.MeshBasicMaterial;
  outlineDarkMat: THREE.Material;
}

export interface HeroClothingBoneSet {
  pelvis: THREE.Group;
  spineUpper: THREE.Group;
  shoulderL: THREE.Group;
  upperArmL: THREE.Group;
  forearmL: THREE.Group;
  forearmR: THREE.Group;
  shinL: THREE.Group;
  footL: THREE.Group;
  shinR: THREE.Group;
  footR: THREE.Group;
}

export interface HeroClothingResult {
  scarfCollar: THREE.Group;
  scarfTailA: THREE.Group[];
  scarfTailB: THREE.Group[];
  tunicFlapFront: THREE.Group;
  tunicFlapBack: THREE.Group;
  tunicFlapL: THREE.Group;
  tunicFlapR: THREE.Group;
  compassPivot: THREE.Group;
  swordGroup: THREE.Group;
  swordBaseMarker: THREE.Object3D;
  swordTipMarker: THREE.Object3D;
  /** SpineUpper-local transform that seats a sheathed sword inside the back scabbard. */
  scabbardSocket: { position: THREE.Vector3; quaternion: THREE.Quaternion };
}

type Point = [x: number, y: number, z: number];
type Section = [y: number, rx: number, rz: number, centerZ?: number];
type AddMesh = (parent: THREE.Object3D, name: string, geometry: THREE.BufferGeometry,
  material: THREE.Material, outlined?: boolean) => THREE.Mesh;
const tau = Math.PI * 2;
const lerp = THREE.MathUtils.lerp;

function pivot(parent: THREE.Object3D, name: string, ...position: Point) {
  const group = new THREE.Group();
  group.name = name;
  group.position.set(...position);
  parent.add(group);
  return group;
}

// All sections ascend from sole/hem to crown, starting at the front meridian.
function loft(sections: Section[], sides = 16,
  sculpt?: (p: THREE.Vector3, angle: number, row: number) => void, capped = true) {
  const rings = sections.map(([y, rx, rz, cz = 0], row) => ({
    v: (y - sections[0][0]) / (sections[sections.length - 1][0] - sections[0][0]),
    points: Array.from({ length: sides }, (_, i) => {
      const angle = tau * i / sides;
      const p = new THREE.Vector3(rx * Math.sin(angle), y, cz + rz * Math.cos(angle));
      sculpt?.(p, angle, row);
      return p;
    }),
  }));
  return buildLoftedMeshGeometry(rings, capped, capped);
}

// Keep smooth shading along a face, but give each cut edge its own normals.
// The front and lining still meet at exactly the same positions around the seam.
function splitEdgeNormals(geo: THREE.BufferGeometry, starts: number[]) {
  const index = Array.from(geo.getIndex()!.array);
  const pos = geo.getAttribute('position'), uv = geo.getAttribute('uv');
  const xyz = Array.from(pos.array), uvs = Array.from(uv.array);
  for (let group = 0; group < starts.length; group++) {
    const copies = new Map<number, number>();
    for (let i = starts[group]; i < (starts[group + 1] ?? index.length); i++) {
      const old = index[i];
      let copy = copies.get(old);
      if (copy === undefined) {
        copy = xyz.length / 3;
        copies.set(old, copy);
        xyz.push(pos.getX(old), pos.getY(old), pos.getZ(old));
        uvs.push(uv.getX(old), uv.getY(old));
      }
      index[i] = copy;
    }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.deleteAttribute('normal');
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

// Join the lip to an inner wall, leaving a true opening for the neck or trouser leg.
function hollowLip(geo: THREE.BufferGeometry, sides: number, inset: number) {
  const pos = geo.getAttribute('position'), uv = geo.getAttribute('uv');
  const xyz = Array.from(pos.array), uvs = Array.from(uv.array);
  const indices = Array.from(geo.getIndex()!.array);
  const cols = sides + 1, outerTop = pos.count - cols;
  const innerBase = pos.count, innerTop = innerBase + cols;
  for (const outer of [0, outerTop]) {
    for (let i = 0; i <= sides; i++) {
      const j = outer + i, a = tau * i / sides;
      xyz.push(pos.getX(j) - inset * Math.sin(a), pos.getY(j), pos.getZ(j) - inset * Math.cos(a));
      uvs.push(i / sides, outer === 0 ? 0 : 1);
    }
  }
  const bottom: number[] = [], top: number[] = [];
  for (let i = 0; i < sides; i++) {
    const b = i, t = outerTop + i, ib = innerBase + i, it = innerTop + i;
    bottom.push(b, ib, ib + 1, b, ib + 1, b + 1);
    top.push(t, t + 1, it + 1, t, it + 1, it);
    indices.push(ib, it, it + 1, ib, it + 1, ib + 1);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices.concat(bottom, top));
  return splitEdgeNormals(geo, [indices.length, indices.length + bottom.length]);
}

function band(rx: number, rz: number, y: number, height: number, sides = 14) {
  const bevel = Math.min(0.0025, height * 0.18);
  return loft([
    [y - height / 2, rx - bevel, rz - bevel], [y - height / 2 + bevel, rx, rz],
    [y + height / 2 - bevel, rx, rz], [y + height / 2, rx - bevel, rz - bevel],
  ], sides);
}

function sweep(points: Point[], width: number, thickness: number, outward: Point = [0, 0, 1],
  widthProfile: (t: number) => number = () => 1) {
  return buildVolumetricClumpGeometry({
    points: points.map(p => new THREE.Vector3(...p)), width, thickness,
    segments: Math.max(4, (points.length - 1) * 2), radialSegments: 6,
    outwardHint: new THREE.Vector3(...outward), widthProfile, thicknessProfile: () => 1,
    rootColor: 0xffffff, midColor: 0xffffff, tipColor: 0xffffff,
  });
}

// Follow a rounded rectangle so the frame's wire has the same gauge on all sides.
function frame(w: number, h: number, wire: number) {
  const corner = Math.min(w, h) * 0.24;
  const path = new THREE.Shape();
  const l = -w / 2, r = w / 2, t = h / 2, b = -h / 2;
  path.moveTo(l + corner, t);
  path.lineTo(r - corner, t);
  path.quadraticCurveTo(r, t, r, t - corner);
  path.lineTo(r, b + corner);
  path.quadraticCurveTo(r, b, r - corner, b);
  path.lineTo(l + corner, b);
  path.quadraticCurveTo(l, b, l, b + corner);
  path.lineTo(l, t - corner);
  path.quadraticCurveTo(l, t, l + corner, t);
  const curve = new THREE.CurvePath<THREE.Vector3>();
  const profile = path.getPoints(3);
  for (let i = 1; i < profile.length; i++) {
    curve.add(new THREE.LineCurve3(new THREE.Vector3(profile[i-1].x, profile[i-1].y, 0),
      new THREE.Vector3(profile[i].x, profile[i].y, 0)));
  }
  return new THREE.TubeGeometry(curve, 24, wire, 6, true);
}

// Map a two-sided, stitched cloth blank to a fitted surface. Extra samples just
// inside the perimeter create a bevel without an extra mesh or material.
function fittedPanel(cols: number, rows: number, thickness: number,
  sample: (u: number, down: number, depth: number, out: THREE.Vector3) => void) {
  const geo = buildThickClothPanelGeometry({ widthTop: 1, widthBottom: 1, height: 1,
    curveRadius: 0, flareZ: 0, widthSegs: cols, heightSegs: rows,
    foldAmp: 0, centerDip: 0, thickness });
  const pos = geo.getAttribute('position'), uv = geo.getAttribute('uv');
  const p = new THREE.Vector3();
  const edgeSample = (t: number, n: number) =>
    t === 0 || t === 1 ? t : lerp(0.016, 0.984, (t * n - 1) / (n - 2));
  for (let i = 0; i < pos.count; i++) {
    const u = edgeSample(uv.getX(i), cols), down = edgeSample(1 - uv.getY(i), rows);
    const edge = u === 0 || u === 1 || down === 0 || down === 1;
    sample(u, down, pos.getZ(i) * (edge ? 0.58 : 1), p);
    pos.setXYZ(i, p.x, p.y, p.z);
    uv.setXY(i, u, 1 - down);
  }
  const bottomEdge = cols * rows * 12;
  return splitEdgeNormals(geo, [bottomEdge, bottomEdge + cols * 6,
    bottomEdge + cols * 12, bottomEdge + cols * 12 + rows * 6]);
}

function makeSkirt(b: HeroClothingBoneSet, m: HeroClothingMaterials, add: AddMesh,
  name: string, rotation: number, side: boolean, height: number) {
  const radius = side ? 0.155 : 0.142;
  const flap = pivot(b.pelvis, name, radius * Math.sin(rotation), 0.01, radius * Math.cos(rotation));
  // Animator writes rotation.x. YXZ keeps pitch in each panel's own radial plane.
  flap.rotation.order = 'YXZ';
  flap.rotation.y = rotation;
  const halfArc = side ? 0.60 : Math.PI / 2 - 0.60;
  for (const mail of [false, true]) {
    const shell = fittedPanel(side ? 12 : 18, mail ? 4 : 7, mail ? 0.007 : 0.014,
      (u, down, depth, p) => {
        const v = mail ? lerp(0.83, 1, down) : down;
        const across = u * 2 - 1;
        const a = across * (halfArc - 0.028 * v * v);
        const folds = (0.0048 * Math.cos(a * 13 + v * 0.7) + 0.0022 * Math.sin(a * 8 - v))
          * (0.22 + 0.78 * v * v);
        const offset = depth + folds - (mail ? 0.011 : 0);
        const rx = 0.151 + 0.068 * v, rz = 0.118 + 0.068 * v;
        p.set(Math.sin(a) * ((side ? rz : rx) + offset),
          -height * v - (1 - across * across) * 0.01 * v - (mail ? 0.026 * down : 0),
          Math.cos(a) * ((side ? rx : rz) + offset) - radius);
      });
    const uv = shell.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) {
      // One centered Champion crest per flap. Exclude the chest crest from this UV island.
      const up = uv.getY(i);
      uv.setXY(i, mail ? uv.getX(i) : 0.34 + uv.getX(i) * 0.32,
        mail ? up * 0.22 : up * 0.47 + 0.22 * smoothstep(0.35, 1, up));
    }
    add(flap, mail ? 'Mail underhem' : 'Embroidered skirt', shell, mail ? m.chainmailMat : m.tunicMat, !mail);
  }
  return flap;
}

// SpineUpper-local tailoring stations, including the waist below this joint.
const torso: Section[] = [
  [-0.245, 0.151, 0.115], [-0.17, 0.131, 0.101], [-0.08, 0.135, 0.103],
  [0.03, 0.146, 0.110], [0.13, 0.166, 0.120], [0.22, 0.176, 0.114],
  [0.25, 0.148, 0.098], [0.285, 0.078, 0.07],
];

function chestPoint(angle: number, y: number, lift: number, p: THREE.Vector3) {
  let i = 1;
  while (i < torso.length - 1 && y > torso[i][0]) i++;
  const [lo, lx, lz] = torso[i - 1], [hi, hx, hz] = torso[i];
  const t = THREE.MathUtils.clamp((y - lo) / (hi - lo), 0, 1);
  return p.set((lerp(lx, hx, t) + lift) * Math.sin(angle), y,
    (lerp(lz, hz, t) + lift) * Math.cos(angle));
}

/** Antique gold scabbard frame on the back, shared with AelionRig's sheathed-sword socket. */
const SCABBARD_THROAT = new THREE.Vector3(-0.098, 0.262, -0.178);
const SCABBARD_DIR = new THREE.Vector3(0.30, -0.95, -0.085).normalize();
const SCABBARD_LENGTH = 0.95;

/**
 * Woven traveler's cowl, a draped shoulder mantle and a knotted pair of cloth tails.
 * The tails are bone chains that HANG DOWN (each node offset along -Y); AelionAnimator
 * solves their direction against gravity so they can never stand up over the head.
 */
function makeMantle(b: HeroClothingBoneSet, m: HeroClothingMaterials, add: AddMesh) {
  const scarfCollar = pivot(b.spineUpper, 'ScarfCollar', 0, 0.258, 0);
  // 1. Rolled neck wrap: two soft woven rolls, a slight V at the chest and a heavier back drop.
  const wrap = loft([
    [-0.036, 0.158, 0.118], [-0.029, 0.168, 0.127], [-0.018, 0.163, 0.123],
    [-0.006, 0.146, 0.113], [0.004, 0.137, 0.109], [0.014, 0.126, 0.104],
    [0.024, 0.111, 0.096], [0.033, 0.099, 0.088], [0.041, 0.088, 0.080],
    [0.047, 0.079, 0.073],
  ], 32, (p, a, row) => {
    const fade = 1 - row / 9;
    const mid = Math.sin(row * Math.PI / 9);
    const back = Math.max(0, -Math.cos(a));
    const front = Math.max(0, Math.cos(a));
    const ripple = 1 + (0.034 * Math.sin(a * 7 + row * 0.55) + 0.014 * Math.sin(a * 13 - row)) * mid;
    p.x *= ripple;
    p.z *= ripple;
    p.y += fade * (-0.022 * back ** 3 - 0.012 * front ** 4)
      - 0.008 * front * Math.abs(Math.sin(2 * a + row * 0.14)) * mid
      + 0.004 * Math.sin(3 * a + row * 0.4);
    p.z -= 0.008 * back * fade;
  }, false);
  hollowLip(wrap, 32, 0.009);
  paintVertexColors(wrap, (x, _y, z, _u, v, color) => {
    // Fold valleys and the underside of each roll sink into warm shade.
    const a = Math.atan2(x, z);
    const valley = 0.5 + 0.5 * Math.sin(a * 7 + v * 5);
    const s = 0.84 + 0.1 * valley + 0.06 * Math.cos(4 * Math.PI * v);
    color.setRGB(s, s * 0.97, s * 0.93);
  });
  add(scarfCollar, 'Woven neck wrap', wrap, m.scarfMat, true);
  const clasp = add(scarfCollar, 'Throat pin', new THREE.OctahedronGeometry(1), m.goldMat);
  clasp.position.set(0, 0.012, 0.106);
  clasp.scale.set(0.017, 0.009, 0.008);

  // 2. Shoulder mantle: a fitted woven yoke draped over the upper back into a soft rounded V.
  const halfArc = 1.22;
  const drape = fittedPanel(20, 10, 0.010, (u, down, depth, p) => {
    const x = 2 * u - 1;
    const angle = Math.PI + x * halfArc;
    const yBot = 0.258 - 0.205 * (1 - Math.abs(x) ** 1.55);
    const y = lerp(0.271, yBot, down);
    const lift = 0.021 + 0.016 * smoothstep(0.27, 0.19, y) + 0.01 * down * down;
    const fold = (0.0055 * Math.sin(x * 10.5 + 0.6) + 0.0022 * Math.sin(x * 23)) * down ** 1.3;
    chestPoint(angle, y, lift + fold + depth, p);
  });
  paintVertexColors(drape, (_x, _y, _z, u, v, color) => {
    const fold = 0.5 + 0.5 * Math.sin((2 * u - 1) * 10.5 + 0.6);
    const s = 0.86 + 0.12 * fold * (1 - v) + 0.04 * v;
    color.setRGB(s, s * 0.97, s * 0.93);
  });
  add(b.spineUpper, 'Shoulder mantle', drape, m.scarfMat, true);

  // 3. Sculpted knot at the nape that the tails fall from.
  const knot = loft([[-0.021, 0.006, 0.005], [-0.015, 0.022, 0.016], [-0.004, 0.029, 0.021],
    [0.008, 0.027, 0.020], [0.016, 0.019, 0.015], [0.021, 0.006, 0.005]], 14, (p, a, row) => {
    const lump = 1 + 0.16 * Math.sin(a * 3 + row * 1.3);
    p.x *= lump;
    p.z *= lump;
  });
  add(b.spineUpper, 'Scarf knot', knot, m.scarfMat, true).position.set(0.014, 0.246, -0.142);

  // 4. Hanging tail chains (rig nodes only; the cloth itself is a live ribbon in AelionRig).
  const chain = (x: number, y: number, z: number, length: number, name: string) => {
    const nodes = [pivot(b.spineUpper, name, x, y, z)];
    for (let i = 1; i < 6; i++) nodes.push(pivot(nodes[i - 1], name + i, 0, -length, 0));
    return nodes;
  };
  return {
    scarfCollar,
    scarfTailA: chain(0.006, 0.236, -0.156, 0.098, 'ScarfA'),
    scarfTailB: chain(0.030, 0.232, -0.162, 0.074, 'ScarfB'),
  };
}

/** Tooled leather scabbard with antique-brass locket, bands and chape, worn across the back. */
function makeScabbard(b: HeroClothingBoneSet, m: HeroClothingMaterials, add: AddMesh) {
  const frameQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), SCABBARD_DIR);
  const sheath = pivot(b.spineUpper, 'BackScabbard', SCABBARD_THROAT.x, SCABBARD_THROAT.y, SCABBARD_THROAT.z);
  sheath.quaternion.copy(frameQ);
  const L = SCABBARD_LENGTH;
  const body = loft([
    [-L + 0.075, 0.021, 0.011], [-0.62, 0.025, 0.0125], [-0.3, 0.029, 0.014],
    [-0.05, 0.032, 0.0155], [-0.03, 0.032, 0.0155],
  ], 12, (p) => {
    // Lenticular section: a raised spine ridge down the outer face.
    if (p.z < 0) p.z *= 1.25;
  });
  add(sheath, 'Scabbard leather', body, m.leatherMat, true);
  // Brass locket at the throat with a mouth lip, two bands, and a pointed chape.
  add(sheath, 'Scabbard locket', loft([[-0.062, 0.034, 0.0172], [-0.058, 0.036, 0.018],
    [-0.006, 0.036, 0.018], [0.0, 0.039, 0.0195], [0.006, 0.037, 0.018]], 12), m.goldMat, true);
  for (const [y, rx, rz] of [[-0.27, 0.0318, 0.0192], [-0.55, 0.0282, 0.0172]]) {
    add(sheath, 'Scabbard band', band(rx, rz, y, 0.014, 12), m.goldMat);
  }
  add(sheath, 'Scabbard chape', loft([[-L, 0.002, 0.002], [-L + 0.03, 0.013, 0.008],
    [-L + 0.075, 0.023, 0.0122], [-L + 0.085, 0.024, 0.0128]], 10), m.goldMat, true);
  const gem = add(sheath, 'Locket gem', new THREE.OctahedronGeometry(1), m.swordGemMat);
  gem.position.set(0, -0.032, -0.02);
  gem.scale.set(0.009, 0.013, 0.005);
  // Carrying loop riveted to the baldric.
  const loop = add(sheath, 'Scabbard loop', frame(0.016, 0.05, 0.004), m.darkLeatherMat);
  loop.position.set(0, -0.2, 0.016);
  loop.rotation.y = Math.PI / 2;
  // Sheathed sword: blade enters the throat, hilt rides over the right shoulder.
  const socketQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), SCABBARD_DIR);
  const socketPos = SCABBARD_THROAT.clone().addScaledVector(SCABBARD_DIR, -0.14);
  return { position: socketPos, quaternion: socketQ };
}

function makeHarness(b: HeroClothingBoneSet, m: HeroClothingMaterials, add: AddMesh, gameplay: boolean) {
  type Cut = [y: number, centerAngle: number, halfArc: number];
  const layers: Cut[][] = [];
  // Lift a strap only where another piece actually passes under it. A constant
  // radius offset sufficient for the central crossing floats off the flanks.
  function clearance(angle: number, y: number) {
    let lift = 0.001;
    for (const cut of layers) {
      if (y > cut[0][0] || y < cut[cut.length - 1][0]) continue;
      let i = 1;
      while (i < cut.length - 1 && y < cut[i][0]) i++;
      const a = cut[i - 1], b = cut[i], t = (y - a[0]) / (b[0] - a[0]);
      const distance = Math.abs(angle - lerp(a[1], b[1], t));
      const margin = lerp(a[2], b[2], t) - distance;
      lift += 0.009 * smoothstep(-0.15, 0.03, margin);
    }
    return lift;
  }
  // Raised brass studs riveted along a strap's edges (upper chest only, where it rides spineUpper).
  const studGeo = new THREE.SphereGeometry(1, gameplay ? 6 : 8, gameplay ? 3 : 5, 0, tau, 0, Math.PI / 2);
  studGeo.rotateX(Math.PI / 2);
  function studs(cut: Cut[], every: number, edge: number) {
    for (let i = 0; i < cut.length - 1; i++) {
      const a = cut[i], z = cut[i + 1];
      for (let t = 0; t < 1; t += every) {
        const y = lerp(a[0], z[0], t);
        if (y < 0.06) continue;
        const half = lerp(a[2], z[2], t);
        for (const k of [-edge, edge]) {
          const angle = lerp(a[1], z[1], t) + k * half;
          const stud = add(b.spineUpper, 'Harness stud', studGeo, m.goldMat);
          chestPoint(angle, y, clearance(angle, y) + 0.0075, stud.position);
          stud.rotation.y = angle;
          stud.scale.set(0.0052, 0.0052, 0.0034);
        }
      }
    }
  }
  function piece(name: string, cut: Cut[], mat: THREE.Material) {
    const geo = fittedPanel(6, (cut.length - 1) * 4 + 2, 0.008, (u, down, depth, p) => {
      const progress = down * (cut.length - 1), i = Math.min(Math.floor(progress), cut.length - 2);
      const t = progress - i, a = cut[i], z = cut[i + 1];
      const halfArc = lerp(a[2], z[2], t);
      const angle = lerp(a[1], z[1], t) + (u * 2 - 1) * halfArc, y = lerp(a[0], z[0], t);
      chestPoint(angle, y, clearance(angle, y) + depth, p);
    });
    assignSmoothSkinWeights(geo, [b.pelvis, b.spineUpper], (_x, y, _z, slots, weights) => {
      slots[1] = 1;
      weights[1] = smoothstep(-0.219, 0.034, y);
      weights[0] = 1 - weights[1];
    });
    add(b.spineUpper, name, geo, mat);
    layers.push(cut);
  }
  piece('Left cuirass yoke', [[0.242, 1.08, 0.38], [0.211, 0.95, 0.46],
    [0.138, 0.85, 0.48], [0.086, 0.99, 0.39], [0.037, 1.25, 0.19]], m.embossedLeatherMat);
  piece('Scapular plate', [[0.255, Math.PI, 1.11], [0.191, Math.PI, 1.05],
    [0.112, Math.PI, 1.04], [0.072, Math.PI, 0.74], [0.049, Math.PI, 0.3]], m.embossedLeatherMat);
  piece('Front cross strap', [[0.224, 1.2, 0.15], [0.155, 0.53, 0.13],
    [0.103, -0.08, 0.13], [0.046, -0.63, 0.15], [-0.017, -1.47, 0.18]], m.leatherMat);
  const baldric: Cut[] = [[0.25, -1.1, 0.16], [0.202, -0.63, 0.13],
    [0.104, -0.15, 0.13], [0.007, 0.35, 0.14], [-0.104, 0.85, 0.16],
    [-0.19, 1.44, 0.17]];
  piece('Main baldric', baldric, m.leatherMat);
  piece('Back cross strap', [[0.253, 2.03, 0.16], [0.143, 2.68, 0.15],
    [0.062, 3.40, 0.14], [-0.02, 4.65, 0.19]], m.leatherMat);
  piece('Back baldric', [[0.263, 4.22, 0.16], [0.196, 3.95, 0.13], [0.1, 3.46, 0.13],
    [-0.007, 2.91, 0.14], [-0.104, 2.31, 0.16], [-0.19, 1.47, 0.17]], m.leatherMat);
  for (const sign of [-1, 1]) {
    const end = sign < 0 ? 0.114 : 0.110;
    add(b.spineUpper, 'Shoulder return', sweep([[sign * end, 0.240, 0.052],
      [sign * 0.124, 0.258, 0.032], [sign * 0.128, 0.264, 0],
      [sign * 0.124, 0.256, -0.031], [sign * end, 0.238, -0.054]],
    sign < 0 ? 0.030 : 0.044, 0.008, [0, 1, 0]), sign < 0 ? m.leatherMat : m.embossedLeatherMat);
  }
  studs(baldric, 0.34, 0.55);
  studs([[0.224, 1.2, 0.15], [0.155, 0.53, 0.13], [0.103, -0.08, 0.13]], 0.5, 0.55);
  // Weathered brass hardware on the chest crossing.
  for (const [a, y, twist, mat] of [
    [0.24, 0.132, -0.96, m.goldMat], [0.18, 0.039, 0.61, m.metalMat],
    [0.29, 0.018, 0.61, m.darkLeatherMat],
  ] as const) {
    const buckle = add(b.spineUpper, 'Harness hardware', frame(0.038, 0.019, 0.0027), mat);
    chestPoint(a, y, clearance(a, y) - 0.002, buckle.position);
    buckle.rotation.order = 'YXZ';
    buckle.rotation.set(0, a, twist);
  }
  for (const lower of [true, false]) {
    const sections: Section[] = lower ?
      [[-0.085, 0.080, 0.076], [-0.081, 0.086, 0.083], [-0.070, 0.087, 0.084],
        [-0.047, 0.081, 0.077], [-0.019, 0.068, 0.064]] :
      [[-0.052, 0.084, 0.085], [-0.046, 0.092, 0.091], [-0.036, 0.093, 0.092],
        [0.002, 0.088, 0.087], [0.033, 0.072, 0.074], [0.059, 0.050, 0.053],
        [0.072, 0.025, 0.027], [0.076, 0.010, 0.011]];
    const geo = loft(sections, 18, (p, a, row) => {
      const skirt = 1 - row / (sections.length - 1);
      p.y -= (0.023 * Math.sin(a) + 0.008 * Math.cos(2 * a)) * skirt;
      p.x += 0.012;
    });
    const uv = geo.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) + 0.38);
    add(b.upperArmL, lower ? 'Pauldron lame' : 'Pauldron crown', geo, m.embossedLeatherMat, true);
  }
  for (const sign of [-1, 1]) {
    const rivet = add(b.upperArmL, 'Pauldron rivet', new THREE.SphereGeometry(1, 8, 5), m.metalMat);
    rivet.position.set(0.062, -0.05, sign * 0.077);
    rivet.scale.set(0.006, 0.006, 0.003);
  }
}

function makeWaist(b: HeroClothingBoneSet, m: HeroClothingMaterials, add: AddMesh) {
  const waist = b.pelvis;
  add(waist, 'Waist belt', band(0.153, 0.119, 0.032, 0.039, 24), m.leatherMat, true);
  // Fit each station over the flaring skirt; rotating a plain ellipse sinks
  // the low side of the belt and its buckle into the cloth.
  const sash = loft([[-0.043, 0.174, 0.144], [-0.04, 0.177, 0.147],
    [-0.010, 0.171, 0.142], [-0.007, 0.168, 0.139]], 28, (p, a) => {
    p.y += 0.021 * Math.sin(a);
    p.x -= 0.004 * Math.sin(a) ** 2;
  }, false);
  add(waist, 'Low slung belt', hollowLip(sash, 28, 0.005), m.leatherMat, true);
  const buckle = add(waist, 'Brass belt buckle', frame(0.054, 0.035, 0.0045), m.goldMat);
  buckle.position.set(0.006, 0.032, 0.122);
  const tongue = add(waist, 'Buckle prong', sweep([[-0.022, 0, 0], [-0.008, 0.001, 0.002],
    [0.005, 0, 0]], 0.004, 0.004), m.goldMat);
  tongue.position.copy(buckle.position);
  const hipBuckle = add(waist, 'Side belt buckle', frame(0.038, 0.032, 0.0035), m.metalMat);
  hipBuckle.position.set(-0.098, -0.038, 0.125);
  hipBuckle.rotation.set(0, -0.56, 0.12, 'YXZ');
  for (const a of [-0.48, 0.73]) {
    const keeper = add(waist, 'Belt keeper', frame(0.013, 0.043, 0.003), m.darkLeatherMat);
    keeper.position.set(0.154 * Math.sin(a), 0.032, 0.121 * Math.cos(a));
    keeper.rotation.y = a;
  }
  add(waist, 'Hanging billet', sweep([[0.097, 0.045, 0.09], [0.109, -0.015, 0.104],
    [0.12, -0.079, 0.116], [0.127, -0.135, 0.124]], 0.025, 0.008, [0.6, 0, 0.8],
    t => 1 - 0.30 * smoothstep(0.86, 1, t)), m.leatherMat);

  const squared = (p: THREE.Vector3, a: number) => {
    // Broaden the corners of an ellipse to make the gusset a soft leather satchel.
    p.x *= 1 + 0.37 * Math.cos(a) ** 2;
    p.z *= 1 + 0.37 * Math.sin(a) ** 2;
  };
  const satchel = (name: string, x: number, y: number, z: number, yaw: number, k: number) => {
    const pouch = pivot(waist, name, x, y, z);
    pouch.rotation.y = yaw;
    pouch.scale.setScalar(k);
    add(pouch, 'Pouch gusset', loft([[-0.084, 0.041, 0.019], [-0.078, 0.052, 0.026],
      [-0.061, 0.055, 0.032], [-0.015, 0.054, 0.031], [0.013, 0.047, 0.024]], 16, squared), m.leatherMat, true);
    add(pouch, 'Envelope flap', fittedPanel(8, 6, 0.007, (u, down, depth, p) => {
      const fx = 2 * u - 1;
      p.set(fx * (0.049 - 0.005 * down), 0.016 - down * (0.043 + 0.012 * (1 - fx * fx)),
        0.022 + 0.015 * Math.sin(down * 1.8) - 0.009 * fx * fx + depth);
    }), m.leatherMat, true);
    // A darker welt strap over the flap and a brass stud.
    const strap = add(pouch, 'Flap strap', sweep([[0, 0.012, 0.03], [0, -0.012, 0.039],
      [0, -0.034, 0.041]], 0.012, 0.004, [0, 0, 1]), m.darkLeatherMat);
    strap.position.z = 0.002;
    const stud = add(pouch, 'Pouch stud', new THREE.OctahedronGeometry(0.006), m.goldMat);
    stud.position.set(0, -0.031, 0.044);
  };
  satchel('Rear right pouch', -0.101, 0.01, -0.104, -2.54, 1);
  satchel('Rear left pouch', 0.108, 0.004, -0.098, 2.62, 0.78);

  const compass = pivot(waist, 'RelicCompass', 0.168, 0.015, 0.055);
  // Orient the face of the object, leaving the animator's pendulum axes intact.
  const face = pivot(compass, 'Compass face', 0.006, -0.078, 0);
  face.rotation.y = 1.04;
  const loop = add(face, 'Compass suspension loop', frame(0.019, 0.054, 0.004), m.leatherMat);
  loop.position.y = 0.061;
  // Ancient dark-teal stone backplate, gold bezel, engraved inner ring and glowing rune ticks.
  const plate = add(face, 'Relic backplate', new THREE.CylinderGeometry(0.037, 0.04, 0.01, 24), m.darkLeatherMat, true);
  plate.rotation.x = Math.PI / 2;
  plate.position.z = -0.004;
  const bezel = add(face, 'Compass bezel', new THREE.TorusGeometry(0.036, 0.0062, 6, 24), m.goldMat, true);
  bezel.position.z = 0.002;
  const inner = add(face, 'Engraved inner ring', new THREE.TorusGeometry(0.0255, 0.0017, 4, 24), m.goldMat);
  inner.position.z = 0.003;
  const core = add(face, 'Compass crystal', new THREE.OctahedronGeometry(1, 1), m.compassCoreMat);
  core.scale.set(0.019, 0.024, 0.008);
  core.position.z = 0.002;
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    const tick = add(face, 'Rune tick', new THREE.BoxGeometry(1, 1, 1), m.compassCoreMat);
    tick.position.set(0.0305 * Math.sin(a), 0.0305 * Math.cos(a), 0.003);
    tick.scale.set(0.0022, i % 2 ? 0.0038 : 0.0068, 0.002);
    tick.rotation.z = -a;
  }
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    const claw = add(face, 'Bezel cardinal tooth', new THREE.OctahedronGeometry(1), m.goldMat);
    claw.position.set(0.039 * Math.sin(a), 0.039 * Math.cos(a), 0.004);
    claw.scale.set(0.004, 0.008, 0.004);
    claw.rotation.z = -a;
  }
  return compass;
}

function makeBracer(arm: THREE.Group, side: number, m: HeroClothingMaterials, add: AddMesh) {
  const shell = loft([[-0.225, 0.045, 0.042], [-0.219, 0.049, 0.046],
    [-0.200, 0.048, 0.046], [-0.137, 0.053, 0.053], [-0.075, 0.059, 0.056],
    [-0.048, 0.060, 0.057], [-0.041, 0.063, 0.059], [-0.033, 0.062, 0.058],
    [-0.030, 0.058, 0.054]], 16, (p, a, row) => {
    p.y += 0.008 * side * Math.sin(a) * (row / 8 - 0.5);
  });
  const uv = shell.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) + 0.5 - side * 0.095);
  add(arm, 'Tooled vambrace', shell, m.embossedLeatherMat, true);
  for (const [y, rx, rz] of [[-0.186, 0.051, 0.049], [-0.083, 0.060, 0.058]]) {
    add(arm, 'Bracer wrap', band(rx, rz, y, 0.014), m.darkLeatherMat);
    const buckle = add(arm, 'Bracer buckle', frame(0.016, 0.014, 0.0022), m.goldMat);
    buckle.position.set(side * rx * 0.9, y, rz * 0.45);
    buckle.rotation.y = side * 1.09;
  }
}

function shapeFoot(p: THREE.Vector3, angle: number, side: number, fullness: number) {
  // A broad ball, narrower heel and a slight inward sweep at the great toe.
  const forefoot = (1 + Math.cos(angle)) / 2;
  p.x *= 1 + fullness * (-0.12 + 0.33 * forefoot);
  p.x -= side * 0.005 * forefoot ** 2 * fullness;
}

function makeBoot(shin: THREE.Group, foot: THREE.Group, side: number, m: HeroClothingMaterials, add: AddMesh) {
  const shaft = loft([
    [-0.462, 0.055, 0.106, 0.046], [-0.455, 0.058, 0.107, 0.047],
    [-0.444, 0.057, 0.103, 0.047], [-0.432, 0.053, 0.083, 0.036],
    [-0.420, 0.049, 0.066, 0.022], [-0.403, 0.047, 0.053, 0.012],
    [-0.385, 0.044, 0.046, 0.004], [-0.367, 0.045, 0.045],
    [-0.350, 0.048, 0.048], [-0.317, 0.047, 0.047], [-0.243, 0.053, 0.054, -0.003],
    [-0.164, 0.061, 0.061, -0.005], [-0.087, 0.061, 0.058], [-0.05, 0.059, 0.057],
  ], 20, (p, a) => {
    const fullness = 1 - smoothstep(-0.432, -0.373, p.y);
    shapeFoot(p, a, side, fullness);
    const crease = 0.002 * Math.sin(a * 2 + p.y * 68) * smoothstep(-0.45, -0.39, p.y);
    p.x += crease * Math.sin(a);
    p.z += crease * Math.cos(a);
  });
  assignSmoothSkinWeights(shaft, [shin, foot], (_x, y, _z, slots, weights) => {
    slots[1] = 1;
    weights[0] = smoothstep(-0.42, -0.35, y);
    weights[1] = 1 - weights[0];
  });
  add(shin, 'Continuous shaft and vamp', shaft, m.leatherMat, true);

  const cuff = loft([[-0.115, 0.068, 0.064], [-0.111, 0.073, 0.068],
    [-0.1, 0.074, 0.069], [-0.044, 0.069, 0.066], [-0.033, 0.069, 0.066],
    [-0.03, 0.067, 0.064]], 20, (p, a, row) => {
    const frontNotch = Math.max(0, Math.cos(a - side * 0.32)) ** 65;
    const rolledEdge = 1 - row / 5;
    p.y += (0.008 * side * Math.sin(a) + 0.021 * frontNotch) * rolledEdge;
    p.z -= 0.004 * frontNotch;
  }, false);
  add(shin, 'Turned boot cuff', hollowLip(cuff, 20, 0.008), m.cuffMat, true);
  add(shin, 'Ankle strap', band(0.05, 0.051, -0.335, 0.016), m.darkLeatherMat);
  const buckle = add(shin, 'Ankle buckle', frame(0.018, 0.018, 0.0025), m.goldMat);
  buckle.position.set(side * 0.046, -0.335, 0.022);
  buckle.rotation.y = side * 1.12;

  const sole = loft([[-0.08, 0.054, 0.103, 0.046], [-0.077, 0.058, 0.108, 0.046],
    [-0.064, 0.059, 0.108, 0.046], [-0.059, 0.056, 0.105, 0.046]], 20, (p, a, row) => {
    shapeFoot(p, a, side, 1);
    // The tread lands beneath the ball. A raised waist bridges it to the heel block.
    p.y += (1 - smoothstep(-0.016, 0.054, p.z)) * (row < 2 ? 0.012 : 0.002);
  });
  add(foot, 'Ground sole', sole, m.darkLeatherMat, true);
  const heel = loft([[-0.08, 0.038, 0.03, -0.028], [-0.078, 0.043, 0.031, -0.028],
    [-0.066, 0.045, 0.032, -0.027], [-0.063, 0.044, 0.031, -0.027]], 14,
    (p, a) => { p.x *= 1 + 0.24 * Math.cos(a) ** 2; });
  add(foot, 'Stacked heel', heel, m.darkLeatherMat);
}

function makeBlade(m: HeroClothingMaterials, add: AddMesh) {
  const swordGroup = new THREE.Group();
  swordGroup.name = 'RunicWindBlade';
  const addSword = (name: string, geometry: THREE.BufferGeometry, material: THREE.Material, outlined = false) => {
    const mesh = add(swordGroup, name, geometry, material, false);
    if (outlined) tagOutline(mesh, m.swordOutlineMat);
    return mesh;
  };
  addSword('Bound grip', loft([[-0.11, 0.015, 0.015], [-0.105, 0.0165, 0.0165],
    [0.085, 0.0165, 0.0165], [0.09, 0.015, 0.015]], 10), m.swordLeatherMat);
  const lacing: Point[] = [];
  for (let i = 0; i <= 42; i++) {
    const a = i / 7 * tau;
    lacing.push([0.0165 * Math.sin(a), lerp(-0.104, 0.084, i / 42), 0.0165 * Math.cos(a)]);
  }
  addSword('Spiral grip binding', sweep(lacing, 0.005, 0.003), m.swordDarkLeatherMat);
  addSword('Pommel socket', loft([[-0.134, 0.01, 0.011], [-0.122, 0.023, 0.023],
    [-0.11, 0.019, 0.019], [-0.101, 0.018, 0.018]], 8), m.swordGoldMat);
  const pommel = addSword('Pommel crystal', new THREE.OctahedronGeometry(1), m.swordGemMat);
  pommel.scale.set(0.018, 0.023, 0.018);
  pommel.position.y = -0.135;
  addSword('Quillon block', loft([[0.085, 0.019, 0.019], [0.104, 0.034, 0.025],
    [0.12, 0.047, 0.021], [0.149, 0.031, 0.014]], 8), m.swordGoldMat, true);
  for (const sign of [-1, 1]) {
    const wing = sweep([[sign * 0.018, 0.115, 0], [sign * 0.048, 0.113, 0],
      [sign * 0.083, 0.125, 0], [sign * 0.113, 0.15, 0], [sign * 0.122, 0.169, 0]],
    0.035, 0.022, [0, 0, 1], t => 1.05 - 0.98 * smoothstep(0.25, 1, t));
    addSword('Swept guard wing', wing, m.swordGoldMat, true);
    // Lower feather of the winged guard, curling back toward the grip.
    const feather = sweep([[sign * 0.02, 0.104, 0.002], [sign * 0.05, 0.095, 0.002],
      [sign * 0.08, 0.1, 0.001], [sign * 0.097, 0.116, 0]],
    0.019, 0.013, [0, 0, 1], t => 1 - 0.9 * smoothstep(0.3, 1, t));
    addSword('Guard feather', feather, m.swordGoldMat, true);
    // Relic filigree: a small glowing inlay set into each wing.
    const inlay = addSword('Wing inlay', new THREE.OctahedronGeometry(1), m.swordGemMat);
    inlay.position.set(sign * 0.064, 0.121, 0.0);
    inlay.scale.set(0.0085, 0.0045, 0.0135);
  }
  const cap = addSword('Pommel ring', new THREE.TorusGeometry(0.0165, 0.0038, 6, 16), m.swordGoldMat);
  cap.rotation.x = Math.PI / 2;
  cap.position.y = -0.118;
  const jewel = addSword('Guard jewel', new THREE.OctahedronGeometry(1), m.swordGemMat);
  jewel.position.y = 0.12;
  jewel.scale.set(0.018, 0.023, 0.029);
  const base = 0.14, tip = base + 0.94;
  const profile: Section[] = [[base, 0.029, 0.009], [0.172, 0.046, 0.014],
    [0.207, 0.041, 0.013], [0.77, 0.031, 0.01], [0.957, 0.022, 0.008], [tip, 0.0007, 0.0005]];
  const blade = loft(profile, 4);
  // Put the rune painted at U=0.5 on BOTH ridges. Split normals at each cutting edge.
  const uv = blade.getAttribute('uv'), pos = blade.getAttribute('position');
  for (let r = 0; r < profile.length; r++) {
    for (let j = 0; j <= 4; j++) {
      const i = r * 5 + j;
      uv.setX(i, 0.5 + 0.5 * pos.getX(i) / profile[r][1]);
    }
  }
  const facets = blade.toNonIndexed();
  blade.dispose();
  facets.computeVertexNormals();
  addSword('Diamond steel', facets, m.bladeMat, true);
  const aura = new THREE.PlaneGeometry(1, 1, 1, 4);
  const corners = aura.getAttribute('position');
  for (let i = 0; i < corners.count; i++) {
    const t = corners.getY(i) + 0.5;
    corners.setXY(i, corners.getX(i) * (0.132 - 0.125 * t * t), lerp(base, tip, t));
  }
  const glow = addSword('Blade aura', aura, m.bladeGlowMat);
  glow.castShadow = glow.receiveShadow = false;
  function marker(name: string, y: number) {
    const node = new THREE.Object3D();
    node.name = name;
    node.position.y = y;
    swordGroup.add(node);
    return node;
  }
  return { swordGroup, swordBaseMarker: marker('SwordBase', 0.24), swordTipMarker: marker('SwordTip', tip) };
}

export function buildHeroClothing(bones: HeroClothingBoneSet, mats: HeroClothingMaterials, gameplay = false): HeroClothingResult {
  const add: AddMesh = (parent, name, geometry, material, outlined = false) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    if (outlined) tagOutline(mesh, mats.outlineDarkMat);
    parent.add(mesh);
    return mesh;
  };
  makeHarness(bones, mats, add, gameplay);
  makeBracer(bones.forearmL, 1, mats, add);
  makeBracer(bones.forearmR, -1, mats, add);
  makeBoot(bones.shinL, bones.footL, 1, mats, add);
  makeBoot(bones.shinR, bones.footR, -1, mats, add);
  return {
    tunicFlapFront: makeSkirt(bones, mats, add, 'TunicFront', 0, false, 0.277),
    tunicFlapBack: makeSkirt(bones, mats, add, 'TunicBack', Math.PI, false, 0.282),
    tunicFlapL: makeSkirt(bones, mats, add, 'TunicLeft', Math.PI / 2, true, 0.264),
    tunicFlapR: makeSkirt(bones, mats, add, 'TunicRight', -Math.PI / 2, true, 0.264),
    compassPivot: makeWaist(bones, mats, add),
    scabbardSocket: makeScabbard(bones, mats, add),
    ...makeMantle(bones, mats, add), ...makeBlade(mats, add),
  };
}
