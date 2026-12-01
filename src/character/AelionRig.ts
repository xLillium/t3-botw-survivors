import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createBotwToonMaterial } from '../utils/toonMaterial';
import {
  createBladeTexture,
  createLeatherTexture,
  createScarfTexture,
  createTunicTexture,
  DynamicFaceCanvas,
} from './HeroTextures';

function createInflatedOutlineGeo(source: THREE.BufferGeometry, thickness: number): THREE.BufferGeometry {
  const geo = source.index ? source.toNonIndexed() : source.clone();
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const len = Math.hypot(nx, ny, nz) || 1;
    pos.setXYZ(
      i,
      pos.getX(i) + (nx / len) * thickness,
      pos.getY(i) + (ny / len) * thickness,
      pos.getZ(i) + (nz / len) * thickness,
    );
  }
  geo.deleteAttribute('uv');
  return geo;
}

function normalizeForMerge(geo: THREE.BufferGeometry, includeUv: boolean): THREE.BufferGeometry {
  const out = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!out.attributes.normal) out.computeVertexNormals();
  if (includeUv) {
    if (!out.attributes.uv) {
      out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(out.attributes.position.count * 2), 2));
    }
  } else if (out.attributes.uv) {
    out.deleteAttribute('uv');
  }
  // Strip any extra non-standard attributes so mergeGeometries never rejects a pair
  for (const name of Object.keys(out.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') {
      out.deleteAttribute(name);
    }
  }
  return out;
}

/**
 * Merges rigid direct Mesh children of a bone group by (material, castShadow, receiveShadow, renderOrder).
 * Preserves all nested child Groups/Object3Ds (articulated sub-bones, sockets, markers) untouched.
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
    const baked: THREE.BufferGeometry[] = [];
    for (const m of b.meshes) {
      m.updateMatrix();
      const g = normalizeForMerge(m.geometry, includeUv);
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
 * Continuous smooth cloth ribbon mesh driven by a multi-bone chain.
 * Eliminates blocky segmented boxes — produces silky, flowing BotW terracotta wind-scarf tails!
 */
export class ContinuousScarfRibbon {
  readonly mesh: THREE.Mesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly positions: Float32Array;
  private readonly subdivisions = 20;
  private readonly baseWidth: number;
  private readonly ctrlPoints: THREE.Vector3[] = [];
  private readonly curvePoints: THREE.Vector3[] = [];
  private readonly tmpPrev = new THREE.Vector3();
  private readonly tmpNext = new THREE.Vector3();
  private readonly tmpTan = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);

  constructor(material: THREE.Material, baseWidth: number, chainLen: number) {
    this.baseWidth = baseWidth;
    for (let i = 0; i < chainLen; i++) this.ctrlPoints.push(new THREE.Vector3());
    for (let i = 0; i <= this.subdivisions; i++) this.curvePoints.push(new THREE.Vector3());

    const vertCount = (this.subdivisions + 1) * 2;
    this.positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];

    for (let i = 0; i <= this.subdivisions; i++) {
      const v = i / this.subdivisions;
      uvs[i * 4 + 0] = 0;
      uvs[i * 4 + 1] = v;
      uvs[i * 4 + 2] = 1;
      uvs[i * 4 + 3] = v;
      if (i < this.subdivisions) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.geometry.setIndex(indices);

    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
  }

  /** Samples bone chain positions in `space` (usually rig.root local space) and rebuilds silky strip! */
  updateFromChain(bones: THREE.Object3D[], invRootMatrix: THREE.Matrix4): void {
    const n = bones.length;
    for (let i = 0; i < n; i++) {
      bones[i].getWorldPosition(this.ctrlPoints[i]).applyMatrix4(invRootMatrix);
    }

    // Zero-alloc inline Catmull-Rom spline sampling into pre-allocated curvePoints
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
      const dst = this.curvePoints[i];
      dst.set(
        0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
        0.5 * ((2 * p1.z) + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3),
      );
    }

    for (let i = 0; i <= this.subdivisions; i++) {
      const t = i / this.subdivisions;
      const p = this.curvePoints[i];
      this.tmpPrev.copy(this.curvePoints[Math.max(0, i - 1)]);
      this.tmpNext.copy(this.curvePoints[Math.min(this.subdivisions, i + 1)]);
      this.tmpTan.subVectors(this.tmpNext, this.tmpPrev);
      if (this.tmpTan.lengthSq() < 1e-6) this.tmpTan.set(0, 0, -1);
      else this.tmpTan.normalize();

      // Compute graceful ribbon width axis mostly horizontal, with subtle natural twist
      this.tmpSide.crossVectors(this.tmpTan, this.tmpUp);
      if (this.tmpSide.lengthSq() < 1e-4) this.tmpSide.set(1, 0, 0);
      else this.tmpSide.normalize();

      // Gentle flare through middle, elegant tapered swallowtail point at tip!
      const flare = 0.78 + Math.sin(t * Math.PI * 0.85) * 0.55;
      const tipTaper = t > 0.78 ? Math.max(0.08, 1 - ((t - 0.78) / 0.22) * 0.92) : 1;
      const halfW = this.baseWidth * 0.5 * flare * tipTaper;

      const idx = i * 6;
      this.positions[idx + 0] = p.x - this.tmpSide.x * halfW;
      this.positions[idx + 1] = p.y - this.tmpSide.y * halfW;
      this.positions[idx + 2] = p.z - this.tmpSide.z * halfW;

      this.positions[idx + 3] = p.x + this.tmpSide.x * halfW;
      this.positions[idx + 4] = p.y + this.tmpSide.y * halfW;
      this.positions[idx + 5] = p.z + this.tmpSide.z * halfW;
    }

    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.geometry.computeVertexNormals();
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
  ponytail: THREE.Group[]; // 3-segment bouncing ponytail
  ahoge: THREE.Group; // jaunty top hair tuft

  scarfCollar: THREE.Group;
  scarfTailA: THREE.Group[]; // 6-node invisible driver chain for continuous ribbon A
  scarfTailB: THREE.Group[]; // 6-node invisible driver chain for continuous ribbon B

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
  readonly faceCanvas: DynamicFaceCanvas;

  readonly scarfRibbonA: ContinuousScarfRibbon;
  readonly scarfRibbonB: ContinuousScarfRibbon;

  readonly compassCoreMat: THREE.MeshToonMaterial;
  readonly bladeMat: THREE.MeshToonMaterial;
  readonly bladeGlowMat: THREE.MeshBasicMaterial;
  readonly hitTintMaterials: THREE.MeshToonMaterial[] = [];

  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly invRootMatrix = new THREE.Matrix4();
  private bodySkeleton: THREE.Skeleton | null = null;
  private swordDrawn = true;

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'AelionRoot';

    const bodyScale = new THREE.Group();
    bodyScale.name = 'BodyScale';
    this.root.add(bodyScale);

    // Painterly procedural textures (reuse leatherTex with color tint on cuffs to stay lean on texture slots)
    const tunicTex = createTunicTexture();
    const leatherTex = createLeatherTexture('#7D5033', '#A26D47');
    const scarfTex = createScarfTexture();
    const bladeTex = createBladeTexture();
    this.faceCanvas = new DynamicFaceCanvas();
    this.ownedTextures.push(tunicTex, leatherTex, scarfTex, bladeTex);

    // Cohesive BotW cel-shaded materials
    const skinMat = createBotwToonMaterial({ color: '#F7CEA6', rimColor: '#FFF4D4', rimStrength: 0.25, soft: true });
    const faceMat = createBotwToonMaterial({
      color: '#FFFFFF',
      map: this.faceCanvas.texture,
      rimColor: '#FFF5D8',
      rimStrength: 0.22,
      soft: true,
    });
    const hairMat = createBotwToonMaterial({ color: '#DC9A3E', rimColor: '#FFF3B0', rimStrength: 0.44 });
    const hairDarkMat = createBotwToonMaterial({ color: '#BA7928', rimColor: '#FFE896', rimStrength: 0.34 });
    const tunicMat = createBotwToonMaterial({
      color: '#FFFFFF',
      map: tunicTex,
      rimColor: '#C5F6FF',
      rimStrength: 0.36,
    });
    const tunicSolidMat = createBotwToonMaterial({ color: '#278BB0', rimColor: '#BDF5FF', rimStrength: 0.34 });
    const undershirtMat = createBotwToonMaterial({ color: '#F5EBD6', rimColor: '#FFF8E2', rimStrength: 0.24 });
    const goldMat = createBotwToonMaterial({ color: '#ECC056', rimColor: '#FFF6BA', rimStrength: 0.48 });
    const scarfMat = createBotwToonMaterial({
      color: '#FFFFFF',
      map: scarfTex,
      rimColor: '#FFD6B8',
      rimStrength: 0.38,
      side: THREE.DoubleSide,
    });
    const trousersMat = createBotwToonMaterial({ color: '#396F79', rimColor: '#B8E8EE', rimStrength: 0.25 });
    const leatherMat = createBotwToonMaterial({
      color: '#D8C2B0',
      map: leatherTex,
      rimColor: '#F6D3A8',
      rimStrength: 0.26,
    });
    const cuffMat = createBotwToonMaterial({
      color: '#FFDCBA',
      map: leatherTex,
      rimColor: '#FFE2BA',
      rimStrength: 0.28,
    });
    const gloveMat = createBotwToonMaterial({ color: '#563623', rimColor: '#DFAF82', rimStrength: 0.2 });

    this.compassCoreMat = createBotwToonMaterial({
      color: '#5DF7E8',
      emissive: '#38E8D8',
      emissiveIntensity: 0.95,
      rimColor: '#D6FFFA',
      rimStrength: 0.55,
    });
    this.bladeMat = createBotwToonMaterial({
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

    this.hitTintMaterials.push(
      skinMat,
      hairMat,
      tunicMat,
      tunicSolidMat,
      undershirtMat,
      scarfMat,
      trousersMat,
      leatherMat,
      cuffMat,
    );

    // Shared BackSide ink outline materials (1 per palette -> merges cleanly per bone!)
    const outlineDarkMat = new THREE.MeshBasicMaterial({ color: '#2A1D16', side: THREE.BackSide });
    const outlineHairMat = new THREE.MeshBasicMaterial({ color: '#593616', side: THREE.BackSide });

    // Track pending outline specs so we attach them as sibling meshes after transforms are set,
    // allowing mergeBoneStaticMeshes() to collapse all outlines per bone into 1 draw call!
    const pendingOutlines: Array<{
      parent: THREE.Object3D;
      source: THREE.Mesh;
      thickness: number;
      mat: THREE.Material;
    }> = [];

    const addShadowMesh = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      outlineThickness = 0,
      receiveShadow = true,
      castShadow = true,
      outlineMat: THREE.Material = outlineDarkMat,
    ): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = castShadow;
      m.receiveShadow = receiveShadow;
      if (outlineThickness > 0) {
        pendingOutlines.push({ parent, source: m, thickness: outlineThickness, mat: outlineMat });
      }
      parent.add(m);
      return m;
    };

    // ==================== PELVIS (height 0.92m) ====================
    const pelvis = new THREE.Group();
    pelvis.name = 'Pelvis';
    pelvis.position.set(0, 0.92, 0);
    bodyScale.add(pelvis);

    const pelvisGeo = new THREE.CylinderGeometry(0.185, 0.195, 0.16, 16);
    addShadowMesh(pelvis, pelvisGeo, trousersMat, 0.012);

    // Leather Adventurer Belt + Gold Buckle
    const beltGeo = new THREE.CylinderGeometry(0.205, 0.214, 0.088, 18);
    const beltMesh = addShadowMesh(pelvis, beltGeo, leatherMat, 0.011);
    beltMesh.position.y = 0.05;

    const buckleGeo = new THREE.BoxGeometry(0.095, 0.078, 0.044);
    const buckleMesh = addShadowMesh(pelvis, buckleGeo, goldMat, 0, true, false);
    buckleMesh.position.set(0, 0.05, 0.206);

    // Secondary leather pouch on right hip
    const pouchGeo = new THREE.BoxGeometry(0.085, 0.11, 0.07);
    const pouchMesh = addShadowMesh(pelvis, pouchGeo, leatherMat, 0, true, false);
    pouchMesh.position.set(-0.215, -0.02, 0.04);
    pouchMesh.rotation.z = 0.15;

    // 4 Organic Curved Tunic Skirt Flaps (wider & gently wrapped so hips silhouette cleanly!)
    const makeFlap = (
      x: number,
      y: number,
      z: number,
      width: number,
      height: number,
      rotY: number,
      isFrontCream = false,
    ): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, z);
      pivot.rotation.y = rotY;
      pelvis.add(pivot);

      const panelGeo = new THREE.BoxGeometry(width, height, 0.032, 4, 5, 1);
      const pos = panelGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const py = pos.getY(i);
        const px = pos.getX(i);
        const t = (height * 0.5 - py) / height;
        pos.setX(i, px * (1 + t * 0.28));
        pos.setZ(i, pos.getZ(i) + t * 0.052 - (px * px) * 0.85);
      }
      panelGeo.computeVertexNormals();
      const mesh = addShadowMesh(pivot, panelGeo, isFrontCream ? undershirtMat : tunicMat, 0.009);
      mesh.position.set(0, -height * 0.5, 0);

      if (isFrontCream) {
        const trimGeo = new THREE.BoxGeometry(width * 1.24, 0.032, 0.038);
        const trim = addShadowMesh(pivot, trimGeo, goldMat, 0, true, false);
        trim.position.set(0, -height + 0.02, 0.046);
      }
      return pivot;
    };

    const tunicFlapFront = makeFlap(0, 0.02, 0.175, 0.17, 0.31, 0, true);
    const tunicFlapBack = makeFlap(0, 0.02, -0.175, 0.36, 0.35, Math.PI, false);
    const tunicFlapL = makeFlap(0.185, 0.02, 0.01, 0.31, 0.34, Math.PI * 0.5, false);
    const tunicFlapR = makeFlap(-0.185, 0.02, 0.01, 0.31, 0.34, -Math.PI * 0.5, false);

    // Glowing Turquoise Ancient Relic Compass hanging from left hip (+X)
    const compassPivot = new THREE.Group();
    compassPivot.name = 'RelicCompass';
    compassPivot.position.set(0.225, 0.03, 0.08);
    pelvis.add(compassPivot);

    const strapLoop = addShadowMesh(compassPivot, new THREE.CylinderGeometry(0.012, 0.012, 0.075, 8), leatherMat, 0, true, false);
    strapLoop.position.y = -0.035;

    const compassRing = addShadowMesh(compassPivot, new THREE.TorusGeometry(0.068, 0.016, 10, 18), goldMat, 0.007, true, false);
    compassRing.position.set(0, -0.125, 0);
    compassRing.rotation.y = Math.PI * 0.5;

    const compassDisc = addShadowMesh(compassPivot, new THREE.OctahedronGeometry(0.056, 1), this.compassCoreMat, 0, false, false);
    compassDisc.position.set(0, -0.125, 0);
    compassDisc.scale.set(0.45, 1.0, 1.0);

    // ==================== SPINE LOWER & UPPER (SMOOTH SCULPTED LATHE TORSO!) ====================
    const spineLower = new THREE.Group();
    spineLower.name = 'SpineLower';
    spineLower.position.set(0, 0.07, 0);
    pelvis.add(spineLower);

    // Smoothly tapered waist core bridging seamlessly into upper chest
    const waistGeo = new THREE.CylinderGeometry(0.195, 0.185, 0.21, 16);
    waistGeo.scale(1.04, 1, 0.84);
    const waistMesh = addShadowMesh(spineLower, waistGeo, tunicSolidMat, 0.011);
    waistMesh.position.y = 0.105;

    const spineUpper = new THREE.Group();
    spineUpper.name = 'SpineUpper';
    spineUpper.position.set(0, 0.19, 0);
    spineLower.add(spineUpper);

    // Sculpted organic Lathe chest (curved shoulder slope, tapered athletic ribcage — zero blocky step!)
    const torsoPts = [
      new THREE.Vector2(0.188, 0.0),
      new THREE.Vector2(0.205, 0.08),
      new THREE.Vector2(0.224, 0.18),
      new THREE.Vector2(0.222, 0.255),
      new THREE.Vector2(0.175, 0.295),
      new THREE.Vector2(0.095, 0.31),
    ];
    const chestGeo = new THREE.LatheGeometry(torsoPts, 18);
    chestGeo.scale(1.08, 1.0, 0.82);
    addShadowMesh(spineUpper, chestGeo, tunicMat, 0.012);

    // Cream undershirt front V-placket with subtle gold edge
    const placketGeo = new THREE.CylinderGeometry(0.082, 0.058, 0.27, 10);
    placketGeo.scale(1.0, 1.0, 0.34);
    const placket = addShadowMesh(spineUpper, placketGeo, undershirtMat, 0, true, false);
    placket.position.set(0, 0.14, 0.155);

    // Diagonal leather cross-chest baldric strap
    const baldricGeo = new THREE.BoxGeometry(0.056, 0.46, 0.03);
    const baldricFront = addShadowMesh(spineUpper, baldricGeo, leatherMat, 0, true, false);
    baldricFront.position.set(0.0, 0.11, 0.175);
    baldricFront.rotation.z = -0.56;

    const baldricBack = addShadowMesh(spineUpper, baldricGeo, leatherMat, 0, true, false);
    baldricBack.position.set(0.0, 0.11, -0.175);
    baldricBack.rotation.z = 0.56;

    const clasp = addShadowMesh(spineUpper, new THREE.OctahedronGeometry(0.032, 0), goldMat, 0, true, false);
    clasp.position.set(0.06, 0.185, 0.19);
    clasp.scale.set(1, 1, 0.4);

    // Back weapon socket (diagonal BotW sword carry)
    const weaponSocketBack = new THREE.Group();
    weaponSocketBack.name = 'WeaponSocketBack';
    weaponSocketBack.position.set(0.02, 0.16, -0.225);
    weaponSocketBack.rotation.set(0.08, 0, -2.55);
    spineUpper.add(weaponSocketBack);

    // ==================== NECK & EXPRESSIVE FACE HEAD ====================
    const neck = new THREE.Group();
    neck.name = 'Neck';
    neck.position.set(0, 0.30, 0.01);
    spineUpper.add(neck);

    const neckMesh = addShadowMesh(neck, new THREE.CylinderGeometry(0.068, 0.08, 0.11, 12), skinMat, 0, false);
    neckMesh.position.y = 0.04;

    const head = new THREE.Group();
    head.name = 'Head';
    head.position.set(0, 0.105, 0.01);
    neck.add(head);

    // Stylized sculpted anime-adventure head (receiveShadow = false to eliminate shadow acne on face!)
    const headGeo = new THREE.SphereGeometry(0.208, 32, 24);
    const hPos = headGeo.attributes.position;
    for (let i = 0; i < hPos.count; i++) {
      let hx = hPos.getX(i);
      let hy = hPos.getY(i);
      let hz = hPos.getZ(i);
      if (hy < 0) {
        const chinT = Math.min(1, -hy / 0.208);
        hx *= 1 - chinT * 0.23;
        if (hz > 0) hz *= 1 - chinT * 0.04;
        else hz *= 1 - chinT * 0.22;
      }
      hy *= 1.07;
      hPos.setXYZ(i, hx, hy, hz);
    }
    headGeo.computeVertexNormals();

    const headMesh = addShadowMesh(head, headGeo, faceMat, 0.013, false);
    headMesh.position.y = 0.175;
    headMesh.rotation.y = -Math.PI * 0.5;

    // Pointed Hylian Adventurer Ears
    const makeEar = (side: -1 | 1): THREE.Group => {
      const earGroup = new THREE.Group();
      earGroup.position.set(side * 0.195, 0.155, -0.01);
      head.add(earGroup);

      const earGeo = new THREE.ConeGeometry(0.044, 0.175, 8);
      earGeo.scale(0.55, 1.0, 0.8);
      const earMesh = addShadowMesh(earGroup, earGeo, skinMat, 0.008, false, false);
      earMesh.position.set(side * 0.065, 0.025, -0.02);
      earMesh.rotation.z = -side * 1.18;
      earMesh.rotation.y = -side * 0.35;
      return earGroup;
    };
    const earL = makeEar(1);
    const earR = makeEar(-1);

    // ==================== SCULPTED SWEPT BOTW HAIR (OPEN FOREHEAD, EYES 100% VISIBLE!) ====================
    const hairGroup = new THREE.Group();
    hairGroup.position.set(0, 0.175, 0);
    head.add(hairGroup);

    // Hair cap sits high & tilted back slightly so forehead, brows, and big amber eyes shine clearly!
    const crownGeo = new THREE.SphereGeometry(0.226, 22, 16, 0, Math.PI * 2, 0, Math.PI * 0.48);
    crownGeo.scale(1.04, 1.08, 1.06);
    const crownMesh = addShadowMesh(hairGroup, crownGeo, hairMat, 0.012, false, true);
    crownMesh.position.set(0, 0.055, -0.032);
    crownMesh.rotation.x = -0.34;

    // Back skull hair volume covering nape smoothly
    const backCapGeo = new THREE.SphereGeometry(0.218, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.62);
    const backCap = addShadowMesh(hairGroup, backCapGeo, hairMat, 0.011, false, true);
    backCap.position.set(0, 0.01, -0.055);
    backCap.rotation.x = -1.12;

    const makeHairLock = (
      parent: THREE.Object3D,
      length: number,
      width: number,
      thickness: number,
      curve: number,
      mat: THREE.Material,
    ): THREE.Mesh => {
      // Flip ConeGeometry via rotateX(PI) so triangle winding & outward normals stay 100% valid!
      const geo = new THREE.ConeGeometry(1, 1, 8, 5);
      geo.rotateX(Math.PI);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        // After rotateX(PI), base is at y = +0.5 and tip is at y = -0.5 -> map t: 0 at base, 1 at tip
        const t = 0.5 - p.getY(i);
        const px = p.getX(i) * width * (1 - t * 0.14);
        const pz = p.getZ(i) * thickness * (1 - t * 0.25);
        const py = -t * length;
        const bend = Math.sin(t * Math.PI * 0.85) * curve;
        p.setXYZ(i, px, py, pz + bend);
      }
      geo.computeVertexNormals();
      // Subtle warm dark-gold outline on properly wound hair locks (merged per bone!)
      return addShadowMesh(parent, geo, mat, 0.005, false, false, outlineHairMat);
    };

    // Parted Link-inspired BotW hero bangs: lush golden-chestnut fringe sweeping down to graze brows!
    const bangSpecs: Array<[number, number, number, number, number, number, number, number, number]> = [
      // Lush swept center-right & center-left fringe locks framing forehead gracefully
      [-0.036, 0.212, 0.168, -0.16, -0.08, -0.22, 0.165, 0.068, 0.042],
      [0.044, 0.212, 0.166, -0.16, 0.08, 0.30, 0.155, 0.064, 0.042],
      // Flanking diagonal temple bangs framing outer brows
      [-0.108, 0.205, 0.145, -0.14, -0.26, -0.40, 0.185, 0.066, 0.040],
      [0.114, 0.205, 0.145, -0.14, 0.26, 0.40, 0.185, 0.066, 0.040],
      // Iconic Link-style long sideburns framing cheeks outside the eyes
      [-0.185, 0.145, 0.088, 0.04, -0.35, -0.18, 0.245, 0.052, 0.032],
      [0.185, 0.145, 0.088, 0.04, 0.35, 0.18, 0.245, 0.052, 0.032],
      // Windswept crown side spikes giving unmistakable anime-adventure silhouette!
      [-0.175, 0.205, -0.02, -0.2, -0.45, -0.92, 0.21, 0.064, 0.035],
      [0.175, 0.205, -0.02, -0.2, 0.45, 0.92, 0.21, 0.064, 0.035],
      [-0.14, 0.23, -0.10, -0.12, -0.35, -0.68, 0.19, 0.058, 0.03],
      [0.14, 0.23, -0.10, -0.12, 0.35, 0.68, 0.19, 0.058, 0.03],
      // Back crown layers
      [-0.11, 0.16, -0.17, 0.28, -0.4, -0.26, 0.22, 0.072, -0.04],
      [0.11, 0.16, -0.17, 0.28, 0.4, 0.26, 0.22, 0.072, -0.04],
      [0.0, 0.17, -0.20, 0.32, 0.0, 0.0, 0.23, 0.08, -0.045],
    ];
    for (let i = 0; i < bangSpecs.length; i++) {
      const [x, y, z, rx, ry, rz, len, width, curve] = bangSpecs[i];
      const lock = makeHairLock(hairGroup, len, width, width * 0.52, curve, i % 3 === 0 ? hairDarkMat : hairMat);
      lock.position.set(x, y, z);
      lock.rotation.set(rx, ry, rz);
    }

    // Jaunty top ahoge / cowlick tuft
    const ahoge = new THREE.Group();
    ahoge.position.set(-0.02, 0.255, 0.03);
    hairGroup.add(ahoge);
    const ahogeLock = makeHairLock(ahoge, 0.14, 0.04, 0.026, 0.05, hairMat);
    ahogeLock.rotation.set(-2.3, 0.2, -0.45);

    // 3-Segment Sculpted Smooth Overlapping Ponytail (with glowing turquoise tie!)
    const ponytail: THREE.Group[] = [];
    const ponyTie = addShadowMesh(hairGroup, new THREE.TorusGeometry(0.046, 0.015, 8, 14), this.compassCoreMat, 0, false, false);
    ponyTie.position.set(0, -0.025, -0.22);
    ponyTie.rotation.x = Math.PI * 0.35;

    let ponyParent: THREE.Object3D = hairGroup;
    const ponySpecs = [
      { rx: 0.054, len: 0.125 },
      { rx: 0.050, len: 0.115 },
      { rx: 0.036, len: 0.125 },
    ];
    for (let i = 0; i < 3; i++) {
      const seg = new THREE.Group();
      if (i === 0) seg.position.set(0, -0.03, -0.225);
      else seg.position.set(0, -ponySpecs[i - 1].len * 0.72, -0.025);
      ponyParent.add(seg);

      const geo =
        i === 2
          ? new THREE.ConeGeometry(ponySpecs[i].rx, ponySpecs[i].len, 10)
          : new THREE.SphereGeometry(ponySpecs[i].rx, 10, 10);
      if (i === 2) {
        geo.rotateX(Math.PI);
      } else {
        geo.scale(1.0, 1.38, 0.92);
      }
      const mesh = addShadowMesh(seg, geo, i === 1 ? hairDarkMat : hairMat, 0.008, false, false);
      mesh.position.set(0, -ponySpecs[i].len * 0.42, -0.01);
      ponytail.push(seg);
      ponyParent = seg;
    }

    // ==================== TERRACOTTA WIND-SCARF & SILKY CONTINUOUS RIBBON TAILS ====================
    const scarfCollar = new THREE.Group();
    scarfCollar.name = 'ScarfCollar';
    scarfCollar.position.set(0, 0.29, 0.005);
    spineUpper.add(scarfCollar);

    const collarMain = addShadowMesh(scarfCollar, new THREE.TorusGeometry(0.158, 0.068, 14, 24), scarfMat, 0.011);
    collarMain.rotation.x = Math.PI * 0.5 + 0.14;
    collarMain.scale.set(1.06, 1.0, 0.88);

    const collarUpper = addShadowMesh(scarfCollar, new THREE.TorusGeometry(0.142, 0.05, 12, 22), scarfMat, 0, true, false);
    collarUpper.position.set(0, 0.042, 0.015);
    collarUpper.rotation.x = Math.PI * 0.5 - 0.1;
    collarUpper.scale.set(1.02, 0.96, 0.82);

    const knot = addShadowMesh(scarfCollar, new THREE.SphereGeometry(0.072, 12, 10), scarfMat, 0, true, false);
    knot.position.set(-0.07, -0.01, -0.155);
    knot.scale.set(1.15, 0.9, 0.85);

    // Invisible bone chains driving two silky continuous Catmull-Rom ribbon meshes!
    const buildScarfChain = (offsetX: number, offsetY: number, segLength: number): THREE.Group[] => {
      const chain: THREE.Group[] = [];
      let parent: THREE.Object3D = scarfCollar;
      for (let i = 0; i < 6; i++) {
        const seg = new THREE.Group();
        if (i === 0) seg.position.set(offsetX, offsetY, -0.165);
        else seg.position.set(0, 0, -segLength);
        parent.add(seg);
        chain.push(seg);
        parent = seg;
      }
      return chain;
    };

    const scarfTailA = buildScarfChain(-0.06, 0.01, 0.165);
    const scarfTailB = buildScarfChain(-0.115, -0.025, 0.135);

    this.scarfRibbonA = new ContinuousScarfRibbon(scarfMat, 0.125, scarfTailA.length);
    this.scarfRibbonB = new ContinuousScarfRibbon(scarfMat, 0.098, scarfTailB.length);
    this.root.add(this.scarfRibbonA.mesh);
    this.root.add(this.scarfRibbonB.mesh);

    // ==================== ARMS & HANDS (ROUNDED DELTOID SHOULDERS!) ====================
    const buildArm = (side: -1 | 1) => {
      const shoulder = new THREE.Group();
      shoulder.name = side > 0 ? 'ShoulderL' : 'ShoulderR';
      shoulder.position.set(side * 0.242, 0.23, 0.0);
      spineUpper.add(shoulder);

      const upperArm = new THREE.Group();
      upperArm.name = side > 0 ? 'UpperArmL' : 'UpperArmR';
      shoulder.add(upperArm);

      // Rounded organic shoulder deltoid cap (eliminates flat blocky cylinder top!)
      const deltoid = addShadowMesh(upperArm, new THREE.SphereGeometry(0.086, 14, 12), tunicSolidMat, 0.010);
      deltoid.position.set(0, -0.01, 0);
      deltoid.scale.set(0.96, 1.05, 0.94);

      // Cerulean short tunic sleeve with gold cuff band
      const sleeveGeo = new THREE.CylinderGeometry(0.080, 0.086, 0.165, 14);
      const sleeveMesh = addShadowMesh(upperArm, sleeveGeo, tunicSolidMat, 0.010);
      sleeveMesh.position.y = -0.095;

      const sleeveTrim = addShadowMesh(upperArm, new THREE.CylinderGeometry(0.088, 0.089, 0.026, 14), goldMat, 0, true, false);
      sleeveTrim.position.y = -0.175;

      // Cream linen inner sleeve
      const linenUpper = addShadowMesh(upperArm, new THREE.CylinderGeometry(0.064, 0.060, 0.135, 12), undershirtMat, 0, true, false);
      linenUpper.position.y = -0.225;

      // Elbow / Forearm pivot
      const forearm = new THREE.Group();
      forearm.name = side > 0 ? 'ForearmL' : 'ForearmR';
      forearm.position.set(0, -0.285, 0);
      upperArm.add(forearm);

      // Soft rounded elbow joint bridge
      addShadowMesh(forearm, new THREE.SphereGeometry(0.062, 10, 10), undershirtMat, 0, true, false);

      // Sculpted leather archer bracer
      const bracerGeo = new THREE.CylinderGeometry(0.065, 0.052, 0.22, 14);
      const bracer = addShadowMesh(forearm, bracerGeo, leatherMat, 0.009);
      bracer.position.y = -0.115;

      const bracerBand = addShadowMesh(forearm, new THREE.CylinderGeometry(0.067, 0.066, 0.022, 14), goldMat, 0, true, false);
      bracerBand.position.y = -0.03;

      // Wrist / Hand
      const hand = new THREE.Group();
      hand.name = side > 0 ? 'HandL' : 'HandR';
      hand.position.set(0, -0.24, 0);
      forearm.add(hand);

      const palm = addShadowMesh(hand, new THREE.BoxGeometry(0.062, 0.08, 0.072), gloveMat, 0.008, true, false);
      palm.position.set(0, -0.038, 0.006);

      const fingers = addShadowMesh(hand, new THREE.BoxGeometry(0.056, 0.044, 0.056), skinMat, 0, true, false);
      fingers.position.set(0, -0.088, 0.014);

      const thumb = addShadowMesh(hand, new THREE.BoxGeometry(0.028, 0.048, 0.03), gloveMat, 0, true, false);
      thumb.position.set(-side * 0.036, -0.042, 0.032);
      thumb.rotation.z = side * 0.45;

      return { shoulder, upperArm, forearm, hand };
    };

    const leftArm = buildArm(1);
    const rightArm = buildArm(-1);

    // Right hand weapon socket — ergonomic natural blade grip angle!
    const weaponSocketHand = new THREE.Group();
    weaponSocketHand.name = 'WeaponSocketHand';
    weaponSocketHand.position.set(0, -0.072, 0.035);
    weaponSocketHand.rotation.set(Math.PI * 0.56, 0, 0);
    rightArm.hand.add(weaponSocketHand);

    // ==================== RUNIC WIND-BLADE ====================
    const swordGroup = new THREE.Group();
    swordGroup.name = 'RunicWindBlade';

    const hilt = addShadowMesh(swordGroup, new THREE.CylinderGeometry(0.024, 0.022, 0.24, 10), leatherMat, 0, true, false);
    hilt.position.y = -0.02;

    const pommel = addShadowMesh(swordGroup, new THREE.OctahedronGeometry(0.042, 0), this.compassCoreMat, 0, false, false);
    pommel.position.y = -0.155;
    pommel.scale.set(0.85, 1.2, 0.85);

    const guardCenter = addShadowMesh(swordGroup, new THREE.BoxGeometry(0.24, 0.052, 0.055), goldMat, 0.007, true, false);
    guardCenter.position.y = 0.115;
    const guardWingL = addShadowMesh(swordGroup, new THREE.ConeGeometry(0.036, 0.13, 6), goldMat, 0, true, false);
    guardWingL.position.set(0.145, 0.14, 0);
    guardWingL.rotation.z = -1.2;
    const guardWingR = addShadowMesh(swordGroup, new THREE.ConeGeometry(0.036, 0.13, 6), goldMat, 0, true, false);
    guardWingR.position.set(-0.145, 0.14, 0);
    guardWingR.rotation.z = 1.2;

    const guardGem = addShadowMesh(swordGroup, new THREE.OctahedronGeometry(0.038, 0), this.compassCoreMat, 0, false, false);
    guardGem.position.set(0, 0.125, 0);
    guardGem.scale.set(0.85, 1.15, 0.85);

    const bladeLen = 0.96;
    const bladeGeo = new THREE.BoxGeometry(0.095, bladeLen, 0.026, 2, 8, 1);
    const bPos = bladeGeo.attributes.position;
    for (let i = 0; i < bPos.count; i++) {
      const y = bPos.getY(i);
      const t = (y + bladeLen * 0.5) / bladeLen;
      let x = bPos.getX(i);
      let z = bPos.getZ(i);
      const widthScale = t > 0.78 ? Math.max(0.04, 1 - ((t - 0.78) / 0.22) * 0.96) : 1 - t * 0.16;
      const edgeFactor = Math.abs(x) > 0.01 ? 0.22 : 1.0;
      x *= widthScale;
      z *= edgeFactor * (1 - t * 0.35);
      bPos.setXYZ(i, x, y, z);
    }
    bladeGeo.computeVertexNormals();
    const bladeMesh = addShadowMesh(swordGroup, bladeGeo, this.bladeMat, 0.007);
    bladeMesh.position.y = 0.14 + bladeLen * 0.5;

    const auraGeo = new THREE.PlaneGeometry(0.22, bladeLen * 1.04);
    const auraMesh = new THREE.Mesh(auraGeo, this.bladeGlowMat);
    auraMesh.position.y = 0.14 + bladeLen * 0.52;
    swordGroup.add(auraMesh);

    const swordBaseMarker = new THREE.Object3D();
    swordBaseMarker.position.set(0, 0.24, 0);
    swordGroup.add(swordBaseMarker);

    const swordTipMarker = new THREE.Object3D();
    swordTipMarker.position.set(0, 0.14 + bladeLen, 0);
    swordGroup.add(swordTipMarker);

    weaponSocketHand.add(swordGroup);

    // ==================== LEGS & CUFFED ADVENTURER BOOTS ====================
    const buildLeg = (side: -1 | 1) => {
      const hip = new THREE.Group();
      hip.name = side > 0 ? 'HipL' : 'HipR';
      hip.position.set(side * 0.115, -0.04, 0);
      pelvis.add(hip);

      const thighGeo = new THREE.CylinderGeometry(0.092, 0.072, 0.42, 14);
      const thigh = addShadowMesh(hip, thighGeo, trousersMat, 0.010);
      thigh.position.y = -0.21;

      const shin = new THREE.Group();
      shin.name = side > 0 ? 'ShinL' : 'ShinR';
      shin.position.set(0, -0.41, 0);
      hip.add(shin);

      // Rounded knee cap bridge
      addShadowMesh(shin, new THREE.SphereGeometry(0.074, 10, 10), trousersMat, 0, true, false);

      const cuffGeo = new THREE.CylinderGeometry(0.088, 0.076, 0.12, 14);
      const cuff = addShadowMesh(shin, cuffGeo, cuffMat, 0.009, true, false);
      cuff.position.y = -0.09;

      const shaftGeo = new THREE.CylinderGeometry(0.068, 0.060, 0.25, 14);
      const shaft = addShadowMesh(shin, shaftGeo, leatherMat, 0.009);
      shaft.position.y = -0.255;

      const foot = new THREE.Group();
      foot.name = side > 0 ? 'FootL' : 'FootR';
      foot.position.set(0, -0.39, 0);
      shin.add(foot);

      const bootBody = addShadowMesh(foot, new THREE.BoxGeometry(0.115, 0.078, 0.215), leatherMat, 0.008);
      bootBody.position.set(0, -0.036, 0.048);

      const toeCap = addShadowMesh(foot, new THREE.SphereGeometry(0.058, 12, 10), leatherMat, 0, true, false);
      toeCap.position.set(0, -0.042, 0.145);
      toeCap.scale.set(0.98, 0.66, 1.15);

      const sole = addShadowMesh(foot, new THREE.BoxGeometry(0.122, 0.024, 0.245), gloveMat, 0, true, false);
      sole.position.set(0, -0.068, 0.062);

      return { hip, shin, foot };
    };

    const leftLeg = buildLeg(1);
    const rightLeg = buildLeg(-1);

    // Emit pre-inflated BackSide ink outlines as direct sibling meshes on each bone,
    // then merge rigid same-material static meshes per bone to slash hero draw calls!
    for (const spec of pendingOutlines) {
      const outlineGeo = createInflatedOutlineGeo(spec.source.geometry, spec.thickness);
      const outlineMesh = new THREE.Mesh(outlineGeo, spec.mat);
      outlineMesh.position.copy(spec.source.position);
      outlineMesh.rotation.copy(spec.source.rotation);
      outlineMesh.scale.copy(spec.source.scale);
      outlineMesh.castShadow = false;
      outlineMesh.receiveShadow = false;
      outlineMesh.renderOrder = -1;
      spec.parent.add(outlineMesh);
    }

    const staticBones: THREE.Object3D[] = [
      pelvis,
      spineUpper,
      hairGroup,
      scarfCollar,
      compassPivot,
      leftArm.upperArm,
      leftArm.forearm,
      leftArm.hand,
      rightArm.upperArm,
      rightArm.forearm,
      rightArm.hand,
      swordGroup,
      leftLeg.shin,
      leftLeg.foot,
      rightLeg.shin,
      rightLeg.foot,
    ];
    for (const bone of staticBones) {
      mergeBoneStaticMeshes(bone);
    }

    // Batch all articulated body meshes across bones into rigid-weighted SkinnedMeshes
    // (grouped by material & shadow flags). Keeps the exact bone hierarchy for AelionAnimator
    // while slashing hero draw calls from ~140 down to ~22 (main + shadow passes combined)!
    // SwordGroup stays un-skinned so setSwordDrawn() can reparent between hand and back sockets,
    // and scarfRibbonA/B stay live Catmull-Rom meshes on root.
    this.root.updateMatrixWorld(true);
    const bodyMeshes: THREE.Mesh[] = [];
    const isUnderSword = (obj: THREE.Object3D): boolean => {
      for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
        if (cur === swordGroup) return true;
      }
      return false;
    };
    bodyScale.traverse((node) => {
      if (node instanceof THREE.Mesh && !Array.isArray(node.material) && !isUnderSword(node)) {
        bodyMeshes.push(node);
      }
    });

    const skinBones: THREE.Bone[] = [];
    const parentBoneIndex = new Map<THREE.Object3D, number>();
    const skinBuckets = new Map<
      string,
      { source: THREE.Mesh; parts: THREE.BufferGeometry[]; includeUv: boolean }
    >();

    for (const mesh of bodyMeshes) {
      const parentObj = mesh.parent!;
      let boneIdx = parentBoneIndex.get(parentObj);
      if (boneIdx === undefined) {
        const bone = new THREE.Bone();
        parentObj.add(bone);
        bone.updateWorldMatrix(true, false);
        boneIdx = skinBones.push(bone) - 1;
        parentBoneIndex.set(parentObj, boneIdx);
      }
      const mat = mesh.material as THREE.Material;
      const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
      let bucket = skinBuckets.get(key);
      if (!bucket) {
        const hasMap = 'map' in mat && Boolean((mat as THREE.MeshToonMaterial).map);
        bucket = { source: mesh, parts: [], includeUv: hasMap };
        skinBuckets.set(key, bucket);
      }
      const geo = normalizeForMerge(mesh.geometry, bucket.includeUv);
      geo.applyMatrix4(mesh.matrixWorld);
      const vCount = geo.attributes.position.count;
      const skinIndices = new Uint16Array(vCount * 4);
      const skinWeights = new Float32Array(vCount * 4);
      for (let i = 0; i < vCount; i++) {
        skinIndices[i * 4] = boneIdx;
        skinWeights[i * 4] = 1;
      }
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
      geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
      bucket.parts.push(geo);

      parentObj.remove(mesh);
      mesh.geometry.dispose();
    }

    if (skinBones.length > 0) {
      const skeleton = new THREE.Skeleton(skinBones);
      this.bodySkeleton = skeleton;
      for (const bucket of skinBuckets.values()) {
        const merged = mergeGeometries(bucket.parts, false);
        for (const p of bucket.parts) p.dispose();
        if (!merged) continue;
        const skinned = new THREE.SkinnedMesh(merged, bucket.source.material);
        skinned.castShadow = bucket.source.castShadow;
        skinned.receiveShadow = bucket.source.receiveShadow;
        skinned.renderOrder = bucket.source.renderOrder;
        skinned.frustumCulled = false;
        this.root.add(skinned);
        skinned.bind(skeleton, new THREE.Matrix4());
      }
    }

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

  /** Updates both continuous Catmull-Rom cloth scarf ribbons from current bone transforms! */
  updateScarfRibbons(): void {
    this.root.updateMatrixWorld(true);
    this.invRootMatrix.copy(this.root.matrixWorld).invert();
    this.scarfRibbonA.updateFromChain(this.bones.scarfTailA, this.invRootMatrix);
    this.scarfRibbonB.updateFromChain(this.bones.scarfTailB, this.invRootMatrix);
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
    for (const mat of this.hitTintMaterials) {
      mat.emissive.setHex(colorHex);
      mat.emissiveIntensity = intensity;
    }
  }

  dispose(): void {
    this.faceCanvas.dispose();
    this.scarfRibbonA.dispose();
    this.scarfRibbonB.dispose();
    this.bodySkeleton?.dispose();
    this.bodySkeleton = null;
    for (const t of this.ownedTextures) t.dispose();
    const mats = new Set<THREE.Material>();
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => mats.add(m));
        else mats.add(obj.material);
      }
    });
    for (const m of mats) m.dispose();
  }
}
