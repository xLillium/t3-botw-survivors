import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { EnemyKind, EnemySnapshot } from '../types/contracts';
import { createOutlineMesh as outline } from '../utils/toonMaterial';
import { createEnemyToonMaterial as createBotwToonMaterial } from './toonMaterial';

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

// A moss hummock with a ragged overhanging lip. The back sits on the ledge
// and the front breaks into hanging lobes, all visible from the high camera.
function mossShelf() {
  const pos: number[] = [], idx: number[] = [];
  for (let col=0; col<=12; col++) {
    const t=col/12, x=2*t-1;
    const edge=Math.sin(Math.PI*t);
    const fringe=0.25+0.65*Math.pow(0.5+0.5*Math.cos(t*25+0.8),2);
    const tip=edge*fringe;
    pos.push(x,0,-0.36*edge, x,edge*(0.21+0.08*Math.sin(21*t)),0.24*edge,
      x,0.07*edge,0.70*edge, x+0.08*tip,-tip,0.75*edge);
    if (!col) continue;
    for (let row=0;row<3;row++) {
      const i=col*4+row;
      idx.push(i-4,i-3,i,i,i-3,i+1);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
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

  public readonly moss = this.track(mossShelf());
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
    this.chuchuJellyGeo = this.track(lathe([[0,0],[0.44,0.015],[0.54,0.09],[0.565,0.22],
      [0.55,0.36],[0.48,0.54],[0.36,0.70],[0.21,0.80],[0.09,0.83],[0,0.84]], 24));
    this.chuchuCoreGeo = this.track(new THREE.SphereGeometry(0.19, 9, 6));
    const gleam = new THREE.Shape();
    gleam.moveTo(-0.14, -0.07);
    gleam.quadraticCurveTo(-0.12, 0.12, 0.14, 0.13);
    gleam.quadraticCurveTo(0.01, 0.08, -0.07, -0.04);
    gleam.quadraticCurveTo(-0.13, -0.11, -0.14, -0.07);
    this.chuchuHighlightGeo = this.track(relief(gleam, 0.008, 0.006));
    this.eyeWhiteGeo = this.track(new THREE.SphereGeometry(0.105, 10, 7));
    this.eyeWhiteGeo.scale(1.0, 1.05, 0.55);
    this.eyePupilGeo = this.track(new THREE.SphereGeometry(0.058, 8, 6));
    this.eyePupilGeo.scale(1.0, 1.05, 0.5);

    // 2. Boko goblin raider parts
    this.bokoTorsoGeo = this.track(lathe([[0,-0.27],[0.21,-0.27],[0.29,-0.17],[0.27,0.01],
      [0.31,0.15],[0.22,0.25],[0.15,0.28],[0,0.28]],9).scale(1,1,0.85));
    // Taper the jaw under the cheekbones. The nose projects past the forehead in profile.
    this.bokoHeadGeo = this.track(lathe([[0,-0.23],[0.15,-0.20],[0.24,-0.11],[0.29,0.025],
      [0.265,0.13],[0.19,0.21],[0.065,0.25],[0,0.25]],12).scale(1.13,0.94,0.89));
    this.bokoSnoutGeo = this.track(lathe([[0,-0.11],[0.10,-0.10],[0.15,-0.045],
      [0.14,0.065],[0.105,0.105],[0,0.108]],10).scale(1.1,1,0.8).rotateX(1.42));
    this.bokoEarGeo = this.track(plaque([[-0.06,0.05],[0.08,0.13],[0.32,0.16],[0.49,0.22],
      [0.37,0.07],[0.20,-0.055],[0.05,-0.10],[-0.05,-0.04]],0.042,0.019));
    this.bokoHornGeo = this.track(lathe([[0,-0.11],[0.072,-0.11],[0.084,-0.04],[0.065,0.00],
      [0.074,0.02],[0.050,0.10],[0.057,0.12],[0,0.26]],7));
    this.bokoLoinclothGeo = this.track(new THREE.CylinderGeometry(0.28, 0.33, 0.25, 9));
    this.bokoLimbGeo = this.track(new THREE.CapsuleGeometry(0.078, 0.28, 2, 8));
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
    this.lizalTorsoGeo = this.track(lathe([[0,-0.33],[0.16,-0.31],[0.205,-0.18],[0.185,-0.04],[0.245,0.16],[0.19,0.27],[0.13,0.34],[0,0.34]],10));
    this.lizalHeadGeo = this.track(lathe([[0,-0.24],[0.11,-0.23],[0.195,-0.12],[0.19,0.02],
      [0.12,0.12],[0.10,0.31],[0.062,0.36],[0,0.37]],9).scale(1,1,0.72).rotateX(Math.PI/2));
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
    this.lizalLimbGeo = this.track(new THREE.CapsuleGeometry(0.072, 0.34, 2, 8));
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
    this.stalkerHeadGeo = this.track(lathe([[0,-0.22],[0.52,-0.22],[0.54,-0.14],[0.48,-0.08],[0.44,0.13],[0.43,0.20],[0.32,0.31],[0.15,0.35],[0,0.35]],18));
    this.stalkerEyeRimGeo = this.track(new THREE.TorusGeometry(0.16, 0.042, 8, 16));
    this.stalkerEyeLensGeo = this.track(new THREE.SphereGeometry(0.135, 12, 10));
    this.stalkerRuneRingGeo = this.track(new THREE.CylinderGeometry(0.79, 0.81, 0.09, 14, 1, true));
    this.stalkerFemurGeo = this.track(bandedLimb(1.05, 0.192, 0.134, 6).rotateZ(Math.PI / 2));
    this.stalkerTibiaGeo = this.track(bandedLimb(1.05, 0.178, 0.062, 7));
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
    // Three cambered sails radiate from a raised wrist. Bow the free edges inward
    // between fingers and let the leather billow above each stretched chord.
    const wrist = new THREE.Vector3(0.42,0.16,0.18);
    const tips = [[0.92,0.01,-0.05],[0.58,-0.13,-0.34],[0.25,-0.12,-0.31],[0,-0.02,-0.13],[0,0,0.06]];
    const positions = [wrist.x,wrist.y,wrist.z], indices: number[] = [];
    for (let sail = 1; sail < tips.length; sail++) {
      const first = positions.length / 3;
      for (let row = 1; row <= 2; row++) {
        const r = row / 2;
        for (let col = 0; col <= 4; col++) {
          const t = col / 4, arch = Math.sin(t * Math.PI);
          const a = tips[sail-1], b = tips[sail];
          positions.push(THREE.MathUtils.lerp(wrist.x,THREE.MathUtils.lerp(a[0],b[0],t),r),
            THREE.MathUtils.lerp(wrist.y,THREE.MathUtils.lerp(a[1],b[1],t),r) + arch*r*(0.14-0.09*r),
            THREE.MathUtils.lerp(wrist.z,THREE.MathUtils.lerp(a[2],b[2],t)+arch*0.12,r));
          if (col === 0) continue;
          const i = first + (row-1)*5 + col;
          if (row === 1) indices.push(0,i-1,i);
          else indices.push(i-6,i-1,i,i-6,i,i-5);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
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
      if (mesh.userData.pigment !== undefined) {
        tint.setHex(mesh.userData.pigment);
        tint.setRGB(tint.r/material.color.r,tint.g/material.color.g,tint.b/material.color.b);
      }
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

// Endless can accumulate Wardens. Spare slots share the baked geometries and rest-pose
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
    opacity: 0.71,
    jellyGlaze: true,
    rimColor: '#63d2d3',
    rimStrength: 0.16,
    rimPower: 1.9,
    soft: true,
  });
  const secondaryMat = createBotwToonMaterial({
    climaxRimBoost: 0.32,
    color: '#42c5cb',
    emissive: '#17a0ac',
    emissiveIntensity: 0.58,
    rimColor: '#ffffff',
    rimStrength: 0.45,
  });
  const eyeWhiteMat = createBotwToonMaterial({ color: '#f7d84a', emissive: '#f7d84a', emissiveIntensity: 0.4 });
  const eyePupilMat = new THREE.MeshBasicMaterial({ color: '#1b1624' });
  const lidMat = createBotwToonMaterial({ color: '#cd1667', rimColor: '#fd8182', rimStrength: 0.23 });
  const jelly = part(bodyPivot, bank.chuchuJellyGeo, primaryMat, 0, 0, 0);
  jelly.castShadow = true;

  const core = new THREE.Mesh(bank.chuchuCoreGeo, secondaryMat);
  core.position.set(0, 0.36, -0.02);
  core.scale.setScalar(0.83);
  bodyPivot.add(core);

  for (const [x, y, z, size] of [[0.24, 0.08, 0.10, 0.42], [-0.20, -0.02, 0.18, 0.34], [0.02, 0.22, -0.05, 0.28]]) {
    part(core, bank.chuchuCoreGeo, secondaryMat, x, y, z, size, size, size);
  }

  for (const side of [-1, 1]) {
    const lid = part(bodyPivot, bank.eyeWhiteGeo, lidMat, side*0.205,0.475,0.429,1.55,1.35,1.48);
    lid.rotation.set(-0.4,side*0.39,-side*0.14);
    lid.userData.blinkable = true;
    const eyeW = new THREE.Mesh(bank.eyeWhiteGeo, eyeWhiteMat);
    eyeW.userData.blinkable = true;
    eyeW.position.set(side * 0.215, 0.487, 0.472);
    eyeW.rotation.y = side * 0.22;
    bodyPivot.add(eyeW);

    const pupil = new THREE.Mesh(bank.eyePupilGeo, eyePupilMat);
    pupil.userData.blinkable = true;
    pupil.position.set(side * 0.227, 0.497, 0.516);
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
      lidMat,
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

  const hideMat = createBotwToonMaterial({color:'#bd7666',rimStrength:0.21});
  const sootMat = createBotwToonMaterial({color:'#49303a',rimStrength:0.12});
  const torso = new THREE.Mesh(bank.bokoTorsoGeo, primaryMat);
  torso.position.set(0,0.25,-0.035);
  torso.rotation.x = 0.38;
  torso.scale.set(1.19,0.98,1.12);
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
  headPivot.position.set(0, 0.485, 0.185);
  bodyPivot.add(headPivot);

  const head = new THREE.Mesh(bank.bokoHeadGeo, primaryMat);
  head.position.y = 0.14;
  head.castShadow = true;
  head.add(createOutlineMesh(bank.bokoHeadGeo, 0.02));
  headPivot.add(head);

  const snout = new THREE.Mesh(bank.bokoSnoutGeo, hideMat);
  snout.position.set(0, 0.10, 0.26);
  snout.scale.set(1.38, 1.07, 1.07);
  headPivot.add(snout);

  const horn = new THREE.Mesh(bank.bokoHornGeo, boneMat);
  horn.position.set(0, 0.42, 0.04);
  horn.rotation.x = 0.22;
  headPivot.add(horn);
  part(headPivot, bank.cuff, secondaryMat, 0, 0.37, 0.03, 0.077, 0.28, 0.077);
  for (const side of [-1, 1]) {
    const brow = part(headPivot, bank.rib, secondaryMat, side * 0.167, 0.246, 0.220, 0.29, 0.23, 0.32);
    brow.rotation.z = side * -1.05;
    const muzzle = part(headPivot, bank.eyeWhiteGeo, hideMat, side * 0.079, 0.11, 0.345, 0.68, 0.56, 0.65);
    part(muzzle, bank.eyePupilGeo, sootMat, 0, 0.012, 0.038, 0.85, 0.84, 0.7);
  }

  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(bank.bokoEarGeo, primaryMat);
    ear.position.set(side * 0.20, 0.18, -0.02);
    ear.scale.x = side;
    ear.rotation.set(0,side*0.53,side*0.11);
    part(ear,bank.bokoEarGeo,hideMat,0.04,0.008,0.032,0.74,0.59,0.52);
    headPivot.add(ear);

    const eye = new THREE.Mesh(bank.eyePupilGeo, eyeMat);
    eye.userData.blinkable = true;
    eye.position.set(side * 0.159, 0.204, 0.237);
    eye.scale.set(1.14, 1.04, 1.2);
    eye.rotation.y = side*0.39;
    part(eye,bank.rivet,sootMat,0,0,0.027,0.017,0.037,0.012).userData.blinkable = true;
    headPivot.add(eye);
    const tusk = part(headPivot, bank.bokoClubSpikeGeo, boneMat, side * 0.169, 0.065, 0.32, 0.74, 1.17, 0.74);
    tusk.rotation.z = -side * 0.38;
  }

  for (const side of [-1,1]) {
    for (let i=0;i<3;i++) {
      const paint = part(headPivot,bank.rivet,boneMat,side*(0.16+i*0.037),0.29-i*0.046,0.17-i*0.011,0.022,0.035,0.016);
      paint.rotation.z = -side*0.51;
    }
  }
  for (let i=0;i<9;i++) {
    const a=i*Math.PI*2/9;
    part(loincloth,bank.rivet,hideMat,0.30*Math.sin(a),-0.075,0.30*Math.cos(a),
      0.057,0.080+0.03*Math.sin(i*3),0.063);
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
  for (const arm of [leftArm,rightArm]) {
    arm.scale.set(1.16,1.14,1.16);
    for (const y of [-0.20,-0.265]) {
      part(arm,bank.cuff,boneMat,0,y,0,0.089,0.29,0.089).rotation.z = -0.15;
    }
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
      hideMat,
      sootMat,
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

  for (const side of [-1,1]) {
    const brow=part(bodyPivot,bank.keeseEarGeo,primaryMat,side*0.082,0.129,0.233,
      0.49,0.71,0.65);
    brow.rotation.set(-0.15,0,-side*1.03);
    for (let i=0;i<2;i++) {
      const barb=part(bodyPivot,bank.keeseEarGeo,primaryMat,side*(0.154+i*0.027),
        -0.07+i*0.08,-0.076,0.82,0.89,0.67);
      barb.rotation.set(-1.94,side*0.43,side*0.64);
    }
  }

  // Pointed bat ears & twin tail spurs
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(bank.keeseEarGeo, primaryMat);
    ear.position.set(side * 0.13, 0.28, 0.05);
    ear.rotation.z = -side * 0.28;
    ear.rotation.x = 0.18;
    bodyPivot.add(ear);
    part(ear,bank.keeseEarGeo,secondaryMat,side*0.048,-0.034,0,0.65,0.79,0.74).rotation.z=-side*0.44;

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

  for (let i=0; i<4; i++) {
    part(torso,bank.eyeWhiteGeo,boneMat,0,-0.17+i*0.093,0.167+i*0.009,
      1.13+i*0.08,0.62,0.85);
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
    eye.scale.set(1.25, 1.30, 1.45);
    eye.rotation.y=side*0.78;
    part(eye,bank.rivet,primaryMat,0,0,0.029,0.012,0.046,0.012).userData.blinkable=true;
    headPivot.add(eye);
  }

  // Articulated 2-segment S-curved Tail
  const tailBase = new THREE.Group();
  tailBase.position.set(0, 0.06, -0.14);
  const tailSeg1 = new THREE.Mesh(bank.lizalTailSegGeo, primaryMat);
  tailSeg1.castShadow = true;
  tailBase.add(tailSeg1);
  for (let i=0;i<3;i++) {
    const r=0.16-i*0.024;
    part(tailBase,bank.cuff,secondaryMat,0,0,-0.12-i*0.15,r,0.27,r).rotation.x=Math.PI/2;
    part(tailBase,bank.bokoClubSpikeGeo,boneMat,0,r,-0.12-i*0.15,0.59,0.72-i*0.13,0.68).rotation.x=-0.52;
  }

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

  for (const leg of [leftLeg,rightLeg]) {
    part(leg,bank.lizalLimbGeo,primaryMat,0,0.005,0.026,1.43,0.77,1.36).rotation.x=-0.32;
    part(leg,bank.eyeWhiteGeo,primaryMat,0,-0.385,0.076,0.81,0.57,2.38);
    for (const toe of [-1,1]) {
      part(leg,bank.bokoClubSpikeGeo,boneMat,toe*0.046,-0.40,0.16,0.56,0.82,0.57).rotation.x=1.77;
    }
  }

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

function mossLedge(parent: THREE.Object3D, bank: EnemyGeometryBank, material: THREE.Material,
  x: number, y: number, z: number, width: number, drop: number, yaw: number) {
  const moss = part(parent, bank.moss, material, x,y,z,width,drop,width*0.68);
  moss.rotation.y = yaw;
  moss.userData.pigment = 0x416927;
  for (let i=0;i<5;i++) {
    const t=i/4;
    const tuft=part(moss, bank.rivet, material, t*1.52-0.76, 0.13+0.08*Math.sin(i*2.7),
      0.23+0.12*Math.cos(i*4.1), 0.17,0.17+i%2*0.08,0.26);
    tuft.userData.pigment = i%2 ? 0x9ca74c : 0x62803c;
  }
}

function buildStalkerRig(bank: EnemyGeometryBank): EnemyRigInstance {
  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  bodyPivot.position.y = 0.93;
  root.add(bodyPivot);

  const primaryMat = createBotwToonMaterial({
    ancientStone: true,
    climaxRimBoost: 0.46,
    color: '#514031',
    shadowTint:'#33425b', shadowTintStrength:0.23,
    rimColor: '#e1a55a',
    rimStrength: 0.48,
    rimPower: 2.3,
  });
  const secondaryMat = createBotwToonMaterial({
    ancientStone: true,
    climaxRimBoost: 0.32,
    color: '#84613f',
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
    foot.userData.pigment = i % 2 ? 0x85805d : 0x73775c;
  }

  const amberMat = createBotwToonMaterial({color:'#e99a43',emissive:'#ff861e',emissiveIntensity:5.8});
  for (let i=0;i<7;i++) {
    const a=2*Math.PI*i/7 + 0.21;
    const panel=new THREE.Group();
    panel.position.set(Math.sin(a)*0.75,0.49,Math.cos(a)*0.75);
    panel.rotation.set(-0.49,a,0,'YXZ');
    bell.add(panel);
    part(panel,bank.scroll,primaryMat,0,0,0,0.82,0.82,0.85).userData.tint=0x94a2a3;
    part(panel,bank.scroll,secondaryMat,0,0,0.028,0.72,0.72,0.82);
    part(panel,bank.scroll,amberMat,0.010,0,0.051,0.57,0.55,0.32);
    if (i%3!==1) mossLedge(panel,bank,primaryMat,0.03,0.21,0.078,0.46,0.48,0.12*i);
  }

  // Glowing ancient circuit band around chassis
  const runeRing = new THREE.Mesh(bank.stalkerRuneRingGeo, amberMat);
  runeRing.position.y = 0.44;
  bodyPivot.add(runeRing);
  for (let i = 0; i < 10; i++) {
    const yaw = i * Math.PI / 5;
    const seam = part(bell, bank.circuit, amberMat, Math.sin(yaw) * 0.72, 0.64,
      Math.cos(yaw) * 0.72, 0.56, 0.44, 0.36);
    seam.rotation.set(-0.48, yaw, 0, 'YXZ');
  }

  // Overhanging bronze reliefs and moss break the bell's circular shoulder line.
  for (let i = 0; i < 6; i++) {
    const yaw = i * Math.PI / 3 + 0.20;
    const plate = part(bell, bank.shield, secondaryMat, Math.sin(yaw) * 0.66,
      0.70, Math.cos(yaw) * 0.66, 1.13, 0.78, 0.88);
    plate.rotation.set(-0.65, yaw, 0.12, 'YXZ');
    part(plate, bank.scroll, primaryMat, 0, 0.02, 0.08, 0.76, 0.85, 1);
    part(plate, bank.scroll, amberMat, 0, 0.02, 0.095, 0.63, 0.71, 0.52);
    if (i % 2 === 0) mossLedge(plate, bank, primaryMat, -0.07, 0.24, 0.13, 0.41, 0.41, 0.16);
  }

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
  const lensMat = createBotwToonMaterial({ color: '#c4ffff', emissive: '#acffff', emissiveIntensity: 5.2 });
  part(eyeShutter, bank.stalkerEyeLensGeo, lensMat, 0, 0, 0, 1.24, 1.24, 1.12);
  const turretIris = part(eyeShutter, bank.stalkerEyeRimGeo, primaryMat, 0, 0, 0.10, 0.48, 0.48, 0.45);
  turretIris.userData.tint = 0x80919c;
  part(headPivot, bank.cuff, primaryMat, 0, 0.34, 0, 0.47, 0.7, 0.47);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI * (0.25 + i / 2);
    const prong = part(headPivot, bank.crest, secondaryMat, Math.cos(a) * 0.34, 0.34, -Math.sin(a) * 0.34, 0.75, 0.88, 0.72);
    prong.rotation.y = a;
    part(prong,bank.crest,amberMat,0.022,0.061,0.09,0.68,0.67,0.25);
  }
  mossLedge(head,bank,primaryMat,-0.22,0.27,-0.04,0.34,0.24,-1.6);
  const seal=part(head,bank.scroll,primaryMat,0.015,0.35,0.03,0.67,0.72,0.61);
  seal.rotation.x=-Math.PI/2;
  part(seal,bank.scroll,glowMat,0.03,0.01,0.028,0.72,0.71,0.41);
  // The lens spills color onto the underside of a projecting bronze brow.
  const brow = part(headPivot, bank.shield, secondaryMat, 0, 0.43, 0.39, 0.85, 0.46, 0.65);
  brow.rotation.x = -1.14;
  part(headPivot, bank.rib, amberMat, 0, 0.39, 0.50, 0.59, 0.24, 0.44).rotation.z = Math.PI / 2;
  part(headPivot,bank.stalkerEyeRimGeo,amberMat,0,0.20,0.508,1.22,1.22,0.49);
  part(eyeShutter,bank.stalkerEyeLensGeo,lensMat,0,0,0.154,0.32,0.32,0.16);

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
    femurMesh.userData.pigment = 0xc6ab85;
    femurMesh.castShadow = true;
    const hipJoint = new THREE.Mesh(bank.stalkerJointGeo, glowMat);
    femurPivot.add(hipJoint, femurMesh);
    const hipSocket = part(femurPivot, bank.cuff, primaryMat, 0.18, 0, 0, 0.14, 0.46, 0.14);
    hipSocket.rotation.z = Math.PI / 2;
    hipSocket.userData.pigment = 0x322d2b;

    const tibiaPivot = new THREE.Group();
    tibiaPivot.position.set(1.02, 0, 0);
    tibiaPivot.rotation.z = -0.32;
    const kneeJoint = new THREE.Mesh(bank.stalkerJointGeo, secondaryMat);
    kneeJoint.scale.setScalar(1.65);
    kneeJoint.userData.pigment = 0x322e2b;
    const tibiaMesh = new THREE.Mesh(bank.stalkerTibiaGeo, primaryMat);
    tibiaMesh.userData.pigment = i % 2 ? 0xab8b65 : 0xc5ac88;
    tibiaMesh.castShadow = true;
    tibiaPivot.add(kneeJoint, tibiaMesh);
    // Blackened couplings between the telescopic greaves, visible at gameplay scale.
    for (let segment = 1; segment < 7; segment++) {
      const t = segment / 7;
      const r = THREE.MathUtils.lerp(0.18, 0.068, t);
      part(tibiaPivot, bank.cuff, secondaryMat, 0, -t * 1.05, 0, r, 0.34, r).userData.pigment = 0x3f352b;
    }
    part(tibiaPivot, bank.cuff, secondaryMat, 0, -0.32, 0, 0.121, 0.35, 0.121);
    part(tibiaPivot, bank.cuff, secondaryMat, 0, -0.61, 0, 0.087, 0.28, 0.087);
    part(tibiaPivot,bank.cuff,glowMat,0,-0.14,0,0.137,0.37,0.137);
    // Exposed bronze conduit separates the overlapping ceramic sleeves.
    for (let band = 0; band < 6; band++) {
      const t = (band + 0.84) / 6;
      const radius = THREE.MathUtils.lerp(0.192, 0.134, t) * 0.89;
      const joint = part(femurPivot, bank.cuff, secondaryMat, 1.05 * t, 0, 0, radius, 0.18, radius);
      joint.rotation.z = Math.PI / 2;
      joint.userData.pigment = 0x3e382f;
    }
    const kneeCap = part(tibiaPivot, bank.shield, primaryMat, 0.04, -0.07, 0, 0.53, 0.67, 0.72);
    kneeCap.rotation.y = Math.PI / 2;
    kneeCap.userData.pigment = 0xd4c8ae;
    const claw = part(tibiaPivot, bank.crest, secondaryMat, 0, -0.90, 0, 0.22, 0.31, 0.31);
    claw.rotation.z = Math.PI;
    part(tibiaPivot,bank.sabaton,primaryMat,0.042,-0.981,0,0.55,0.46,0.58).userData.pigment = 0xb9ac94;
    for (const side of [-1, 1]) {
      const toe = part(tibiaPivot, bank.crest, secondaryMat, 0.10, -1.02, side * 0.08, 0.31, 0.40, 0.36);
      toe.rotation.set(0, side * 0.46, -1.98, 'YXZ');
    }
    part(tibiaPivot,bank.stalkerJointGeo,secondaryMat,0,-0.91,0,0.67,0.82,0.67);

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
      amberMat,
      lensMat,
      (bell.children[0] as THREE.Mesh).material as THREE.Material,
    ],
    basePrimaryHex: 0x514031,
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
    ancientStone: true,
    climaxRimBoost: 1.02,
    color: '#35484c',
    rimColor: '#ffad7a',
    rimStrength: 0.58,
    rimPower: 2.1,
  });
  const secondaryMat = createBotwToonMaterial({
    ancientStone: true,
    climaxRimBoost: 0.85,
    color: '#81664d',
    rimColor: '#fff2be',
    rimStrength: 0.56,
    rimPower: 2.0,
  });
  const glowMat = createBotwToonMaterial({
    color: '#52f8ff',
    emissive: '#00d8f5',
    emissiveIntensity: 2.4,
  });

  const emberMat = createBotwToonMaterial({color:'#ff823b',emissive:'#ff4d18',emissiveIntensity:3.2});
  part(bodyPivot, bank.wardenPelvisGeo, primaryMat, 0, 0.06, 0);
  part(bodyPivot, bank.cuff, secondaryMat, 0, 0.24, 0, 0.57, 0.69, 0.55);
  const chest = part(bodyPivot, bank.wardenChestGeo, primaryMat, 0, 1.01, 0);
  const outline = createOutlineMesh(bank.wardenChestGeo, 0.025, '#4f3034');
  (outline.material as THREE.MeshBasicMaterial).color.multiplyScalar(0.65);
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
  // The upper back is the largest screen-facing armor plane when pursuing Aelion.
  // Sink a second furnace grille into it and route scrollwork down both flanks.
  const exhaust = new THREE.Group();
  exhaust.position.set(0,0.39,-0.66);
  exhaust.rotation.set(-0.54,Math.PI,0,'YXZ');
  chest.add(exhaust);
  part(exhaust,bank.buckler,primaryMat,0,0,0,1.52,1.52,0.67).userData.tint=0x85969a;
  part(exhaust,bank.wardenCoreRingGeo,secondaryMat,0,0,0.07,0.94,0.94,0.87);
  part(exhaust,bank.scroll,emberMat,0,0,0.115,0.64,0.82,0.80);
  for (const side of [-1,1]) {
    const plate=part(chest,bank.scroll,secondaryMat,side*0.80,0.24,0.51,0.86,0.96,1.1);
    plate.rotation.set(-0.27,side*0.68,side*0.31,'YXZ');
    part(plate,bank.scroll,emberMat,0.015,0,0.034,0.80,0.75,0.53);
    const collar=part(chest,bank.crest,secondaryMat,side*0.57,0.25,0.57,0.69,0.78,1.0);
    collar.rotation.set(0,side<0 ? Math.PI : 0,side*0.47);
  }
  // The lens sits inside a dark socket. Three offset teeth make the spinning bezel readable.
  const socket = part(bodyPivot, bank.cuff, primaryMat, 0, 1.12, 0.68, 0.47, 0.72, 0.47);
  socket.rotation.x = Math.PI / 2 - 0.17;
  socket.userData.tint = 0x597c81;
  const coreMesh = part(bodyPivot, bank.wardenCoreGeo, emberMat, 0, 1.12, 0.75, 0.50, 0.64, 0.54);
  const coreRing = part(bodyPivot, bank.wardenCoreRingGeo, secondaryMat, 0, 1.13, 0.81);
  part(bodyPivot, bank.wardenCoreRingGeo, glowMat, 0, 1.13, 0.82, 0.58, 0.58, 0.28);
  // Dark grille ribs interrupt the furnace and expose three narrow slits.
  for (const x of [-0.09, 0, 0.09]) {
    part(bodyPivot, bank.rib, secondaryMat, x, 1.12, 0.87, 0.30, 0.40, 0.45);
  }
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
    ink(crest);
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

  for (const side of [-1, 1]) {
    const slit = part(eyeShutter, bank.stalkerEyeLensGeo, emberMat, side * 0.235, 0.032, 0,
      1.03, 0.32, 0.38);
    slit.rotation.z = side * 0.31;
  }

  const iris = part(eyeShutter, bank.stalkerEyeRimGeo, primaryMat, 0, 0, 0.073, 0.43, 0.43, 0.38);
  iris.userData.tint = 0x627a7f;

  const buildPauldron = (side: number) => {
    const mantle = part(bodyPivot, bank.wardenPauldronGeo, primaryMat, side * 1.25, 1.63, -0.02);
    mantle.rotation.z = -side * 0.18;
    ink(mantle);
    const crest = part(mantle, bank.scroll, secondaryMat, 0.0, 0.319, 0.08, 0.80, 0.86, 0.7);
    crest.rotation.set(-Math.PI / 2, 0, side > 0 ? 0 : Math.PI);
    part(mantle, bank.wardenPauldronGeo, secondaryMat, 0, -0.14, 0, 0.94, 0.55, 0.96);
    part(mantle, bank.circuit, emberMat, 0.01, 0.045, 0.405, 1.05, 1.13, 0.9);
    // A sloping collar overlaps the chest and pauldron. The molten seam follows
    // this plate through the shoulder rather than ending at an isolated bright joint.
    const collar = part(bodyPivot, bank.wardenPauldronGeo, primaryMat, side * 0.87, 1.58, -0.02, 1.12, 0.65, 0.89);
    collar.rotation.z = side * 0.22;
    ink(collar);
    part(collar, bank.circuit, emberMat, 0, 0.02, 0.41, 1.13, 0.60, 0.67);
    const horn=part(mantle,bank.crest,secondaryMat,side*0.23,0.19,-0.04,
      0.90,side>0 ? 1.15 : 0.71,1.4);
    horn.rotation.y=side>0 ? 0.28 : Math.PI-0.42;
    part(horn,bank.crest,emberMat,0.035,0.056,0.090,0.45,0.62,0.25);
    mossLedge(mantle,bank,primaryMat,-side*0.10,0.27,0.16,0.36,side>0 ? 0.48 : 0.24,side*0.27);
    if (side>0) mossLedge(mantle,bank,primaryMat,0.11,0.22,-0.23,0.40,0.40,2.89);
    return mantle;
  };
  const pauldronL = buildPauldron(1);
  const pauldronR = buildPauldron(-1);

  const buildColossusArm = (side: number) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 1.23, 1.35, 0);
    ink(part(shoulder, bank.wardenUpperArmGeo, secondaryMat, 0, 0, 0));
    for (const y of [-0.28, -0.58]) part(shoulder, bank.cuff, primaryMat, 0, y, 0, 0.235, 0.42, 0.235);
    const forearm = new THREE.Group();
    forearm.position.set(0, -0.84, 0);
    part(forearm, bank.stalkerJointGeo, glowMat, 0, 0, 0, 1.72, 1.72, 1.72);
    part(shoulder, bank.circuit, emberMat, side * 0.015, -0.38, 0.205, 0.92, 0.68, 0.66).rotation.z = side * 1.30;
    const fist = part(forearm, bank.wardenGauntletGeo, primaryMat, 0, -0.13, 0);
    ink(fist);
    part(fist,bank.cuff,emberMat,0,-0.15,0,0.31,0.16,0.30);
    part(fist, bank.shield, secondaryMat, 0, -0.22, 0.27, 0.87, 0.83, 0.6);
    part(fist, bank.scroll, emberMat, 0, -0.18, 0.328, 0.42, 0.40, 0.42);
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
    ink(part(leg, bank.wardenLegGeo, primaryMat, 0, 0, 0));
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
      emberMat,
      (chest.children[0] as THREE.Mesh).material as THREE.Material,
    ],
    basePrimaryHex: 0x35484c,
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
  rig.root.scale.setScalar(eliteScale * (rig.kind === 'stalker' ? 1.38 : 1));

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
    rig.primaryMat.emissiveIntensity = (jelly ? 0.30 : 0) + flash * (armored ? 0.15 : 3.2);
    rig.secondaryMat.emissiveIntensity = (jelly ? 0.90 : 0) + flash * (armored ? 0.24 : 2.8);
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
      rig.bodyPivot.position.y = 0.93 + Math.sin(localTime * 3.8) * 0.05 * motion;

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

      // Shift eye/circuit color from Sheikah cyan to Guardian molten orange on telegraph!
      if (rig.glowMat) {
        if (tele > 0.02) {
          const strobe = Math.sin(elapsed * (18 + tele * 30)) > 0 ? 1.0 : 0.65;
          rig.glowMat.color.setHex(tele > 0.75 ? 0xff6a26 : 0xffaf3e);
          rig.glowMat.emissive.setHex(0xff671f);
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
          leg.tibiaPivot.rotation.z = 0.09 - lift * 0.85;
          // Plant the accordion foot through stance; retract it only in swing.
          const kneeY = rig.bodyPivot.position.y + 0.24 + 1.02*Math.sin(leg.femurPivot.rotation.z);
          const extension = 1.05*Math.cos(leg.femurPivot.rotation.z + leg.tibiaPivot.rotation.z);
          leg.tibiaPivot.scale.y = (kneeY - lift*0.72) / extension;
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
      rig.bodyPivot.rotation.x = -0.22 * slam;
      rig.bodyPivot.rotation.z = Math.cos(phase*1.25)*0.045*moveFactor*(1-slam);
      rig.bodyPivot.position.y -= 0.14 * slam * slam;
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
        const floatY = Math.sin(localTime * 2.6) * 0.045 * motion;
        rig.pauldronL.position.y = 1.58 + floatY + tele * 0.11;
        rig.pauldronR.position.y = 1.58 - floatY + tele * 0.11;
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
          rig.glowMat.emissiveIntensity = 2.2 + tele * 1.8 + climax * 1.65;
        } else {
          rig.glowMat.color.setHex(0xff673a);
          rig.glowMat.emissive.setHex(0xff5726);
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
