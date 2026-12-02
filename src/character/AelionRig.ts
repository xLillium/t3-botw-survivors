import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  computeSmoothOutlineNormals,
} from '../utils/toonMaterial';
import {
  createBladeRuneGlowTexture,
  createBladeTexture,
  createChainmailTexture,
  createEmbossedLeatherTexture,
  createIrisCatchlightTexture,
  createIrisTexture,
  createLeatherTexture,
  createScarfTailTexture,
  createScarfTexture,
  createTrousersTexture,
  createTunicTexture,
  type HeroExpression,
} from './HeroTextures';
import {
  bakeGameplayInk, createGameplayInk, createHeroInkMaterial, createHeroToonMaterial, HeroToonPalette,
} from './hero/HeroGameplayPalette';
import { buildHeroBody } from './hero/HeroBody';
import { buildHeroClothing } from './hero/HeroClothing';
import { buildHeroHair } from './hero/HeroHair';
import { buildHeroHand } from './hero/HeroHands';
import { buildHeroHeadAndFace, type HeroFaceController } from './hero/HeroHeadFace';
import { applyHairClumpHighlights } from './hero/HeroHairShading';
import { applyHeroStudioInk, applyHeroStudioShading, createHeroStudioUniforms } from './hero/HeroStudioShading';
import { type OutlineSpec } from './hero/HeroSculptUtils';

function normalizeForMerge(
  geo: THREE.BufferGeometry,
  includeUv: boolean,
  includeColor: boolean,
  includeSkin: boolean,
  indexed = false,
): THREE.BufferGeometry {
  const out = !indexed && geo.index ? geo.toNonIndexed() : geo.clone();
  if (indexed && !out.index) out.setIndex(Array.from({ length: out.attributes.position.count }, (_, i) => i));
  if (!out.attributes.normal) out.computeVertexNormals();
  const count = out.attributes.position.count;
  if (includeUv) {
    if (!out.attributes.uv) {
      out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
  } else if (out.attributes.uv) {
    out.deleteAttribute('uv');
  }
  if (includeColor) {
    if (!out.attributes.color) {
      const white = new Float32Array(count * 3);
      white.fill(1);
      out.setAttribute('color', new THREE.BufferAttribute(white, 3));
    }
  } else if (out.attributes.color) {
    out.deleteAttribute('color');
  }
  const keep = new Set(['position', 'normal']);
  if (includeUv) keep.add('uv');
  if (includeColor) keep.add('color');
  if (includeSkin) {
    keep.add('skinIndex');
    keep.add('skinWeight');
  }
  for (const name of Object.keys(out.attributes)) {
    if (!keep.has(name)) {
      out.deleteAttribute(name);
    }
  }
  return out;
}

/**
 * Merges rigid direct Mesh children of a bone group by (material, castShadow, receiveShadow, renderOrder).
 * Used on the un-skinned swordGroup so setSwordDrawn() stays cheap and clean.
 */
function mergeBoneStaticMeshes(group: THREE.Object3D): void {
  const directMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < group.children.length; i++) {
    const child = group.children[i];
    if (child instanceof THREE.Mesh && child.children.length === 0 && !Array.isArray(child.material)) {
      directMeshes.push(child);
    }
  }
  if (directMeshes.length < 2) return;

  type Bucket = {
    mat: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    renderOrder: number;
    meshes: THREE.Mesh[];
  };
  const buckets = new Map<string, Bucket>();
  const matIds = new Map<THREE.Material, number>();
  let nextMatId = 1;

  for (const m of directMeshes) {
    const mat = m.material as THREE.Material;
    let mid = matIds.get(mat);
    if (mid === undefined) {
      mid = nextMatId++;
      matIds.set(mat, mid);
    }
    const key = `${mid}|${m.castShadow ? 1 : 0}|${m.receiveShadow ? 1 : 0}|${m.renderOrder}`;
    let b = buckets.get(key);
    if (!b) {
      b = {
        mat,
        castShadow: m.castShadow,
        receiveShadow: m.receiveShadow,
        renderOrder: m.renderOrder,
        meshes: [],
      };
      buckets.set(key, b);
    }
    b.meshes.push(m);
  }

  for (const b of buckets.values()) {
    if (b.meshes.length < 2) continue;
    const includeUv = b.meshes.some((m) => Boolean(m.geometry.attributes.uv));
    const includeColor = b.meshes.some((m) => Boolean(m.geometry.attributes.color));
    const baked: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      m.updateMatrix();
      const g = normalizeForMerge(m.geometry, includeUv, includeColor, false);
      g.applyMatrix4(m.matrix);
      baked.push(g);
    }
    const merged = mergeGeometries(baked, false);
    for (const g of baked) g.dispose();
    if (!merged) continue;

    for (const m of b.meshes) {
      group.remove(m);
      m.geometry.dispose();
    }
    const combined = new THREE.Mesh(merged, b.mat);
    combined.castShadow = b.castShadow;
    combined.receiveShadow = b.receiveShadow;
    combined.renderOrder = b.renderOrder;
    group.add(combined);
  }
}

/**
 * Live woven cloth tail driven by a hanging multi-bone chain.
 * A closed, softly pleated slab (front, back and selvedge walls) is rebuilt each frame from
 * the chain's Catmull-Rom spine AND each bone's own side axis, so a tail hanging straight down
 * keeps a stable width (no degenerate up-vector flips). Zero per-frame allocations.
 */
export class ContinuousScarfRibbon {
  readonly mesh: THREE.Mesh;
  /** Optional ink outline sharing the live geometry (null when no outline material is given). */
  readonly outlineMesh: THREE.Mesh | null;
  private readonly geometry: THREE.BufferGeometry;
  private positions: Float32Array;
  private normals: Float32Array;
  private readonly triangleOffsets: Uint16Array;
  private readonly profile: Float64Array;
  private readonly subdivisions = 22;
  private readonly cols = 6;
  private readonly thickness = 0.0075;
  private readonly ctrlPoints: THREE.Vector3[] = [];
  private readonly ctrlSides: THREE.Vector3[] = [];
  private readonly ctrlBacks: THREE.Vector3[] = [];
  private readonly curvePoints: THREE.Vector3[] = [];
  private readonly tmpPrev = new THREE.Vector3();
  private readonly tmpNext = new THREE.Vector3();
  private readonly tmpTan = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpNorm = new THREE.Vector3();
  private readonly tmpBack = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();

  constructor(material: THREE.Material, baseWidth: number, chainLen: number, outlineMaterial?: THREE.Material) {
    for (let i = 0; i < chainLen; i++) {
      this.ctrlPoints.push(new THREE.Vector3());
      this.ctrlSides.push(new THREE.Vector3(1, 0, 0));
      this.ctrlBacks.push(new THREE.Vector3(0, 0, -1));
    }
    for (let i = 0; i <= this.subdivisions; i++) this.curvePoints.push(new THREE.Vector3());

    const rows = this.subdivisions + 1;
    const across = this.cols + 1;
    const perSide = rows * across;
    this.positions = new Float32Array(perSide * 2 * 3);
    this.normals = new Float32Array(this.positions.length);
    this.profile = new Float64Array(perSide * 3);
    const uvs = new Float32Array(perSide * 2 * 2);
    const indices: number[] = [];
    for (let side = 0; side < 2; side++) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < across; c++) {
          const k = side * perSide + r * across + c;
          uvs[k * 2] = c / this.cols;
          uvs[k * 2 + 1] = r / this.subdivisions;
        }
      }
    }
    // Width, woven pleats and the swallow-cut tip are fixed in the moving spine frame.
    for (let i = 0; i < rows; i++) {
      const t = i / this.subdivisions;
      // Width: gathered at the knot, a soft belly, then a pointed swallow-cut tip.
      const gather = 0.62 + 0.38 * Math.min(1, t / 0.16);
      const belly = 0.92 + 0.14 * Math.sin(Math.min(1, t / 0.8) * Math.PI);
      const tipTaper = t > 0.8 ? 1 - ((t - 0.8) / 0.2) * 0.62 : 1;
      const halfW = baseWidth * 0.5 * gather * belly * tipTaper;
      const foldAmp = 0.0028 + 0.0075 * t;

      for (let c = 0; c < across; c++) {
        const x = c / this.cols * 2 - 1;
        // Pleats plus a gentle cup so the cloth wraps the body rather than lying as a flat card.
        const pleat = Math.cos(x * Math.PI * 1.5 + t * 2.2) * foldAmp - x * x * 0.006 * (0.4 + t);
        const point = t > 0.86 ? (1 - Math.abs(x)) * 0.05 * (t - 0.86) / 0.14 : 0;
        const j = (i * across + c) * 3;
        this.profile[j] = x * halfW;
        this.profile[j + 1] = pleat;
        this.profile[j + 2] = point;
      }
    }
    const f = (r: number, c: number) => r * across + c;
    const bk = (r: number, c: number) => perSide + r * across + c;
    for (let r = 0; r < this.subdivisions; r++) {
      for (let c = 0; c < this.cols; c++) {
        // Inner sheet (faces the body) and outer sheet (faces away) with opposite winding.
        indices.push(f(r, c), f(r + 1, c), f(r + 1, c + 1), f(r, c), f(r + 1, c + 1), f(r, c + 1));
        indices.push(bk(r, c), bk(r + 1, c + 1), bk(r + 1, c), bk(r, c), bk(r, c + 1), bk(r + 1, c + 1));
      }
      // Selvedge walls.
      indices.push(f(r, 0), bk(r, 0), bk(r + 1, 0), f(r, 0), bk(r + 1, 0), f(r + 1, 0));
      const e = this.cols;
      indices.push(f(r, e), f(r + 1, e), bk(r + 1, e), f(r, e), bk(r + 1, e), bk(r, e));
    }
    // Knot (root) and tip caps.
    for (let c = 0; c < this.cols; c++) {
      indices.push(f(0, c), f(0, c + 1), bk(0, c + 1), f(0, c), bk(0, c + 1), bk(0, c));
      const t = this.subdivisions;
      indices.push(f(t, c), bk(t, c), bk(t, c + 1), f(t, c), bk(t, c + 1), f(t, c + 1));
    }

    this.triangleOffsets = Uint16Array.from(indices, vertex => vertex * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('normal', new THREE.BufferAttribute(this.normals, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.geometry.setIndex(indices);

    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    if (outlineMaterial) {
      this.outlineMesh = new THREE.Mesh(this.geometry, outlineMaterial);
      this.outlineMesh.castShadow = false;
      this.outlineMesh.receiveShadow = false;
      this.outlineMesh.frustumCulled = false;
      this.outlineMesh.renderOrder = -1;
    } else {
      this.outlineMesh = null;
    }
  }

  /** Both tails write directly into slices of one GPU position/normal buffer. */
  static combine(a: ContinuousScarfRibbon, b: ContinuousScarfRibbon): THREE.BufferGeometry {
    const merged = mergeGeometries([a.geometry, b.geometry], false)!;
    for (const name of ['position', 'normal'] as const) {
      const attribute = merged.getAttribute(name) as THREE.BufferAttribute;
      attribute.setUsage(THREE.DynamicDrawUsage);
      const buffer = attribute.array as Float32Array;
      let offset = 0;
      for (const ribbon of [a, b]) {
        const local = ribbon.geometry.getAttribute(name) as THREE.BufferAttribute;
        const slice = buffer.subarray(offset, offset + local.array.length);
        local.array = slice;
        if (name === 'position') ribbon.positions = slice;
        else ribbon.normals = slice;
        offset += slice.length;
      }
    }
    return merged;
  }

  /** Samples bone chain positions and frames in rig.root local space and rebuilds the cloth. */
  updateFromChain(bones: THREE.Object3D[], invRootMatrix: THREE.Matrix4): void {
    const n = Math.min(bones.length, this.ctrlPoints.length);
    for (let i = 0; i < n; i++) {
      this.tmpMat.multiplyMatrices(invRootMatrix, bones[i].matrixWorld);
      this.ctrlPoints[i].setFromMatrixPosition(this.tmpMat);
      const e = this.tmpMat.elements;
      this.ctrlSides[i].set(e[0], e[1], e[2]).normalize();
      this.ctrlBacks[i].set(-e[8], -e[9], -e[10]).normalize();
    }

    const segCount = Math.max(1, n - 1);
    for (let i = 0; i <= this.subdivisions; i++) {
      const u = (i / this.subdivisions) * segCount;
      const seg = Math.min(segCount - 1, Math.floor(u));
      const t = u - seg;
      const t2 = t * t;
      const t3 = t2 * t;
      const p0 = this.ctrlPoints[Math.max(0, seg - 1)];
      const p1 = this.ctrlPoints[seg];
      const p2 = this.ctrlPoints[Math.min(n - 1, seg + 1)];
      const p3 = this.ctrlPoints[Math.min(n - 1, seg + 2)];
      this.curvePoints[i].set(
        0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
        0.5 * ((2 * p1.z) + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3),
      );
    }

    const across = this.cols + 1;
    const perSide = (this.subdivisions + 1) * across;
    const halfT = this.thickness * 0.5;
    for (let i = 0; i <= this.subdivisions; i++) {
      const t = i / this.subdivisions;
      const p = this.curvePoints[i];
      this.tmpPrev.copy(this.curvePoints[Math.max(0, i - 1)]);
      this.tmpNext.copy(this.curvePoints[Math.min(this.subdivisions, i + 1)]);
      this.tmpTan.subVectors(this.tmpNext, this.tmpPrev);
      if (this.tmpTan.lengthSq() < 1e-8) this.tmpTan.set(0, -1, 0);
      else this.tmpTan.normalize();

      // Blend the bone frames along the chain, then orthogonalise against the spine tangent.
      const u = t * segCount;
      const seg = Math.min(segCount - 1, Math.floor(u));
      const f = u - seg;
      this.tmpSide.copy(this.ctrlSides[seg]).lerp(this.ctrlSides[Math.min(n - 1, seg + 1)], f);
      this.tmpSide.addScaledVector(this.tmpTan, -this.tmpSide.dot(this.tmpTan));
      if (this.tmpSide.lengthSq() < 1e-6) this.tmpSide.set(1, 0, 0);
      this.tmpSide.normalize();
      this.tmpNorm.crossVectors(this.tmpSide, this.tmpTan).normalize();
      this.tmpBack.copy(this.ctrlBacks[seg]).lerp(this.ctrlBacks[Math.min(n - 1, seg + 1)], f);
      // Keep side x tangent = outward so the fixed triangle winding always faces out.
      if (this.tmpNorm.dot(this.tmpBack) < 0) {
        this.tmpNorm.negate();
        this.tmpSide.negate();
      }

      for (let c = 0; c < across; c++) {
        const fi = (i * across + c) * 3;
        const lateral = this.profile[fi];
        const pleat = this.profile[fi + 1];
        const point = this.profile[fi + 2];
        const cx = p.x + this.tmpSide.x * lateral + this.tmpNorm.x * pleat + this.tmpTan.x * point;
        const cy = p.y + this.tmpSide.y * lateral + this.tmpNorm.y * pleat + this.tmpTan.y * point;
        const cz = p.z + this.tmpSide.z * lateral + this.tmpNorm.z * pleat + this.tmpTan.z * point;
        const bi = (perSide + i * across + c) * 3;
        // First sheet lies against the body (-normal); the second faces outward (+normal).
        this.positions[fi] = cx - this.tmpNorm.x * halfT;
        this.positions[fi + 1] = cy - this.tmpNorm.y * halfT;
        this.positions[fi + 2] = cz - this.tmpNorm.z * halfT;
        this.positions[bi] = cx + this.tmpNorm.x * halfT;
        this.positions[bi + 1] = cy + this.tmpNorm.y * halfT;
        this.positions[bi + 2] = cz + this.tmpNorm.z * halfT;
      }
    }

    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    // Preserve the area-weighted normals at the pleats, selvedge walls and caps.
    // The topology is fixed, so accumulate each face cross product directly in its three slots.
    const offsets = this.triangleOffsets, pos = this.positions, norm = this.normals;
    norm.fill(0);
    for (let i = 0; i < offsets.length; i += 3) {
      const a = offsets[i], b = offsets[i + 1], c = offsets[i + 2];
      const cx = pos[c] - pos[b], cy = pos[c + 1] - pos[b + 1], cz = pos[c + 2] - pos[b + 2];
      const ax = pos[a] - pos[b], ay = pos[a + 1] - pos[b + 1], az = pos[a + 2] - pos[b + 2];
      const x = cy * az - cz * ay, y = cz * ax - cx * az, z = cx * ay - cy * ax;
      norm[a] += x; norm[a + 1] += y; norm[a + 2] += z;
      norm[b] += x; norm[b + 1] += y; norm[b + 2] += z;
      norm[c] += x; norm[c + 1] += y; norm[c + 2] += z;
    }
    for (let i = 0; i < norm.length; i += 3) {
      const x = norm[i], y = norm[i + 1], z = norm[i + 2];
      const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
      norm[i] = x * inv;
      norm[i + 1] = y * inv;
      norm[i + 2] = z * inv;
    }
    this.geometry.attributes.normal.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
  }
}

export interface AelionBones {
  root: THREE.Group;
  bodyScale: THREE.Group;
  pelvis: THREE.Group;
  spineLower: THREE.Group;
  spineUpper: THREE.Group;
  neck: THREE.Group;
  head: THREE.Group;
  earL: THREE.Group;
  earR: THREE.Group;
  ponytail: THREE.Group[];
  ahoge: THREE.Group;

  scarfCollar: THREE.Group;
  scarfTailA: THREE.Group[];
  scarfTailB: THREE.Group[];

  tunicFlapFront: THREE.Group;
  tunicFlapBack: THREE.Group;
  tunicFlapL: THREE.Group;
  tunicFlapR: THREE.Group;
  compassPivot: THREE.Group;

  shoulderL: THREE.Group;
  upperArmL: THREE.Group;
  forearmL: THREE.Group;
  handL: THREE.Group;

  shoulderR: THREE.Group;
  upperArmR: THREE.Group;
  forearmR: THREE.Group;
  handR: THREE.Group;

  weaponSocketHand: THREE.Group;
  weaponSocketBack: THREE.Group;
  swordGroup: THREE.Group;
  swordTipMarker: THREE.Object3D;
  swordBaseMarker: THREE.Object3D;

  hipL: THREE.Group;
  shinL: THREE.Group;
  footL: THREE.Group;

  hipR: THREE.Group;
  shinR: THREE.Group;
  footR: THREE.Group;
}

export class AelionRig {
  readonly root: THREE.Group;
  readonly bones: AelionBones;
  private readonly faceController: HeroFaceController;

  readonly scarfRibbonA: ContinuousScarfRibbon;
  readonly scarfRibbonB: ContinuousScarfRibbon;

  readonly compassCoreMat: THREE.MeshToonMaterial;
  readonly bladeMat: THREE.MeshToonMaterial;
  readonly bladeGlowMat: THREE.MeshBasicMaterial;
  readonly hitTintMaterials: THREE.MeshToonMaterial[] = [];

  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly invRootMatrix = new THREE.Matrix4();
  /** Hero Studio portrait shading (0 in gameplay; the showcase switches it on). */
  private readonly studioUniforms = createHeroStudioUniforms();
  private readonly irisMat: THREE.MeshToonMaterial;
  private readonly irisStudioTex: THREE.CanvasTexture;
  private readonly bladeStudioTex: THREE.CanvasTexture;
  private readonly irisGameEmissive = new THREE.Color();
  private irisGameEmissiveIntensity = 0;
  private readonly studioTmp = new THREE.Vector3();
  private readonly studioQuat = new THREE.Quaternion();
  private readonly studioEuler = new THREE.Euler();
  private bodySkeleton: THREE.Skeleton | null = null;
  private swordDrawn = true;
  /** Back scabbard pivot (its own skin bone): tucked out of the bust silhouette in portraits. */
  private readonly scabbardPivot: THREE.Object3D | null;
  private readonly scabbardBasePos = new THREE.Vector3();
  private readonly scabbardBaseQuat = new THREE.Quaternion();
  private scabbardTuck = -1;

  private readonly joinedScarf: THREE.BufferGeometry | null;
  private overlayColor = -1;
  private overlayIntensity = -1;
  private readonly paletteSources = new Set<THREE.Material>();

  constructor({ detail = 'gameplay' }: { detail?: 'gameplay' | 'showcase' } = {}) {
    const gameplay = detail === 'gameplay';
    this.root = new THREE.Group();
    this.root.name = 'AelionRoot';

    const bodyScale = new THREE.Group();
    bodyScale.name = 'BodyScale';
    this.root.add(bodyScale);

    // ==================== PAINTERLY PROCEDURAL TEXTURE KIT ====================
    const tunicTex = createTunicTexture();
    const leatherTex = createLeatherTexture('#784A2C', '#9E6640');
    const embossedLeatherTex = createEmbossedLeatherTexture();
    const scarfTex = createScarfTexture();
    const scarfTailTex = createScarfTailTexture();
    const chainmailTex = createChainmailTexture();
    const trousersTex = createTrousersTexture();
    const bladeTex = createBladeTexture();
    const irisTex = createIrisTexture();
    this.ownedTextures.push(
      tunicTex,
      leatherTex,
      embossedLeatherTex,
      scarfTex,
      scarfTailTex,
      chainmailTex,
      trousersTex,
      bladeTex,
      irisTex,
    );

    // ==================== SHARED BOTW CEL-SHADED MATERIAL KIT ====================
    const skinMat = createHeroToonMaterial({
      color: '#EDB380',
      rimColor: '#FFE2A4',
      rimStrength: 0.46,
      rimPower: 2.2,
      shadowTint: '#C86432',
      shadowTintStrength: 0.68,
      vertexColors: true,
      soft: true,
    });
    // Crisp 3-band cel face (BotW): clean lit plane, warm ochre-red shadow band, golden rim.
    const faceSkinMat = createHeroToonMaterial({
      color: '#F4BE8C',
      rimColor: '#FFDDA0',
      rimStrength: 0.46,
      rimPower: 2.3,
      shadowTint: '#C8643A',
      shadowTintStrength: 0.7,
      vertexColors: true,
      soft: false,
    });
    // Two-tone anime-cel face ramp: one crisp terminator (lit plane / warm shadow plane) instead
    // of the body's three bands, so the face never breaks into muddy mid-tone patches.
    const faceRampValues = [52, 52, 52, 52, 52, 52, 238, 238, 238, 238, 238, 238];
    const faceRamp = new THREE.DataTexture(
      new Uint8Array(faceRampValues.flatMap((v) => [v, v, v, 255])),
      faceRampValues.length,
      1,
      THREE.RGBAFormat,
    );
    faceRamp.minFilter = THREE.LinearFilter;
    faceRamp.magFilter = THREE.LinearFilter;
    faceRamp.generateMipmaps = false;
    faceRamp.needsUpdate = true;
    this.ownedTextures.push(faceRamp);
    faceSkinMat.gradientMap = faceRamp;

    // Dedicated un-skinned eyelid skin material (vertexColors: false prevents black lids & avoids program flips!)
    const eyelidSkinMat = createHeroToonMaterial({
      color: '#F4BE8C',
      rimColor: '#FFDDA0',
      rimStrength: 0.46,
      rimPower: 2.3,
      shadowTint: '#C8643A',
      shadowTintStrength: 0.7,
      vertexColors: false,
      soft: false,
    });
    eyelidSkinMat.gradientMap = faceRamp;
    const irisMat = createHeroToonMaterial({
      color: '#FFFFFF',
      map: irisTex,
      emissive: '#1076A8',
      emissiveIntensity: 0.14,
      rimColor: '#DFF8FF',
      rimStrength: 0.12,
      soft: true,
    });
    const scleraMat = createHeroToonMaterial({ color: '#FFFDF8', rimStrength: 0.08, soft: true, vertexColors: true });
    // Warm chestnut-umber ink (painterly, never vector-black).
    const lashMat = createHeroToonMaterial({ color: '#3D2416', rimStrength: 0.05 });
    const browMat = createHeroToonMaterial({
      color: '#94602A',
      rimColor: '#FFE7A0',
      rimStrength: 0.3,
      shadowTint: '#7A4A1C',
      shadowTintStrength: 0.4,
    });
    const lipLineMat = createHeroToonMaterial({ color: '#8E4A35', rimStrength: 0.05 });
    const mouthInteriorMat = createHeroToonMaterial({ color: '#7D2C26', rimStrength: 0.0 });
    const teethMat = createHeroToonMaterial({ color: '#FFFDF8', rimStrength: 0.05 });
    const earringMat = createHeroToonMaterial({
      color: '#2CC6D0',
      emissive: '#139CA8',
      emissiveIntensity: 0.32,
      rimColor: '#CBEBFF',
      rimStrength: 0.55,
    });

    // Warm golden-blond (BotW): honey-gold midtones, golden-ochre shadow, cream-gold tips.
    const hairMat = createHeroToonMaterial({
      color: '#DFB24C',
      rimColor: '#FFE29A',
      rimStrength: 0.6,
      shadowTint: '#8E6626',
      shadowTintStrength: 0.6,
      hairSpecColor: '#FFEDC0',
      hairSpecStrength: 0.62,
      vertexColors: true,
    });
    const hairDarkMat = createHeroToonMaterial({
      color: '#C79A3E',
      rimColor: '#FFDC8E',
      rimStrength: 0.5,
      shadowTint: '#765220',
      shadowTintStrength: 0.6,
      hairSpecColor: '#FFE6A8',
      hairSpecStrength: 0.45,
      vertexColors: true,
    });
    // Fine broken clump highlights + honey-ochre grooves instead of one broad white stripe.
    applyHairClumpHighlights(hairMat, 'hairclump');
    applyHairClumpHighlights(hairDarkMat, 'hairclump');
    const hairTieMat = createHeroToonMaterial({
      color: '#1F8C9E',
      rimColor: '#B8FBFF',
      rimStrength: 0.4,
      shadowTint: '#0E4A5E',
      shadowTintStrength: 0.4,
    });

    const tunicMat = createHeroToonMaterial({
      color: '#FFFFFF',
      map: tunicTex,
      rimColor: '#FFD88E',
      rimStrength: 0.5,
      rimPower: 2.3,
      shadowTint: '#0C3866',
      shadowTintStrength: 0.5,
      vertexColors: true,
    });
    const tunicSolidMat = createHeroToonMaterial({
      color: '#1E8CCB',
      rimColor: '#FFD88E',
      rimStrength: 0.48,
      rimPower: 2.3,
      shadowTint: '#0C3866',
      shadowTintStrength: 0.5,
      vertexColors: true,
    });
    const innerSleeveMat = createHeroToonMaterial({
      color: '#3F4B45',
      rimColor: '#98ADA2',
      rimStrength: 0.20,
      vertexColors: true,
    });
    const chainmailMat = createHeroToonMaterial({
      color: '#FFFFFF',
      map: chainmailTex,
      rimColor: '#B8C6D4',
      rimStrength: 0.28,
      vertexColors: true,
    });
    const whiteTrimMat = createHeroToonMaterial({
      color: '#F2F0E8',
      rimColor: '#FFFFFF',
      rimStrength: 0.22,
      vertexColors: true,
    });
    const trousersMat = createHeroToonMaterial({
      color: '#FFFFFF',
      map: trousersTex,
      rimColor: '#FFF2CE',
      rimStrength: 0.24,
      shadowTint: '#807148',
      shadowTintStrength: 0.30,
      vertexColors: true,
    });
    const scarfMat = createHeroToonMaterial({
      color: '#FFFFFF',
      map: scarfTex,
      rimColor: '#FFF0C8',
      rimStrength: 0.34,
      shadowTint: '#8E5A3A',
      shadowTintStrength: 0.38,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    // Dedicated un-skinned material for live Catmull-Rom scarf ribbons (avoids SkinnedMesh/Mesh program flips)
    const scarfRibbonMat = createHeroToonMaterial({
      color: '#FFFFFF',
      map: scarfTailTex,
      rimColor: '#FFF0C8',
      rimStrength: 0.34,
      shadowTint: '#8E5A3A',
      shadowTintStrength: 0.38,
      vertexColors: false,
    });
    const leatherMat = createHeroToonMaterial({
      color: '#E0C6B2',
      map: leatherTex,
      rimColor: '#F2C886',
      rimStrength: 0.24,
      shadowTint: '#3F2214',
      shadowTintStrength: 0.42,
      vertexColors: true,
    });
    const embossedLeatherMat = createHeroToonMaterial({
      color: '#E6D6C8',
      map: embossedLeatherTex,
      rimColor: '#F2C886',
      rimStrength: 0.26,
      shadowTint: '#3A2114',
      shadowTintStrength: 0.4,
      vertexColors: true,
    });
    const cuffMat = createHeroToonMaterial({
      color: '#F6CCA0',
      map: leatherTex,
      rimColor: '#FFDCA0',
      rimStrength: 0.36,
      shadowTint: '#7C4B24',
      shadowTintStrength: 0.28,
      vertexColors: true,
    });
    const darkLeatherMat = createHeroToonMaterial({
      color: '#342720',
      rimColor: '#8B7062',
      rimStrength: 0.16,
      vertexColors: true,
    });
    const gloveMat = createHeroToonMaterial({
      color: '#2F343A',
      rimColor: '#8C9AA8',
      rimStrength: 0.20,
      vertexColors: true,
    });
    const metalMat = createHeroToonMaterial({
      color: '#A8B6C2',
      rimColor: '#EFF7FF',
      rimStrength: 0.50,
    });
    // Brass: high-contrast warm sheen (bright lit face, deep umber shadow, hot rim).
    const goldMat = createHeroToonMaterial({
      color: '#E2B24A',
      rimColor: '#FFF2B0',
      rimStrength: 0.78,
      rimPower: 1.6,
      shadowTint: '#5E3510',
      shadowTintStrength: 0.68,
      hairSpecColor: '#FFF8D8',
      hairSpecStrength: 0.55,
    });

    // Dedicated un-skinned materials for swordGroup (prevents missing-color black grip & SkinnedMesh program flips!)
    const swordLeatherMat = createHeroToonMaterial({
      color: '#E0C6B2',
      map: leatherTex,
      rimColor: '#F5D2A6',
      rimStrength: 0.26,
      shadowTint: '#4D2B19',
      shadowTintStrength: 0.30,
      vertexColors: false,
    });
    const swordDarkLeatherMat = createHeroToonMaterial({
      color: '#342720',
      rimColor: '#8B7062',
      rimStrength: 0.16,
      vertexColors: false,
    });
    const swordGoldMat = createHeroToonMaterial({
      color: '#D9A944',
      rimColor: '#FFF5B8',
      rimStrength: 0.58,
      rimPower: 1.8,
      shadowTint: '#7A4C1A',
      shadowTintStrength: 0.5,
    });
    const swordGemMat = createHeroToonMaterial({
      color: '#5DF7E8',
      emissive: '#38E8D8',
      emissiveIntensity: 0.95,
      rimColor: '#D6FFFA',
      rimStrength: 0.55,
    });
    const swordOutlineMat = createHeroInkMaterial({
      color: '#3E281B',
      width: 0.0048,
      refDistance: 3.4,
      minScale: 0.36,
      maxScale: 2.30,
      depthBias: 0.0009,
    });
    applyHeroStudioInk(swordOutlineMat, this.studioUniforms, '#5A3A26', 0.72);

    this.compassCoreMat = createHeroToonMaterial({
      color: '#5DF7E8',
      emissive: '#38E8D8',
      emissiveIntensity: 0.95,
      rimColor: '#D6FFFA',
      rimStrength: 0.55,
    });
    this.bladeMat = createHeroToonMaterial({
      color: '#FFFFFF',
      map: bladeTex,
      emissive: '#28C8C4',
      emissiveIntensity: 0.28,
      rimColor: '#E0FFFD',
      rimStrength: 0.6,
    });
    this.bladeGlowMat = new THREE.MeshBasicMaterial({
      color: '#7CFDF4',
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    // Hero Studio portrait shading: gated by a uniform, so gameplay output and draw calls stay put.
    const studio = this.studioUniforms;
    for (const m of [skinMat, faceSkinMat, eyelidSkinMat]) applyHeroStudioShading(m, studio, 'skin');
    for (const m of [hairMat, hairDarkMat]) applyHeroStudioShading(m, studio, 'hair');
    applyHeroStudioShading(this.bladeMat, studio, 'steel');
    for (const m of [metalMat, goldMat, swordGoldMat]) applyHeroStudioShading(m, studio, 'metal');
    for (const m of [
      browMat, hairTieMat, tunicMat, tunicSolidMat, innerSleeveMat, chainmailMat, whiteTrimMat, trousersMat,
      scarfMat, scarfRibbonMat, leatherMat, embossedLeatherMat, cuffMat, darkLeatherMat, gloveMat,
      swordLeatherMat, swordDarkLeatherMat, earringMat,
    ]) {
      applyHeroStudioShading(m, studio, 'cloth');
    }
    this.irisMat = irisMat;
    this.irisStudioTex = createIrisCatchlightTexture();
    this.bladeStudioTex = createBladeRuneGlowTexture();
    this.ownedTextures.push(this.irisStudioTex, this.bladeStudioTex);

    this.hitTintMaterials.push(
      skinMat,
      faceSkinMat,
      eyelidSkinMat,
      hairMat,
      hairDarkMat,
      tunicMat,
      tunicSolidMat,
      innerSleeveMat,
      chainmailMat,
      whiteTrimMat,
      scarfMat,
      scarfRibbonMat,
      trousersMat,
      leatherMat,
      embossedLeatherMat,
      cuffMat,
      darkLeatherMat,
      gloveMat,
      swordLeatherMat,
      swordDarkLeatherMat,
    );

    // Clean, thinner, unbroken camera-distance-scaled BackSide ink outlines
    // Warm painterly chestnut-umber ink everywhere (BotW close-ups never read as vector black).
    const outlineDarkMat = createHeroInkMaterial({
      color: '#472D1E',
      width: 0.0048,
      refDistance: 3.4,
      minScale: 0.36,
      maxScale: 2.30,
      depthBias: 0.0009,
    });
    const outlineFaceMat = createHeroInkMaterial({
      color: '#523523',
      width: 0.0034,
      refDistance: 3.4,
      minScale: 0.34,
      maxScale: 2.10,
      depthBias: 0.0008,
    });
    const outlineHairMat = createHeroInkMaterial({
      color: '#5E3B1C',
      width: 0.0029,
      refDistance: 3.4,
      minScale: 0.35,
      maxScale: 2.18,
      depthBias: 0.0008,
    });
    // Hero Studio ink: delicate coloured chestnut / warm-brown linework, thinner than gameplay.
    applyHeroStudioInk(outlineDarkMat, this.studioUniforms, '#5C3B27', 0.7);
    applyHeroStudioInk(outlineFaceMat, this.studioUniforms, '#8A5538', 0.68);
    applyHeroStudioInk(outlineHairMat, this.studioUniforms, '#8C6026', 0.72);

    // ==================== 6.6-HEAD ANATOMICAL BONE HIERARCHY ====================
    const pelvis = new THREE.Group();
    pelvis.name = 'Pelvis';
    pelvis.position.set(0, 0.92, 0);
    bodyScale.add(pelvis);

    const spineLower = new THREE.Group();
    spineLower.name = 'SpineLower';
    spineLower.position.set(0, 0.07, 0);
    pelvis.add(spineLower);

    const spineUpper = new THREE.Group();
    spineUpper.name = 'SpineUpper';
    spineUpper.position.set(0, 0.17, 0);
    spineLower.add(spineUpper);

    const weaponSocketBack = new THREE.Group();
    weaponSocketBack.name = 'WeaponSocketBack';
    weaponSocketBack.position.set(0.02, 0.15, -0.145);
    weaponSocketBack.rotation.set(0.08, 0, -2.55);
    spineUpper.add(weaponSocketBack);

    const neck = new THREE.Group();
    neck.name = 'Neck';
    neck.position.set(0, 0.285, 0.005);
    spineUpper.add(neck);

    const head = new THREE.Group();
    head.name = 'Head';
    head.position.set(0, 0.084, 0.008);
    neck.add(head);

    const makeArmBones = (side: -1 | 1) => {
      const shoulder = new THREE.Group();
      shoulder.name = side > 0 ? 'ShoulderL' : 'ShoulderR';
      shoulder.position.set(side * 0.188, 0.225, 0);
      spineUpper.add(shoulder);

      const upperArm = new THREE.Group();
      upperArm.name = side > 0 ? 'UpperArmL' : 'UpperArmR';
      shoulder.add(upperArm);

      const forearm = new THREE.Group();
      forearm.name = side > 0 ? 'ForearmL' : 'ForearmR';
      forearm.position.set(0, -0.265, 0);
      upperArm.add(forearm);

      const hand = new THREE.Group();
      hand.name = side > 0 ? 'HandL' : 'HandR';
      hand.position.set(0, -0.235, 0);
      forearm.add(hand);

      return { shoulder, upperArm, forearm, hand };
    };

    const leftArm = makeArmBones(1);
    const rightArm = makeArmBones(-1);

    const weaponSocketHand = new THREE.Group();
    weaponSocketHand.name = 'WeaponSocketHand';
    weaponSocketHand.position.set(0, -0.064, 0.030);
    weaponSocketHand.rotation.set(Math.PI * 0.56, 0, 0);
    rightArm.hand.add(weaponSocketHand);

    const makeLegBones = (side: -1 | 1) => {
      const hip = new THREE.Group();
      hip.name = side > 0 ? 'HipL' : 'HipR';
      hip.position.set(side * 0.092, -0.04, 0);
      pelvis.add(hip);

      const shin = new THREE.Group();
      shin.name = side > 0 ? 'ShinL' : 'ShinR';
      shin.position.set(0, -0.40, 0);
      hip.add(shin);

      const foot = new THREE.Group();
      foot.name = side > 0 ? 'FootL' : 'FootR';
      foot.position.set(0, -0.40, 0);
      shin.add(foot);

      return { hip, shin, foot };
    };

    const leftLeg = makeLegBones(1);
    const rightLeg = makeLegBones(-1);

    // ==================== STAGE 1: HEAD & EXPRESSIVE 3D FACE ====================
    const { earL, earR, faceController } = buildHeroHeadAndFace(spineUpper, neck, head, {
      skinMat,
      faceSkinMat,
      eyelidSkinMat,
      irisMat,
      scleraMat,
      lashMat,
      browMat,
      lipLineMat,
      mouthInteriorMat,
      teethMat,
      earringMat,
      outlineFaceMat,
    }, gameplay);
    this.faceController = faceController;

    // ==================== STAGE 2: VOLUMETRIC CLUMPED HAIR ====================
    const { ahoge, ponytail } = buildHeroHair(head, {
      hairMat,
      hairDarkMat,
      hairTieMat,
      outlineHairMat,
    });

    // ==================== STAGE 3: STYLIZED GLOVED HANDS ====================
    const handMats = {
      gloveMat,
      leatherGuardMat: embossedLeatherMat,
      skinMat,
      outlineDarkMat,
    };
    buildHeroHand(1, leftArm.forearm, leftArm.hand, handMats);
    buildHeroHand(-1, rightArm.forearm, rightArm.hand, handMats);

    // ==================== STAGE 4: CONTINUOUS SMOOTH-SKINNED BODY ====================
    buildHeroBody(
      {
        pelvis,
        spineLower,
        spineUpper,
        neck,
        shoulderL: leftArm.shoulder,
        upperArmL: leftArm.upperArm,
        forearmL: leftArm.forearm,
        handL: leftArm.hand,
        shoulderR: rightArm.shoulder,
        upperArmR: rightArm.upperArm,
        forearmR: rightArm.forearm,
        handR: rightArm.hand,
        hipL: leftLeg.hip,
        shinL: leftLeg.shin,
        footL: leftLeg.foot,
        hipR: rightLeg.hip,
        shinR: rightLeg.shin,
        footR: rightLeg.foot,
      },
      {
        tunicMat,
        tunicSolidMat,
        innerSleeveMat,
        chainmailMat,
        trousersMat,
        whiteTrimMat,
        outlineDarkMat,
      },
    );

    // ==================== STAGE 5: LAYERED CHAMPION'S LEATHERS CLOTHING ====================
    const clothing = buildHeroClothing(
      {
        pelvis,
        spineUpper,
        shoulderL: leftArm.shoulder,
        upperArmL: leftArm.upperArm,
        forearmL: leftArm.forearm,
        forearmR: rightArm.forearm,
        shinL: leftLeg.shin,
        footL: leftLeg.foot,
        shinR: rightLeg.shin,
        footR: rightLeg.foot,
      },
      {
        tunicMat,
        chainmailMat,
        scarfMat,
        leatherMat,
        embossedLeatherMat,
        cuffMat,
        darkLeatherMat,
        metalMat,
        goldMat,
        compassCoreMat: this.compassCoreMat,
        swordLeatherMat,
        swordDarkLeatherMat,
        swordGoldMat,
        swordGemMat,
        swordOutlineMat,
        bladeMat: this.bladeMat,
        bladeGlowMat: this.bladeGlowMat,
        outlineDarkMat,
      },
      gameplay,
    );

    const {
      scarfCollar,
      scarfTailA,
      scarfTailB,
      tunicFlapFront,
      tunicFlapBack,
      tunicFlapL,
      tunicFlapR,
      compassPivot,
      swordGroup,
      swordBaseMarker,
      swordTipMarker,
    } = clothing;

    weaponSocketHand.add(swordGroup);
    this.scabbardPivot = spineUpper.getObjectByName('BackScabbard') ?? null;
    if (this.scabbardPivot) {
      this.scabbardBasePos.copy(this.scabbardPivot.position);
      this.scabbardBaseQuat.copy(this.scabbardPivot.quaternion);
    }
    weaponSocketBack.position.copy(clothing.scabbardSocket.position);
    weaponSocketBack.quaternion.copy(clothing.scabbardSocket.quaternion);

    this.scarfRibbonA = new ContinuousScarfRibbon(scarfRibbonMat, 0.118, scarfTailA.length, outlineDarkMat);
    this.scarfRibbonB = new ContinuousScarfRibbon(scarfRibbonMat, 0.078, scarfTailB.length, outlineDarkMat);
    this.joinedScarf = gameplay ? ContinuousScarfRibbon.combine(this.scarfRibbonA, this.scarfRibbonB) : null;
    if (this.joinedScarf) {
      const cloth = new THREE.Mesh(this.joinedScarf, scarfRibbonMat);
      cloth.castShadow = true;
      cloth.frustumCulled = false;
      const ink = new THREE.Mesh(this.joinedScarf, outlineDarkMat);
      ink.frustumCulled = false;
      ink.renderOrder = -1;
      this.root.add(cloth, ink);
    } else {
      for (const ribbon of [this.scarfRibbonA, this.scarfRibbonB]) {
        this.root.add(ribbon.mesh);
        if (ribbon.outlineMesh) this.root.add(ribbon.outlineMesh);
      }
    }

    // ==================== BATCHED SMOOTH-SKINNED MESH & DISTANCE-SCALED OUTLINES ====================
    // Attach smooth-normal distance-scaled outlines to un-skinned swordGroup & merge its static parts.
    if (!gameplay) {
      swordGroup.updateMatrixWorld(true);
      const swordOutlines: Array<{ parent: THREE.Object3D; hull: THREE.Mesh }> = [];
      swordGroup.traverse((node) => {
        if (node instanceof THREE.Mesh && node.userData.outline && node.parent) {
          const spec = node.userData.outline as OutlineSpec;
          const hullGeo = computeSmoothOutlineNormals(node.geometry);
          const hull = new THREE.Mesh(hullGeo, spec.material);
          hull.position.copy(node.position);
          hull.rotation.copy(node.rotation);
          hull.scale.copy(node.scale);
          hull.castShadow = false;
          hull.receiveShadow = false;
          hull.renderOrder = -1;
          swordOutlines.push({ parent: node.parent, hull });
        }
      });
      for (const { parent, hull } of swordOutlines) parent.add(hull);
      mergeBoneStaticMeshes(swordGroup);
    }

    // Bake all articulated body meshes under bodyScale into batched SkinnedMeshes sharing ONE Skeleton,
    // preserving smooth multi-bone skin weights across every joint AND generating matching skinned
    // smooth-normal distance-scaled outlines!
    this.root.updateMatrixWorld(true);
    const bodyMeshes: THREE.Mesh[] = [];
    const shouldSkipBatch = (obj: THREE.Object3D): boolean => {
      if (gameplay) return obj instanceof THREE.Mesh && obj.material === this.bladeGlowMat;
      for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
        if (cur === swordGroup || cur.userData?.noSkinBatch) return true;
      }
      return false;
    };
    bodyScale.traverse((node) => {
      if (node instanceof THREE.Mesh && !Array.isArray(node.material) && !shouldSkipBatch(node)) {
        bodyMeshes.push(node);
      }
    });

    const skinBones: THREE.Bone[] = [];
    const parentBoneIndex = new Map<THREE.Object3D, number>();
    const ensureBoneIdx = (owner: THREE.Object3D): number => {
      let idx = parentBoneIndex.get(owner);
      if (idx === undefined) {
        const bone = new THREE.Bone();
        owner.add(bone);
        bone.updateWorldMatrix(true, false);
        idx = skinBones.push(bone) - 1;
        parentBoneIndex.set(owner, idx);
      }
      return idx;
    };

    const skinBuckets = new Map<
      string,
      {
        material: THREE.Material;
        palette?: HeroToonPalette;
        hair: boolean;
        castShadow: boolean;
        receiveShadow: boolean;
        renderOrder: number;
        parts: THREE.BufferGeometry[];
        includeUv: boolean;
        includeColor: boolean;
      }
    >();

    const pushToBucket = (
      material: THREE.Material,
      castShadow: boolean,
      receiveShadow: boolean,
      renderOrder: number,
      bakedGeo: THREE.BufferGeometry,
    ): void => {
      const hair = material === hairMat || material === hairDarkMat;
      const family = gameplay ? (material.userData.inkOutline ? 'ink' : hair ? 'hair' : 'toon') : material.uuid;
      const key = `${family}|${material.side}|${castShadow ? 1 : 0}|${receiveShadow ? 1 : 0}|${renderOrder}`;
      let bucket = skinBuckets.get(key);
      if (!bucket) {
        const hasMap = 'map' in material && Boolean((material as THREE.MeshToonMaterial).map);
        const hasVCol = Boolean((material as THREE.MeshToonMaterial).vertexColors);
        bucket = {
          material,
          palette: gameplay && material instanceof THREE.MeshToonMaterial ? new HeroToonPalette() : undefined,
          hair,
          castShadow,
          receiveShadow,
          renderOrder,
          parts: [],
          includeUv: hasMap,
          includeColor: hasVCol,
        };
        skinBuckets.set(key, bucket);
      }
      if (gameplay) {
        this.paletteSources.add(material);
        if (bucket.palette) bucket.palette.add(material as THREE.MeshToonMaterial, bakedGeo);
        else bakeGameplayInk(material as THREE.MeshBasicMaterial, bakedGeo);
      }
      bucket.parts.push(bakedGeo);
    };

    for (const mesh of bodyMeshes) {
      const parentObj = mesh.parent!;
      const mat = mesh.material as THREE.Material;
      const hasMap = 'map' in mat && Boolean((mat as THREE.MeshToonMaterial).map);
      const hasVCol = Boolean((mat as THREE.MeshToonMaterial).vertexColors);
      const customRefs = mesh.geometry.userData?.skinBoneRefs as THREE.Object3D[] | undefined;

      const geo = normalizeForMerge(mesh.geometry, hasMap, hasVCol, Boolean(customRefs), gameplay);
      geo.applyMatrix4(mesh.matrixWorld);
      const vCount = geo.attributes.position.count;

      if (customRefs && geo.attributes.skinIndex && geo.attributes.skinWeight) {
        const globalMap = customRefs.map((ref) => ensureBoneIdx(ref));
        const srcIdx = geo.attributes.skinIndex;
        const remapped = new Uint16Array(vCount * 4);
        for (let i = 0; i < vCount; i++) {
          const base = i * 4;
          remapped[base + 0] = globalMap[srcIdx.getX(i)] ?? 0;
          remapped[base + 1] = globalMap[srcIdx.getY(i)] ?? 0;
          remapped[base + 2] = globalMap[srcIdx.getZ(i)] ?? 0;
          remapped[base + 3] = globalMap[srcIdx.getW(i)] ?? 0;
        }
        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(remapped, 4));
      } else {
        const boneIdx = ensureBoneIdx(parentObj);
        const skinIndices = new Uint16Array(vCount * 4);
        const skinWeights = new Float32Array(vCount * 4);
        for (let i = 0; i < vCount; i++) {
          skinIndices[i * 4] = boneIdx;
          skinWeights[i * 4] = 1;
        }
        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
        geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
      }

      pushToBucket(mat, mesh.castShadow, mesh.receiveShadow, mesh.renderOrder, geo);
      const outlineSpec = mesh.userData?.outline as OutlineSpec | undefined;
      if (outlineSpec) {
        const hullGeo = computeSmoothOutlineNormals(geo);
        pushToBucket(outlineSpec.material, false, false, -1, hullGeo);
      }

      parentObj.remove(mesh);
      mesh.geometry.dispose();
    }

    if (skinBones.length > 0) {
      const skeleton = new THREE.Skeleton(skinBones);
      this.bodySkeleton = skeleton;
      for (const bucket of skinBuckets.values()) {
        const normalizedParts = gameplay ? bucket.parts : bucket.parts.map((p) => {
          const n = normalizeForMerge(p, bucket.includeUv, bucket.includeColor, true);
          p.dispose();
          return n;
        });
        const merged = mergeGeometries(normalizedParts, false);
        for (const p of normalizedParts) p.dispose();
        if (!merged) continue;
        const surface = gameplay ? (bucket.palette?.material(bucket.hair) ?? createGameplayInk()) : bucket.material;
        const skinned = new THREE.SkinnedMesh(merged, surface);
        skinned.castShadow = bucket.castShadow;
        skinned.receiveShadow = bucket.receiveShadow;
        skinned.renderOrder = bucket.renderOrder;
        skinned.frustumCulled = false;
        this.root.add(skinned);
        skinned.bind(skeleton, new THREE.Matrix4());
      }
    }

    if (gameplay) this.faceController.enableSkinnedExpressions();
    this.bones = {
      root: this.root,
      bodyScale,
      pelvis,
      spineLower,
      spineUpper,
      neck,
      head,
      earL,
      earR,
      ponytail,
      ahoge,
      scarfCollar,
      scarfTailA,
      scarfTailB,
      tunicFlapFront,
      tunicFlapBack,
      tunicFlapL,
      tunicFlapR,
      compassPivot,
      shoulderL: leftArm.shoulder,
      upperArmL: leftArm.upperArm,
      forearmL: leftArm.forearm,
      handL: leftArm.hand,
      shoulderR: rightArm.shoulder,
      upperArmR: rightArm.upperArm,
      forearmR: rightArm.forearm,
      handR: rightArm.hand,
      weaponSocketHand,
      weaponSocketBack,
      swordGroup,
      swordTipMarker,
      swordBaseMarker,
      hipL: leftLeg.hip,
      shinL: leftLeg.shin,
      footL: leftLeg.foot,
      hipR: rightLeg.hip,
      shinR: rightLeg.shin,
      footR: rightLeg.foot,
    };
  }

  /**
   * Hero Studio only: switches on the authored portrait shading (anime-cel skin, angel-ring hair,
   * golden back rim, cyan blade bounce), live iris catchlights and the HDR rune-etched blade.
   */
  setStudioShading(enabled: boolean): void {
    const on = enabled ? 1 : 0;
    if (this.studioUniforms.uHeroStudio.value === on) return;
    this.studioUniforms.uHeroStudio.value = on;
    const iris = this.irisMat;
    if (enabled) {
      this.irisGameEmissive.copy(iris.emissive);
      this.irisGameEmissiveIntensity = iris.emissiveIntensity;
      iris.emissive.set('#FFFFFF');
      iris.emissiveIntensity = 1;
    } else {
      iris.emissive.copy(this.irisGameEmissive);
      iris.emissiveIntensity = this.irisGameEmissiveIntensity;
    }
    iris.emissiveMap = enabled ? this.irisStudioTex : null;
    iris.needsUpdate = true;
    this.bladeMat.emissiveMap = enabled ? this.bladeStudioTex : null;
    this.bladeMat.needsUpdate = true;
  }

  /**
   * Hero Studio only: per-frame studio light directions (world space) and the blade bounce source,
   * converted to view space for the portrait shading. Allocation-free.
   */
  updateStudioShading(camera: THREE.Camera, keyDirWorld: THREE.Vector3, rimDirWorld: THREE.Vector3): void {
    const u = this.studioUniforms;
    const view = camera.matrixWorldInverse;
    u.uStudioKeyDir.value.copy(keyDirWorld).transformDirection(view);
    u.uStudioRimDir.value.copy(rimDirWorld).transformDirection(view);
    // Bounce source: a third of the way up the blade, just off the flat facing the hero.
    const sword = this.bones.swordGroup;
    sword.updateWorldMatrix(true, false);
    this.studioTmp.set(0, 0.42, 0.03).applyMatrix4(sword.matrixWorld);
    u.uStudioBouncePos.value.copy(this.studioTmp).applyMatrix4(view);
  }

  /**
   * Drives real 3D eyelids, 3D eyeball gaze, 3D brows, and 3D expression mouth shapes.
   * `intensity` (0..1, Hero Studio portrait) knits the brows into a fierce, focused glare.
   */
  setFaceExpression(
    expression: HeroExpression,
    blinkAmount: number,
    gazeX: number,
    gazeY: number,
    intensity = 0,
  ): void {
    this.faceController.update(expression, blinkAmount, gazeX, gazeY, intensity);
  }

  /**
   * Portrait only (0 in gameplay): swings the empty back scabbard down and in behind the
   * shoulder blades so its throat no longer pokes out past the leading shoulder.
   */
  setScabbardTuck(weight: number): void {
    const pivot = this.scabbardPivot;
    const w = Math.min(1, Math.max(0, weight));
    if (!pivot || w === this.scabbardTuck) return;
    this.scabbardTuck = w;
    pivot.position.copy(this.scabbardBasePos);
    pivot.quaternion.copy(this.scabbardBaseQuat);
    if (w <= 0) return;
    // Drop the throat below the shoulder line, pull it toward the spine and flatter to the back.
    pivot.position.x += 0.06 * w;
    pivot.position.y -= 0.135 * w;
    pivot.position.z -= 0.012 * w;
    this.studioQuat.setFromEuler(this.studioEuler.set(0.1 * w, 0, -0.32 * w));
    pivot.quaternion.premultiply(this.studioQuat);
  }

  /** Updates both continuous Catmull-Rom cloth scarf ribbons from current bone transforms. */
  updateScarfRibbons(): void {
    // Only the two scarf chains are sampled here. The renderer updates the remaining rig.
    this.bones.scarfTailA[0].updateWorldMatrix(true, true);
    this.bones.scarfTailB[0].updateWorldMatrix(false, true);
    this.invRootMatrix.copy(this.root.matrixWorld).invert();
    this.scarfRibbonA.updateFromChain(this.bones.scarfTailA, this.invRootMatrix);
    this.scarfRibbonB.updateFromChain(this.bones.scarfTailB, this.invRootMatrix);
    if (this.joinedScarf) {
      this.joinedScarf.attributes.position.needsUpdate = true;
      this.joinedScarf.attributes.normal.needsUpdate = true;
    }
  }

  setSwordDrawn(drawn: boolean): void {
    if (this.swordDrawn === drawn) return;
    this.swordDrawn = drawn;
    const targetParent = drawn ? this.bones.weaponSocketHand : this.bones.weaponSocketBack;
    targetParent.add(this.bones.swordGroup);
    this.bones.swordGroup.position.set(0, 0, 0);
    this.bones.swordGroup.rotation.set(0, 0, 0);
  }

  isSwordDrawn(): boolean {
    return this.swordDrawn;
  }

  setEmissiveOverlay(colorHex: number, intensity: number): void {
    if (colorHex === this.overlayColor && intensity === this.overlayIntensity) return;
    this.overlayColor = colorHex;
    this.overlayIntensity = intensity;
    for (const mat of this.hitTintMaterials) {
      mat.emissive.setHex(colorHex);
      mat.emissiveIntensity = intensity;
    }
  }

  dispose(): void {
    if (this.joinedScarf) {
      this.scarfRibbonA.dispose();
      this.scarfRibbonB.dispose();
    }
    const geometries = new Set<THREE.BufferGeometry>();
    this.bodySkeleton?.dispose();
    this.bodySkeleton = null;
    for (const t of this.ownedTextures) t.dispose();
    const mats = this.paletteSources;
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        geometries.add(obj.geometry);
        if (Array.isArray(obj.material)) obj.material.forEach((m) => mats.add(m));
        else mats.add(obj.material);
      }
    });
    for (const g of geometries) g.dispose();
    for (const m of mats) m.dispose();
    mats.clear();
  }
}
