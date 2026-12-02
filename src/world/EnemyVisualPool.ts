import { commitInstances, preparePoolBuffers, uploadPrefix, withPoolWarmup } from '../vfx/VfxGeometryAndShaders';
import * as THREE from 'three';
import { fadeNearLens } from '../vfx/DepthShared';
import { setBossFramingAnchor } from '../core/CameraRig';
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
  type HitPose,
} from './EnemyRigs';
import { InstancedEnemies, SWARM_CAPACITY, type SwarmKind } from './InstancedEnemies';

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
  /** Double-helix energy wrap coiled along the beam (shared geometry, per-slot uniforms). */
  helixMesh: THREE.Mesh;
  helixMat: THREE.ShaderMaterial;
  /** Camera-facing plasma charge core + rotating SDF reticle at the Stalker's eye. */
  eyeMesh: THREE.Mesh;
  eyeMat: THREE.ShaderMaterial;
  /** 24 fps stepped fractal discharge arc (dual orthogonal strips, world-space dynamic positions). */
  arcMesh: THREE.Mesh;
  arcMat: THREE.ShaderMaterial;
  arcPositions: Float32Array;
  arcPositionAttr: THREE.BufferAttribute;
}

/** Fractal arc resolution: 2^5 segments for clean midpoint displacement. */
const ARC_SEGMENTS = 32;
const ARC_POINTS = ARC_SEGMENTS + 1;
const ARC_FPS = 24;
const HELIX_SEGMENTS = 120;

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
  const vec3 crimson = vec3(0.62,0.05,0.07);
  const vec3 lockHot = vec3(3.2,2.05,0.85);
  float inside(float d) {
    float aa = max(fwidth(d)*0.65, 0.0008);
    return 1.0-smoothstep(-aa,aa,d);
  }
  float polarAngle(vec2 p) {
    return atan(p.x, abs(p.y)<0.00001 ? 0.00001 : p.y);
  }
`;

const MAX_SHADOW_INSTANCES = SWARM_CAPACITY * 6;
const MAX_ELITE_RINGS = 40;
const MAX_HP_BARS = 36;

type HitEvent = Extract<GameplayEvent, { type: 'enemy_hit' }>;

class FlinchState implements HitPose {
  next?: FlinchState;
  id = -1;
  age = 1;
  stepAge = 1;
  dirX = 0;
  dirZ = 0;
  stepX = 0;
  stepZ = 0;
  leanX = 0;
  leanZ = 0;
  squash = 0;
  offsetX = 0;
  offsetZ = 0;
  pending?: HitEvent;
  crit = false;

  pose(e: EnemySnapshot, motion: number): void {
    const ev = this.pending;
    const sin = Math.sin(e.facingAngle), cos = Math.cos(e.facingAngle);
    const isBigBossHit = ev ? (ev.crit || ev.damage >= Math.max(70, e.maxHp * 0.035)) : false;
    if (ev && (!e.isBoss || isBigBossHit)) {
      this.age = 0;
      const length = Math.hypot(ev.dirX ?? 0, ev.dirZ ?? 0);
      this.dirX = length > 0.0001 ? (ev.dirX ?? 0) / length : -sin;
      this.dirZ = length > 0.0001 ? (ev.dirZ ?? 0) / length : -cos;
      if (ev.heavy || ev.crit) {
        this.stepAge = 0;
        const distance = e.isBoss ? 0.28 : 0.38;
        this.stepX = this.dirX * distance;
        this.stepZ = this.dirZ * distance;
      }
    }
    const t = Math.min(1, this.age / 0.18);
    const recoil = (1 - t) ** 2 * (1 - 2.6 * t) * motion;
    const lean = recoil * (e.isBoss ? 0.075 : 0.16);
    this.leanX = (this.dirX * cos - this.dirZ * sin) * lean;
    this.leanZ = (this.dirX * sin + this.dirZ * cos) * lean;
    this.squash = recoil * (e.isBoss ? 0.085 : 0.17);
    const s = THREE.MathUtils.smoothstep(this.stepAge, 0.035, 0.26);
    const step = (0.18 + 0.82 * THREE.MathUtils.smoothstep(this.stepAge, 0, 0.035)) * (1 - s) * motion;
    this.offsetX = this.stepX * step;
    this.offsetZ = this.stepZ * step;
  }
}

export class EnemyVisualPool {
  public readonly root = new THREE.Group();
  private readonly geomBank = new EnemyGeometryBank();

  private readonly swarm: Record<SwarmKind, InstancedEnemies>;
  private readonly pools: Record<'stalker' | 'warden', EnemyRigInstance[]> = { stalker: [], warden: [] };
  private readonly usedCounts = { stalker: 0, warden: 0 };
  // Rebuild bucket chains from the dense live prefix. Reusing the links avoids
  // Map tombstones and backing-table growth in sustained hit/expiry churn.
  private readonly flinches = new Array<FlinchState | undefined>(2048);
  private readonly slots = Array.from({ length: SWARM_CAPACITY * 6 }, () => new FlinchState());
  private activeSlots = 0;
  private lowQuality = false;

  // Instanced ground shadows, elite golden halos, and minimal floating HP bars
  private readonly shadowMesh: THREE.InstancedMesh;
  private readonly lampCharge = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SHADOW_INSTANCES), 1)
    .setUsage(THREE.DynamicDrawUsage);
  private readonly eliteRingMesh: THREE.InstancedMesh;
  private readonly eliteRingMat: THREE.ShaderMaterial;
  private readonly hpBars: THREE.InstancedMesh;
  private readonly hpRatios = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HP_BARS), 1)
    .setUsage(THREE.DynamicDrawUsage);

  // World-space diegetic telegraph pools
  private readonly telegraphGroup = new THREE.Group();
  private readonly slamGeo: THREE.BufferGeometry;
  private readonly laserBeamGeo: THREE.BufferGeometry;
  private readonly laserHelixGeo: THREE.BufferGeometry;
  private readonly laserEyeGeo: THREE.BufferGeometry;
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
  private readonly tmpPerpA = new THREE.Vector3();
  private readonly tmpPerpB = new THREE.Vector3();
  private readonly tmpPoint = new THREE.Vector3();

  // Fractal discharge scratch (reused by every laser slot, every frame)
  private readonly arcOffA = new Float32Array(ARC_POINTS);
  private readonly arcOffB = new Float32Array(ARC_POINTS);
  private arcState = 1;

  private warming = false;
  private readonly clip = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly previousSceneRender: THREE.Scene['onBeforeRender'];
  private readonly cullSwarm: THREE.Scene['onBeforeRender'] = (renderer, scene, camera, geometry, material, group) => {
    this.previousSceneRender.call(scene, renderer, scene, camera, geometry, material, group);
    if (this.warming) return;
    const boss = this.usedCounts.warden ? this.pools.warden[0] : this.usedCounts.stalker ? this.pools.stalker[0] : undefined;
    setBossFramingAnchor(camera, boss?.root.position);
    this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.root.matrixWorld);
    this.frustum.setFromProjectionMatrix(this.clip);
    for (let i = 0; i < SWARM_KINDS.length; i++) this.swarm[SWARM_KINDS[i]].cull(this.frustum);
  };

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
    this.previousSceneRender = scene.onBeforeRender;
    scene.onBeforeRender = this.cullSwarm;
    for (let i = 0; i < 2; i++) this.allocateRig('stalker');
    this.allocateRig('warden');

    // One terrain-conforming footprint batch. The dense center anchors the feet,
    // while the wider penumbra fades out into the meadow.
    const shadowGeo = this.trackGeo(new THREE.PlaneGeometry(1, 1, 2, 2));
    shadowGeo.rotateX(-Math.PI * 0.5);
    shadowGeo.setAttribute('lampCharge', this.lampCharge);
    const shadowMat = this.trackMat(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: `
        varying vec2 vGroundUv;
        varying float vLamp;
        attribute float lampCharge;
        ${groundProjection}
        void main(){
          vGroundUv=uv*2.0-1.0;
          vLamp=lampCharge;
          gl_Position=projectWarning(modelMatrix*instanceMatrix*vec4(position,1.0));
        }`,
      fragmentShader: `
        varying vec2 vGroundUv;
        varying float vLamp;
        void main(){
          float r=dot(vGroundUv,vGroundUv);
          float alpha=0.68*(1.0-smoothstep(0.19,0.30,r))+0.24*(1.0-smoothstep(0.27,1.0,r));
          vec2 footprint = (vGroundUv - vec2(0.0,-0.43))*vec2(2.4,2.1);
          float lamp = vLamp * exp(-2.2*dot(footprint,footprint));
          vec3 shade = mix(vec3(0.031,0.036,0.014),vec3(0.026,0.93,1.08),lamp);
          gl_FragColor=vec4(shade,max(alpha,lamp*0.68));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.shadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, MAX_SHADOW_INSTANCES);
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.renderOrder = 1;
    this.shadowMesh.count = 0;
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
    this.eliteRingMesh.count = 0;
    this.root.add(this.eliteRingMesh);

    // 3. Minimal Floating HP Bars for Damaged Elites / Mini-Bosses / Boss
    const barGeo = this.trackGeo(new THREE.PlaneGeometry(1.26, 0.16));
    barGeo.setAttribute('hpRatio', this.hpRatios);
    const barMat = this.trackMat(new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      vertexShader: `
        attribute float hpRatio;
        varying vec2 vUv;
        varying vec4 vFill;
        void main() {
          vUv = uv;
          vFill = vec4(instanceColor, hpRatio);
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec2 vUv;
        varying vec4 vFill;
        void main() {
          float ink = step(0.032, vUv.x) * step(vUv.x, 0.032 + 0.936 * vFill.a)
                    * step(abs(vUv.y - 0.5), 0.297);
          gl_FragColor = vec4(mix(vec3(0.011, 0.008, 0.007), vFill.rgb, ink), mix(0.85, 1.0, ink));
        }`,
    }));
    this.hpBars = new THREE.InstancedMesh(barGeo, barMat, MAX_HP_BARS);
    this.hpBars.setColorAt(0, this.tmpColor);
    this.hpBars.count = 0;
    this.hpBars.frustumCulled = false;
    this.hpBars.renderOrder = 20;
    this.root.add(this.hpBars);

    // 4. Shared Telegraph Geometries & Initial Warm Pools
    this.slamGeo = this.trackGeo(this.createCuppedDiscGeometry(1.0, 56));
    // Tapered targeting beam: thick at the eye (y = 0), focusing toward the target (y = 1).
    this.laserBeamGeo = this.trackGeo(new THREE.CylinderGeometry(0.038, 0.07, 1.0, 10, 1, true));
    this.laserBeamGeo.translate(0, 0.5, 0);
    this.laserHelixGeo = this.trackGeo(this.createHelixRibbonGeometry(HELIX_SEGMENTS));
    this.laserEyeGeo = this.trackGeo(new THREE.PlaneGeometry(1, 1));
    this.lungeLaneGeo = this.trackGeo(new THREE.PlaneGeometry(1.0, 1.0, 1, 8));
    this.lungeLaneGeo.rotateX(-Math.PI * 0.5);
    this.lungeLaneGeo.translate(0, 0.04, 0.5);

    this.slams = this.buildSlamBatch();
    for (let i = 0; i < 4; i++) this.allocateLaserSlot();
    this.lungeMesh = this.buildLungeBatch();
    this.volleys = this.buildVolleyBatch();
    preparePoolBuffers(this.root);
  }

  public withWarmup(draw: () => void): void {
    const detached: THREE.Object3D[] = [];
    const wasWarming = this.warming;
    this.warming = true;
    try {
      for (const kind of BOSSES) {
        for (const rig of this.pools[kind]) {
          if (!rig.root.parent) {
            detached.push(rig.root);
            this.root.add(rig.root);
          }
        }
      }
      withPoolWarmup(this.root, draw);
    } finally {
      for (const root of detached) this.root.remove(root);
      this.warming = wasWarming;
    }
  }

  public setLowQuality(enabled: boolean): void {
    this.lowQuality = enabled;
  }

  public reset(): void {
    this.flinches.fill(undefined);
    this.activeSlots = 0;
    this.update(0, [], []);
  }

  private findFlinch(id: number): FlinchState | undefined {
    let slot = this.flinches[id & (this.flinches.length - 1)];
    while (slot && slot.id !== id) slot = slot.next;
    return slot;
  }

  private indexFlinch(slot: FlinchState): void {
    const key = slot.id & (this.flinches.length - 1);
    slot.next = this.flinches[key];
    this.flinches[key] = slot;
  }

  private updateFlinches(dt: number, events: GameplayEvent[]): void {
    // Dense active prefix; swap expired slots into the free suffix.
    for (let i = this.activeSlots - 1; i >= 0; i--) {
      const slot = this.slots[i];
      this.flinches[slot.id & (this.flinches.length - 1)] = undefined;
      slot.pending = undefined;
      slot.crit = false;
      slot.age += dt;
      slot.stepAge += dt;
      if (slot.age >= 0.18 && slot.stepAge >= 0.26) {
        slot.next = undefined;
        this.slots[i] = this.slots[--this.activeSlots];
        this.slots[this.activeSlots] = slot;
      }
    }
    for (let i = 0; i < this.activeSlots; i++) this.indexFlinch(this.slots[i]);
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type !== 'enemy_hit') continue;
      let slot = this.findFlinch(ev.enemyId);
      if (!slot) {
        if (this.activeSlots === this.slots.length) continue;
        slot = this.slots[this.activeSlots++];
        slot.id = ev.enemyId;
        slot.age = slot.stepAge = 1;
        slot.pending = undefined;
        slot.crit = false;
        this.indexFlinch(slot);
      }
      // Simultaneous hits share one pose. Preserve the heaviest recoil and any crit flash.
      const prior = slot.pending;
      if (!prior || ev.heavy || ev.crit || (!(prior.heavy || prior.crit) && ev.damage >= prior.damage)) {
        slot.pending = ev;
      }
      slot.crit ||= ev.crit;
    }
  }

  public update(elapsed: number, enemies: EnemySnapshot[], events: GameplayEvent[], climax = 0,
    dt = 1 / 60, reducedMotion = false): void {
    this.updateFlinches(Math.max(0, dt), events);
    const motion = reducedMotion ? 0.15 : this.lowQuality ? 0.7 : 1;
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
      // Gale Pulse Lv3 Updraft: visually launch airborne enemies smoothly into the air above their ground shadow!
      const airRatio =
        e.airborneTimer && e.airborneTimer > 0
          ? THREE.MathUtils.clamp(e.airborneTimer / Math.max(0.1, e.airborneDuration ?? 0.6), 0, 1)
          : 0;
      const airLift = airRatio > 0 ? Math.sin(airRatio * Math.PI) * (e.isBoss ? 0.55 : 2.35) : 0;
      const bodyY = groundY + airLift;
      const flinch = this.findFlinch(e.id);
      flinch?.pose(e, motion);
      const crit = flinch?.crit ?? false;
      let emitter: THREE.Group | undefined;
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
          emitter = rig.eyeShutter;
          animateEnemyRig(rig, e, elapsed, bodyY, climax, crit, flinch, motion);
          if (rig.stalkerLegs) {
            for (let j = 0; j < rig.stalkerLegs.length && shadowIdx < MAX_SHADOW_INSTANCES; j++) {
              const foot = rig.stalkerLegs[j].tibiaPivot.localToWorld(this.tmpPoint.set(0.04, -1.02, 0));
              this.dummyObj.position.copy(foot);
              this.dummyObj.position.x += 0.10;
              this.dummyObj.rotation.set(0, e.facingAngle - rig.stalkerLegs[j].baseAngle, 0);
              this.dummyObj.scale.set(1.16, 1, 0.80);
              this.dummyObj.updateMatrix();
              this.lampCharge.setX(shadowIdx, 0);
              this.shadowMesh.setMatrixAt(shadowIdx++, this.dummyObj.matrix);
            }
          }
        }
      } else {
        this.swarm[e.kind].add(e, bodyY, crit, flinch);
      }

      // 1. Ground contact shadow (shrinks subtly while enemy is launched airborne!)
      if (shadowIdx < MAX_SHADOW_INSTANCES) {
        const shadowDiameter =
          (e.kind === 'warden'
            ? 3.6
            : e.kind === 'stalker'
              ? 5.3
              : Math.max(1.06, e.radius * 2.52) * (e.isElite ? 1.22 : 1.0)) *
          Math.max(0.55, 1 - airLift * 0.16);
        this.dummyObj.position.set(e.x + (flinch?.offsetX ?? 0), groundY, e.z + (flinch?.offsetZ ?? 0));
        this.dummyObj.rotation.set(0, e.facingAngle, 0);
        this.dummyObj.scale.set(shadowDiameter, 1, shadowDiameter * (e.kind === 'lizal' ? 1.28 : 0.84));
        this.dummyObj.updateMatrix();
        this.lampCharge.setX(shadowIdx, e.kind === 'stalker' ? 0.18 + 0.50 * e.telegraphProgress : 0);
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
              ? 3.92
              : e.kind === 'keese'
                ? 2.35
                : 1.95;
        const barScale = e.kind === 'warden' ? 1.65 : e.kind === 'stalker' ? 1.53 : 1.0;

        this.dummyObj.position.set(e.x, groundY + barHeight, e.z);
        // Tilt toward 3/4 adventure camera
        this.dummyObj.rotation.set(-0.68, 0, 0);
        this.dummyObj.scale.set(barScale, barScale, 1);
        this.dummyObj.updateMatrix();
        this.hpBars.setMatrixAt(hpIdx, this.dummyObj.matrix);
        this.hpRatios.setX(hpIdx, ratio);

        this.tmpColor.setHex(e.isBoss ? 0xff9f1c : e.isElite ? 0xffd154 : 0xff4d4d);
        this.hpBars.setColorAt(hpIdx, this.tmpColor);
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

          const tx = e.telegraphTargetX;
          const tz = e.telegraphTargetZ;
          const ty = getTerrainHeight(tx, tz);

          if (lungeIdx < this.lungeProgress.count) {
            this.writeLane(lungeIdx++, e, groundY, 2 * e.telegraphRadius, prog);
          }

          // Use the animated socket, including target yaw, recoil and airborne displacement.
          if (emitter) emitter.localToWorld(this.tmpStart.set(0, 0, 0.13));
          else this.tmpStart.set(e.x, bodyY + 1.65, e.z);
          this.tmpEnd.set(tx, ty + 0.12, tz);
          this.tmpDir.subVectors(this.tmpEnd, this.tmpStart);
          const len = Math.max(0.25, this.tmpDir.length());
          this.tmpDir.divideScalar(len);

          // 5-beat charge envelope: swell (0..0.75) -> pinch / pre-impact hold (0.80..0.88) -> HDR spike (0.88..1)
          const swell = THREE.MathUtils.smoothstep(prog, 0, 0.75);
          const pinch = THREE.MathUtils.smoothstep(prog, 0.78, 0.83) * (1 - THREE.MathUtils.smoothstep(prog, 0.87, 0.9));
          const heat = THREE.MathUtils.smoothstep(prog, 0.88, 0.98);

          slot.beamMesh.position.copy(this.tmpStart);
          this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
          slot.beamMesh.quaternion.copy(this.tmpQuat);
          const beamThickness = (1.0 + swell * 0.4) * (1 - pinch * 0.45) * (1 + heat * 0.9);
          slot.beamMesh.scale.set(beamThickness, len, beamThickness);
          slot.beamMat.uniforms.uProgress.value = prog;
          slot.beamMat.uniforms.uTime.value = elapsed;

          // b) Helical energy wrap, coiled along the same axis, tightening as prog -> 1
          slot.helixMesh.position.copy(this.tmpStart);
          slot.helixMesh.quaternion.copy(this.tmpQuat);
          const helixU = slot.helixMat.uniforms;
          helixU.uProgress.value = prog;
          helixU.uTime.value = elapsed;
          helixU.uLen.value = len;
          helixU.uPinch.value = pinch;

          // c) Eye-socket plasma charge core + rotating SDF reticle
          slot.eyeMesh.position.copy(this.tmpStart);
          const eyeU = slot.eyeMat.uniforms;
          eyeU.uSize.value = (0.58 + swell * 0.81) * (1 - pinch * 0.42) * (1 + heat * 0.45);
          eyeU.uSwell.value = swell;
          eyeU.uPinch.value = pinch;
          eyeU.uHeat.value = heat;
          eyeU.uTime.value = elapsed;
          eyeU.uVis.value = THREE.MathUtils.smoothstep(prog, 0.02, 0.12);

          // d) 24 fps stepped fractal discharge arc once the charge is committed
          this.writeLaserArc(slot, e.id, elapsed, len, prog, heat);

          // e) Ground lock-on reticle
          slot.reticleMesh.position.set(tx, ty + 0.05, tz);
          const retR = Math.max(0.85, e.telegraphRadius || 1.15);
          slot.reticleMesh.scale.set(retR, 1, retR);
          slot.reticleMat.uniforms.uProgress.value = prog;
          slot.reticleMat.uniforms.uTime.value = elapsed;
        } else if (e.telegraphKind === 'lunge') {
          if (lungeIdx >= this.lungeProgress.count) continue;
          this.writeLane(lungeIdx++, e, groundY, Math.max(0.75, (e.telegraphRadius || 0.65) * 1.6), prog);
        } else if (e.telegraphKind === 'volley') {
          if (volleyIdx >= SWARM_CAPACITY) continue;
          const fan = e.kind === 'stalker';
          const radius = Math.max(fan ? 6.2 : 5.5, e.telegraphRadius);
          this.writeDisc(this.volleys, volleyIdx++, e.x, e.z, radius, e.facingAngle, prog, Number(fan));
        }
      }
    }

    for (let i = 0; i < SWARM_KINDS.length; i++) this.swarm[SWARM_KINDS[i]].submit(elapsed, motion);

    // Hide unused rigs in each pool
    for (let k = 0; k < BOSSES.length; k++) {
      const kind = BOSSES[k];
      const pool = this.pools[kind];
      for (let i = this.usedCounts[kind]; i < pool.length; i++) {
        if (!pool[i].root.visible) break;
        pool[i].root.visible = false;
      }
    }

    commitInstances(this.shadowMesh, shadowIdx);
    uploadPrefix(this.lampCharge, shadowIdx);
    commitInstances(this.eliteRingMesh, eliteIdx);
    commitInstances(this.hpBars, hpIdx);
    uploadPrefix(this.hpRatios, hpIdx);

    // Hide unused telegraph meshes
    this.submitDiscs(this.slams, slamIdx, elapsed);
    for (let i = laserIdx; i < this.laserPool.length; i++) this.laserPool[i].group.visible = false;
    commitInstances(this.lungeMesh, lungeIdx);
    this.lungeMesh.material.uniforms.uTime.value = elapsed;
    uploadPrefix(this.lungeProgress, lungeIdx);
    this.submitDiscs(this.volleys, volleyIdx, elapsed);
  }

  public dispose(): void {
    if (this.scene.onBeforeRender === this.cullSwarm) this.scene.onBeforeRender = this.previousSceneRender;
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
    commitInstances(batch.mesh, count);
    batch.mesh.material.uniforms.uTime.value = elapsed;
    uploadPrefix(batch.state, count);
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
            // Pre-impact hold: past 0.86 the charge front compresses inward, an implosion ring
            // converges on the centre, then everything snaps back for detonation.
            float pinchT = clamp((uProgress-0.86)/0.14, 0.0, 1.0);
            float pinchEnv = sin(pinchT*3.14159265);
            float heat = smoothstep(0.86, 1.0, uProgress);
            float border = inside(abs(r-0.916)-0.081);
            float edge = inside(abs(r-0.964)-0.014);
            float front = (0.10 + 0.74*uProgress)*(1.0 - 0.16*pinchEnv);
            float charged = inside(r-front);
            float seam = inside(abs(r-front)-0.010);
            // Repeating stepped hooks are cut into a broad dark rim.
            float cell = fract(a*2.54648-uTime*0.19)-0.5;
            float stepHeight = cell < -0.02 ? 0.886 : 0.920;
            float glyph = inside(max(abs(r-stepHeight)-0.009,abs(cell)-0.31));
            glyph = max(glyph,inside(max(abs(cell+0.02)-0.041,abs(r-0.903)-0.021)));
            float ticks = inside(max(abs(cell-0.40)-0.027,abs(r-0.900)-0.024));

            // Radial fracture fault-lines: 9 jagged primary cracks + offset outer branches.
            float sa = a*9.0*0.15915494;
            float sid = floor(sa+0.5);
            float sidm = mod(sid, 9.0);
            float jag = (0.16*sin(r*19.0+sidm*2.7) + 0.08*sin(r*47.0+sidm*5.3))*smoothstep(0.05,0.30,r);
            float dLine = abs(sa-sid+jag)*r*0.6981317;
            float crackW = mix(0.016, 0.006, r);
            float lineMask = smoothstep(0.06, 0.14, r)*inside(r-0.84);
            float sb = sa+0.5;
            float bid = floor(sb+0.5);
            float bidm = mod(bid, 9.0);
            float bjag = 0.12*sin(r*27.0+bidm*3.9);
            float dBranch = abs(sb-bid+bjag)*r*0.6981317;
            float branchMask = smoothstep(0.42, 0.55, r)*inside(r-0.82);
            float crackD = min(dLine-crackW+(1.0-lineMask), dBranch-crackW*0.7+(1.0-branchMask));
            float interior = 1.0-border;
            float crackInk = inside(crackD-0.012)*interior;
            float crackCore = inside(crackD)*interior;
            // Cracks light up progressively from the centre outward as the slam charges.
            float lit = inside(r-(0.06+0.92*uProgress))*smoothstep(0.15, 0.40, uProgress);
            vec3 crackHot = mix(ember, amber*mix(1.0, 1.32, heat), smoothstep(0.45, 1.0, uProgress));

            float implR = mix(0.97, 0.12, pinchT);
            float impl = inside(abs(r-implR)-0.013)*step(0.001, pinchT)*(1.0-step(0.999, pinchT));
            float implInk = inside(abs(r-implR)-0.034)*step(0.001, pinchT)*(1.0-step(0.999, pinchT));

            vec3 col = mix(vec3(0.50,0.16,0.06),ink,border);
            col = mix(col,ember,max(glyph,ticks));
            col = mix(col,amber,max(edge,seam)*mix(0.75,1.0,uProgress));
            col = mix(col,ink,crackInk*0.85);
            col = mix(col,crackHot,crackCore*lit);
            col = mix(col,ink,implInk*(1.0-impl));
            col = mix(col,amber*1.3,impl);
            float alpha = max(max(border*0.95, seam*0.88),0.075+charged*(0.16+0.08*heat));
            alpha = max(alpha, crackInk*mix(0.22,0.58,uProgress));
            alpha = max(alpha, crackCore*lit*0.92);
            alpha = max(alpha, max(implInk*0.8, impl*0.95));
            gl_FragColor = vec4(col,alpha*inside(r-0.998));
          }
        `,
      }),
    );
    return this.discBatch(mat);
  }

  /**
   * Double-helix ribbon in parametric form. position = (t along 0..1, side -1|1, strand 0|1);
   * the vertex shader wraps it around the beam axis, so one geometry serves every laser slot.
   */
  private createHelixRibbonGeometry(segments: number): THREE.BufferGeometry {
    const verts = 2 * (segments + 1) * 2;
    const positions = new Float32Array(verts * 3);
    const indices: number[] = [];
    let v = 0;
    for (let strand = 0; strand < 2; strand++) {
      const base = strand * (segments + 1) * 2;
      for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        positions[v++] = t;
        positions[v++] = -1;
        positions[v++] = strand;
        positions[v++] = t;
        positions[v++] = 1;
        positions[v++] = strand;
        if (i < segments) {
          const a = base + i * 2;
          indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  /** Deterministic mulberry32 step on `arcState`, returning -1..1 (never Math.random). */
  private arcRand(): number {
    let t = (this.arcState = (this.arcState + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }

  /**
   * Zero-allocation fractal discharge along the current beam (tmpStart -> tmpDir * len).
   * The bolt shape is re-rolled only on 24 fps steps, seeded by enemy id + quantized frame.
   */
  private writeLaserArc(slot: LaserTelegraphSlot, enemyId: number, elapsed: number, len: number, prog: number, heat: number): void {
    const gate = THREE.MathUtils.smoothstep(prog, 0.65, 0.72);
    const frame = Math.floor(elapsed * ARC_FPS);
    this.arcState = (Math.imul((enemyId | 0) + 1, 0x9e3779b1) ^ Math.imul(frame | 0, 0x85ebca77)) | 0;
    // Stepped flicker: some 24 fps frames go dark so the crackle stutters like real discharge
    // (~32% dark frames early, ~12% at the HDR spike so the crackle densifies toward firing).
    const flicker = this.arcRand();
    if (gate <= 0.001 || flicker < -0.35 - heat * 0.4) {
      slot.arcMesh.visible = false;
      return;
    }
    slot.arcMesh.visible = true;

    // Midpoint displacement on two perpendicular axes, endpoints anchored at eye and target.
    const A = this.arcOffA;
    const B = this.arcOffB;
    A[0] = A[ARC_SEGMENTS] = B[0] = B[ARC_SEGMENTS] = 0;
    let amp = 1;
    for (let step = ARC_SEGMENTS; step > 1; step >>= 1) {
      const half = step >> 1;
      for (let i = half; i < ARC_POINTS; i += step) {
        A[i] = (A[i - half] + A[i + half]) * 0.5 + this.arcRand() * amp;
        B[i] = (B[i - half] + B[i + half]) * 0.5 + this.arcRand() * amp;
      }
      amp *= 0.56;
    }

    // Orthonormal frame around the beam
    this.tmpPerpA.crossVectors(this.tmpDir, this.upAxis);
    if (this.tmpPerpA.lengthSq() < 1e-6) this.tmpPerpA.set(1, 0, 0);
    else this.tmpPerpA.normalize();
    this.tmpPerpB.crossVectors(this.tmpDir, this.tmpPerpA).normalize();

    const spread = (0.51 + heat * 0.15) * Math.min(1, len / 4);
    const pos = slot.arcPositions;
    const stripB = ARC_POINTS * 6;
    for (let i = 0; i < ARC_POINTS; i++) {
      const t = i / ARC_SEGMENTS;
      const envelope = Math.sin(t * Math.PI);
      const oa = A[i] * spread * envelope;
      const ob = B[i] * spread * envelope;
      this.tmpPoint
        .copy(this.tmpStart)
        .addScaledVector(this.tmpDir, t * len)
        .addScaledVector(this.tmpPerpA, oa)
        .addScaledVector(this.tmpPerpB, ob);
      const w = (0.022 + 0.018 * envelope) * (1 + heat * 0.6);
      const px = this.tmpPoint.x;
      const py = this.tmpPoint.y;
      const pz = this.tmpPoint.z;
      const ia = i * 6;
      // Strip A extrudes along perpB, strip B along perpA: readable from any camera angle.
      pos[ia + 0] = px - this.tmpPerpB.x * w;
      pos[ia + 1] = py - this.tmpPerpB.y * w;
      pos[ia + 2] = pz - this.tmpPerpB.z * w;
      pos[ia + 3] = px + this.tmpPerpB.x * w;
      pos[ia + 4] = py + this.tmpPerpB.y * w;
      pos[ia + 5] = pz + this.tmpPerpB.z * w;
      const ib = stripB + i * 6;
      pos[ib + 0] = px - this.tmpPerpA.x * w;
      pos[ib + 1] = py - this.tmpPerpA.y * w;
      pos[ib + 2] = pz - this.tmpPerpA.z * w;
      pos[ib + 3] = px + this.tmpPerpA.x * w;
      pos[ib + 4] = py + this.tmpPerpA.y * w;
      pos[ib + 5] = pz + this.tmpPerpA.z * w;
    }
    slot.arcPositionAttr.needsUpdate = true;
    slot.arcMat.uniforms.uAlpha.value = gate;
    slot.arcMat.uniforms.uHeat.value = heat;
  }

  private allocateLaserSlot(): LaserTelegraphSlot {
    const group = new THREE.Group();
    group.visible = false;

    // a) Main tapered targeting beam: crisp ink silhouette -> crimson -> ember shell, amber core,
    //    HDR only on the core filament once the lock spikes.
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
            float lock = smoothstep(0.65,0.88,uProgress);
            float heat = smoothstep(0.88,0.98,uProgress);
            float pulse = 0.5+0.5*cos(vUv.y*38.0-uTime*(16.0+heat*18.0));
            float core = smoothstep(0.62,0.90,face);
            vec3 shell = mix(vec3(0.04,0.44,0.66),vec3(0.15,1.3,1.9),face);
            vec3 filament = mix(vec3(2.5,3.8,4.6),vec3(5.2,6.1,6.5),heat);
            gl_FragColor = vec4(mix(shell,filament,core*(0.78+0.22*pulse)),0.62+0.34*lock);
          }
        `,
      }),
    );
    const beamMesh = new THREE.Mesh(this.laserBeamGeo, beamMat);
    beamMesh.frustumCulled = false;
    beamMesh.renderOrder = 6;
    group.add(beamMesh);

    // b) Twisting double-helix energy wrap, scrolling toward the target and tightening on lock.
    const helixMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uLen: { value: 1 },
          uPinch: { value: 0 },
        },
        vertexShader: /* glsl */ `
          uniform float uProgress, uTime, uLen, uPinch;
          varying vec2 vRib;
          void main() {
            float t = position.x;
            float side = position.y;
            float strand = position.z;
            float turns = max(2.0, uLen*1.3);
            float tighten = mix(1.0, 0.42, smoothstep(0.25, 1.0, uProgress)) * (1.0 - 0.3*uPinch);
            float radius = 0.17 * tighten * mix(1.0, 0.6, t);
            // Constant-phase points travel toward +t (the reticle) as time advances.
            float ang = 6.2831853*(t*turns - uTime*(1.1 + uProgress*1.6)) + strand*3.14159265;
            vec3 p = vec3(cos(ang)*radius, t*uLen + side*0.032, sin(ang)*radius);
            vRib = vec2(t, side);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          ${engravings}
          uniform float uProgress, uTime, uLen;
          varying vec2 vRib;
          void main() {
            float s = abs(vRib.y);
            float inkEdge = smoothstep(0.50, 0.80, s);
            float dash = fract(vRib.x*uLen*1.8 - uTime*(3.2 + uProgress*3.0));
            float litDash = smoothstep(0.0, 0.10, dash)*(1.0 - smoothstep(0.50, 0.72, dash));
            float ends = smoothstep(0.0, 0.07, vRib.x)*(1.0 - smoothstep(0.86, 1.0, vRib.x));
            float heat = smoothstep(0.88, 0.98, uProgress);
            vec3 col = mix(crimson, mix(amber, lockHot*0.8, heat), litDash);
            col = mix(col, ink, inkEdge);
            float vis = smoothstep(0.06, 0.28, uProgress);
            float alpha = ends*vis*mix(0.5, 0.95, max(litDash, inkEdge));
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
      }),
    );
    const helixMesh = new THREE.Mesh(this.laserHelixGeo, helixMat);
    helixMesh.frustumCulled = false;
    helixMesh.renderOrder = 6;
    group.add(helixMesh);

    // c) Eye-socket plasma core + rotating SDF reticle (billboard).
    const eyeMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uSize: { value: 0.5 },
          uSwell: { value: 0 },
          uPinch: { value: 0 },
          uHeat: { value: 0 },
          uTime: { value: 0 },
          uVis: { value: 0 },
        },
        vertexShader: /* glsl */ `
          uniform float uSize;
          varying vec2 vP;
          void main() {
            vP = position.xy*2.0;
            vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
            mv.xy += position.xy*uSize;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          ${engravings}
          uniform float uSwell, uPinch, uHeat, uTime, uVis;
          varying vec2 vP;
          float band(float d, float w, float aa) {
            return 1.0 - smoothstep(w-aa, w+aa, d);
          }
          void main() {
            float r = length(vP);
            float aa = max(fwidth(r)*0.8, 0.0015);
            if (r > 1.0) discard;
            float ang = atan(vP.y, abs(vP.x) < 0.00001 ? 0.00001 : vP.x);
            // Plasma core with swirling turbulence; whitens to HDR only during the spike.
            float coreR = 0.30 + 0.04*uSwell - 0.06*uPinch;
            float core = band(r, coreR, aa);
            float coreRim = band(abs(r-coreR-0.035), 0.03, aa);
            float swirl = 0.5 + 0.5*sin(ang*5.0 + r*14.0 - uTime*9.0);
            vec3 coreCol = mix(vec3(4.6,5.6,6.1),vec3(7.5,8.2,8.4),0.38 + 0.34*swirl + 0.26*uHeat);
            // Rotating three-gap reticle ring with inward lock ticks; contracts on the pinch.
            float ringR = 0.78 - 0.2*uPinch + 0.08*uHeat;
            float seg = fract((ang - uTime*(2.4 + uHeat*5.0))*0.47746483);
            float gaps = smoothstep(0.0, 0.04, seg)*(1.0 - smoothstep(0.80, 0.84, seg));
            float ringFace = band(abs(r-ringR), 0.035, aa)*gaps;
            float ringInk = band(abs(r-ringR), 0.075, aa)*gaps;
            float tickArc = abs(seg-0.92)*2.0943951*r;
            float tick = band(tickArc, 0.03, aa)*band(abs(r-(ringR-0.15)), 0.06, aa);
            float tickInk = band(tickArc, 0.06, aa)*band(abs(r-(ringR-0.15)), 0.09, aa);
            float halo = exp(-r*2.9)*0.54*uSwell;

            vec3 col = vec3(0.16,1.3,1.65);
            float a = halo;
            col = mix(col, ink, max(ringInk, tickInk));
            a = max(a, max(ringInk, tickInk)*0.9);
            vec3 ringCol = mix(ember, mix(amber, lockHot*0.75, uHeat), 0.35 + 0.65*uSwell);
            col = mix(col, ringCol, max(ringFace, tick));
            a = max(a, max(ringFace, tick));
            col = mix(col, ink, coreRim);
            a = max(a, coreRim*0.92);
            col = mix(col, coreCol, core);
            a = max(a, core);
            gl_FragColor = vec4(col, a*uVis);
          }
        `,
      }),
    );
    const eyeMesh = new THREE.Mesh(this.laserEyeGeo, eyeMat);
    eyeMesh.frustumCulled = false;
    eyeMesh.renderOrder = 7;
    group.add(eyeMesh);

    // d) Fractal discharge arc: per-slot dynamic world-space strip (identity transform).
    const arcVerts = ARC_POINTS * 2 * 2;
    const arcPositions = new Float32Array(arcVerts * 3);
    const arcCoords = new Float32Array(arcVerts * 2);
    const arcIndices: number[] = [];
    for (let strip = 0; strip < 2; strip++) {
      const base = strip * ARC_POINTS * 2;
      for (let i = 0; i < ARC_POINTS; i++) {
        const t = i / ARC_SEGMENTS;
        const v = (base + i * 2) * 2;
        arcCoords[v + 0] = t;
        arcCoords[v + 1] = -1;
        arcCoords[v + 2] = t;
        arcCoords[v + 3] = 1;
        if (i < ARC_SEGMENTS) {
          const a = base + i * 2;
          arcIndices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
    const arcGeo = this.trackGeo(new THREE.BufferGeometry());
    const arcPositionAttr = new THREE.BufferAttribute(arcPositions, 3).setUsage(THREE.DynamicDrawUsage);
    arcGeo.setAttribute('position', arcPositionAttr);
    arcGeo.setAttribute('aArc', new THREE.BufferAttribute(arcCoords, 2));
    arcGeo.setIndex(arcIndices);
    const arcMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uAlpha: { value: 0 },
          uHeat: { value: 0 },
        },
        vertexShader: /* glsl */ `
          attribute vec2 aArc;
          varying vec2 vArc;
          void main() {
            vArc = aArc;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          ${engravings}
          uniform float uAlpha, uHeat;
          varying vec2 vArc;
          void main() {
            float s = abs(vArc.y);
            float core = 1.0 - smoothstep(0.16, 0.40, s);
            float body = 1.0 - smoothstep(0.55, 0.95, s);
            float ends = smoothstep(0.0, 0.05, vArc.x)*(1.0 - smoothstep(0.95, 1.0, vArc.x));
            vec3 col = mix(ink, ember, body);
            col = mix(col, mix(amber, lockHot*0.85, uHeat), core);
            float alpha = uAlpha*ends*(1.0 - smoothstep(0.85, 1.0, s));
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(col, alpha);
          }
        `,
      }),
    );
    const arcMesh = new THREE.Mesh(arcGeo, arcMat);
    arcMesh.frustumCulled = false;
    arcMesh.matrixAutoUpdate = false;
    arcMesh.renderOrder = 7;
    arcMesh.visible = false;
    group.add(arcMesh);

    // e) Ground lock-on reticle: converging corner brackets, progress ring, and an inner
    //    spinning malice lock triangle that snaps still and hot right before firing.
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
          float sdTri(vec2 p, float r) {
            const float k = 1.7320508;
            p.x = abs(p.x) - r;
            p.y = p.y + r/k;
            if (p.x + k*p.y > 0.0) p = vec2(p.x - k*p.y, -k*p.x - p.y)*0.5;
            p.x -= clamp(p.x, -2.0*r, 0.0);
            return -length(p)*sign(p.y);
          }
          void main() {
            float r = length(vXZ);
            if (r > 1.0) discard;
            float snap = smoothstep(0.86, 0.92, uProgress);
            float heat = smoothstep(0.88, 1.0, uProgress);
            // Brackets have 4-fold symmetry, so mod(PI/2) lets the snap settle in <= 90 degrees.
            float a = mod(uTime*0.68, 1.5707963)*(1.0-snap);
            vec2 p = abs(mat2(cos(a),sin(a),-sin(a),cos(a))*vXZ);
            float size = mix(0.86, 0.40, smoothstep(0.0, 0.88, uProgress))*(1.0 - 0.06*snap);
            float bracket = max(abs(max(p.x,p.y)-size),size*0.58-min(p.x,p.y));
            // Inner malice triangle: 3-fold symmetry spin, freezes pointing on snap.
            float ta = mod(uTime*2.6, 2.0943951)*(1.0-snap);
            vec2 tq = mat2(cos(ta),sin(ta),-sin(ta),cos(ta))*vXZ;
            float triR = mix(0.30, 0.19, uProgress);
            float tri = abs(sdTri(tq, triR));
            float center = abs(vXZ.x)+abs(vXZ.y);
            // Lock progress ring fills clockwise as the charge builds.
            float ang = polarAngle(vXZ);
            float fill = inside(ang*0.15915494+0.5-uProgress);
            float ringD = abs(r-0.95);
            float backing = max(max(inside(bracket-0.084), inside(tri-0.05)), max(inside(center-0.09), inside(ringD-0.035)*0.9));
            float face = max(inside(bracket-0.033), inside(center-0.045));
            float triFace = inside(tri-0.018);
            float ringFace = inside(ringD-0.012)*fill;
            vec3 col = ink;
            col = mix(col, mix(ember, amber, uProgress), face);
            col = mix(col, mix(ember, mix(amber, lockHot, heat), snap), triFace);
            col = mix(col, mix(ember, amber, uProgress), ringFace);
            float spill = exp(-4.2*r*r) * (0.22 + 0.32*uProgress) * (1.0 - smoothstep(0.83,1.0,r));
            vec3 tracer = mix(vec3(0.08,1.28,1.66),col,backing);
            tracer += vec3(1.4,2.1,2.3)*inside(center-0.09);
            gl_FragColor = vec4(tracer, max(backing,spill));
          }
        `,
      }),
    );
    const reticleMesh = new THREE.Mesh(this.slamGeo, reticleMat);
    reticleMesh.renderOrder = 6;
    group.add(reticleMesh);

    for (const material of [beamMat, helixMat, eyeMat, arcMat]) fadeNearLens(material);
    this.telegraphGroup.add(group);
    const slot: LaserTelegraphSlot = {
      group,
      beamMesh,
      beamMat,
      reticleMesh,
      reticleMat,
      helixMesh,
      helixMat,
      eyeMesh,
      eyeMat,
      arcMesh,
      arcMat,
      arcPositions,
      arcPositionAttr,
    };
    this.laserPool.push(slot);
    return slot;
  }

  private writeLane(index: number, enemy: EnemySnapshot, groundY: number, width: number, progress: number): void {
    const dx = enemy.telegraphTargetX - enemy.x;
    const dz = enemy.telegraphTargetZ - enemy.z;
    this.dummyObj.position.set(enemy.x, groundY, enemy.z);
    this.dummyObj.rotation.set(0, Math.atan2(dx, dz), 0);
    this.dummyObj.scale.set(width, 1, Math.max(1.8, Math.hypot(dx, dz)));
    this.dummyObj.updateMatrix();
    // The sign identifies the laser footprint in the shared warning batch.
    this.lungeProgress.setX(index, enemy.telegraphKind === 'laser' ? -progress : progress);
    this.lungeMesh.setMatrixAt(index, this.dummyObj.matrix);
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
          varying vec2 vUv, vSpan;
          void main() {
            vProgress = progress;
            vUv = uv;
            vSpan = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz));
            gl_Position = projectWarning(modelMatrix * instanceMatrix * vec4(position, 1.0));
          }
        `,
        fragmentShader: /* glsl */ `
          ${engravings}
          varying float vProgress;
          varying vec2 vUv, vSpan;
          uniform float uTime;
          void main() {
            float along = 1.0-vUv.y;
            float x = abs(vUv.x-0.5);
            if (vProgress < 0.0) {
              float charge = -vProgress;
              float d = x * vSpan.x;
              float pulse = 0.5 + 0.5*cos(3.0*along*vSpan.y + uTime*12.0);
              float pool = exp(-12.0*d*d) * (0.50 + 0.25*pulse);
              float trace = exp(-118.0*d*d) * (0.62 + 0.36*charge);
              float rails = inside(abs(x-0.46)*vSpan.x-0.022);
              vec3 light = mix(vec3(0.016,0.75,1.18),vec3(0.50,2.1,2.6),trace);
              gl_FragColor = vec4(mix(light,vec3(0.21,1.56,1.88),rails),
                                  max(0.78*rails,max(trace,pool)));
              return;
            }
            float taperedEdge = mix(0.465, 0.428, along);
            float railD = abs(x - taperedEdge) * vSpan.x;
            float rail = inside(railD - 0.018);
            float scan = 0.5 + 0.5 * cos(along * vSpan.y * 2.6 - uTime * (7.0 + 7.0 * vProgress));
            float filament = inside(x * vSpan.x - 0.017);
            // A split lock circle at the far end stays circular at any lane length.
            vec2 target = vec2((vUv.x - 0.5) * vSpan.x, (along - 1.0) * vSpan.y + 0.29);
            float lock = inside(abs(length(target) - 0.23) - 0.026) * smoothstep(0.02, 0.085, abs(target.x));
            float pin = inside(length(target) - 0.055);
            float amberLine = max(rail, lock);
            vec3 col = mix(vec3(0.10, 1.52, 1.62), vec3(1.9, 0.66, 0.12), amberLine);
            col = mix(col, vec3(2.2, 3.4, 3.4), pin);
            float alpha = max(max(0.83 * amberLine, pin), filament * (0.36 + 0.52 * scan));
            float tip = inside(abs((1.0 - along) * vSpan.y - 0.11) - 0.028) * inside(x - taperedEdge);
            col = mix(col, vec3(2.4, 3.2, 3.3), tip);
            alpha = max(alpha, tip);
            float interior = inside(x - taperedEdge);
            vec3 tint = mix(vec3(0.035, 0.68, 0.88), vec3(1.1, 0.41, 0.055),
                            smoothstep(0.56, 1.0, vProgress) * (0.45 + x));
            col = mix(tint, col, max(tip, max(amberLine, max(pin, filament))));
            alpha = max(alpha, (0.18 + 0.06 * scan * scan) * interior);
            gl_FragColor = vec4(col, alpha);
          }
        `,
      }),
    );
    this.lungeLaneGeo.setAttribute('progress', this.lungeProgress);
    fadeNearLens(mat);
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
            // Crisp ink halo just outside each lane keeps silhouettes legible without bloom.
            float halo = inside(d-0.014)*gate*(1.0-lane);
            float rail = inside(abs(d+0.012)-0.005)*gate;
            // Outward velocity chevrons, faster and brighter toward the release.
            float speed = 1.42 + uProgress*1.9;
            float wave = abs(fract(along*4.8 + across*6.8-uTime*speed)-0.5);
            float ticks = inside(wave-0.11)*inside(d+0.015)*gate;
            float ticksBack = inside(wave-0.17)*inside(d+0.004)*gate*(1.0-ticks);
            // Bright spearhead contour where the lane tapers to its point.
            float tip = inside(abs(d+0.004)-0.004)*smoothstep(0.80,0.86,along)*gate;
            float diamond = abs(vXZ.x)+abs(vXZ.y);
            float base = inside(abs(diamond-0.24)-0.042);
            float sigil = inside(abs(diamond-0.24)-0.011);
            float heat = smoothstep(0.82,1.0,uProgress);
            vec3 hot = amber*mix(1.0,1.26,heat);
            vec3 color = mix(ink,ember,max(rail,sigil));
            color = mix(color,ink,ticksBack);
            color = mix(color,hot,ticks*(0.72+0.28*uProgress));
            color = mix(color,hot,tip);
            float alpha = max(base*0.93,lane*(0.68+0.30*max(max(rail,ticks),max(ticksBack,tip))));
            alpha = max(alpha, halo*0.45);
            gl_FragColor = vec4(color,alpha);
          }
        `,
      }),
    );
    return this.discBatch(mat);
  }

}
