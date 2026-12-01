import * as THREE from 'three';
import {
  getTerrainHeight,
  type EnemyKind,
  type GameplayEvent,
  type EnemySnapshot,
} from '../types/contracts';
import {
  animateEnemyRig,
  createEnemyRig,
  EnemyGeometryBank,
  type EnemyRigInstance,
} from './EnemyRigs';
import { getSharedContactShadowTexture } from './WorldTextures';

interface SlamTelegraphSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface LaserTelegraphSlot {
  group: THREE.Group;
  beamMesh: THREE.Mesh;
  beamMat: THREE.ShaderMaterial;
  reticleMesh: THREE.Mesh;
  reticleMat: THREE.ShaderMaterial;
}

interface LungeTelegraphSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface VolleyTelegraphSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

const INITIAL_POOL_COUNTS: Record<EnemyKind, number> = {
  chuchu: 28,
  boko: 24,
  keese: 20,
  lizal: 14,
  stalker: 4,
  warden: 2,
};

const ENEMY_KINDS = Object.keys(INITIAL_POOL_COUNTS) as EnemyKind[];

const MAX_SHADOW_INSTANCES = 240;
const MAX_ELITE_RINGS = 40;
const MAX_HP_BARS = 36;

export class EnemyVisualPool {
  public readonly root = new THREE.Group();
  private readonly geomBank = new EnemyGeometryBank();

  private readonly pools: Record<EnemyKind, EnemyRigInstance[]> = {
    chuchu: [],
    boko: [],
    keese: [],
    lizal: [],
    stalker: [],
    warden: [],
  };
  private readonly usedCounts: Record<EnemyKind, number> = {
    chuchu: 0,
    boko: 0,
    keese: 0,
    lizal: 0,
    stalker: 0,
    warden: 0,
  };

  // Instanced ground shadows, elite golden halos, and minimal floating HP bars
  private readonly shadowMesh: THREE.InstancedMesh;
  private readonly eliteRingMesh: THREE.InstancedMesh;
  private readonly eliteRingMat: THREE.ShaderMaterial;
  private readonly hpBgMesh: THREE.InstancedMesh;
  private readonly hpFillMesh: THREE.InstancedMesh;

  // World-space diegetic telegraph pools
  private readonly telegraphGroup = new THREE.Group();
  private readonly slamGeo: THREE.BufferGeometry;
  private readonly laserBeamGeo: THREE.BufferGeometry;
  private readonly lungeLaneGeo: THREE.BufferGeometry;
  private readonly slamPool: SlamTelegraphSlot[] = [];
  private readonly laserPool: LaserTelegraphSlot[] = [];
  private readonly lungePool: LungeTelegraphSlot[] = [];
  private readonly volleyPool: VolleyTelegraphSlot[] = [];

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  // Scratch math objects
  private readonly dummyObj = new THREE.Object3D();
  private readonly tmpStart = new THREE.Vector3();
  private readonly tmpEnd = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpColor = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = 'EnemyVisualPool';
    this.scene.add(this.root);
    this.root.add(this.telegraphGroup);

    // Pre-warm articulated enemy rig pools
    (Object.keys(INITIAL_POOL_COUNTS) as EnemyKind[]).forEach((kind) => {
      const target = INITIAL_POOL_COUNTS[kind];
      for (let i = 0; i < target; i++) {
        this.allocateRig(kind);
      }
    });

    // 1. Contact Ground Shadows (1 draw call for up to 240 enemies)
    const shadowGeo = this.trackGeo(new THREE.PlaneGeometry(1.0, 1.0));
    shadowGeo.rotateX(-Math.PI * 0.5);
    const shadowMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: getSharedContactShadowTexture(),
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    this.shadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, MAX_SHADOW_INSTANCES);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 1;
    this.hideAllInstances(this.shadowMesh, MAX_SHADOW_INSTANCES);
    this.root.add(this.shadowMesh);

    // 2. Elite Golden Aura Rings (1 draw call)
    const eliteGeo = this.trackGeo(this.createCuppedDiscGeometry(1.0, 40));
    this.eliteRingMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vLocalXZ;
          void main() {
            vLocalXZ = position.xz;
            #ifdef USE_INSTANCING
              vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            #else
              vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            #endif
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vLocalXZ;
          uniform float uTime;
          void main() {
            float r = length(vLocalXZ);
            if (r > 1.0 || r < 0.55) discard;
            float ang = atan(vLocalXZ.x, vLocalXZ.y);
            float outer = smoothstep(0.055, 0.01, abs(r - 0.92));
            float runes = smoothstep(0.55, 0.9, abs(sin(ang * 6.0 + uTime * 2.8)))
                        * step(0.74, r) * step(r, 0.89);
            float alpha = outer * 0.85 + runes * 0.65;
            vec3 gold = mix(vec3(1.0, 0.76, 0.22), vec3(1.0, 0.95, 0.65), outer);
            gl_FragColor = vec4(gold, clamp(alpha, 0.0, 1.0));
          }
        `,
      }),
    );
    this.eliteRingMesh = new THREE.InstancedMesh(eliteGeo, this.eliteRingMat, MAX_ELITE_RINGS);
    this.eliteRingMesh.frustumCulled = false;
    this.eliteRingMesh.renderOrder = 2;
    this.hideAllInstances(this.eliteRingMesh, MAX_ELITE_RINGS);
    this.root.add(this.eliteRingMesh);

    // 3. Minimal Floating HP Bars for Damaged Elites / Mini-Bosses / Boss
    const hpBgGeo = this.trackGeo(new THREE.PlaneGeometry(1.26, 0.16));
    const hpBgMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#1b1614',
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      }),
    );
    this.hpBgMesh = new THREE.InstancedMesh(hpBgGeo, hpBgMat, MAX_HP_BARS);
    this.hpBgMesh.frustumCulled = false;
    this.hpBgMesh.renderOrder = 20;

    // Anchor HP fill geometry at left edge (x = 0..1.18) so scale.x maps cleanly to hpRatio!
    const hpFillGeo = this.trackGeo(new THREE.PlaneGeometry(1.18, 0.095));
    hpFillGeo.translate(0.59, 0, 0.002);
    const hpFillMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        depthTest: false,
      }),
    );
    this.hpFillMesh = new THREE.InstancedMesh(hpFillGeo, hpFillMat, MAX_HP_BARS);
    this.hpFillMesh.frustumCulled = false;
    this.hpFillMesh.renderOrder = 21;

    this.hideAllInstances(this.hpBgMesh, MAX_HP_BARS);
    this.hideAllInstances(this.hpFillMesh, MAX_HP_BARS);
    this.root.add(this.hpBgMesh, this.hpFillMesh);

    // 4. Shared Telegraph Geometries & Initial Warm Pools
    this.slamGeo = this.trackGeo(this.createCuppedDiscGeometry(1.0, 56));
    this.laserBeamGeo = this.trackGeo(new THREE.CylinderGeometry(0.055, 0.055, 1.0, 8, 1, true));
    this.laserBeamGeo.translate(0, 0.5, 0);
    this.lungeLaneGeo = this.trackGeo(new THREE.PlaneGeometry(1.0, 1.0, 1, 8));
    this.lungeLaneGeo.rotateX(-Math.PI * 0.5);
    this.lungeLaneGeo.translate(0, 0.04, 0.5);

    for (let i = 0; i < 6; i++) this.allocateSlamSlot();
    for (let i = 0; i < 4; i++) this.allocateLaserSlot();
    for (let i = 0; i < 10; i++) this.allocateLungeSlot();
    for (let i = 0; i < 4; i++) this.allocateVolleySlot();
  }

  public update(elapsed: number, enemies: EnemySnapshot[], events: GameplayEvent[], climax: number): void {
    // Reset active pool cursors
    this.usedCounts.chuchu = 0;
    this.usedCounts.boko = 0;
    this.usedCounts.keese = 0;
    this.usedCounts.lizal = 0;
    this.usedCounts.stalker = 0;
    this.usedCounts.warden = 0;

    let shadowIdx = 0;
    let eliteIdx = 0;
    let hpIdx = 0;
    let slamIdx = 0;
    let laserIdx = 0;
    let lungeIdx = 0;
    let volleyIdx = 0;

    this.eliteRingMat.uniforms.uTime.value = elapsed;

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.hp <= 0) continue;

      const pool = this.pools[e.kind];
      const useIdx = this.usedCounts[e.kind]++;
      const rig = useIdx < pool.length ? pool[useIdx] : this.allocateRig(e.kind);

      const groundY = getTerrainHeight(e.x, e.z);
      rig.root.visible = true;
      let crit = false;
      if (e.hitFlash > 0) {
        for (let j = 0; j < events.length; j++) {
          const event = events[j];
          if (event.type === 'enemy_hit' && event.crit && event.enemyId === e.id) {
            crit = true;
            break;
          }
        }
      }
      animateEnemyRig(rig, e, elapsed, groundY, climax, crit);

      // 1. Ground contact shadow
      if (shadowIdx < MAX_SHADOW_INSTANCES) {
        const shadowDiameter =
          e.kind === 'warden'
            ? 3.6
            : e.kind === 'stalker'
              ? 2.6
              : Math.max(0.95, e.radius * 2.25) * (e.isElite ? 1.22 : 1.0);
        this.dummyObj.position.set(e.x, groundY + 0.025, e.z);
        this.dummyObj.rotation.set(0, 0, 0);
        this.dummyObj.scale.setScalar(shadowDiameter);
        this.dummyObj.updateMatrix();
        this.shadowMesh.setMatrixAt(shadowIdx++, this.dummyObj.matrix);
      }

      // 2. Elite golden rune ring
      if (e.isElite && eliteIdx < MAX_ELITE_RINGS) {
        const ringR = Math.max(0.85, e.radius * 1.45);
        this.dummyObj.position.set(e.x, groundY + 0.035, e.z);
        this.dummyObj.rotation.set(0, 0, 0);
        this.dummyObj.scale.set(ringR, 1, ringR);
        this.dummyObj.updateMatrix();
        this.eliteRingMesh.setMatrixAt(eliteIdx++, this.dummyObj.matrix);
      }

      // 3. Minimal floating HP bar ONLY on damaged elites / large foes
      const showHpBar =
        (e.isElite || e.isBoss || e.kind === 'stalker' || e.kind === 'warden') &&
        e.hp < e.maxHp &&
        hpIdx < MAX_HP_BARS;
      if (showHpBar) {
        const ratio = THREE.MathUtils.clamp(e.hp / Math.max(1, e.maxHp), 0, 1);
        const barHeight =
          e.kind === 'warden'
            ? 4.45
            : e.kind === 'stalker'
              ? 2.55
              : e.kind === 'keese'
                ? 2.35
                : 1.95;
        const barScale = e.kind === 'warden' ? 1.65 : e.kind === 'stalker' ? 1.25 : 1.0;

        this.dummyObj.position.set(e.x, groundY + barHeight, e.z);
        // Tilt toward 3/4 adventure camera
        this.dummyObj.rotation.set(-0.68, 0, 0);
        this.dummyObj.scale.set(barScale, barScale, 1);
        this.dummyObj.updateMatrix();
        this.hpBgMesh.setMatrixAt(hpIdx, this.dummyObj.matrix);

        this.dummyObj.position.set(e.x - 0.59 * barScale, groundY + barHeight, e.z);
        this.dummyObj.rotation.set(-0.68, 0, 0);
        this.dummyObj.scale.set(barScale * Math.max(0.02, ratio), barScale, 1);
        this.dummyObj.updateMatrix();
        this.hpFillMesh.setMatrixAt(hpIdx, this.dummyObj.matrix);

        this.tmpColor.set(e.isBoss ? '#ff9f1c' : e.isElite ? '#ffd154' : '#ff4d4d');
        this.hpFillMesh.setColorAt(hpIdx, this.tmpColor);
        hpIdx++;
      }

      // 4. Diegetic World-Space Telegraph Indicators
      if (e.telegraphKind !== 'none' && e.telegraphProgress > 0.01) {
        const prog = THREE.MathUtils.clamp(e.telegraphProgress, 0, 1);
        if (e.telegraphKind === 'slam') {
          const slot =
            slamIdx < this.slamPool.length
              ? this.slamPool[slamIdx]
              : this.allocateSlamSlot();
          slamIdx++;
          const tx = e.telegraphTargetX;
          const tz = e.telegraphTargetZ;
          const ty = getTerrainHeight(tx, tz);
          const rad = Math.max(1.5, e.telegraphRadius || 3.5);

          slot.mesh.visible = true;
          slot.mesh.position.set(tx, ty + 0.045, tz);
          slot.mesh.scale.set(rad, 1, rad);
          slot.mat.uniforms.uProgress.value = prog;
          slot.mat.uniforms.uTime.value = elapsed;
        } else if (e.telegraphKind === 'laser') {
          const slot =
            laserIdx < this.laserPool.length
              ? this.laserPool[laserIdx]
              : this.allocateLaserSlot();
          laserIdx++;
          slot.group.visible = true;

          const eyeHeight = e.kind === 'stalker' ? 1.88 : 1.65;
          const tx = e.telegraphTargetX;
          const tz = e.telegraphTargetZ;
          const ty = getTerrainHeight(tx, tz);

          this.tmpStart.set(e.x, groundY + eyeHeight, e.z);
          this.tmpEnd.set(tx, ty + 0.55, tz);
          this.tmpDir.subVectors(this.tmpEnd, this.tmpStart);
          const len = Math.max(0.25, this.tmpDir.length());
          this.tmpDir.divideScalar(len);

          slot.beamMesh.position.copy(this.tmpStart);
          this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
          slot.beamMesh.quaternion.copy(this.tmpQuat);
          const beamThickness = prog > 0.82 ? 1.85 : 1.0 + prog * 0.4;
          slot.beamMesh.scale.set(beamThickness, len, beamThickness);
          slot.beamMat.uniforms.uProgress.value = prog;
          slot.beamMat.uniforms.uTime.value = elapsed;

          slot.reticleMesh.position.set(tx, ty + 0.05, tz);
          const retR = Math.max(0.85, e.telegraphRadius || 1.15);
          slot.reticleMesh.scale.set(retR, 1, retR);
          slot.reticleMat.uniforms.uProgress.value = prog;
          slot.reticleMat.uniforms.uTime.value = elapsed;
        } else if (e.telegraphKind === 'lunge') {
          const slot =
            lungeIdx < this.lungePool.length
              ? this.lungePool[lungeIdx]
              : this.allocateLungeSlot();
          lungeIdx++;
          slot.mesh.visible = true;

          const dx = e.telegraphTargetX - e.x;
          const dz = e.telegraphTargetZ - e.z;
          const dist = Math.max(1.8, Math.hypot(dx, dz));
          const yaw = Math.atan2(dx, dz);
          const width = Math.max(0.75, (e.telegraphRadius || 0.65) * 1.6);

          slot.mesh.position.set(e.x, groundY + 0.04, e.z);
          slot.mesh.rotation.set(0, yaw, 0);
          slot.mesh.scale.set(width, 1, dist);
          slot.mat.uniforms.uProgress.value = prog;
          slot.mat.uniforms.uTime.value = elapsed;
        } else if (e.telegraphKind === 'volley') {
          const slot =
            volleyIdx < this.volleyPool.length
              ? this.volleyPool[volleyIdx]
              : this.allocateVolleySlot();
          volleyIdx++;
          slot.mesh.visible = true;

          const rad = Math.max(3.6, e.telegraphRadius || 5.5);
          slot.mesh.position.set(e.x, groundY + 0.05, e.z);
          slot.mesh.scale.set(rad, 1, rad);
          slot.mat.uniforms.uProgress.value = prog;
          slot.mat.uniforms.uTime.value = elapsed;
        }
      }
    }

    // Hide unused rigs in each pool
    for (let k = 0; k < ENEMY_KINDS.length; k++) {
      const kind = ENEMY_KINDS[k];
      const pool = this.pools[kind];
      for (let i = this.usedCounts[kind]; i < pool.length; i++) {
        if (pool[i].root.visible) pool[i].root.visible = false;
      }
    }

    this.shadowMesh.count = shadowIdx;
    this.eliteRingMesh.count = eliteIdx;
    this.hpBgMesh.count = hpIdx;
    this.hpFillMesh.count = hpIdx;
    this.shadowMesh.instanceMatrix.needsUpdate = shadowIdx > 0;
    this.eliteRingMesh.instanceMatrix.needsUpdate = eliteIdx > 0;
    this.hpBgMesh.instanceMatrix.needsUpdate = hpIdx > 0;
    this.hpFillMesh.instanceMatrix.needsUpdate = hpIdx > 0;
    if (this.hpFillMesh.instanceColor) this.hpFillMesh.instanceColor.needsUpdate = hpIdx > 0;

    // Hide unused telegraph meshes
    for (let i = slamIdx; i < this.slamPool.length; i++) this.slamPool[i].mesh.visible = false;
    for (let i = laserIdx; i < this.laserPool.length; i++) this.laserPool[i].group.visible = false;
    for (let i = lungeIdx; i < this.lungePool.length; i++) this.lungePool[i].mesh.visible = false;
    for (let i = volleyIdx; i < this.volleyPool.length; i++) this.volleyPool[i].mesh.visible = false;
  }

  public dispose(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
    });
    this.scene.remove(this.root);
    (Object.keys(this.pools) as EnemyKind[]).forEach((kind) => {
      for (const rig of this.pools[kind]) {
        for (const mat of rig.ownedMaterials) {
          mat.dispose();
        }
      }
      this.pools[kind].length = 0;
    });

    for (const geo of this.ownedGeometries) geo.dispose();
    for (const mat of this.ownedMaterials) mat.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.geomBank.dispose();
  }

  // ============================================================================
  // Pool Allocators & Custom Telegraph Shaders
  // ============================================================================

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private hideAllInstances(mesh: THREE.InstancedMesh, count: number): void {
    this.dummyObj.position.set(0, -30, 0);
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.updateMatrix();
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private allocateRig(kind: EnemyKind): EnemyRigInstance {
    const rig = createEnemyRig(kind, this.geomBank);
    rig.root.visible = false;
    this.root.add(rig.root);
    this.pools[kind].push(rig);
    return rig;
  }

  private createCuppedDiscGeometry(radius: number, segs: number): THREE.BufferGeometry {
    const positions: number[] = [0, 0.03, 0];
    const indices: number[] = [];
    const rings = 4;

    for (let ir = 1; ir <= rings; ir++) {
      const vr = ir / rings;
      const r = radius * vr;
      const y = 0.02 + vr * vr * 0.14;
      for (let ia = 0; ia <= segs; ia++) {
        const a = (ia / segs) * Math.PI * 2;
        positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
      }
    }

    const stride = segs + 1;
    for (let ia = 0; ia < segs; ia++) {
      indices.push(0, 1 + ia + 1, 1 + ia);
    }
    for (let ir = 0; ir < rings - 1; ir++) {
      const baseA = 1 + ir * stride;
      const baseB = 1 + (ir + 1) * stride;
      for (let ia = 0; ia < segs; ia++) {
        const a = baseA + ia;
        const b = a + 1;
        const c = baseB + ia;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  private allocateSlamSlot(): SlamTelegraphSlot {
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vXZ;
          void main() {
            vXZ = position.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vXZ;
          uniform float uProgress;
          uniform float uTime;
          void main() {
            float r = length(vXZ);
            if (r > 1.0) discard;
            float prog = clamp(uProgress, 0.0, 1.0);

            // Saturated warm orange-crimson danger perimeter + expanding charge wave
            float outerHalo = 1.0 - smoothstep(0.02, 0.09, abs(r - 0.95));
            float outerBorder = 1.0 - smoothstep(0.014, 0.055, abs(r - 0.95));
            float chargeEdge = 1.0 - smoothstep(0.012, 0.065, abs(r - prog * 0.95));
            float innerWash = step(r, prog * 0.95) * (0.24 + prog * 0.28);
            float baseWash = 0.14 * (1.0 - smoothstep(0.92, 1.0, r));

            float ang = atan(vXZ.x, vXZ.y);
            float ticks = smoothstep(0.65, 0.92, abs(sin(ang * 12.0 - uTime * 3.5)))
                        * step(0.84, r) * step(r, 0.94) * 0.55;

            float pulse = 0.88 + 0.12 * sin(uTime * (10.0 + prog * 18.0));
            vec3 deepRed = vec3(0.48, 0.016, 0.011);
            vec3 dangerOrange = vec3(0.96, 0.085, 0.016);
            vec3 hotAmber = vec3(1.0, 0.31, 0.035);
            vec3 col = mix(deepRed, dangerOrange, clamp(innerWash * 2.2 + outerHalo * 0.7, 0.0, 1.0));
            col = mix(col, hotAmber, clamp(outerBorder * 0.6 + chargeEdge * 0.9 + ticks * 0.6, 0.0, 1.0));
            float alpha = (baseWash + outerHalo * 0.45 + outerBorder * 0.95 + chargeEdge * 0.88 + innerWash + ticks) * pulse;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.94));
          }
        `,
      }),
    );
    const mesh = new THREE.Mesh(this.slamGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 5;
    this.telegraphGroup.add(mesh);

    const slot = { mesh, mat };
    this.slamPool.push(slot);
    return slot;
  }

  private allocateLaserSlot(): LaserTelegraphSlot {
    const group = new THREE.Group();
    group.visible = false;

    const beamMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          uniform float uProgress;
          uniform float uTime;
          void main() {
            float prog = clamp(uProgress, 0.0, 1.0);
            float strobe = prog > 0.78
              ? (sin(uTime * 48.0) * 0.25 + 0.85)
              : (sin(uTime * 22.0 - vUv.y * 18.0) * 0.2 + 0.8);
            vec3 warnAmber = vec3(1.0, 0.62, 0.12);
            vec3 dangerRed = vec3(1.0, 0.18, 0.08);
            vec3 hotWhite = vec3(1.0, 0.94, 0.85);
            vec3 col = mix(warnAmber, dangerRed, smoothstep(0.15, 0.65, prog));
            col = mix(col, hotWhite, smoothstep(0.82, 0.98, prog));
            float alpha = (0.62 + prog * 0.38) * strobe;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
          }
        `,
      }),
    );
    const beamMesh = new THREE.Mesh(this.laserBeamGeo, beamMat);
    beamMesh.frustumCulled = false;
    beamMesh.renderOrder = 6;
    group.add(beamMesh);

    const reticleMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vXZ;
          void main() {
            vXZ = position.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vXZ;
          uniform float uProgress;
          uniform float uTime;
          void main() {
            float r = length(vXZ);
            if (r > 1.0) discard;
            float shrinkR = mix(0.95, 0.22, clamp(uProgress, 0.0, 1.0));
            float ringA = 1.0 - smoothstep(0.015, 0.07, abs(r - 0.92));
            float ringB = 1.0 - smoothstep(0.015, 0.07, abs(r - shrinkR));
            float crossH = (1.0 - smoothstep(0.01, 0.06, min(abs(vXZ.x), abs(vXZ.y)))) * step(r, 0.92);
            vec3 col = mix(vec3(1.0, 0.58, 0.14), vec3(1.0, 0.18, 0.08), uProgress);
            float alpha = ringA * 0.8 + ringB * 0.95 + crossH * 0.6;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
          }
        `,
      }),
    );
    const reticleMesh = new THREE.Mesh(this.slamGeo, reticleMat);
    reticleMesh.renderOrder = 6;
    group.add(reticleMesh);

    this.telegraphGroup.add(group);
    const slot = { group, beamMesh, beamMat, reticleMesh, reticleMat };
    this.laserPool.push(slot);
    return slot;
  }

  private allocateLungeSlot(): LungeTelegraphSlot {
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          uniform float uProgress;
          uniform float uTime;
          void main() {
            // vUv.x across width [0..1], vUv.y along forward length [0..1]
            float edge = 1.0 - smoothstep(0.02, 0.11, min(vUv.x, 1.0 - vUv.x));
            float tipFade = 1.0 - smoothstep(0.88, 1.0, vUv.y);
            // Saturated warm danger chevron stripes racing down the lane
            float chevron = fract(vUv.y * 5.0 - abs(vUv.x - 0.5) * 2.2 - uTime * 3.8);
            float chevBand = smoothstep(0.32, 0.5, chevron) * (1.0 - smoothstep(0.5, 0.68, chevron));
            float fillMask = step(1.0 - vUv.y, clamp(uProgress, 0.0, 1.0));

            vec3 darkDanger = vec3(0.58, 0.09, 0.06);
            vec3 warmOrange = vec3(1.0, 0.34, 0.09);
            vec3 brightAmber = vec3(1.0, 0.76, 0.18);
            vec3 col = mix(darkDanger, warmOrange, clamp(0.35 + fillMask * 0.45 + edge * 0.5, 0.0, 1.0));
            col = mix(col, brightAmber, clamp(chevBand * 0.85 + edge * 0.4, 0.0, 1.0));
            float alpha = (0.24 + edge * 0.82 + chevBand * 0.62 + fillMask * 0.34) * tipFade;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
          }
        `,
      }),
    );
    const mesh = new THREE.Mesh(this.lungeLaneGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 5;
    this.telegraphGroup.add(mesh);

    const slot = { mesh, mat };
    this.lungePool.push(slot);
    return slot;
  }

  private allocateVolleySlot(): VolleyTelegraphSlot {
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vXZ;
          void main() {
            vXZ = position.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vXZ;
          uniform float uProgress;
          uniform float uTime;
          void main() {
            float r = length(vXZ);
            if (r > 1.0 || r < 0.15) discard;
            float ang = atan(vXZ.x, vXZ.y);
            // 8 radial warm saturated projectile warning lanes + inner sigil ring
            float spoke = pow(max(0.0001, abs(cos(ang * 4.0))), 22.0);
            float travel = (1.0 - smoothstep(0.0, 0.08, abs(r - clamp(uProgress, 0.0, 1.0)))) * spoke;
            float innerRing = 1.0 - smoothstep(0.012, 0.045, abs(r - 0.26));
            float outerDots = spoke * (1.0 - smoothstep(0.015, 0.065, abs(r - 0.92)));

            vec3 col = mix(vec3(0.96, 0.26, 0.08), vec3(1.0, 0.74, 0.16), travel + outerDots);
            float alpha = spoke * (1.0 - r * 0.42) * 0.56 + travel * 0.95 + innerRing * 0.78 + outerDots * 0.9;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
          }
        `,
      }),
    );
    const mesh = new THREE.Mesh(this.slamGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 5;
    this.telegraphGroup.add(mesh);

    const slot = { mesh, mat };
    this.volleyPool.push(slot);
    return slot;
  }
}
