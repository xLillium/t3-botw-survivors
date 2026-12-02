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

type Profile = readonly (readonly [number, number])[];

function lathe(profile: Profile, sides = 16) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides);
}

function relief(shape: THREE.Shape, depth: number, bevel: number) {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 5,
  });
  return geo.translate(0, 0, -depth / 2);
}

function plaque(points: Profile, depth: number, bevel: number) {
  return relief(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y))), depth, bevel);
}

// A hooked blade with a hollow between its tip and heel. Its local +X points out from the helm.
function guardianCrest() {
  const s = new THREE.Shape();
  s.moveTo(-0.09, -0.02);
  s.quadraticCurveTo(0.02, 0.21, 0.18, 0.27);
  s.quadraticCurveTo(0.41, 0.34, 0.32, 0.66);
  s.quadraticCurveTo(0.66, 0.36, 0.39, 0.16);
  s.lineTo(0.20, 0.13);
  s.lineTo(0.11, -0.04);
  return relief(s, 0.12, 0.023);
}

// Each ridge rises smoothly out of a narrower conduit and casts its own cel-shadow.
function bandedLimb(length: number, rootRadius: number, tipRadius: number, count: number) {
  const profile: [number, number][] = [[0, -length]];
  for (let i = 0; i < count; i++) {
    const r = THREE.MathUtils.lerp(tipRadius, rootRadius, i / Math.max(1, count - 1));
    for (const [t, width] of [[0, 0.68], [0.18, 0.68], [0.32, 1], [0.76, 0.97], [0.95, 0.72]]) {
      profile.push([r * width, -length + length * (i + t) / count]);
    }
  }
  profile.push([0, 0]);
  return lathe(profile, 10);
}

function part(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material,
  x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  parent.add(mesh);
  return mesh;
}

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
  public readonly lizalTailTipGeo: THREE.BufferGeometry;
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
  public readonly wardenPauldronGeo: THREE.BufferGeometry;
  public readonly wardenUpperArmGeo: THREE.BufferGeometry;
  public readonly wardenGauntletGeo: THREE.BufferGeometry;
  public readonly wardenLegGeo: THREE.BufferGeometry;

  public readonly crest = this.track(guardianCrest());
  public readonly shield = this.track(plaque([[-0.32,0.20],[-0.20,0.31],[0.20,0.31],[0.32,0.20],[0.26,-0.08],[0,-0.33],[-0.26,-0.08]], 0.10, 0.035));
  public readonly rib = this.track(plaque([[-0.09,-0.42],[-0.15,0.03],[-0.07,0.38],[0.06,0.46],[0.09,0.12],[0.04,-0.26]], 0.085, 0.023));
  public readonly circuit = this.track(plaque([[-0.32,0.09],[-0.14,0.09],[-0.04,-0.02],[0.13,-0.02],[0.22,0.08],[0.32,0.08],[0.16,-0.11],[-0.08,-0.11],[-0.18,0.01],[-0.32,0.01]], 0.018, 0.007));
  // Recessed, curling eye ornament on exposed armor faces. Its open tail leads into the joint.
  public readonly scroll = this.track((() => {
    const s = new THREE.Shape();
    s.moveTo(-0.49,-0.05);
    s.bezierCurveTo(-0.28,-0.04,-0.23,0.28,0.08,0.26);
    s.bezierCurveTo(0.39,0.23,0.40,-0.14,0.15,-0.21);
    s.bezierCurveTo(-0.07,-0.28,-0.21,-0.07,-0.08,0.052);
    s.bezierCurveTo(-0.01,0.13,0.14,0.12,0.15,0.025);
    s.bezierCurveTo(-0.02,0.09,-0.07,-0.11,0.09,-0.12);
    s.bezierCurveTo(0.31,-0.17,0.33,0.14,0.10,0.17);
    s.bezierCurveTo(-0.13,0.21,-0.19,-0.12,-0.49,-0.12);
    s.closePath();
    return relief(s,0.024,0.009);
  })());
  public readonly cuff = this.track(lathe([[0,-0.08],[0.83,-0.08],[1,-0.045],[1,0.04],[0.84,0.08],[0,0.08]], 12));
  public readonly buckler = this.track(lathe([[0,-0.045],[0.22,-0.045],[0.29,-0.02],[0.30,0.035],[0.23,0.065],[0.11,0.11],[0,0.115]], 10).rotateX(Math.PI / 2));
  public readonly sabaton = this.track(plaque([[-0.27,-0.03],[-0.25,0.18],[-0.12,0.28],[0.19,0.24],[0.32,0.10],[0.29,-0.04]], 0.52, 0.055));
  public readonly rivet = this.track(new THREE.IcosahedronGeometry(1, 0));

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
    this.chuchuCoreGeo = this.track(new THREE.SphereGeometry(0.19, 9, 6));
    const gleam = new THREE.Shape();
    gleam.moveTo(-0.14, -0.07);
    gleam.quadraticCurveTo(-0.12, 0.12, 0.14, 0.13);
    gleam.quadraticCurveTo(0.01, 0.08, -0.07, -0.04);
    gleam.quadraticCurveTo(-0.13, -0.11, -0.14, -0.07);
    this.chuchuHighlightGeo = this.track(relief(gleam, 0.008, 0.006));
    this.eyeWhiteGeo = this.track(new THREE.SphereGeometry(0.105, 12, 10));
    this.eyeWhiteGeo.scale(1.0, 1.05, 0.55);
    this.eyePupilGeo = this.track(new THREE.SphereGeometry(0.058, 10, 8));
    this.eyePupilGeo.scale(1.0, 1.05, 0.5);

    // 2. Boko goblin raider parts
    this.bokoTorsoGeo = this.track(lathe([[0,-0.27],[0.21,-0.27],[0.29,-0.17],[0.27,0.01],
      [0.31,0.15],[0.22,0.25],[0.15,0.28],[0,0.28]],9).scale(1,1,0.85));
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
    this.bokoClubHeadGeo = this.track(lathe([[0,0.33],[0.06,0.33],[0.10,0.47],[0.16,0.56],
      [0.135,0.68],[0.082,0.77],[0,0.79]],7));
    const wood = this.bokoClubHeadGeo.attributes.position;
    for (let i=0; i<wood.count; i++) {
      const bend = (wood.getY(i)-0.35)*0.27;
      wood.setX(i,wood.getX(i)-bend);
    }
    this.bokoClubHeadGeo.computeVertexNormals();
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
    this.lizalTailSegGeo = this.track(lathe([[0, -0.53],[0.085,-0.53],[0.12,-0.32],[0.17,-0.06],[0.14,0],[0,0]],8)
      .rotateX(Math.PI/2));
    // A continuous tapered curl, with the socket at the tip of the animated first segment.
    const curl = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0,0,0), new THREE.Vector3(0.06,0.02,-0.20),
      new THREE.Vector3(0.24,0.12,-0.34), new THREE.Vector3(0.36,0.27,-0.29),
      new THREE.Vector3(0.32,0.34,-0.14), new THREE.Vector3(0.23,0.29,-0.15),
    ]);
    const tendril = new THREE.TubeGeometry(curl, 12, 0.085, 7, false);
    const center = new THREE.Vector3(), vertex = new THREE.Vector3();
    const points = tendril.attributes.position;
    for (let ring = 0; ring <= 12; ring++) {
      const t = ring / 12;
      curl.getPointAt(t, center);
      for (let side = 0; side <= 7; side++) {
        const i = ring * 8 + side;
        vertex.fromBufferAttribute(points, i).lerp(center, 0.91 * t);
        points.setXYZ(i, vertex.x, vertex.y, vertex.z);
      }
    }
    tendril.computeVertexNormals();
    this.lizalTailTipGeo = this.track(tendril);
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
    this.stalkerFemurGeo = this.track(bandedLimb(0.79, 0.127, 0.089, 5).rotateZ(Math.PI / 2));
    this.stalkerTibiaGeo = this.track(bandedLimb(1.05, 0.13, 0.024, 6));
    this.stalkerJointGeo = this.track(new THREE.OctahedronGeometry(0.11, 0));

    // 6. Towering Ancient Warden Colossus Boss parts
    this.wardenChestGeo = this.track(lathe([[0,-0.78],[0.49,-0.78],[0.62,-0.64],[0.57,-0.53],
      [0.82,-0.39],[0.99,-0.02],[1.04,0.28],[0.96,0.47],[0.66,0.67],[0.49,0.70],[0,0.70]], 24));
    const chestPos = this.wardenChestGeo.attributes.position;
    for (let i = 0; i < chestPos.count; i++) {
      const x = chestPos.getX(i), z = chestPos.getZ(i);
      const flute = 0.97 + 0.055 * Math.cos(8 * Math.atan2(x, z));
      chestPos.setXYZ(i, x * flute * 1.08, chestPos.getY(i), z * flute * 0.71);
    }
    this.wardenChestGeo.computeVertexNormals();
    this.wardenPelvisGeo = this.track(lathe([[0,-0.28],[0.43,-0.28],[0.64,-0.08],[0.63,0.08],[0.50,0.22],[0,0.22]],12));
    this.wardenCoreGeo = this.track(new THREE.IcosahedronGeometry(0.25, 0));
    this.wardenCoreRingGeo = this.track(new THREE.TorusGeometry(0.41, 0.052, 6, 24));
    this.wardenMaskGeo = this.track(lathe([[0,-0.22],[0.35,-0.22],[0.55,-0.07],[0.62,0.02],[0.60,0.12],
      [0.52,0.28],[0.33,0.40],[0.12,0.45],[0,0.46]],20).scale(1,1,0.90));
    this.wardenPauldronGeo = this.track(plaque([[-0.49,0.03],[-0.30,0.23],[0.03,0.31],[0.43,0.20],
      [0.53,0.03],[0.37,-0.17],[0.02,-0.25],[-0.37,-0.18]], 0.65, 0.07));
    this.wardenUpperArmGeo = this.track(bandedLimb(0.84, 0.245, 0.18, 5));
    this.wardenGauntletGeo = this.track(plaque([[-0.27,0.02],[-0.35,-0.19],[-0.31,-0.53],[-0.16,-0.68],
      [0.19,-0.67],[0.34,-0.47],[0.29,-0.12],[0.19,0.03]], 0.44, 0.06));
    this.wardenLegGeo = this.track(bandedLimb(1.06, 0.32, 0.25, 3));
  }

  private track<T extends THREE.BufferGeometry>(geo: T): T {
    this.disposables.push(geo);
    return geo;
  }

  private createBatWingGeometry(): THREE.BufferGeometry {
    // A pitched wrist and three trailing cusps break the wing silhouette in plan and profile.
    const positions = new Float32Array([
      0,0,0.06, 0.42,0.16,0.18, 0.92,0.01,-0.05, 0.70,-0.035,-0.08,
      0.58,-0.13,-0.34, 0.42,-0.055,-0.19, 0.25,-0.12,-0.31, 0,-0.02,-0.13,
    ]);
    const indices = [0,1,7, 1,6,7, 1,5,6, 1,4,5, 1,3,4, 1,2,3];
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
  eyeShutter?: THREE.Group;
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
  const drivers = new Set<THREE.Object3D>([rig.bodyPivot]);
  for (const node of [rig.headPivot, rig.eyeShutter, rig.leftArm, rig.rightArm, rig.leftForearm, rig.rightForearm,
    rig.leftLeg, rig.rightLeg, rig.pauldronL, rig.pauldronR, rig.coreMesh, rig.coreRing]) {
    if (node) drivers.add(node);
  }
  for (const leg of rig.stalkerLegs ?? []) {
    drivers.add(leg.femurPivot);
    drivers.add(leg.tibiaPivot);
  }
  const bones: THREE.Bone[] = [];
  const boneIndexByDriver = new Map<THREE.Object3D, number>();
  const batches = new Map<string, { source: THREE.Mesh; parts: THREE.BufferGeometry[] }>();
  for (const mesh of sources) {
    let driver: THREE.Object3D = mesh;
    while (!drivers.has(driver) && driver.parent) driver = driver.parent;
    let boneIndex = boneIndexByDriver.get(driver);
    if (boneIndex === undefined) {
      const bone = new THREE.Bone();
      driver.add(bone);
      bone.updateWorldMatrix(true, false);
      boneIndex = bones.push(bone) - 1;
      boneIndexByDriver.set(driver, boneIndex);
    }
    const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    geometry.deleteAttribute('uv');
    const count = geometry.attributes.position.count;
    const material = mesh.material as THREE.MeshToonMaterial;
    if (material === rig.primaryMat || material === rig.secondaryMat) {
      material.vertexColors = true;
      const tint = new THREE.Color(mesh.userData.tint ?? 0xffffff);
      const colors = new Float32Array(count * 3);
      // Broad mineral variation follows the assembled shell so seams do not interrupt the grain.
      const position = geometry.attributes.position;
      const normal = geometry.attributes.normal;
      for (let i = 0; i < count; i++) {
        const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
        const grain = 0.84 + 0.065 * Math.sin(x * 9 + y * 5 + z * 3)
          + 0.055 * Math.sin(y * 12 - x * 4) + 0.07 * normal.getY(i);
        colors[i * 3] = tint.r * grain;
        colors[i * 3 + 1] = tint.g * grain;
        colors[i * 3 + 2] = tint.b * grain;
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      mesh.castShadow = mesh.receiveShadow = true;
    }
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
  // Only articulated frames survive the bake. Static decorative meshes need no scene traversal.
  for (let i = sources.length - 1; i >= 0; i--) {
    if (!drivers.has(sources[i])) sources[i].removeFromParent();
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

// Endless can accumulate Wardens. Spare slots share the four baked geometries and rest-pose
// inverses. Only joints and the three materials which react to combat are private to a slot.
export function cloneWardenRig(source: EnemyRigInstance): EnemyRigInstance {
  const frames = new Map<THREE.Object3D, THREE.Object3D>();
  const copyFrame = (node: THREE.Object3D): THREE.Object3D => {
    const frame = node.clone(false);
    frames.set(node, frame);
    for (const child of node.children) {
      if (!(child instanceof THREE.SkinnedMesh)) frame.add(copyFrame(child));
    }
    return frame;
  };
  const root = copyFrame(source.root) as THREE.Group;
  const frame = <T extends THREE.Object3D>(node: T) => frames.get(node)! as T;
  const original = source.skeleton!;
  const skeleton = new THREE.Skeleton(original.bones.map(frame), original.boneInverses);
  const copyMaterial = (material: THREE.MeshToonMaterial) => {
    const copy = createBotwToonMaterial(material.userData.palette);
    copy.vertexColors = material.vertexColors;
    return copy;
  };
  const primaryMat = copyMaterial(source.primaryMat);
  const secondaryMat = copyMaterial(source.secondaryMat);
  const glowMat = copyMaterial(source.glowMat!);
  for (const node of source.root.children) {
    if (!(node instanceof THREE.SkinnedMesh)) continue;
    const mesh = node.clone(false);
    if (mesh.material === source.primaryMat) mesh.material = primaryMat;
    if (mesh.material === source.secondaryMat) mesh.material = secondaryMat;
    if (mesh.material === source.glowMat) mesh.material = glowMat;
    mesh.bind(skeleton, node.bindMatrix);
    root.add(mesh);
  }
  return {
    ...source, root, skeleton, bodyPivot: frame(source.bodyPivot), headPivot: frame(source.headPivot!),
    eyeShutter: frame(source.eyeShutter!),
    leftArm: frame(source.leftArm!), rightArm: frame(source.rightArm!),
    leftForearm: frame(source.leftForearm!), rightForearm: frame(source.rightForearm!),
    leftLeg: frame(source.leftLeg!), rightLeg: frame(source.rightLeg!),
    pauldronL: frame(source.pauldronL!), pauldronR: frame(source.pauldronR!),
    coreMesh: frame(source.coreMesh!), coreRing: frame(source.coreRing!),
    primaryMat, secondaryMat, glowMat, ownedMaterials: [primaryMat, secondaryMat, glowMat],
    batchedGeometries: undefined,
  };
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
    opacity: 0.66,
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

  for (const [x, y, z, size] of [[0.24, 0.08, 0.10, 0.42], [-0.20, -0.02, 0.18, 0.34], [0.02, 0.22, -0.05, 0.28]]) {
    const bubble = part(core, bank.chuchuCoreGeo, secondaryMat, x, y, z, size, size, size);
    part(bubble, bank.rivet, highlightMat, -0.065, 0.085, 0.135, 0.055, 0.037, 0.028);
  }

  // Glossy anime/BotW jelly highlight crescent
  const highlight = new THREE.Mesh(bank.chuchuHighlightGeo, highlightMat);
  highlight.position.set(-0.20, 0.61, 0.31);
  highlight.rotation.set(-0.58, -0.38, 0.12);
  bodyPivot.add(highlight);

  // Expressive wide round eyes on front (+Z)
  for (const side of [-1, 1]) {
    const eyeW = new THREE.Mesh(bank.eyeWhiteGeo, eyeWhiteMat);
    eyeW.userData.blinkable = true;
    eyeW.position.set(side * 0.16, 0.43, 0.41);
    eyeW.rotation.y = side * 0.22;
    bodyPivot.add(eyeW);

    const pupil = new THREE.Mesh(bank.eyePupilGeo, eyePupilMat);
    pupil.userData.blinkable = true;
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
  snout.position.set(0, 0.10, 0.26);
  snout.scale.set(1.38, 1.07, 1.07);
  headPivot.add(snout);

  const horn = new THREE.Mesh(bank.bokoHornGeo, boneMat);
  horn.position.set(0, 0.42, 0.04);
  horn.rotation.x = 0.22;
  headPivot.add(horn);
  part(headPivot, bank.cuff, secondaryMat, 0, 0.37, 0.03, 0.077, 0.28, 0.077);
  for (const side of [-1, 1]) {
    const brow = part(headPivot, bank.rib, secondaryMat, side * 0.125, 0.24, 0.232, 0.40, 0.29, 0.50);
    brow.rotation.z = side * -1.05;
    const muzzle = part(headPivot, bank.eyeWhiteGeo, primaryMat, side * 0.062, 0.11, 0.31, 0.68, 0.56, 0.65);
    part(muzzle, bank.eyePupilGeo, secondaryMat, 0, 0.012, 0.038, 0.85, 0.84, 0.7);
  }

  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(bank.bokoEarGeo, primaryMat);
    ear.position.set(side * 0.20, 0.18, -0.02);
    ear.scale.x = side;
    ear.rotation.z = side * -0.18;
    headPivot.add(ear);

    const eye = new THREE.Mesh(bank.eyePupilGeo, eyeMat);
    eye.userData.blinkable = true;
    eye.position.set(side * 0.11, 0.18, 0.24);
    eye.scale.set(1.25, 0.9, 1.0);
    headPivot.add(eye);
    const tusk = part(headPivot, bank.bokoClubSpikeGeo, boneMat, side * 0.13, 0.07, 0.305, 0.45, 0.72, 0.45);
    tusk.rotation.z = -side * 0.38;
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
  for (const leg of [leftLeg, rightLeg]) {
    part(leg, bank.bokoHeadGeo, secondaryMat, 0, -0.32, 0.057, 0.40, 0.30, 0.57);
  }

  // Articulated Arms + Gnarled Boko Club in right hand
  const leftArm = new THREE.Group();
  leftArm.position.set(0.28, 0.46, 0);
  const leftArmMesh = new THREE.Mesh(bank.bokoLimbGeo, primaryMat);
  leftArmMesh.castShadow = true;
  leftArm.add(leftArmMesh);
  const buckler = part(leftArm, bank.buckler, secondaryMat, 0.12, -0.25, 0.11);
  buckler.rotation.set(-0.24, 0.75, -0.12);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + 0.55;
    part(buckler, bank.rivet, boneMat, Math.cos(a) * 0.22, Math.sin(a) * 0.22, 0.059, 0.03, 0.03, 0.034);
  }
  part(buckler, bank.bokoClubSpikeGeo, boneMat, 0, 0, 0.15, 1.65, 1.3, 1.65).rotation.x = Math.PI / 2;
  for (const x of [-0.10, 0.10]) {
    part(buckler, bank.rib, boneMat, x, 0.02, 0.080, 0.16, 0.34, 0.20).rotation.z = -0.32;
  }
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
  clubHead.rotation.z = 0.11;
  for (const y of [0.32, 0.40]) part(clubGroup, bank.cuff, boneMat, -0.015, y, 0, 0.065, 0.22, 0.065);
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
  eye.userData.blinkable = true;
  eye.position.set(0, 0.04, 0.24);
  eye.scale.set(1.15, 0.95, 0.9);
  bodyPivot.add(eye);
  const inkMat = new THREE.MeshBasicMaterial({ color: '#23172d' });
  part(bodyPivot, bank.eyePupilGeo, inkMat, 0, 0.04, 0.288, 0.46, 1.19, 0.53).userData.blinkable = true;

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

  for (const wing of [leftWingMesh, rightWingMesh]) {
    const wrist = new THREE.Vector3(0.42, 0.16, 0.18);
    for (const tip of [[0.92,0.01,-0.05], [0.58,-0.13,-0.34], [0.25,-0.12,-0.31], [0,0,0.06]]) {
      const end = new THREE.Vector3(...tip);
      const delta = end.sub(wrist);
      const rib = part(wing, bank.rivet, primaryMat, wrist.x + delta.x / 2, wrist.y + delta.y / 2 + 0.015,
        wrist.z + delta.z / 2, 0.037, delta.length() * 0.60, 0.035);
      rib.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
    }
    part(wing, bank.crest, primaryMat, 0.84, 0.01, -0.04, 0.24, 0.25, 0.28).rotation.z = -0.75;
  }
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
      inkMat,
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
  for (let i = 0; i < 5; i++) {
    const fin = part(bodyPivot, bank.lizalCrestGeo, crestMat, 0, 0.60 - i * 0.11, -0.09 - i * 0.023,
      1, 0.83 - i * 0.09, 0.80 - i * 0.08);
    fin.rotation.y = Math.PI;
  }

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
  crest.rotation.y = Math.PI;

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(bank.eyePupilGeo, eyeMat);
    eye.position.set(side * 0.12, 0.05, 0.22);
    eye.userData.blinkable = true;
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
  part(tailTip, bank.lizalTailTipGeo, primaryMat, 0, -0.04, 0);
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
  const guard = part(leftArm, bank.shield, secondaryMat, 0.055, 0.01, 0.03, 0.64, 0.66, 0.85);
  guard.rotation.set(-0.67, 0.70, 0.18);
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
  for (const side of [-1, 1]) {
    const tine = part(spear, bank.crest, secondaryMat, side * 0.025, 0, 0.69, 0.43, 0.64, 0.50);
    tine.rotation.set(Math.PI / 2, side < 0 ? Math.PI : 0, 0);
  }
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
    color: '#a58560',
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

  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI / 5;
    const rib = part(bell, bank.rib, secondaryMat, Math.sin(a) * 0.695, 0.52, Math.cos(a) * 0.695, 1, 0.86, 0.9);
    rib.rotation.order = 'YXZ';
    rib.rotation.set(-0.41, a, 0.10);
    if (i % 2 === 0) {
      const relief = part(bell, bank.scroll, secondaryMat, Math.sin(a+0.29)*0.692, 0.55, Math.cos(a+0.29)*0.692, 0.46, 0.53, 0.42);
      relief.rotation.order = 'YXZ';
      relief.rotation.set(-0.44, a+0.29, 0);
    }
    const foot = part(bell, bank.shield, primaryMat, Math.sin(a) * 0.77, 0.28, Math.cos(a) * 0.77, 0.71, 0.48, 0.52);
    foot.rotation.y = a;
    foot.userData.tint = 0xa2c2b8;
  }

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

  const eyeShutter = new THREE.Group();
  eyeShutter.position.set(0, 0.20, 0.49);
  headPivot.add(eyeShutter);
  part(eyeShutter, bank.stalkerEyeLensGeo, glowMat, 0, 0, 0);
  const turretIris = part(eyeShutter, bank.stalkerEyeRimGeo, primaryMat, 0, 0, 0.10, 0.48, 0.48, 0.45);
  turretIris.userData.tint = 0x80919c;
  part(headPivot, bank.cuff, primaryMat, 0, 0.34, 0, 0.47, 0.7, 0.47);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI * (0.25 + i / 2);
    const prong = part(headPivot, bank.crest, secondaryMat, Math.cos(a) * 0.34, 0.34, -Math.sin(a) * 0.34, 0.50, 0.57, 0.53);
    prong.rotation.y = a;
  }
  for (let i = 0; i < 4; i++) {
    const patina = part(headPivot, bank.rivet, secondaryMat, -0.23 + i * 0.09, 0.42, -0.07 + 0.05 * (i % 2), 0.15, 0.068, 0.16);
    patina.userData.tint = 0x7bb074;
  }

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
    const hipSocket = part(femurPivot, bank.cuff, primaryMat, 0.18, 0, 0, 0.14, 0.46, 0.14);
    hipSocket.rotation.z = Math.PI / 2;

    const tibiaPivot = new THREE.Group();
    tibiaPivot.position.set(0.76, 0, 0);
    tibiaPivot.rotation.z = -0.32;
    const kneeJoint = new THREE.Mesh(bank.stalkerJointGeo, secondaryMat);
    const tibiaMesh = new THREE.Mesh(bank.stalkerTibiaGeo, primaryMat);
    tibiaMesh.castShadow = true;
    tibiaPivot.add(kneeJoint, tibiaMesh);
    part(tibiaPivot, bank.cuff, secondaryMat, 0, -0.32, 0, 0.121, 0.35, 0.121);
    part(tibiaPivot, bank.cuff, secondaryMat, 0, -0.61, 0, 0.087, 0.28, 0.087);
    const kneeCap = part(tibiaPivot, bank.shield, primaryMat, 0.04, -0.07, 0, 0.53, 0.67, 0.72);
    kneeCap.rotation.y = Math.PI / 2;
    const claw = part(tibiaPivot, bank.crest, secondaryMat, 0, -0.90, 0, 0.22, 0.31, 0.31);
    claw.rotation.z = Math.PI;

    femurPivot.add(tibiaPivot);
    mount.add(femurPivot);
    bodyPivot.add(mount);

    stalkerLegs.push({ mount, femurPivot, tibiaPivot, baseAngle });
  }

  return {
    kind: 'stalker',
    eyeShutter,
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
    color: '#486269',
    rimColor: '#ffad7a',
    rimStrength: 0.58,
    rimPower: 2.1,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#b1885e',
    rimColor: '#fff2be',
    rimStrength: 0.56,
    rimPower: 2.0,
  });
  const glowMat = createBotwToonMaterial({
    color: '#52f8ff',
    emissive: '#00d8f5',
    emissiveIntensity: 2.4,
  });

  part(bodyPivot, bank.wardenPelvisGeo, primaryMat, 0, 0.06, 0);
  part(bodyPivot, bank.cuff, secondaryMat, 0, 0.24, 0, 0.57, 0.69, 0.55);
  const chest = part(bodyPivot, bank.wardenChestGeo, primaryMat, 0, 1.01, 0);
  const outline = createOutlineMesh(bank.wardenChestGeo, 0.025, '#17252a');
  chest.add(outline);
  function ink(mesh: THREE.Mesh) {
    const hull = new THREE.Mesh(mesh.geometry, outline.material);
    hull.renderOrder = -1;
    mesh.add(hull);
  }

  // Swept shell ribs leave the frontal aperture clear. Their feet overlap the waist like roof tiles.
  for (let i = 1; i < 12; i++) {
    const a = i * Math.PI / 6;
    const rib = part(chest, bank.rib, secondaryMat, Math.sin(a) * 1.02, 0.11, Math.cos(a) * 0.70, 1.14, 1.18, 0.89);
    rib.rotation.order = 'YXZ';
    rib.rotation.set(0.13, a, -0.16);
    const skirt = part(bodyPivot, bank.shield, primaryMat, Math.sin(a) * 0.57, 0.04, Math.cos(a) * 0.52, 0.68, 0.90, 0.58);
    skirt.rotation.y = a;
    skirt.userData.tint = 0xc3c6b5;
  }
  const backPlate = part(chest, bank.shield, secondaryMat, 0, 0.16, -0.69, 1.55, 1.47, 0.79);
  backPlate.rotation.y = Math.PI;
  part(backPlate, bank.scroll, primaryMat, 0.015, 0.04, 0.085, 0.64, 0.70, 0.48);
  for (const side of [-1, 1]) {
    const vent = part(chest, bank.circuit, glowMat, side * 0.52, -0.05, -0.63, 0.74, 0.76, 0.56);
    vent.rotation.y = Math.PI - side * 0.39;
  }
  // The lens sits inside a dark socket. Three offset teeth make the spinning bezel readable.
  const socket = part(bodyPivot, bank.cuff, primaryMat, 0, 1.12, 0.68, 0.47, 0.72, 0.47);
  socket.rotation.x = Math.PI / 2 - 0.17;
  socket.userData.tint = 0x597c81;
  const coreMesh = part(bodyPivot, bank.wardenCoreGeo, glowMat, 0, 1.12, 0.75);
  const coreRing = part(bodyPivot, bank.wardenCoreRingGeo, secondaryMat, 0, 1.13, 0.81);
  part(bodyPivot, bank.wardenCoreRingGeo, glowMat, 0, 1.13, 0.82, 0.73, 0.73, 0.46);
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI * 2 / 3;
    part(coreRing, bank.shield, secondaryMat, Math.sin(a) * 0.38, Math.cos(a) * 0.38, 0.018, 0.39, 0.43, 0.48).rotation.z = -a;
  }

  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.89, 0.09);
  bodyPivot.add(headPivot);
  const mask = part(headPivot, bank.wardenMaskGeo, primaryMat, 0, 0.10, 0);
  ink(mask);
  const brow = part(headPivot, bank.cuff, secondaryMat, 0, 0.22, 0, 0.61, 0.56, 0.55);
  brow.userData.tint = 0xdfbb8b;
  for (let i = 0; i < 4; i++) {
    const a = (0.23 + i * 0.5) * Math.PI;
    const crest = part(headPivot, bank.crest, secondaryMat, Math.cos(a) * 0.37, 0.32, -Math.sin(a) * 0.37, 0.86, i < 2 ? 1.0 : 0.74, 0.86);
    crest.rotation.y = a;
  }
  for (const side of [-1, 1]) {
    const cheek = part(headPivot, bank.shield, primaryMat, side * 0.35, 0.05, 0.36, 0.56, 0.80, 0.7);
    cheek.rotation.set(0.04, side * 0.49, side * -0.19);
    cheek.userData.tint = 0xb9c0ad;
  }
  const shutter = part(headPivot, bank.stalkerEyeRimGeo, secondaryMat, 0, 0.12, 0.53, 1.68, 1.01, 0.84);
  shutter.rotation.x = -0.14;
  const eyeShutter = new THREE.Group();
  eyeShutter.position.set(0, 0.12, 0.54);
  headPivot.add(eyeShutter);
  part(eyeShutter, bank.stalkerEyeLensGeo, glowMat, 0, 0, 0, 1.48, 0.83, 0.60);

  const iris = part(eyeShutter, bank.stalkerEyeRimGeo, primaryMat, 0, 0, 0.073, 0.43, 0.43, 0.38);
  iris.userData.tint = 0x627a7f;

  const buildPauldron = (side: number) => {
    const mantle = part(bodyPivot, bank.wardenPauldronGeo, primaryMat, side * 1.25, 1.63, -0.02);
    mantle.rotation.z = -side * 0.18;
    ink(mantle);
    const crest = part(mantle, bank.scroll, secondaryMat, 0.0, 0.319, 0.08, 0.80, 0.86, 0.7);
    crest.rotation.set(-Math.PI / 2, 0, side > 0 ? 0 : Math.PI);
    part(mantle, bank.wardenPauldronGeo, secondaryMat, 0, -0.14, 0, 0.94, 0.55, 0.96);
    part(mantle, bank.circuit, glowMat, 0.01, 0.045, 0.405, 1.05, 1.13, 0.9);
    if (side > 0) {
      for (let i = 0; i < 5; i++) {
        const moss = part(mantle, bank.rivet, secondaryMat, -0.22 + 0.105 * i,
          0.30 - 0.018 * Math.abs(i-2), -0.12 + (i % 2) * 0.09, 0.18, 0.09, 0.20);
        moss.userData.tint = i % 2 ? 0x83a85e : 0x638d66;
      }
    }
    return mantle;
  };
  const pauldronL = buildPauldron(1);
  const pauldronR = buildPauldron(-1);

  const buildColossusArm = (side: number) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 1.23, 1.35, 0);
    part(shoulder, bank.wardenUpperArmGeo, secondaryMat, 0, 0, 0);
    for (const y of [-0.28, -0.58]) part(shoulder, bank.cuff, primaryMat, 0, y, 0, 0.235, 0.42, 0.235);
    const forearm = new THREE.Group();
    forearm.position.set(0, -0.84, 0);
    part(forearm, bank.stalkerJointGeo, glowMat, 0, 0, 0, 1.72, 1.72, 1.72);
    const fist = part(forearm, bank.wardenGauntletGeo, primaryMat, 0, -0.13, 0);
    ink(fist);
    part(fist, bank.shield, secondaryMat, 0, -0.22, 0.27, 0.87, 0.83, 0.6);
    part(fist, bank.scroll, primaryMat, 0, -0.18, 0.328, 0.54, 0.54, 0.50);
    for (let i = -1; i <= 1; i++) {
      part(fist, bank.shield, primaryMat, i * 0.19, -0.59, 0.24, 0.28, 0.54, 0.68);
      part(fist, bank.rivet, glowMat, i * 0.19, -0.51, 0.30, 0.053, 0.063, 0.043);
    }
    shoulder.add(forearm);
    bodyPivot.add(shoulder);
    return { shoulder, forearm };
  };
  const armL = buildColossusArm(1);
  const armR = buildColossusArm(-1);

  const buildLeg = (side: number) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.48, -0.12, 0);
    part(leg, bank.wardenLegGeo, primaryMat, 0, 0, 0);
    part(leg, bank.shield, secondaryMat, 0, -0.30, 0.27, 0.98, 0.95, 0.92);
    part(leg, bank.shield, primaryMat, 0, -0.30, 0.33, 0.67, 0.64, 0.43);
    part(leg, bank.rib, primaryMat, 0, -0.75, 0.23, 1.78, 0.61, 0.92).userData.tint = 0xb7c7bd;
    const boot = part(leg, bank.sabaton, primaryMat, 0, -1.085, 0.10, 1, 0.91, 1.23);
    ink(boot);
    part(leg, bank.sabaton, secondaryMat, 0, -1.09, 0.33, 0.97, 0.53, 0.58);
    bodyPivot.add(leg);
    return leg;
  };
  const leftLeg = buildLeg(1);
  const rightLeg = buildLeg(-1);
  return {
    kind: 'warden',
    eyeShutter,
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
    basePrimaryHex: 0x486269,
    elitePrimaryHex: 0x586168,
    lastFlash: -1,
    lastElite: false,
  };
}

const impactWhite = new THREE.Color(0xffffff);

/** Integer avalanche hash, independent of pool order and simulation randomness. */
export function enemyNoise(id: number): number {
  let bits = Math.imul(id ^ (id >>> 16), 0x21f0aaad);
  bits = Math.imul(bits ^ (bits >>> 15), 0x735a2d97);
  return ((bits ^ (bits >>> 15)) >>> 0) / 4294967296;
}

export interface HitPose {
  leanX: number;
  leanZ: number;
  squash: number;
  offsetX: number;
  offsetZ: number;
}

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
  hit?: HitPose,
  motion = 1,
): void {
  const eliteScale = e.isElite && !e.isBoss ? 1.22 : 1.0;
  rig.root.position.set(e.x + (hit?.offsetX ?? 0), groundY, e.z + (hit?.offsetZ ?? 0));
  rig.root.rotation.set(hit?.leanZ ?? 0, e.facingAngle, -(hit?.leanX ?? 0), 'YXZ');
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
    const armored = rig.kind === 'warden' || rig.kind === 'stalker';
    rig.primaryMat.emissiveIntensity = (jelly ? 0.30 : 0) + flash * (armored ? 0.44 : 3.2);
    rig.secondaryMat.emissiveIntensity = (jelly ? 0.90 : 0) + flash * (armored ? 0.64 : 2.8);
    rig.lastFlash = flash;
  }

  const seed = enemyNoise(e.id);
  const offset = seed * Math.PI * 2;
  const rate = 0.86 + enemyNoise(~e.id) * 0.30;
  const phase = e.walkPhase * rate + offset;
  const localTime = elapsed * rate + offset;
  const speed = Math.sqrt(e.vx * e.vx + e.vz * e.vz);
  const moveFactor = THREE.MathUtils.clamp(speed / 3.5, 0.2, 1.2) * motion;
  const tele = THREE.MathUtils.clamp(e.telegraphProgress, 0, 1);
  let poseHeight = 1;
  if (rig.eyeShutter) {
    // One jittered center per 5.25 s cell, giving 3.5–7.0 s between closures.
    const clock = elapsed + 5.25 * seed;
    const cycle = Math.floor(clock / 5.25);
    const center = 1.75 + 1.75 * enemyNoise(e.id ^ Math.imul(cycle + 1, 0x9e3779b1));
    const distance = Math.abs(clock - cycle * 5.25 - center);
    const blink = tele <= 0.05 && impact === 0 ? 1 - THREE.MathUtils.smoothstep(distance, 0, 0.07) : 0;
    rig.eyeShutter.scale.y = 1 - 0.88 * blink * motion;
  }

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
      rig.bodyPivot.position.y = 0.72 + Math.sin(localTime * 3.8) * 0.05 * motion;

      // Rotate turret head directly toward laser telegraph target when locking on!
      if (rig.headPivot) {
        if (e.telegraphKind === 'laser' && tele > 0.01) {
          const targetWorldYaw = Math.atan2(
            e.telegraphTargetX - e.x,
            e.telegraphTargetZ - e.z,
          );
          rig.headPivot.rotation.y = targetWorldYaw - e.facingAngle;
        } else {
          rig.headPivot.rotation.y = Math.sin(localTime * 1.6) * 0.35 * motion;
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
      const slam = e.telegraphKind === 'slam' ? tele : 0;
      const volley = e.telegraphKind === 'volley' ? tele : 0;
      rig.bodyPivot.position.y = 1.32 + stomp + Math.sin(localTime * 2.2) * 0.025 * motion - 0.12 * slam;
      rig.bodyPivot.rotation.x = -0.12 * slam;
      if (rig.headPivot) {
        rig.headPivot.rotation.x = -0.18 * slam + 0.09 * volley;
        rig.headPivot.rotation.y = Math.sin(localTime * 1.8) * (1 - tele) * 0.11 * motion;
      }

      if (rig.leftLeg && rig.rightLeg) {
        rig.leftLeg.rotation.x = stride;
        rig.rightLeg.rotation.x = -stride;
      }

      // Floating rune pauldrons bobbing independently
      if (rig.pauldronL && rig.pauldronR) {
        const floatY = Math.sin(localTime * 2.6) * 0.12 * motion;
        rig.pauldronL.position.y = 1.58 + floatY + tele * 0.25;
        rig.pauldronR.position.y = 1.58 - floatY + tele * 0.25;
        rig.pauldronL.rotation.z = -0.18 + tele * 0.40;
        rig.pauldronR.rotation.z = 0.18 - tele * 0.40;
        rig.pauldronL.rotation.y = Math.sin(localTime * 1.4) * 0.15 * motion;
        rig.pauldronR.rotation.y = -rig.pauldronL.rotation.y;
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
          rig.leftArm.rotation.set(-0.65, 0, 1.22 * tele);
          rig.rightArm.rotation.set(-0.65, 0, -1.22 * tele);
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
  const height = poseHeight * (1 - (hit?.squash ?? 0));
  const width = 1 / Math.sqrt(height);
  rig.bodyPivot.scale.set(width, height, width);
}
