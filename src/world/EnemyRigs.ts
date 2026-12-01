import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { EnemyKind, EnemySnapshot } from '../types/contracts';
import { createBotwToonMaterial as toon, createOutlineMesh as outline, type BotwToonOptions } from '../utils/toonMaterial';

// Keep the build-time palette and hull width available when baking a swarm template.
function createBotwToonMaterial(options: BotwToonOptions): THREE.MeshToonMaterial {
  const material = toon(options);
  material.userData.palette = options;
  return material;
}

function createOutlineMesh(geometry: THREE.BufferGeometry, thickness: number, color?: string): THREE.Mesh {
  const mesh = outline(geometry, thickness, color);
  mesh.userData.hullWidth = thickness;
  return mesh;
}

/**
 * Shared geometry bank and articulated cel-shaded 3D rig builders for all 6 EnemyKinds:
 * chuchu, boko, keese, lizal, stalker, and warden.
 */

export class EnemyGeometryBank {
  public readonly disposables: THREE.BufferGeometry[] = [];

  // Chuchu
  public readonly chuchuJellyGeo: THREE.BufferGeometry;
  public readonly chuchuCoreGeo: THREE.BufferGeometry;
  public readonly chuchuHighlightGeo: THREE.BufferGeometry;
  public readonly eyeWhiteGeo: THREE.BufferGeometry;
  public readonly eyePupilGeo: THREE.BufferGeometry;

  // Boko
  public readonly bokoTorsoGeo: THREE.BufferGeometry;
  public readonly bokoHeadGeo: THREE.BufferGeometry;
  public readonly bokoSnoutGeo: THREE.BufferGeometry;
  public readonly bokoEarGeo: THREE.BufferGeometry;
  public readonly bokoHornGeo: THREE.BufferGeometry;
  public readonly bokoLoinclothGeo: THREE.BufferGeometry;
  public readonly bokoLimbGeo: THREE.BufferGeometry;
  public readonly bokoClubShaftGeo: THREE.BufferGeometry;
  public readonly bokoClubHeadGeo: THREE.BufferGeometry;
  public readonly bokoClubSpikeGeo: THREE.BufferGeometry;

  // Keese
  public readonly keeseBodyGeo: THREE.BufferGeometry;
  public readonly keeseEarGeo: THREE.BufferGeometry;
  public readonly keeseWingGeo: THREE.BufferGeometry;
  public readonly keeseTailGeo: THREE.BufferGeometry;

  // Lizal
  public readonly lizalTorsoGeo: THREE.BufferGeometry;
  public readonly lizalHeadGeo: THREE.BufferGeometry;
  public readonly lizalCrestGeo: THREE.BufferGeometry;
  public readonly lizalTailSegGeo: THREE.BufferGeometry;
  public readonly lizalLimbGeo: THREE.BufferGeometry;
  public readonly lizalSpearShaftGeo: THREE.BufferGeometry;
  public readonly lizalSpearBladeGeo: THREE.BufferGeometry;

  // Stalker
  public readonly stalkerBellGeo: THREE.BufferGeometry;
  public readonly stalkerHeadGeo: THREE.BufferGeometry;
  public readonly stalkerEyeRimGeo: THREE.BufferGeometry;
  public readonly stalkerEyeLensGeo: THREE.BufferGeometry;
  public readonly stalkerRuneRingGeo: THREE.BufferGeometry;
  public readonly stalkerFemurGeo: THREE.BufferGeometry;
  public readonly stalkerTibiaGeo: THREE.BufferGeometry;
  public readonly stalkerJointGeo: THREE.BufferGeometry;

  // Warden Colossus Boss
  public readonly wardenChestGeo: THREE.BufferGeometry;
  public readonly wardenPelvisGeo: THREE.BufferGeometry;
  public readonly wardenCoreGeo: THREE.BufferGeometry;
  public readonly wardenCoreRingGeo: THREE.BufferGeometry;
  public readonly wardenMaskGeo: THREE.BufferGeometry;
  public readonly wardenHornGeo: THREE.BufferGeometry;
  public readonly wardenPauldronGeo: THREE.BufferGeometry;
  public readonly wardenUpperArmGeo: THREE.BufferGeometry;
  public readonly wardenGauntletGeo: THREE.BufferGeometry;
  public readonly wardenLegGeo: THREE.BufferGeometry;

  constructor() {
    // 1. Chuchu teardrop dome via LatheGeometry
    const chuchuProfile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.46, 0.02),
      new THREE.Vector2(0.54, 0.18),
      new THREE.Vector2(0.48, 0.42),
      new THREE.Vector2(0.32, 0.68),
      new THREE.Vector2(0.14, 0.88),
      new THREE.Vector2(0.0, 0.96),
    ];
    this.chuchuJellyGeo = this.track(new THREE.LatheGeometry(chuchuProfile, 18));
    this.chuchuCoreGeo = this.track(new THREE.IcosahedronGeometry(0.19, 1));
    this.chuchuHighlightGeo = this.track(new THREE.SphereGeometry(0.11, 10, 8));
    this.chuchuHighlightGeo.scale(1.2, 1.8, 0.45);
    this.eyeWhiteGeo = this.track(new THREE.SphereGeometry(0.105, 12, 10));
    this.eyeWhiteGeo.scale(1.0, 1.05, 0.55);
    this.eyePupilGeo = this.track(new THREE.SphereGeometry(0.058, 10, 8));
    this.eyePupilGeo.scale(1.0, 1.05, 0.5);

    // 2. Boko goblin raider parts
    this.bokoTorsoGeo = this.track(new THREE.CylinderGeometry(0.24, 0.28, 0.54, 9));
    this.bokoHeadGeo = this.track(new THREE.SphereGeometry(0.27, 12, 10));
    this.bokoHeadGeo.scale(1.08, 0.94, 1.02);
    this.bokoSnoutGeo = this.track(new THREE.CylinderGeometry(0.10, 0.13, 0.14, 8));
    this.bokoSnoutGeo.rotateX(Math.PI * 0.45);
    this.bokoEarGeo = this.track(new THREE.ConeGeometry(0.11, 0.38, 6));
    this.bokoEarGeo.rotateZ(-Math.PI * 0.5);
    this.bokoEarGeo.translate(0.18, 0, 0);
    this.bokoHornGeo = this.track(new THREE.ConeGeometry(0.065, 0.24, 6));
    this.bokoLoinclothGeo = this.track(new THREE.CylinderGeometry(0.28, 0.33, 0.25, 9));
    this.bokoLimbGeo = this.track(new THREE.CapsuleGeometry(0.078, 0.28, 4, 8));
    this.bokoLimbGeo.translate(0, -0.18, 0);
    this.bokoClubShaftGeo = this.track(new THREE.CylinderGeometry(0.045, 0.032, 0.52, 7));
    this.bokoClubShaftGeo.translate(0, 0.24, 0);
    this.bokoClubHeadGeo = this.track(new THREE.DodecahedronGeometry(0.15, 0));
    this.bokoClubHeadGeo.scale(0.95, 1.45, 0.95);
    this.bokoClubHeadGeo.translate(0, 0.58, 0);
    this.bokoClubSpikeGeo = this.track(new THREE.ConeGeometry(0.045, 0.14, 5));

    // 3. Keese bat parts
    this.keeseBodyGeo = this.track(new THREE.SphereGeometry(0.24, 12, 10));
    this.keeseBodyGeo.scale(0.95, 1.08, 1.15);
    this.keeseEarGeo = this.track(new THREE.ConeGeometry(0.075, 0.26, 5));
    this.keeseWingGeo = this.track(this.createBatWingGeometry());
    this.keeseTailGeo = this.track(new THREE.ConeGeometry(0.04, 0.26, 5));
    this.keeseTailGeo.rotateX(-Math.PI * 0.65);

    // 4. Lizal warrior parts
    this.lizalTorsoGeo = this.track(new THREE.CylinderGeometry(0.22, 0.19, 0.64, 8));
    this.lizalHeadGeo = this.track(new THREE.ConeGeometry(0.20, 0.52, 7));
    this.lizalHeadGeo.rotateX(Math.PI * 0.5);
    this.lizalHeadGeo.scale(0.88, 0.76, 1.15);
    this.lizalCrestGeo = this.track(this.createLizalCrestGeometry());
    this.lizalTailSegGeo = this.track(new THREE.ConeGeometry(0.13, 0.62, 6));
    this.lizalTailSegGeo.rotateX(-Math.PI * 0.5);
    this.lizalTailSegGeo.translate(0, 0, -0.28);
    this.lizalLimbGeo = this.track(new THREE.CapsuleGeometry(0.072, 0.34, 4, 8));
    this.lizalLimbGeo.translate(0, -0.20, 0);
    this.lizalSpearShaftGeo = this.track(new THREE.CylinderGeometry(0.028, 0.025, 1.48, 6));
    this.lizalSpearShaftGeo.rotateX(Math.PI * 0.5);
    this.lizalSpearBladeGeo = this.track(this.createCurvedSpearBladeGeometry());

    // 5. Ancient Stalker spider-turret parts
    const stalkerProfile = [
      new THREE.Vector2(0.0, 0.08),
      new THREE.Vector2(0.68, 0.08),
      new THREE.Vector2(0.84, 0.26),
      new THREE.Vector2(0.76, 0.56),
      new THREE.Vector2(0.58, 0.86),
      new THREE.Vector2(0.46, 0.96),
    ];
    this.stalkerBellGeo = this.track(new THREE.LatheGeometry(stalkerProfile, 14));
    this.stalkerHeadGeo = this.track(new THREE.CylinderGeometry(0.42, 0.54, 0.44, 12));
    this.stalkerEyeRimGeo = this.track(new THREE.TorusGeometry(0.16, 0.042, 8, 16));
    this.stalkerEyeLensGeo = this.track(new THREE.SphereGeometry(0.135, 12, 10));
    this.stalkerRuneRingGeo = this.track(new THREE.CylinderGeometry(0.79, 0.81, 0.09, 14, 1, true));
    this.stalkerFemurGeo = this.track(new THREE.CylinderGeometry(0.075, 0.06, 0.78, 6));
    this.stalkerFemurGeo.rotateZ(-Math.PI * 0.5);
    this.stalkerFemurGeo.translate(0.39, 0, 0);
    this.stalkerTibiaGeo = this.track(new THREE.ConeGeometry(0.075, 0.96, 6));
    this.stalkerTibiaGeo.rotateZ(Math.PI);
    this.stalkerTibiaGeo.translate(0, -0.46, 0);
    this.stalkerJointGeo = this.track(new THREE.OctahedronGeometry(0.11, 0));

    // 6. Towering Ancient Warden Colossus Boss parts
    this.wardenChestGeo = this.track(new THREE.DodecahedronGeometry(0.95, 0));
    this.wardenChestGeo.scale(1.22, 1.05, 0.82);
    this.wardenPelvisGeo = this.track(new THREE.CylinderGeometry(0.62, 0.48, 0.62, 8));
    this.wardenCoreGeo = this.track(new THREE.OctahedronGeometry(0.38, 1));
    this.wardenCoreRingGeo = this.track(new THREE.TorusGeometry(0.54, 0.065, 8, 20));
    this.wardenMaskGeo = this.track(new THREE.CylinderGeometry(0.44, 0.34, 0.68, 6));
    this.wardenHornGeo = this.track(new THREE.ConeGeometry(0.13, 0.72, 5));
    this.wardenPauldronGeo = this.track(new THREE.BoxGeometry(0.68, 0.46, 0.74));
    this.wardenUpperArmGeo = this.track(new THREE.CylinderGeometry(0.24, 0.20, 0.92, 7));
    this.wardenUpperArmGeo.translate(0, -0.44, 0);
    this.wardenGauntletGeo = this.track(new THREE.BoxGeometry(0.54, 0.78, 0.56));
    this.wardenGauntletGeo.translate(0, -0.38, 0);
    this.wardenLegGeo = this.track(new THREE.CylinderGeometry(0.28, 0.24, 1.12, 7));
    this.wardenLegGeo.translate(0, -0.52, 0);
  }

  private track<T extends THREE.BufferGeometry>(geo: T): T {
    this.disposables.push(geo);
    return geo;
  }

  private createBatWingGeometry(): THREE.BufferGeometry {
    // Angular stylized bat wing extending along +X from shoulder (0,0,0)
    const positions = new Float32Array([
      0.0, 0.0, 0.06,    // 0: inner leading shoulder
      0.42, 0.12, 0.14,  // 1: mid wrist peak
      0.86, 0.04, -0.02, // 2: outer wingtip
      0.56, -0.06, -0.26,// 3: outer scalloped point
      0.26, -0.04, -0.22,// 4: inner scalloped point
      0.0, -0.02, -0.14, // 5: body trailing attachment
    ]);
    const indices = [
      0, 1, 4,
      0, 4, 5,
      1, 3, 4,
      1, 2, 3,
    ];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createLizalCrestGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.lineTo(-0.38, 0.26);
    shape.lineTo(-0.18, 0.08);
    shape.lineTo(-0.46, 0.04);
    shape.lineTo(-0.12, -0.08);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: false });
    geo.rotateY(Math.PI * 0.5);
    geo.translate(-0.02, 0.08, -0.04);
    return geo;
  }

  private createCurvedSpearBladeGeometry(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.quadraticCurveTo(0.16, 0.22, 0.04, 0.54);
    shape.quadraticCurveTo(-0.04, 0.30, -0.11, 0.34);
    shape.quadraticCurveTo(-0.04, 0.16, 0, 0);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.035,
      bevelEnabled: true,
      bevelSize: 0.01,
      bevelThickness: 0.01,
      bevelSegments: 1,
    });
    geo.rotateX(Math.PI * 0.5);
    geo.translate(0, 0.02, 0.68);
    return geo;
  }

  public dispose(): void {
    for (const g of this.disposables) {
      g.dispose();
    }
    this.disposables.length = 0;
  }
}

export interface StalkerLegJoint {
  mount: THREE.Group;
  femurPivot: THREE.Group;
  tibiaPivot: THREE.Group;
  baseAngle: number;
}

export interface EnemyRigInstance {
  kind: EnemyKind;
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headPivot?: THREE.Group;
  leftArm?: THREE.Group;
  rightArm?: THREE.Group;
  leftForearm?: THREE.Group;
  rightForearm?: THREE.Group;
  leftLeg?: THREE.Group;
  rightLeg?: THREE.Group;
  leftWing?: THREE.Group;
  rightWing?: THREE.Group;
  tailBase?: THREE.Group;
  tailTip?: THREE.Group;
  pauldronL?: THREE.Mesh;
  pauldronR?: THREE.Mesh;
  coreMesh?: THREE.Mesh;
  coreRing?: THREE.Mesh;
  stalkerLegs?: StalkerLegJoint[];

  // Per-instance materials for zero-alloc hitFlash, elite tinting, and telegraph eye shifts
  primaryMat: THREE.MeshToonMaterial;
  secondaryMat: THREE.MeshToonMaterial;
  glowMat?: THREE.MeshToonMaterial;
  ownedMaterials: THREE.Material[];

  skeleton?: THREE.Skeleton;
  batchedGeometries?: THREE.BufferGeometry[];
  basePrimaryHex: number;
  elitePrimaryHex: number;
  lastFlash: number;
  lastElite: boolean;
}

export function createEnemyRig(kind: EnemyKind, bank: EnemyGeometryBank): EnemyRigInstance {
  switch (kind) {
    case 'chuchu':
      return buildChuchuRig(bank);
    case 'boko':
      return buildBokoRig(bank);
    case 'keese':
      return buildKeeseRig(bank);
    case 'lizal':
      return buildLizalRig(bank);
    case 'stalker':
      return batchArticulatedRig(buildStalkerRig(bank));
    case 'warden':
      return batchArticulatedRig(buildWardenRig(bank));
  }
}

// Keep the original joint hierarchy as the animation driver. A rigid weight per vertex
// makes all pieces with the same material and shadow flags a single skinned draw.
function batchArticulatedRig(rig: EnemyRigInstance): EnemyRigInstance {
  const sources: THREE.Mesh[] = [];
  rig.root.traverse(node => { if (node instanceof THREE.Mesh) sources.push(node); });
  rig.root.updateMatrixWorld(true);
  const bones: THREE.Bone[] = [];
  const batches = new Map<string, { source: THREE.Mesh; parts: THREE.BufferGeometry[] }>();
  for (const mesh of sources) {
    const bone = new THREE.Bone();
    mesh.add(bone);
    bone.updateWorldMatrix(true, false);
    const boneIndex = bones.push(bone) - 1;
    const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    geometry.deleteAttribute('uv');
    const count = geometry.attributes.position.count;
    const indices = new Uint16Array(count * 4);
    const weights = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      indices[i * 4] = boneIndex;
      weights[i * 4] = 1;
    }
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
    const key = [(mesh.material as THREE.Material).uuid, mesh.castShadow, mesh.receiveShadow, mesh.renderOrder].join('/');
    let batch = batches.get(key);
    if (!batch) batches.set(key, batch = { source: mesh, parts: [] });
    batch.parts.push(geometry);
    mesh.visible = false;
  }
  const skeleton = new THREE.Skeleton(bones);
  rig.skeleton = skeleton;
  rig.batchedGeometries = [];
  for (const { source, parts } of batches.values()) {
    const geometry = mergeGeometries(parts)!;
    const mesh = new THREE.SkinnedMesh(geometry, source.material);
    rig.root.add(mesh);
    mesh.bind(skeleton, new THREE.Matrix4());
    mesh.frustumCulled = false;
    mesh.castShadow = source.castShadow;
    mesh.receiveShadow = source.receiveShadow;
    mesh.renderOrder = source.renderOrder;
    rig.batchedGeometries.push(geometry);
    for (const part of parts) part.dispose();
  }
  return rig;
}

function buildChuchuRig(bank: EnemyGeometryBank): EnemyRigInstance {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  const primaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.46,
    color: '#1b8ea2',
    emissive: '#09384a',
    emissiveIntensity: 0.30,
    transparent: true,
    opacity: 0.90,
    rimColor: '#ccf7ff',
    rimStrength: 0.78,
    rimPower: 1.9,
    soft: true,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#7be8ff',
    emissive: '#2cc8e8',
    emissiveIntensity: 0.9,
    rimColor: '#ffffff',
    rimStrength: 0.45,
  });
  const eyeWhiteMat = createBotwToonMaterial({ color: '#f7d84a', emissive: '#f7d84a', emissiveIntensity: 0.4 });
  const eyePupilMat = new THREE.MeshBasicMaterial({ color: '#1b1624' });
  const highlightMat = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.72,
  });

  const jelly = new THREE.Mesh(bank.chuchuJellyGeo, primaryMat);
  jelly.castShadow = true;
  const jellyOutline = createOutlineMesh(bank.chuchuJellyGeo, 0.022, '#0e2836');
  jelly.add(jellyOutline);
  bodyPivot.add(jelly);

  const core = new THREE.Mesh(bank.chuchuCoreGeo, secondaryMat);
  core.position.set(0, 0.36, -0.02);
  bodyPivot.add(core);

  // Glossy anime/BotW jelly highlight crescent
  const highlight = new THREE.Mesh(bank.chuchuHighlightGeo, highlightMat);
  highlight.position.set(-0.19, 0.56, 0.25);
  highlight.rotation.set(-0.35, -0.35, -0.25);
  bodyPivot.add(highlight);

  // Expressive wide round eyes on front (+Z)
  for (const side of [-1, 1]) {
    const eyeW = new THREE.Mesh(bank.eyeWhiteGeo, eyeWhiteMat);
    eyeW.position.set(side * 0.16, 0.43, 0.41);
    eyeW.rotation.y = side * 0.22;
    bodyPivot.add(eyeW);

    const pupil = new THREE.Mesh(bank.eyePupilGeo, eyePupilMat);
    pupil.position.set(side * 0.17, 0.43, 0.455);
    pupil.rotation.y = side * 0.22;
    bodyPivot.add(pupil);
  }

  return {
    kind: 'chuchu',
    glowMat: eyeWhiteMat,
    root,
    bodyPivot,
    coreMesh: core,
    primaryMat,
    secondaryMat,
    ownedMaterials: [
      primaryMat,
      secondaryMat,
      eyeWhiteMat,
      eyePupilMat,
      highlightMat,
      jellyOutline.material as THREE.Material,
    ],
    basePrimaryHex: 0x1b8ea2,
    elitePrimaryHex: 0xf09a24,
    lastFlash: -1,
    lastElite: false,
  };
}

function buildBokoRig(bank: EnemyGeometryBank): EnemyRigInstance {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.42;
  root.add(bodyPivot);

  const primaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.46,
    color: '#c94328',
    rimColor: '#ffe7b3',
    rimStrength: 0.52,
    rimPower: 2.2,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#6e4726',
    rimColor: '#ffe0a3',
    rimStrength: 0.32,
  });
  const boneMat = createBotwToonMaterial({
    color: '#f2ead2',
    rimColor: '#ffffff',
    rimStrength: 0.42,
  });
  const eyeMat = createBotwToonMaterial({ color: '#ffe44d', emissive: '#ffe44d', emissiveIntensity: 0.4 });

  const torso = new THREE.Mesh(bank.bokoTorsoGeo, primaryMat);
  torso.position.y = 0.25;
  torso.castShadow = true;
  torso.add(createOutlineMesh(bank.bokoTorsoGeo, 0.026, '#241410'));
  bodyPivot.add(torso);

  const loincloth = new THREE.Mesh(bank.bokoLoinclothGeo, secondaryMat);
  loincloth.position.y = 0.04;
  bodyPivot.add(loincloth);

  // Bone belt buckle
  const buckle = new THREE.Mesh(bank.chuchuCoreGeo, boneMat);
  buckle.position.set(0, 0.12, 0.27);
  buckle.scale.set(0.55, 0.45, 0.32);
  bodyPivot.add(buckle);

  // Head with pig snout, flopping pointed ears, & crown horn
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.56, 0.06);
  bodyPivot.add(headPivot);

  const head = new THREE.Mesh(bank.bokoHeadGeo, primaryMat);
  head.position.y = 0.14;
  head.castShadow = true;
  head.add(createOutlineMesh(bank.bokoHeadGeo, 0.02));
  headPivot.add(head);

  const snout = new THREE.Mesh(bank.bokoSnoutGeo, primaryMat);
  snout.position.set(0, 0.10, 0.25);
  headPivot.add(snout);

  const horn = new THREE.Mesh(bank.bokoHornGeo, boneMat);
  horn.position.set(0, 0.42, 0.04);
  horn.rotation.x = 0.22;
  headPivot.add(horn);

  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(bank.bokoEarGeo, primaryMat);
    ear.position.set(side * 0.20, 0.18, -0.02);
    ear.scale.x = side;
    ear.rotation.z = side * -0.18;
    headPivot.add(ear);

    const eye = new THREE.Mesh(bank.eyePupilGeo, eyeMat);
    eye.position.set(side * 0.11, 0.18, 0.24);
    eye.scale.set(1.25, 0.9, 1.0);
    headPivot.add(eye);
  }

  // Articulated Legs
  const leftLeg = new THREE.Group();
  leftLeg.position.set(0.14, 0.0, 0);
  const leftLegMesh = new THREE.Mesh(bank.bokoLimbGeo, primaryMat);
  leftLegMesh.castShadow = true;
  leftLeg.add(leftLegMesh);
  bodyPivot.add(leftLeg);

  const rightLeg = new THREE.Group();
  rightLeg.position.set(-0.14, 0.0, 0);
  const rightLegMesh = new THREE.Mesh(bank.bokoLimbGeo, primaryMat);
  rightLegMesh.castShadow = true;
  rightLeg.add(rightLegMesh);
  bodyPivot.add(rightLeg);

  // Articulated Arms + Gnarled Boko Club in right hand
  const leftArm = new THREE.Group();
  leftArm.position.set(0.28, 0.46, 0);
  const leftArmMesh = new THREE.Mesh(bank.bokoLimbGeo, primaryMat);
  leftArmMesh.castShadow = true;
  leftArm.add(leftArmMesh);
  bodyPivot.add(leftArm);

  const rightArm = new THREE.Group();
  rightArm.position.set(-0.28, 0.46, 0);
  const rightArmMesh = new THREE.Mesh(bank.bokoLimbGeo, primaryMat);
  rightArmMesh.castShadow = true;
  rightArm.add(rightArmMesh);

  // Gnarled wooden Boko Club held forward
  const clubGroup = new THREE.Group();
  clubGroup.position.set(0, -0.34, 0.04);
  clubGroup.rotation.x = Math.PI * 0.46;
  const shaft = new THREE.Mesh(bank.bokoClubShaftGeo, secondaryMat);
  const clubHead = new THREE.Mesh(bank.bokoClubHeadGeo, secondaryMat);
  clubHead.castShadow = true;
  clubGroup.add(shaft, clubHead);
  for (let s = 0; s < 3; s++) {
    const a = (s / 3) * Math.PI * 2;
    const spike = new THREE.Mesh(bank.bokoClubSpikeGeo, boneMat);
    spike.position.set(Math.cos(a) * 0.14, 0.58, Math.sin(a) * 0.14);
    spike.rotation.z = -Math.cos(a) * 1.35;
    spike.rotation.x = Math.sin(a) * 1.35;
    clubGroup.add(spike);
  }
  rightArm.add(clubGroup);
  bodyPivot.add(rightArm);

  return {
    kind: 'boko',
    glowMat: eyeMat,
    root,
    bodyPivot,
    headPivot,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    primaryMat,
    secondaryMat,
    ownedMaterials: [
      primaryMat,
      secondaryMat,
      boneMat,
      eyeMat,
      (torso.children[0] as THREE.Mesh).material as THREE.Material,
      (head.children[0] as THREE.Mesh).material as THREE.Material,
    ],
    basePrimaryHex: 0xc94328,
    elitePrimaryHex: 0xe69424,
    lastFlash: -1,
    lastElite: false,
  };
}

function buildKeeseRig(bank: EnemyGeometryBank): EnemyRigInstance {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  // Hover height ~1.55m above ground
  bodyPivot.position.y = 1.55;
  root.add(bodyPivot);

  const primaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.46,
    color: '#523b88',
    rimColor: '#e4d6ff',
    rimStrength: 0.72,
    rimPower: 1.9,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#34235e',
    side: THREE.DoubleSide,
    rimColor: '#cdbaff',
    rimStrength: 0.58,
    rimPower: 2.0,
  });
  const glowMat = createBotwToonMaterial({
    color: '#ffe266',
    emissive: '#ffbe1a',
    emissiveIntensity: 2.2,
  });

  const body = new THREE.Mesh(bank.keeseBodyGeo, primaryMat);
  body.castShadow = true;
  const bodyOutline = createOutlineMesh(bank.keeseBodyGeo, 0.024, '#18102b');
  body.add(bodyOutline);
  bodyPivot.add(body);

  // Glowing golden cyclops/twin bat eye
  const eye = new THREE.Mesh(bank.eyeWhiteGeo, glowMat);
  eye.position.set(0, 0.04, 0.24);
  eye.scale.set(1.15, 0.95, 0.9);
  bodyPivot.add(eye);

  // Pointed bat ears & twin tail spurs
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(bank.keeseEarGeo, primaryMat);
    ear.position.set(side * 0.13, 0.28, 0.05);
    ear.rotation.z = -side * 0.28;
    ear.rotation.x = 0.18;
    bodyPivot.add(ear);

    const tail = new THREE.Mesh(bank.keeseTailGeo, secondaryMat);
    tail.position.set(side * 0.08, -0.10, -0.28);
    tail.rotation.y = side * 0.18;
    bodyPivot.add(tail);
  }

  // Articulated flapping angular bat wings
  const leftWing = new THREE.Group();
  leftWing.position.set(0.16, 0.06, 0);
  const leftWingMesh = new THREE.Mesh(bank.keeseWingGeo, secondaryMat);
  leftWingMesh.castShadow = true;
  leftWing.add(leftWingMesh);
  bodyPivot.add(leftWing);

  const rightWing = new THREE.Group();
  rightWing.position.set(-0.16, 0.06, 0);
  const rightWingMesh = new THREE.Mesh(bank.keeseWingGeo, secondaryMat);
  rightWingMesh.scale.x = -1;
  rightWingMesh.castShadow = true;
  rightWing.add(rightWingMesh);
  bodyPivot.add(rightWing);

  return {
    kind: 'keese',
    root,
    bodyPivot,
    leftWing,
    rightWing,
    primaryMat,
    secondaryMat,
    glowMat,
    ownedMaterials: [
      primaryMat,
      secondaryMat,
      glowMat,
      bodyOutline.material as THREE.Material,
    ],
    basePrimaryHex: 0x523b88,
    elitePrimaryHex: 0x9240eb,
    lastFlash: -1,
    lastElite: false,
  };
}

function buildLizalRig(bank: EnemyGeometryBank): EnemyRigInstance {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.48;
  root.add(bodyPivot);

  const primaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.46,
    color: '#235940',
    rimColor: '#c4ffe2',
    rimStrength: 0.58,
    rimPower: 2.1,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#c9933c',
    rimColor: '#fff2b2',
    rimStrength: 0.48,
  });
  const boneMat = createBotwToonMaterial({
    color: '#f2e8cc',
    rimColor: '#ffffff',
    rimStrength: 0.42,
  });
  const crestMat = createBotwToonMaterial({
    color: '#e04a32',
    side: THREE.DoubleSide,
    rimColor: '#ffd280',
    rimStrength: 0.48,
  });
  const eyeMat = createBotwToonMaterial({ color: '#ffea3d', emissive: '#ffea3d', emissiveIntensity: 0.4 });

  const torso = new THREE.Mesh(bank.lizalTorsoGeo, primaryMat);
  torso.position.y = 0.28;
  torso.rotation.x = 0.26; // Agile forward predator lean
  torso.castShadow = true;
  torso.add(createOutlineMesh(bank.lizalTorsoGeo, 0.025, '#12261c'));
  bodyPivot.add(torso);

  // Bronze harness band
  const harness = new THREE.Mesh(bank.bokoLoinclothGeo, secondaryMat);
  harness.position.set(0, 0.34, 0.05);
  harness.scale.set(0.84, 0.65, 0.84);
  harness.rotation.x = 0.26;
  bodyPivot.add(harness);

  // Reptilian Head + Swept Fin Crest
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.62, 0.18);
  bodyPivot.add(headPivot);

  const head = new THREE.Mesh(bank.lizalHeadGeo, primaryMat);
  head.position.z = 0.16;
  head.castShadow = true;
  const headOutline = createOutlineMesh(bank.lizalHeadGeo, 0.024, '#12261c');
  head.add(headOutline);
  headPivot.add(head);

  const crest = new THREE.Mesh(bank.lizalCrestGeo, crestMat);
  crest.position.set(0, 0.08, 0.02);
  headPivot.add(crest);

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(bank.eyePupilGeo, eyeMat);
    eye.position.set(side * 0.12, 0.05, 0.22);
    eye.scale.set(1.2, 0.9, 1.3);
    headPivot.add(eye);
  }

  // Articulated 2-segment S-curved Tail
  const tailBase = new THREE.Group();
  tailBase.position.set(0, 0.06, -0.14);
  const tailSeg1 = new THREE.Mesh(bank.lizalTailSegGeo, primaryMat);
  tailSeg1.castShadow = true;
  tailBase.add(tailSeg1);

  const tailTip = new THREE.Group();
  tailTip.position.set(0, 0.04, -0.52);
  const tailSeg2 = new THREE.Mesh(bank.lizalTailSegGeo, primaryMat);
  tailSeg2.scale.set(0.65, 0.65, 0.85);
  tailTip.add(tailSeg2);
  tailBase.add(tailTip);
  bodyPivot.add(tailBase);

  // Legs
  const leftLeg = new THREE.Group();
  leftLeg.position.set(0.16, 0.04, 0);
  leftLeg.add(new THREE.Mesh(bank.lizalLimbGeo, primaryMat));
  bodyPivot.add(leftLeg);

  const rightLeg = new THREE.Group();
  rightLeg.position.set(-0.16, 0.04, 0);
  rightLeg.add(new THREE.Mesh(bank.lizalLimbGeo, primaryMat));
  bodyPivot.add(rightLeg);

  // Arms + Curved Bone/Bronze Spear
  const leftArm = new THREE.Group();
  leftArm.position.set(0.24, 0.50, 0.08);
  leftArm.add(new THREE.Mesh(bank.lizalLimbGeo, primaryMat));
  bodyPivot.add(leftArm);

  const rightArm = new THREE.Group();
  rightArm.position.set(-0.24, 0.50, 0.08);
  rightArm.add(new THREE.Mesh(bank.lizalLimbGeo, primaryMat));

  const spear = new THREE.Group();
  spear.position.set(0, -0.36, 0.14);
  const spearShaft = new THREE.Mesh(bank.lizalSpearShaftGeo, secondaryMat);
  const spearBlade = new THREE.Mesh(bank.lizalSpearBladeGeo, boneMat);
  spear.add(spearShaft, spearBlade);
  rightArm.add(spear);
  bodyPivot.add(rightArm);

  return {
    kind: 'lizal',
    glowMat: eyeMat,
    root,
    bodyPivot,
    headPivot,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    tailBase,
    tailTip,
    primaryMat,
    secondaryMat,
    ownedMaterials: [
      primaryMat,
      secondaryMat,
      boneMat,
      crestMat,
      eyeMat,
      (torso.children[0] as THREE.Mesh).material as THREE.Material,
      headOutline.material as THREE.Material,
    ],
    basePrimaryHex: 0x235940,
    elitePrimaryHex: 0x2ca388,
    lastFlash: -1,
    lastElite: false,
  };
}

function buildStalkerRig(bank: EnemyGeometryBank): EnemyRigInstance {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.72;
  root.add(bodyPivot);

  const primaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.46,
    color: '#3f5059',
    rimColor: '#d9f4ff',
    rimStrength: 0.48,
    rimPower: 2.3,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#b8883e',
    rimColor: '#fff2be',
    rimStrength: 0.52,
    rimPower: 2.1,
  });
  const glowMat = createBotwToonMaterial({
    color: '#4cf8ff',
    emissive: '#00c8f0',
    emissiveIntensity: 2.1,
  });

  // Domed weathered Sheikah stone/bronze Guardian chassis
  const bell = new THREE.Mesh(bank.stalkerBellGeo, primaryMat);
  bell.castShadow = true;
  bell.receiveShadow = true;
  bell.add(createOutlineMesh(bank.stalkerBellGeo, 0.03, '#141e24'));
  bodyPivot.add(bell);

  // Glowing ancient circuit band around chassis
  const runeRing = new THREE.Mesh(bank.stalkerRuneRingGeo, glowMat);
  runeRing.position.y = 0.44;
  bodyPivot.add(runeRing);

  // Rotating Turret Head with Glowing Targeting Eye
  const headPivot = new THREE.Group();
  headPivot.position.y = 0.96;
  bodyPivot.add(headPivot);

  const head = new THREE.Mesh(bank.stalkerHeadGeo, secondaryMat);
  head.position.y = 0.18;
  head.castShadow = true;
  headPivot.add(head);

  const eyeRim = new THREE.Mesh(bank.stalkerEyeRimGeo, secondaryMat);
  eyeRim.position.set(0, 0.20, 0.47);
  headPivot.add(eyeRim);

  const eyeLens = new THREE.Mesh(bank.stalkerEyeLensGeo, glowMat);
  eyeLens.position.set(0, 0.20, 0.49);
  headPivot.add(eyeLens);

  // 6 Articulated Spider Legs radially mounted at 60-degree intervals
  const stalkerLegs: StalkerLegJoint[] = [];
  for (let i = 0; i < 6; i++) {
    const baseAngle = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const mount = new THREE.Group();
    mount.position.set(Math.cos(baseAngle) * 0.62, 0.24, Math.sin(baseAngle) * 0.62);
    mount.rotation.y = -baseAngle;

    const femurPivot = new THREE.Group();
    femurPivot.rotation.z = 0.36;
    const femurMesh = new THREE.Mesh(bank.stalkerFemurGeo, secondaryMat);
    femurMesh.castShadow = true;
    const hipJoint = new THREE.Mesh(bank.stalkerJointGeo, glowMat);
    femurPivot.add(hipJoint, femurMesh);

    const tibiaPivot = new THREE.Group();
    tibiaPivot.position.set(0.76, 0, 0);
    tibiaPivot.rotation.z = -0.32;
    const kneeJoint = new THREE.Mesh(bank.stalkerJointGeo, secondaryMat);
    const tibiaMesh = new THREE.Mesh(bank.stalkerTibiaGeo, primaryMat);
    tibiaMesh.castShadow = true;
    tibiaPivot.add(kneeJoint, tibiaMesh);

    femurPivot.add(tibiaPivot);
    mount.add(femurPivot);
    bodyPivot.add(mount);

    stalkerLegs.push({ mount, femurPivot, tibiaPivot, baseAngle });
  }

  return {
    kind: 'stalker',
    root,
    bodyPivot,
    headPivot,
    stalkerLegs,
    primaryMat,
    secondaryMat,
    glowMat,
    ownedMaterials: [
      primaryMat,
      secondaryMat,
      glowMat,
      (bell.children[0] as THREE.Mesh).material as THREE.Material,
    ],
    basePrimaryHex: 0x3f5059,
    elitePrimaryHex: 0x594a6e,
    lastFlash: -1,
    lastElite: false,
  };
}

function buildWardenRig(bank: EnemyGeometryBank): EnemyRigInstance {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 1.32;
  root.add(bodyPivot);

  const primaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.46,
    color: '#4e5458',
    rimColor: '#ffad7a',
    rimStrength: 0.58,
    rimPower: 2.1,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#dba33d',
    rimColor: '#fff2be',
    rimStrength: 0.56,
    rimPower: 2.0,
  });
  const glowMat = createBotwToonMaterial({
    color: '#52f8ff',
    emissive: '#00d8f5',
    emissiveIntensity: 2.4,
  });

  // Pelvis & Heavy Colossus Chest
  const pelvis = new THREE.Mesh(bank.wardenPelvisGeo, primaryMat);
  pelvis.position.y = 0.05;
  pelvis.castShadow = true;
  bodyPivot.add(pelvis);

  const chest = new THREE.Mesh(bank.wardenChestGeo, primaryMat);
  chest.position.y = 0.98;
  chest.castShadow = true;
  chest.receiveShadow = true;
  chest.add(createOutlineMesh(bank.wardenChestGeo, 0.038, '#1a1414'));
  bodyPivot.add(chest);

  // Glowing Turquoise/Amber Spinning Reactor Core inside chest
  const coreMesh = new THREE.Mesh(bank.wardenCoreGeo, glowMat);
  coreMesh.position.set(0, 0.98, 0.56);
  bodyPivot.add(coreMesh);

  const coreRing = new THREE.Mesh(bank.wardenCoreRingGeo, secondaryMat);
  coreRing.position.set(0, 0.98, 0.54);
  bodyPivot.add(coreRing);

  // Ancient Horned Stone Mask Head
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.92, 0.14);
  bodyPivot.add(headPivot);

  const mask = new THREE.Mesh(bank.wardenMaskGeo, primaryMat);
  mask.position.y = 0.24;
  mask.castShadow = true;
  headPivot.add(mask);

  const visor = new THREE.Mesh(bank.stalkerEyeLensGeo, glowMat);
  visor.position.set(0, 0.26, 0.36);
  visor.scale.set(1.85, 0.58, 0.8);
  headPivot.add(visor);

  for (const side of [-1, 1]) {
    const horn = new THREE.Mesh(bank.wardenHornGeo, secondaryMat);
    horn.position.set(side * 0.42, 0.58, 0.02);
    horn.rotation.z = -side * 0.52;
    horn.rotation.x = 0.18;
    horn.castShadow = true;
    headPivot.add(horn);
  }

  // Levitating Rune-Carved Stone Pauldrons
  const pauldronL = new THREE.Mesh(bank.wardenPauldronGeo, primaryMat);
  pauldronL.position.set(1.42, 1.56, 0);
  pauldronL.rotation.z = -0.24;
  pauldronL.castShadow = true;
  bodyPivot.add(pauldronL);

  const pauldronR = new THREE.Mesh(bank.wardenPauldronGeo, primaryMat);
  pauldronR.position.set(-1.42, 1.56, 0);
  pauldronR.rotation.z = 0.24;
  pauldronR.castShadow = true;
  bodyPivot.add(pauldronR);

  // Articulated Heavy Stone Pillar Arms & Rune Gauntlets
  const buildColossusArm = (side: number) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 1.28, 1.32, 0);
    const upper = new THREE.Mesh(bank.wardenUpperArmGeo, secondaryMat);
    upper.castShadow = true;
    shoulder.add(upper);

    const forearm = new THREE.Group();
    forearm.position.set(0, -0.88, 0);
    const gauntlet = new THREE.Mesh(bank.wardenGauntletGeo, primaryMat);
    gauntlet.castShadow = true;
    const runeKnuckle = new THREE.Mesh(bank.stalkerJointGeo, glowMat);
    runeKnuckle.position.set(0, -0.42, 0.29);
    runeKnuckle.scale.set(1.6, 1.6, 0.8);
    forearm.add(gauntlet, runeKnuckle);
    shoulder.add(forearm);
    bodyPivot.add(shoulder);
    return { shoulder, forearm };
  };

  const armL = buildColossusArm(1);
  const armR = buildColossusArm(-1);

  // Heavy Striding Colossus Legs
  const leftLeg = new THREE.Group();
  leftLeg.position.set(0.46, -0.12, 0);
  const leftLegMesh = new THREE.Mesh(bank.wardenLegGeo, primaryMat);
  leftLegMesh.castShadow = true;
  leftLeg.add(leftLegMesh);
  bodyPivot.add(leftLeg);

  const rightLeg = new THREE.Group();
  rightLeg.position.set(-0.46, -0.12, 0);
  const rightLegMesh = new THREE.Mesh(bank.wardenLegGeo, primaryMat);
  rightLegMesh.castShadow = true;
  rightLeg.add(rightLegMesh);
  bodyPivot.add(rightLeg);

  return {
    kind: 'warden',
    root,
    bodyPivot,
    headPivot,
    leftArm: armL.shoulder,
    rightArm: armR.shoulder,
    leftForearm: armL.forearm,
    rightForearm: armR.forearm,
    leftLeg,
    rightLeg,
    pauldronL,
    pauldronR,
    coreMesh,
    coreRing,
    primaryMat,
    secondaryMat,
    glowMat,
    ownedMaterials: [
      primaryMat,
      secondaryMat,
      glowMat,
      (chest.children[0] as THREE.Mesh).material as THREE.Material,
    ],
    basePrimaryHex: 0x9e9784,
    elitePrimaryHex: 0x9e9784,
    lastFlash: -1,
    lastElite: false,
  };
}

const impactWhite = new THREE.Color(0xffffff);

/**
 * Animates articulated joints, squash-and-stretch, elite color state, and hit-flash
 * with zero heap allocations.
 */
export function animateEnemyRig(
  rig: EnemyRigInstance,
  e: EnemySnapshot,
  elapsed: number,
  groundY: number,
  climax: number,
  crit: boolean,
): void {
  const eliteScale = e.isElite && !e.isBoss ? 1.22 : 1.0;
  rig.root.position.set(e.x, groundY, e.z);
  rig.root.rotation.y = e.facingAngle;
  rig.root.scale.setScalar(eliteScale);

  // Update Elite color & Hit-flash emissive pulse only when changed
  if (rig.lastElite !== e.isElite) {
    rig.primaryMat.color.setHex(e.isElite ? rig.elitePrimaryHex : rig.basePrimaryHex);
    rig.lastElite = e.isElite;
  }

  const impact = THREE.MathUtils.clamp(e.hitFlash, 0, 1);
  const flash = impact ** 3 * (crit ? 1.2 : 1);
  if (rig.lastFlash !== flash) {
    const jelly = rig.kind === 'chuchu';
    if (jelly) {
      const whiten = Math.min(1, flash * 3);
      rig.primaryMat.emissive.setHex(0x09384a).lerp(impactWhite, whiten);
      rig.secondaryMat.emissive.setHex(0x2cc8e8).lerp(impactWhite, whiten);
    } else if (rig.lastFlash < 0) {
      rig.primaryMat.emissive.copy(impactWhite);
      rig.secondaryMat.emissive.copy(impactWhite);
    }
    rig.primaryMat.emissiveIntensity = (jelly ? 0.30 : 0) + flash * 3.2;
    rig.secondaryMat.emissiveIntensity = (jelly ? 0.90 : 0) + flash * 2.8;
    rig.lastFlash = flash;
  }

  const phase = e.walkPhase || elapsed * 5.0 + e.id * 1.3;
  const speed = Math.sqrt(e.vx * e.vx + e.vz * e.vz);
  const moveFactor = THREE.MathUtils.clamp(speed / 3.5, 0.2, 1.2);
  const tele = THREE.MathUtils.clamp(e.telegraphProgress, 0, 1);
  let poseHeight = 1;

  if (rig.glowMat && rig.kind !== 'stalker' && rig.kind !== 'warden') {
    rig.glowMat.emissiveIntensity = (rig.kind === 'keese' ? 2.2 : 0.4) + climax * 2.4;
  }
  switch (rig.kind) {
    case 'chuchu': {
      // Lively rhythmic hop + jelly squash-and-stretch!
      const hopWave = Math.sin(phase * 1.4);
      const air = Math.max(0, hopWave);
      const contactSquash = Math.max(0, -hopWave);
      poseHeight = 1.0 + air * 0.28 - contactSquash * 0.24;
      rig.bodyPivot.position.y = air * 0.38;
      if (rig.coreMesh) {
        rig.coreMesh.position.y = 0.35 + air * 0.08;
        rig.coreMesh.rotation.y = elapsed * 2.2 + e.id;
      }
      break;
    }

    case 'boko': {
      const stride = Math.sin(phase * 1.8) * 0.68 * moveFactor;
      const bounce = Math.abs(Math.cos(phase * 1.8)) * 0.09 * moveFactor;
      rig.bodyPivot.position.y = 0.42 + bounce;
      rig.bodyPivot.rotation.x = 0.18 * moveFactor; // Energetic running lean
      rig.bodyPivot.rotation.z = Math.cos(phase * 1.8) * 0.08;

      if (rig.leftLeg && rig.rightLeg) {
        rig.leftLeg.rotation.x = stride;
        rig.rightLeg.rotation.x = -stride;
      }
      if (rig.leftArm && rig.rightArm) {
        rig.leftArm.rotation.x = -stride * 0.85;
        if (tele > 0.02) {
          // Raise club high overhead when winding up attack!
          rig.rightArm.rotation.x = -1.85 * tele;
          rig.rightArm.rotation.z = -0.25;
        } else {
          rig.rightArm.rotation.x = -0.35 + stride * 0.75;
          rig.rightArm.rotation.z = -0.12;
        }
      }
      if (rig.headPivot) {
        rig.headPivot.rotation.y = Math.sin(phase * 0.9) * 0.14;
      }
      break;
    }

    case 'keese': {
      const flap = Math.sin(elapsed * 14.0 + e.id * 1.7);
      const bob = Math.sin(elapsed * 4.2 + e.id) * 0.14;
      rig.bodyPivot.position.y = 1.55 + bob;
      rig.bodyPivot.rotation.x = 0.22 * moveFactor;
      rig.bodyPivot.rotation.z = Math.sin(elapsed * 3.1 + e.id) * 0.14;
      if (rig.leftWing && rig.rightWing) {
        rig.leftWing.rotation.z = flap * 0.72 + 0.12;
        rig.rightWing.rotation.z = -flap * 0.72 - 0.12;
      }
      break;
    }

    case 'lizal': {
      const stride = Math.sin(phase * 2.1) * 0.74 * moveFactor;
      if (e.telegraphKind === 'lunge' && tele > 0.01) {
        // Agile low crouch + coiled spear ready to lunge!
        rig.bodyPivot.position.y = 0.34 - tele * 0.08;
        rig.bodyPivot.rotation.x = 0.45 + tele * 0.25;
        if (rig.rightArm) {
          rig.rightArm.rotation.x = 0.55 + tele * 0.55;
        }
        if (rig.leftArm) {
          rig.leftArm.rotation.x = -0.65;
        }
      } else {
        rig.bodyPivot.position.y = 0.48 + Math.abs(Math.cos(phase * 2.1)) * 0.08;
        rig.bodyPivot.rotation.x = 0.15 * moveFactor;
        if (rig.rightArm) rig.rightArm.rotation.x = -0.18 + stride * 0.45;
        if (rig.leftArm) rig.leftArm.rotation.x = -stride * 0.65;
      }

      if (rig.leftLeg && rig.rightLeg) {
        rig.leftLeg.rotation.x = stride;
        rig.rightLeg.rotation.x = -stride;
      }
      if (rig.tailBase && rig.tailTip) {
        const tailWave = Math.sin(elapsed * 6.5 + e.id);
        rig.tailBase.rotation.y = tailWave * 0.32;
        rig.tailTip.rotation.y = Math.sin(elapsed * 6.5 + e.id - 0.8) * 0.38;
      }
      break;
    }

    case 'stalker': {
      rig.bodyPivot.position.y = 0.72 + Math.sin(elapsed * 3.8 + e.id) * 0.05;

      // Rotate turret head directly toward laser telegraph target when locking on!
      if (rig.headPivot) {
        if (e.telegraphKind === 'laser' && tele > 0.01) {
          const targetWorldYaw = Math.atan2(
            e.telegraphTargetX - e.x,
            e.telegraphTargetZ - e.z,
          );
          rig.headPivot.rotation.y = targetWorldYaw - e.facingAngle;
        } else {
          rig.headPivot.rotation.y = Math.sin(elapsed * 1.6 + e.id) * 0.35;
        }
      }

      // Shift eye/circuit color from Sheikah cyan to Guardian crimson-magenta on telegraph!
      if (rig.glowMat) {
        if (tele > 0.02) {
          const strobe = Math.sin(elapsed * (18 + tele * 30)) > 0 ? 1.0 : 0.65;
          rig.glowMat.color.setHex(tele > 0.75 ? 0xff1e56 : 0xff4d94);
          rig.glowMat.emissive.setHex(0xff1755);
          rig.glowMat.emissiveIntensity = (2.0 + tele * 1.8 + climax) * strobe;
        } else {
          rig.glowMat.color.setHex(0x3cf2e6);
          rig.glowMat.emissive.setHex(0x1de8d8);
          rig.glowMat.emissiveIntensity = 1.85 + climax;
        }
      }

      // 6-legged alternating tripod spider gait
      if (rig.stalkerLegs) {
        for (let i = 0; i < rig.stalkerLegs.length; i++) {
          const leg = rig.stalkerLegs[i];
          const tripodOffset = (i % 2) * Math.PI;
          const legPhase = phase * 2.2 + tripodOffset + i * 0.35;
          const swing = Math.sin(legPhase) * 0.28 * moveFactor;
          const lift = Math.max(0, Math.cos(legPhase)) * 0.26 * moveFactor;

          leg.mount.rotation.y = -leg.baseAngle + swing;
          leg.femurPivot.rotation.z = 0.34 + lift;
          leg.tibiaPivot.rotation.z = -0.30 - lift * 0.85;
        }
      }
      break;
    }

    case 'warden': {
      const stride = Math.sin(phase * 1.25) * 0.42 * moveFactor;
      const stomp = Math.abs(Math.cos(phase * 1.25)) * 0.10 * moveFactor;
      rig.bodyPivot.position.y = 1.32 + stomp;

      if (rig.leftLeg && rig.rightLeg) {
        rig.leftLeg.rotation.x = stride;
        rig.rightLeg.rotation.x = -stride;
      }

      // Floating rune pauldrons bobbing independently
      if (rig.pauldronL && rig.pauldronR) {
        const floatY = Math.sin(elapsed * 2.6) * 0.12;
        rig.pauldronL.position.y = 1.58 + floatY + tele * 0.25;
        rig.pauldronR.position.y = 1.58 - floatY + tele * 0.25;
        rig.pauldronL.rotation.y = Math.sin(elapsed * 1.4) * 0.15;
        rig.pauldronR.rotation.y = -Math.sin(elapsed * 1.4) * 0.15;
      }

      // Spinning Reactor Core chest
      if (rig.coreMesh && rig.coreRing) {
        rig.coreMesh.rotation.y = elapsed * (1.8 + tele * 4.5);
        rig.coreMesh.rotation.x = elapsed * 1.1;
        rig.coreRing.rotation.z = -elapsed * (1.4 + tele * 3.0);
      }

      if (rig.glowMat) {
        if (tele > 0.02) {
          rig.glowMat.color.setHex(e.telegraphKind === 'slam' ? 0xff6b35 : 0xffbe3b);
          rig.glowMat.emissive.setHex(e.telegraphKind === 'slam' ? 0xff3b1f : 0xff9f1c);
          rig.glowMat.emissiveIntensity = 2.2 + tele * 1.8 + climax;
        } else {
          rig.glowMat.color.setHex(0x42f5e3);
          rig.glowMat.emissive.setHex(0x22e3d0);
          rig.glowMat.emissiveIntensity = 2.1 + climax;
        }
      }

      // Dramatic Boss Telegraph Arm Choreography
      if (rig.leftArm && rig.rightArm && rig.leftForearm && rig.rightForearm) {
        if (e.telegraphKind === 'slam' && tele > 0.01) {
          // Raise both colossal stone fists overhead before ground slam!
          const lift = Math.min(1, tele * 1.25);
          rig.leftArm.rotation.set(-2.35 * lift, 0, -0.22);
          rig.rightArm.rotation.set(-2.35 * lift, 0, 0.22);
          rig.leftForearm.rotation.x = -0.35 * lift;
          rig.rightForearm.rotation.x = -0.35 * lift;
        } else if (e.telegraphKind === 'volley' && tele > 0.01) {
          // Open arms wide to channel radial rune orb volley!
          rig.leftArm.rotation.set(-0.65, 0, -0.95 * tele);
          rig.rightArm.rotation.set(-0.65, 0, 0.95 * tele);
          rig.leftForearm.rotation.x = -0.4;
          rig.rightForearm.rotation.x = -0.4;
        } else {
          rig.leftArm.rotation.set(-stride * 0.65, 0, -0.14);
          rig.rightArm.rotation.set(stride * 0.65, 0, 0.14);
          rig.leftForearm.rotation.x = -0.28;
          rig.rightForearm.rotation.x = -0.28;
        }
      }
      break;
    }
  }
  // Ease past the resting height on release, then settle back into the gait.
  const recoil = impact * impact * (2.4 * impact - 1.4);
  const height = poseHeight * (1 - (e.isBoss ? 0.10 : 0.22) * recoil);
  const width = 1 / Math.sqrt(height);
  rig.bodyPivot.scale.set(width, height, width);
}
