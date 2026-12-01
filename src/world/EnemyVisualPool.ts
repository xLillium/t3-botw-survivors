import * as THREE from 'three';
import {
  getTerrainHeight,
  type GameplayEvent,
  type EnemySnapshot,
} from '../types/contracts';
import {
  animateEnemyRig,
  cloneWardenRig,
  createEnemyRig,
  EnemyGeometryBank,
  type EnemyRigInstance,
} from './EnemyRigs';
import { InstancedEnemies, SWARM_CAPACITY, type SwarmKind } from './InstancedEnemies';
import { getSharedContactShadowTexture } from './WorldTextures';

interface DiscBatch {
  mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  state: THREE.InstancedBufferAttribute;
}

interface LaserTelegraphSlot {
  group: THREE.Group;
  beamMesh: THREE.Mesh;
  beamMat: THREE.ShaderMaterial;
  reticleMesh: THREE.Mesh;
  reticleMat: THREE.ShaderMaterial;
}

const SWARM_KINDS: readonly SwarmKind[] = ['chuchu', 'boko', 'keese', 'lizal'];
const BOSSES = ['stalker', 'warden'] as const;

// Conform long warnings to the same meadow and raised arena rim as getTerrainHeight().
const groundProjection = /* glsl */ `
  vec4 projectWarning(vec4 world) {
    float r = length(world.xz);
    float blend = smoothstep(9.5, 17.5, r);
    float hills = sin(world.x*0.085)*cos(world.z*0.075)*0.65 + sin((world.x+world.z)*0.045)*0.35;
    float rim = max(0.0, (r-42.0)/10.0);
    world.y = hills*blend + rim*rim*1.4 + 0.085;
    return projectionMatrix * viewMatrix * world;
  }
`;

const discVertex = /* glsl */ `
  varying vec2 vXZ;
  #ifdef USE_INSTANCING
    attribute vec2 charge;
    varying float uProgress, uFan;
  #endif
  ${groundProjection}
  void main() {
    vXZ = position.xz;
    #ifdef USE_INSTANCING
      uProgress = charge.x;
      uFan = charge.y;
      gl_Position = projectWarning(modelMatrix * instanceMatrix * vec4(position, 1.0));
    #else
      gl_Position = projectWarning(modelMatrix * vec4(position, 1.0));
    #endif
  }
`;

const engravings = /* glsl */ `
  const vec3 ink = vec3(0.045,0.023,0.035);
  const vec3 ember = vec3(0.98,0.29,0.055);
  const vec3 amber = vec3(1.48,0.89,0.32);
  float inside(float d) {
    float aa = max(fwidth(d)*0.65, 0.0008);
    return 1.0-smoothstep(-aa,aa,d);
  }
  float polarAngle(vec2 p) {
    return atan(p.x, abs(p.y)<0.00001 ? 0.00001 : p.y);
  }
`;

const MAX_SHADOW_INSTANCES = 240;
const MAX_ELITE_RINGS = 40;
const MAX_HP_BARS = 36;

export class EnemyVisualPool {
  public readonly root = new THREE.Group();
  private readonly geomBank = new EnemyGeometryBank();

  private readonly swarm: Record<SwarmKind, InstancedEnemies>;
  private readonly pools: Record<'stalker' | 'warden', EnemyRigInstance[]> = { stalker: [], warden: [] };
  private readonly usedCounts = { stalker: 0, warden: 0 };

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
  private readonly slams: DiscBatch;
  private readonly laserPool: LaserTelegraphSlot[] = [];
  private readonly lungeMesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly lungeProgress = new THREE.InstancedBufferAttribute(new Float32Array(SWARM_CAPACITY), 1).setUsage(THREE.DynamicDrawUsage);
  private readonly volleys: DiscBatch;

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

    this.swarm = {
      chuchu: new InstancedEnemies('chuchu', this.geomBank, this.root),
      boko: new InstancedEnemies('boko', this.geomBank, this.root),
      keese: new InstancedEnemies('keese', this.geomBank, this.root),
      lizal: new InstancedEnemies('lizal', this.geomBank, this.root),
    };
    for (let i = 0; i < 2; i++) this.allocateRig('stalker');
    this.allocateRig('warden');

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
            float outer = 1.0 - smoothstep(0.01, 0.055, abs(r - 0.92));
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
    this.hpFillMesh.setColorAt(0, this.tmpColor);
    this.hideAllInstances(this.hpFillMesh, MAX_HP_BARS);
    this.root.add(this.hpBgMesh, this.hpFillMesh);

    // 4. Shared Telegraph Geometries & Initial Warm Pools
    this.slamGeo = this.trackGeo(this.createCuppedDiscGeometry(1.0, 56));
    this.laserBeamGeo = this.trackGeo(new THREE.CylinderGeometry(0.055, 0.055, 1.0, 8, 1, true));
    this.laserBeamGeo.translate(0, 0.5, 0);
    this.lungeLaneGeo = this.trackGeo(new THREE.PlaneGeometry(1.0, 1.0, 1, 8));
    this.lungeLaneGeo.rotateX(-Math.PI * 0.5);
    this.lungeLaneGeo.translate(0, 0.04, 0.5);

    this.slams = this.buildSlamBatch();
    for (let i = 0; i < 4; i++) this.allocateLaserSlot();
    this.lungeMesh = this.buildLungeBatch();
    this.volleys = this.buildVolleyBatch();
  }

  public update(elapsed: number, enemies: EnemySnapshot[], events: GameplayEvent[], climax: number): void {
    // Reset active pool cursors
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

      const groundY = getTerrainHeight(e.x, e.z);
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
      if (e.kind === 'stalker' || e.kind === 'warden') {
        const idx = this.usedCounts[e.kind];
        let rig = this.pools[e.kind][idx];
        if (!rig && idx < SWARM_CAPACITY) {
          rig = e.kind === 'warden' && this.pools.warden[0]
            ? cloneWardenRig(this.pools.warden[0])
            : this.allocateRig(e.kind);
          if (e.kind === 'warden' && !this.pools.warden.includes(rig)) {
            this.pools.warden.push(rig);
          }
        }
        if (rig) {
          this.usedCounts[e.kind]++;
          if (!rig.root.parent) this.root.add(rig.root);
          rig.root.visible = true;
          animateEnemyRig(rig, e, elapsed, groundY, climax, crit);
        }
      } else {
        this.swarm[e.kind].add(e, elapsed, groundY, crit);
      }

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

        this.tmpColor.setHex(e.isBoss ? 0xff9f1c : e.isElite ? 0xffd154 : 0xff4d4d);
        this.hpFillMesh.setColorAt(hpIdx, this.tmpColor);
        hpIdx++;
      }

      // 4. Diegetic World-Space Telegraph Indicators
      if (e.telegraphKind !== 'none' && e.telegraphProgress > 0.01) {
        const prog = THREE.MathUtils.clamp(e.telegraphProgress, 0, 1);
        if (e.telegraphKind === 'slam') {
          if (slamIdx >= SWARM_CAPACITY) continue;
          const radius = Math.max(1.5, e.telegraphRadius || 3.5);
          this.writeDisc(this.slams, slamIdx++, e.telegraphTargetX, e.telegraphTargetZ, radius, 0, prog, 0);
        } else if (e.telegraphKind === 'laser') {
          if (laserIdx >= this.laserPool.length) continue;
          const slot = this.laserPool[laserIdx++];
          slot.group.visible = true;

          const eyeHeight = e.kind === 'stalker' ? 1.88 : 1.65;
          const tx = e.telegraphTargetX;
          const tz = e.telegraphTargetZ;
          const ty = getTerrainHeight(tx, tz);

          this.tmpStart.set(e.x + Math.sin(e.facingAngle) * 0.49, groundY + eyeHeight + Math.sin(elapsed * 3.8 + e.id) * 0.05, e.z + Math.cos(e.facingAngle) * 0.49);
          this.tmpEnd.set(tx, ty + 0.12, tz);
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
          if (lungeIdx >= this.lungeProgress.count) continue;
          const dx = e.telegraphTargetX - e.x;
          const dz = e.telegraphTargetZ - e.z;
          const dist = Math.max(1.8, Math.sqrt(dx * dx + dz * dz));
          const yaw = Math.atan2(dx, dz);
          const width = Math.max(0.75, (e.telegraphRadius || 0.65) * 1.6);

          this.dummyObj.position.set(e.x, groundY + 0.04, e.z);
          this.dummyObj.rotation.set(0, yaw, 0);
          this.dummyObj.scale.set(width, 1, dist);
          this.dummyObj.updateMatrix();
          this.lungeProgress.setX(lungeIdx, prog);
          this.lungeMesh.setMatrixAt(lungeIdx++, this.dummyObj.matrix);
        } else if (e.telegraphKind === 'volley') {
          if (volleyIdx >= SWARM_CAPACITY) continue;
          const fan = e.kind === 'stalker';
          const radius = Math.max(fan ? 6.2 : 5.5, e.telegraphRadius);
          this.writeDisc(this.volleys, volleyIdx++, e.x, e.z, radius, e.facingAngle, prog, Number(fan));
        }
      }
    }

    for (let i = 0; i < SWARM_KINDS.length; i++) this.swarm[SWARM_KINDS[i]].submit(elapsed);

    // Hide unused rigs in each pool
    for (let k = 0; k < BOSSES.length; k++) {
      const kind = BOSSES[k];
      const pool = this.pools[kind];
      for (let i = this.usedCounts[kind]; i < pool.length; i++) {
        if (!pool[i].root.visible) break;
        pool[i].root.visible = false;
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
    this.submitDiscs(this.slams, slamIdx, elapsed);
    for (let i = laserIdx; i < this.laserPool.length; i++) this.laserPool[i].group.visible = false;
    this.lungeMesh.count = lungeIdx;
    this.lungeMesh.material.uniforms.uTime.value = elapsed;
    this.lungeMesh.instanceMatrix.needsUpdate = this.lungeProgress.needsUpdate = lungeIdx > 0;
    this.submitDiscs(this.volleys, volleyIdx, elapsed);
  }

  public dispose(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
    });
    this.scene.remove(this.root);
    for (const kind of SWARM_KINDS) this.swarm[kind].dispose();
    BOSSES.forEach((kind) => {
      for (const rig of this.pools[kind]) {
        rig.skeleton?.dispose();
        if (rig.batchedGeometries) for (const geometry of rig.batchedGeometries) geometry.dispose();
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

  private allocateRig(kind: 'stalker' | 'warden'): EnemyRigInstance {
    const rig = createEnemyRig(kind, this.geomBank);
    rig.root.visible = false;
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

  private writeDisc(batch: DiscBatch, index: number, x: number, z: number, radius: number, yaw: number, progress: number, fan: number) {
    this.dummyObj.position.set(x, 0, z);
    this.dummyObj.rotation.set(0, yaw, 0);
    this.dummyObj.scale.set(radius, 1, radius);
    this.dummyObj.updateMatrix();
    batch.mesh.setMatrixAt(index, this.dummyObj.matrix);
    batch.state.setXY(index, progress, fan);
  }

  private submitDiscs(batch: DiscBatch, count: number, elapsed: number) {
    batch.mesh.count = count;
    batch.mesh.visible = count > 0;
    batch.mesh.material.uniforms.uTime.value = elapsed;
    batch.mesh.instanceMatrix.needsUpdate = batch.state.needsUpdate = count > 0;
  }

  private discBatch(material: THREE.ShaderMaterial): DiscBatch {
    const state = new THREE.InstancedBufferAttribute(new Float32Array(SWARM_CAPACITY * 2), 2).setUsage(THREE.DynamicDrawUsage);
    const geometry = this.trackGeo(this.slamGeo.clone());
    geometry.setAttribute('charge', state);
    const mesh = new THREE.InstancedMesh(geometry, material, SWARM_CAPACITY);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.renderOrder = 5;
    this.telegraphGroup.add(mesh);
    return { mesh, state };
  }

  private buildSlamBatch(): DiscBatch {
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
        },
        vertexShader: discVertex,
        fragmentShader: /* glsl */ `
          ${engravings}
          varying vec2 vXZ;
          varying float uProgress, uFan;
          uniform float uTime;
          void main() {
            float r = length(vXZ);
            float a = polarAngle(vXZ);
            float border = inside(abs(r-0.916)-0.081);
            float edge = inside(abs(r-0.964)-0.014);
            float front = 0.10 + 0.74*uProgress;
            float charged = inside(r-front);
            float seam = inside(abs(r-front)-0.010);
            // Repeating stepped hooks are cut into a broad dark rim.
            float cell = fract(a*2.54648-uTime*0.19)-0.5;
            float stepHeight = cell < -0.02 ? 0.886 : 0.920;
            float glyph = inside(max(abs(r-stepHeight)-0.009,abs(cell)-0.31));
            glyph = max(glyph,inside(max(abs(cell+0.02)-0.041,abs(r-0.903)-0.021)));
            float ticks = inside(max(abs(cell-0.40)-0.027,abs(r-0.900)-0.024));
            vec3 col = mix(vec3(0.50,0.16,0.06),ink,border);
            col = mix(col,ember,max(glyph,ticks));
            col = mix(col,amber,max(edge,seam)*mix(0.75,1.0,uProgress));
            float alpha = max(max(border*0.95, seam*0.88),0.075+charged*0.16);
            gl_FragColor = vec4(col,alpha*inside(r-0.998));
          }
        `,
      }),
    );
    return this.discBatch(mat);
  }
  private allocateLaserSlot(): LaserTelegraphSlot {
    const group = new THREE.Group();
    group.visible = false;

    const beamMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.FrontSide,
        blending: THREE.NormalBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormalV, vView;
          void main() {
            vUv = uv;
            vec4 mv = modelViewMatrix * vec4(position,1.0);
            vNormalV = normalMatrix * normal;
            vView = -mv.xyz;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          ${engravings}
          varying vec2 vUv;
          varying vec3 vNormalV, vView;
          uniform float uProgress;
          uniform float uTime;
          void main() {
            float face = max(0.0,dot(normalize(vNormalV+vec3(1e-5)),normalize(vView+vec3(1e-5))));
            float pulse = 0.5+0.5*cos(vUv.y*38.0-uTime*16.0);
            float core = smoothstep(0.60,0.88,face);
            float lock = smoothstep(0.65,0.98,uProgress);
            vec3 shell = mix(ink,ember,smoothstep(0.14,0.52,face));
            vec3 filament = mix(amber,vec3(3.4,2.4,1.2),lock);
            gl_FragColor = vec4(mix(shell,filament,core*(0.78+0.22*pulse)),0.85+0.15*lock);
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
        forceSinglePass: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: discVertex,
        fragmentShader: /* glsl */ `
          ${engravings}
          varying vec2 vXZ;
          uniform float uProgress;
          uniform float uTime;
          void main() {
            float r = length(vXZ);
            if (r > 1.0) discard;
            float a = uTime*0.68 + uProgress*0.45;
            vec2 p = abs(mat2(cos(a),sin(a),-sin(a),cos(a))*vXZ);
            float size = mix(0.67,0.39,uProgress);
            float bracket = max(abs(max(p.x,p.y)-size),size*0.58-min(p.x,p.y));
            float center = abs(vXZ.x)+abs(vXZ.y);
            float backing = max(inside(bracket-0.084),inside(center-0.15));
            float face = max(inside(bracket-0.033),inside(center-0.068));
            gl_FragColor = vec4(mix(ink,mix(ember,amber,uProgress),face),backing);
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

  private buildLungeBatch() {
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          ${groundProjection}
          attribute float progress;
          varying float vProgress;
          varying vec2 vUv;
          void main() {
            vProgress = progress;
            vUv = uv;
            gl_Position = projectWarning(modelMatrix * instanceMatrix * vec4(position, 1.0));
          }
        `,
        fragmentShader: /* glsl */ `
          ${engravings}
          varying float vProgress;
          varying vec2 vUv;
          uniform float uTime;
          void main() {
            float along = 1.0-vUv.y;
            float x = abs(vUv.x-0.5);
            float width = mix(0.34,0.47,along)*(1.0-smoothstep(0.78,1.0,along));
            float d = x-width;
            float outline = inside(d);
            float rail = inside(abs(d+0.079)-0.027);
            float wave = abs(fract(along*4.6+x*1.30-uTime*(1.9+vProgress))-0.5);
            float arrows = inside(wave-0.095)*inside(d+0.14);
            vec3 col = mix(ink,ember,rail);
            col = mix(col,amber,arrows);
            gl_FragColor = vec4(col,outline*max(0.28+vProgress*0.15,max(inside(-d-0.105),arrows)*0.95));
          }
        `,
      }),
    );
    this.lungeLaneGeo.setAttribute('progress', this.lungeProgress);
    const mesh = new THREE.InstancedMesh(this.lungeLaneGeo, mat, this.lungeProgress.count);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    this.telegraphGroup.add(mesh);
    return mesh;
  }

  private buildVolleyBatch(): DiscBatch {
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
        },
        vertexShader: discVertex,
        fragmentShader: /* glsl */ `
          ${engravings}
          varying vec2 vXZ;
          varying float uProgress, uFan;
          uniform float uTime;
          void main() {
            float r = length(vXZ);
            float angle = polarAngle(vXZ);
            float interval = mix(0.78539816,0.19,uFan);
            float spoke = floor(angle/interval+0.5);
            float offset = angle-spoke*interval;
            float across = abs(sin(offset))*r;
            float along = cos(offset)*r;
            float span = mix(0.052,0.034,uFan);
            float width = span*mix(0.74,1.0,smoothstep(0.22,0.78,along))*(1.0-smoothstep(0.80,0.985,along));
            float d = across-width;
            float gate = inside(0.22-along)*inside(along-0.985)*(uFan<0.5 ? 1.0 : step(abs(spoke),3.0));
            float lane = inside(d)*gate;
            float rail = inside(abs(d+0.012)-0.005)*gate;
            float wave = abs(fract(along*4.8 + across*6.8-uTime*1.42)-0.5);
            float ticks = inside(wave-0.11)*inside(d+0.015)*gate;
            float diamond = abs(vXZ.x)+abs(vXZ.y);
            float base = inside(abs(diamond-0.24)-0.042);
            float sigil = inside(abs(diamond-0.24)-0.011);
            vec3 color = mix(ink,ember,max(rail,sigil));
            color = mix(color,amber,ticks*(0.72+0.28*uProgress));
            gl_FragColor = vec4(color,max(base*0.93,lane*(0.68+0.30*max(rail,ticks))));
          }
        `,
      }),
    );
    return this.discBatch(mat);
  }

}
