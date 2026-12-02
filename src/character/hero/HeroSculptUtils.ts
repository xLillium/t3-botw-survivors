import * as THREE from 'three';

/**
 * Shared procedural sculpting & smooth-skinning utilities for Aelion's hero rig.
 * All geometry builders produce outward-wound BufferGeometries with clean UVs,
 * smooth vertex normals, optional vertex-color AO/blush, and optional smooth
 * multi-bone skin weights that batch directly into AelionRig's single Skeleton.
 */

export interface OutlineSpec {
  material: THREE.Material;
}

export function tagOutline(mesh: THREE.Mesh, material: THREE.Material): THREE.Mesh {
  mesh.userData.outline = { material } satisfies OutlineSpec;
  return mesh;
}

export function tagDynamicUnbatched(obj: THREE.Object3D): void {
  obj.userData.noSkinBatch = true;
}

/**
 * Assigns smooth vertical dual-bone (or multi-bone) weights along a local coordinate axis
 * (typically Y or a custom weight evaluator) and attaches bone refs for AelionRig's batcher.
 */
export function assignSmoothSkinWeights(
  geo: THREE.BufferGeometry,
  bones: THREE.Object3D[],
  weightFn: (x: number, y: number, z: number, outIndices: number[], outWeights: number[]) => void,
): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const count = pos.count;
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);
  const idxBuf = [0, 0, 0, 0];
  const wBuf = [1, 0, 0, 0];

  for (let i = 0; i < count; i++) {
    idxBuf[0] = 0;
    idxBuf[1] = 0;
    idxBuf[2] = 0;
    idxBuf[3] = 0;
    wBuf[0] = 0;
    wBuf[1] = 0;
    wBuf[2] = 0;
    wBuf[3] = 0;

    weightFn(pos.getX(i), pos.getY(i), pos.getZ(i), idxBuf, wBuf);

    let sum = wBuf[0] + wBuf[1] + wBuf[2] + wBuf[3];
    if (sum <= 1e-6) {
      wBuf[0] = 1;
      sum = 1;
    }
    const inv = 1 / sum;
    const base = i * 4;
    skinIndices[base + 0] = idxBuf[0];
    skinIndices[base + 1] = idxBuf[1];
    skinIndices[base + 2] = idxBuf[2];
    skinIndices[base + 3] = idxBuf[3];
    skinWeights[base + 0] = wBuf[0] * inv;
    skinWeights[base + 1] = wBuf[1] * inv;
    skinWeights[base + 2] = wBuf[2] * inv;
    skinWeights[base + 3] = wBuf[3] * inv;
  }

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geo.userData.skinBoneRefs = bones;
  return geo;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Sets a white default vertex color attribute if absent, or runs a per-vertex tint callback.
 * Vertex colors multiply against material color/map in Three.js MeshToonMaterial (`vertexColors: true`).
 */
export function paintVertexColors(
  geo: THREE.BufferGeometry,
  colorFn: (x: number, y: number, z: number, u: number, v: number, out: THREE.Color) => void,
): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const u = uv ? uv.getX(i) : 0;
    const v = uv ? uv.getY(i) : 0;
    c.setRGB(1, 1, 1);
    colorFn(pos.getX(i), pos.getY(i), pos.getZ(i), u, v, c);
    colors[i * 3 + 0] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * Builds an indexed closed-ring lofted BufferGeometry from an ordered list of vertical cross-section rings.
 * Each ring must have the same number of points `radialSegs` ordered counter-clockwise when viewed from +Y
 * (starting at angle 0 = +Z front, sweeping toward +X left, -Z back, -X right).
 */
export interface LoftRing {
  points: THREE.Vector3[];
  v: number;
}

export function buildLoftedMeshGeometry(
  rings: LoftRing[],
  capBottom = false,
  capTop = false,
): THREE.BufferGeometry {
  const ringCount = rings.length;
  const radialSegs = rings[0].points.length;
  const cols = radialSegs + 1;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r < ringCount; r++) {
    const ring = rings[r];
    for (let s = 0; s <= radialSegs; s++) {
      const pt = ring.points[s % radialSegs];
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(s / radialSegs, ring.v);
    }
  }

  for (let r = 0; r < ringCount - 1; r++) {
    const rowA = r * cols;
    const rowB = (r + 1) * cols;
    for (let s = 0; s < radialSegs; s++) {
      const a = rowA + s;
      const b = rowA + s + 1;
      const c = rowB + s;
      const d = rowB + s + 1;
      // CCW outward winding for rings ordered +Z -> +X -> -Z -> -X as r increases upward (+Y)
      indices.push(a, b, d);
      indices.push(a, d, c);
    }
  }

  if (capBottom && ringCount > 0) {
    const first = rings[0].points;
    const center = new THREE.Vector3();
    for (const p of first) center.add(p);
    center.divideScalar(first.length);
    const centerIdx = positions.length / 3;
    positions.push(center.x, center.y, center.z);
    uvs.push(0.5, 0);
    for (let s = 0; s < radialSegs; s++) {
      indices.push(centerIdx, s + 1, s);
    }
  }

  if (capTop && ringCount > 0) {
    const last = rings[ringCount - 1].points;
    const center = new THREE.Vector3();
    for (const p of last) center.add(p);
    center.divideScalar(last.length);
    const centerIdx = positions.length / 3;
    positions.push(center.x, center.y, center.z);
    uvs.push(0.5, 1);
    const base = (ringCount - 1) * cols;
    for (let s = 0; s < radialSegs; s++) {
      indices.push(centerIdx, base + s, base + s + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sweeps a sculpted volumetric cross-section (thick central spine + tapered edges)
 * along a 3D CatmullRomCurve3 — used for BotW volumetric hair clumps, straps,
 * scarf folds, and leather trim with crisp bevels and zero papery flatness.
 */
export interface HairClumpOptions {
  points: THREE.Vector3[];
  width: number;
  thickness: number;
  segments?: number;
  radialSegments?: number;
  /** Controls cross-section width envelope along t in [0..1]. Default tapers smoothly at root and sharply to tip. */
  widthProfile?: (t: number) => number;
  /** Controls cross-section thickness envelope along t in [0..1]. */
  thicknessProfile?: (t: number) => number;
  /** Optional twist in radians from root to tip. */
  twist?: number;
  /** Preferred up/outward reference vector to keep strand flat-face oriented toward the skull normal. */
  outwardHint?: THREE.Vector3;
  /** Cross-section ridge sharpness (0 = smooth oval, 1 = sculpted BotW diamond-crest hair lock). */
  ridgeSharpness?: number;
  /** Root-to-tip vertex color gradient (optional). */
  rootColor?: THREE.ColorRepresentation;
  midColor?: THREE.ColorRepresentation;
  tipColor?: THREE.ColorRepresentation;
  /** 0..1 strength of painted strand striations running along the lock (default 0). */
  strands?: number;
}

export function buildVolumetricClumpGeometry(opts: HairClumpOptions): THREE.BufferGeometry {
  const segs = opts.segments ?? 14;
  const radSegs = opts.radialSegments ?? 8;
  const curve = new THREE.CatmullRomCurve3(opts.points, false, 'centripetal');
  const outwardHint = (opts.outwardHint ?? new THREE.Vector3(0, 0, 1)).clone().normalize();
  const ridge = opts.ridgeSharpness ?? 0.55;
  const twistTotal = opts.twist ?? 0;

  const widthProf =
    opts.widthProfile ??
    ((t: number) => {
      const rootIn = 0.72 + 0.28 * smoothstep(0, 0.18, t);
      const tipOut = Math.pow(Math.max(0.001, 1 - Math.pow(t, 1.45)), 0.78);
      return rootIn * tipOut;
    });
  const thickProf =
    opts.thicknessProfile ??
    ((t: number) => {
      const rootIn = 0.78 + 0.22 * smoothstep(0, 0.15, t);
      const tipOut = Math.pow(Math.max(0.001, 1 - Math.pow(t, 1.3)), 0.85);
      return rootIn * tipOut;
    });

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const cRoot = new THREE.Color(opts.rootColor ?? '#BD965E');
  const cMid = new THREE.Color(opts.midColor ?? '#FFFFFF');
  const cTip = new THREE.Color(opts.tipColor ?? '#FFF7D8');
  const cTmp = new THREE.Color();
  const strandAmt = opts.strands ?? 0;
  const strandSeed = (opts.points[0].x * 131 + opts.points[0].y * 71) % 6.28;

  const tangent = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const prevNormal = new THREE.Vector3();
  const pt = new THREE.Vector3();

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    curve.getPoint(t, pt);
    curve.getTangent(t, tangent).normalize();

    if (i === 0) {
      // Project outwardHint perpendicular to tangent
      normal.copy(outwardHint).addScaledVector(tangent, -outwardHint.dot(tangent));
      if (normal.lengthSq() < 1e-5) {
        const alt = Math.abs(tangent.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        normal.crossVectors(tangent, alt);
      }
      normal.normalize();
      prevNormal.copy(normal);
    } else {
      // Parallel-transport frame to avoid sudden flips along curved hair locks
      normal.copy(prevNormal).addScaledVector(tangent, -prevNormal.dot(tangent));
      if (normal.lengthSq() < 1e-5) normal.copy(outwardHint).addScaledVector(tangent, -outwardHint.dot(tangent));
      normal.normalize();
      prevNormal.copy(normal);
    }

    binormal.crossVectors(tangent, normal).normalize();

    const tw = twistTotal * t;
    const cosTw = Math.cos(tw);
    const sinTw = Math.sin(tw);
    const nRotX = normal.x * cosTw + binormal.x * sinTw;
    const nRotY = normal.y * cosTw + binormal.y * sinTw;
    const nRotZ = normal.z * cosTw + binormal.z * sinTw;
    const bRotX = -normal.x * sinTw + binormal.x * cosTw;
    const bRotY = -normal.y * sinTw + binormal.y * cosTw;
    const bRotZ = -normal.z * sinTw + binormal.z * cosTw;

    const w = opts.width * 0.5 * widthProf(t);
    const th = opts.thickness * 0.5 * thickProf(t);

    if (t < 0.45) cTmp.copy(cRoot).lerp(cMid, t / 0.45);
    else cTmp.copy(cMid).lerp(cTip, (t - 0.45) / 0.55);

    for (let s = 0; s <= radSegs; s++) {
      const a = (s / radSegs) * Math.PI * 2;
      const ca = Math.cos(a); // along outward normal (thickness)
      const sa = Math.sin(a); // along binormal (width)

      // Sculpted anime lock profile: peaked front ridge, slightly flatter inner underside, crisp side edges
      const frontBoost = ca > 0 ? 1 + ridge * 0.35 * ca * ca : 0.72;
      const edgePinch = 1 - ridge * 0.18 * Math.abs(sa);
      const localN = ca * th * frontBoost * edgePinch;
      const localB = sa * w;

      positions.push(
        pt.x + nRotX * localN + bRotX * localB,
        pt.y + nRotY * localN + bRotY * localB,
        pt.z + nRotZ * localN + bRotZ * localB,
      );
      uvs.push(s / radSegs, t);
      // Darken underside of hair lock slightly for crisp self-occlusion depth
      let ao = ca < -0.2 ? 0.84 : 1.0;
      if (strandAmt > 0 && ca > -0.2) {
        // Painted strand grooves along the lock's face: darker valleys, bright combed crests.
        const groove = 0.5 + 0.5 * Math.cos(sa * Math.PI * 2.6 + strandSeed);
        ao *= 1 - strandAmt * 0.13 * groove * (1 - t * 0.5);
      }
      colors.push(cTmp.r * ao, cTmp.g * ao, cTmp.b * ao);
    }
  }

  const cols = radSegs + 1;
  for (let i = 0; i < segs; i++) {
    const rowA = i * cols;
    const rowB = (i + 1) * cols;
    for (let s = 0; s < radSegs; s++) {
      const a = rowA + s;
      const b = rowA + s + 1;
      const c = rowB + s;
      const d = rowB + s + 1;
      // Outward CCW winding around +tangent (binormal = tangent x normal)
      indices.push(a, d, c);
      indices.push(a, b, d);
    }
  }

  // Cap root & tip cleanly so smooth-normal outlines never leak open holes
  const rootCenter = positions.length / 3;
  curve.getPoint(0, pt);
  positions.push(pt.x, pt.y, pt.z);
  uvs.push(0.5, 0);
  colors.push(cRoot.r * 0.85, cRoot.g * 0.85, cRoot.b * 0.85);
  for (let s = 0; s < radSegs; s++) {
    indices.push(rootCenter, s + 1, s);
  }

  const tipCenter = positions.length / 3;
  curve.getPoint(1, pt);
  positions.push(pt.x, pt.y, pt.z);
  uvs.push(0.5, 1);
  colors.push(cTip.r, cTip.g, cTip.b);
  const lastRow = segs * cols;
  for (let s = 0; s < radSegs; s++) {
    indices.push(tipCenter, lastRow + s, lastRow + s + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a thickened curved cloth panel (front face + back face + solid stitched edges)
 * with realistic cloth thickness and soft vertical drape folds — replacing flat BoxGeometry flaps!
 */
export interface ThickClothPanelOptions {
  widthTop: number;
  widthBottom: number;
  height: number;
  thickness: number;
  curveRadius: number;
  flareZ: number;
  widthSegs?: number;
  heightSegs?: number;
  foldAmp?: number;
  foldFreq?: number;
  /** Hem curve drop at center (positive dips center into a gentle tunic point/curve). */
  centerDip?: number;
}

export function buildThickClothPanelGeometry(opts: ThickClothPanelOptions): THREE.BufferGeometry {
  const ws = opts.widthSegs ?? 10;
  const hs = opts.heightSegs ?? 10;
  const halfT = opts.thickness * 0.5;
  const foldAmp = opts.foldAmp ?? 0.008;
  const foldFreq = opts.foldFreq ?? 2.5;
  const centerDip = opts.centerDip ?? 0.012;

  const evalSurf = (u: number, v: number, offsetN: number, out: THREE.Vector3): void => {
    const ux = u * 2 - 1; // -1..+1
    const w = THREE.MathUtils.lerp(opts.widthTop, opts.widthBottom, v);
    const halfW = w * 0.5;
    const xFlat = ux * halfW;

    // Gentle wrap curvature around hips/legs
    const angle = opts.curveRadius > 0.05 ? xFlat / opts.curveRadius : 0;
    const x = opts.curveRadius > 0.05 ? Math.sin(angle) * (opts.curveRadius + offsetN) : xFlat;
    const zCurve = opts.curveRadius > 0.05 ? (Math.cos(angle) - 1) * opts.curveRadius : 0;

    // Soft organic vertical drape folds increasing toward hem
    const fold = Math.cos(ux * Math.PI * foldFreq) * foldAmp * (0.2 + 0.8 * v * v);
    const dip = (1 - ux * ux) * centerDip * v;
    const y = -(v * opts.height + dip);
    const z = zCurve + v * opts.flareZ + fold + offsetN * Math.cos(angle);
    out.set(x, y, z);
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const p = new THREE.Vector3();

  const cols = ws + 1;
  const rows = hs + 1;

  // Front surface (indices 0 .. rows*cols - 1)
  for (let r = 0; r <= hs; r++) {
    const v = r / hs;
    for (let c = 0; c <= ws; c++) {
      const u = c / ws;
      evalSurf(u, v, halfT, p);
      positions.push(p.x, p.y, p.z);
      uvs.push(u, 1 - v);
    }
  }
  // Back surface (indices backStart .. backStart + rows*cols - 1)
  const backStart = rows * cols;
  for (let r = 0; r <= hs; r++) {
    const v = r / hs;
    for (let c = 0; c <= ws; c++) {
      const u = c / ws;
      evalSurf(u, v, -halfT, p);
      positions.push(p.x, p.y, p.z);
      uvs.push(u, 1 - v);
    }
  }

  // Front triangles (+Z outward)
  for (let r = 0; r < hs; r++) {
    for (let c = 0; c < ws; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, d, e);
      indices.push(a, e, b);
    }
  }
  // Back triangles (-Z outward)
  for (let r = 0; r < hs; r++) {
    for (let c = 0; c < ws; c++) {
      const a = backStart + r * cols + c;
      const b = a + 1;
      const d = backStart + (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, e, d);
      indices.push(a, b, e);
    }
  }

  // Stitch all 4 solid beveled perimeter edges (top, bottom hem, left edge, right edge)
  // Bottom hem (r = hs)
  for (let c = 0; c < ws; c++) {
    const f0 = hs * cols + c;
    const f1 = f0 + 1;
    const b0 = backStart + f0;
    const b1 = backStart + f1;
    indices.push(f0, b0, b1);
    indices.push(f0, b1, f1);
  }
  // Top edge (r = 0)
  for (let c = 0; c < ws; c++) {
    const f0 = c;
    const f1 = c + 1;
    const b0 = backStart + f0;
    const b1 = backStart + f1;
    indices.push(f0, f1, b1);
    indices.push(f0, b1, b0);
  }
  // Left edge (c = 0)
  for (let r = 0; r < hs; r++) {
    const f0 = r * cols;
    const f1 = (r + 1) * cols;
    const b0 = backStart + f0;
    const b1 = backStart + f1;
    indices.push(f0, b0, b1);
    indices.push(f0, b1, f1);
  }
  // Right edge (c = ws)
  for (let r = 0; r < hs; r++) {
    const f0 = r * cols + ws;
    const f1 = (r + 1) * cols + ws;
    const b0 = backStart + f0;
    const b1 = backStart + f1;
    indices.push(f0, f1, b1);
    indices.push(f0, b1, b0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
