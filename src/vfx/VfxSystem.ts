import * as THREE from 'three';
import {
  getTerrainHeight,
  type GameplayEvent,
  type PickupKind,
  type ProjectileSnapshot,
  type WeaponId,
  type WorldSnapshot,
} from '../types/contracts';
import { createSeededRandom } from '../utils/random';
import { createBotwToonMaterial } from '../utils/toonMaterial';
import {
  createBoomerangBladeGeometry,
  createCelSmokePuffMaterial,
  createCeramicShardGeometry,
  createChakramBladeGeometry,
  createCrescentSlashGeometry,
  createCycloneRibbonGeometry,
  createExplosionDomeGeometry,
  createExplosionDomeMaterial,
  createGroundDecalMaterial,
  createLightPillarMaterial,
  createPolarCuppedRingGeometry,
  createShockwaveRingMaterial,
  createWindSlashMaterial,
} from './VfxGeometryAndShaders';

interface SlashProjectileSlot {
  group: THREE.Group;
  primaryMesh: THREE.Mesh;
  secondaryMesh: THREE.Mesh;
  primaryMat: THREE.ShaderMaterial;
  secondaryMat: THREE.ShaderMaterial;
}

interface CycloneProjectileSlot {
  group: THREE.Group;
  outerRibbon: THREE.Mesh;
  innerRibbon: THREE.Mesh;
  groundRing: THREE.Mesh;
}

interface ExplosionDomeSlot {
  active: boolean;
  age: number;
  duration: number;
  maxRadius: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface SmokePuffSlot {
  active: boolean;
  age: number;
  delay: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  startScale: number;
  endScale: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface ShockRingSlot {
  active: boolean;
  age: number;
  duration: number;
  startRadius: number;
  endRadius: number;
  followPlayer: boolean;
  yOffset: number;
  riseSpeed: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface GroundDecalSlot {
  active: boolean;
  age: number;
  duration: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface LightPillarSlot {
  active: boolean;
  age: number;
  duration: number;
  baseRadius: number;
  height: number;
  followPlayer: boolean;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface TransientRibbonSlot {
  active: boolean;
  age: number;
  duration: number;
  startScale: number;
  endScale: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

interface SparkParticle {
  active: boolean;
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  scale: number;
  stretch: number;
  color: THREE.Color;
}

interface PotShardParticle {
  active: boolean;
  age: number;
  duration: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  scale: number;
}

interface FlashLightSlot {
  active: boolean;
  age: number;
  duration: number;
  peakIntensity: number;
  light: THREE.PointLight;
}

const MAX_BOOMERANGS = 36;
const MAX_CHAKRAMS = 36;
const MAX_SPIRIT_ORBS = 48;
const MAX_BOMBS = 32;
const MAX_SKYFALL_ARROWS = 32;
const MAX_ENEMY_ORBS = 80;

const MAX_DOMES = 18;
const MAX_SMOKE_PUFFS = 54;
const MAX_SHOCK_RINGS = 36;
const MAX_DECALS = 28;
const MAX_PILLARS = 14;
const MAX_TRANSIENT_RIBBONS = 24;
const MAX_SPARKS = 320;
const MAX_POT_SHARDS = 96;
const POOLED_POINT_LIGHTS = 3;

export class VfxSystem {
  public readonly root = new THREE.Group();

  private rng = createSeededRandom(202604);
  private lastEventsRef: GameplayEvent[] | null = null;
  private dashTrailCooldown = 0;
  private bombTrailTimer = 0;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  // Shared Geometries
  private readonly slashGeo: THREE.BufferGeometry;
  private readonly cycloneOuterGeo: THREE.BufferGeometry;
  private readonly cycloneInnerGeo: THREE.BufferGeometry;
  private readonly shockRingGeo: THREE.BufferGeometry;
  private readonly decalDiscGeo: THREE.BufferGeometry;
  private readonly domeGeo: THREE.BufferGeometry;
  private readonly smokePuffGeo: THREE.BufferGeometry;
  private readonly pillarCylGeo: THREE.BufferGeometry;

  // Instanced Active Projectile Renderers
  private readonly boomerangMesh: THREE.InstancedMesh;
  private readonly boomerangWakeMesh: THREE.InstancedMesh;
  private readonly chakramMesh: THREE.InstancedMesh;
  private readonly chakramWakeMesh: THREE.InstancedMesh;
  private readonly spiritOrbCoreMesh: THREE.InstancedMesh;
  private readonly spiritOrbHaloMesh: THREE.InstancedMesh;
  private readonly bombShellMesh: THREE.InstancedMesh;
  private readonly bombCoreMesh: THREE.InstancedMesh;
  private readonly skyfallLanceMesh: THREE.InstancedMesh;
  private readonly skyfallTargetRingMesh: THREE.InstancedMesh;
  private readonly enemyOrbCoreMesh: THREE.InstancedMesh;
  private readonly enemyOrbMaliceMesh: THREE.InstancedMesh;

  // Pooled Ribbon / Cyclone Projectile Slots
  private readonly slashProjPool: SlashProjectileSlot[] = [];
  private readonly cycloneProjPool: CycloneProjectileSlot[] = [];
  private readonly cycloneOuterMat: THREE.ShaderMaterial;
  private readonly cycloneInnerMat: THREE.ShaderMaterial;

  // Pre-allocated Capped Transient Event Pools
  private readonly domePool: ExplosionDomeSlot[] = [];
  private readonly smokePool: SmokePuffSlot[] = [];
  private readonly shockRingPool: ShockRingSlot[] = [];
  private readonly decalPool: GroundDecalSlot[] = [];
  private readonly pillarPool: LightPillarSlot[] = [];
  private readonly ribbonPool: TransientRibbonSlot[] = [];
  private readonly lightPool: FlashLightSlot[] = [];

  private domeCursor = 0;
  private smokeCursor = 0;
  private shockCursor = 0;
  private decalCursor = 0;
  private pillarCursor = 0;
  private ribbonCursor = 0;
  private sparkCursor = 0;
  private shardCursor = 0;
  private lightCursor = 0;

  // Instanced Particle Batches (Sparks/Motes + Ceramic Pot Shards)
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparks: SparkParticle[] = [];
  private readonly potShardMesh: THREE.InstancedMesh;
  private readonly potShards: PotShardParticle[] = [];

  // Scratch math objects (zero GC)
  private readonly dummyObj = new THREE.Object3D();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpNegDir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpColor = new THREE.Color();

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = 'VfxSystem';
    this.scene.add(this.root);

    // 1. Shared Parametric VFX Geometries
    this.slashGeo = this.trackGeo(createCrescentSlashGeometry(1.05, 0.72, Math.PI * 0.96, 0.2));
    this.cycloneOuterGeo = this.trackGeo(createCycloneRibbonGeometry(0.55, 1.02, 0.65, 1.75, 0.28));
    this.cycloneInnerGeo = this.trackGeo(createCycloneRibbonGeometry(0.32, 0.78, 0.85, 1.45, 0.22));
    this.shockRingGeo = this.trackGeo(createPolarCuppedRingGeometry(0.48, 1.0, 56, 4, 0.14));
    this.decalDiscGeo = this.trackGeo(createPolarCuppedRingGeometry(0.0, 1.0, 48, 4, 0.08));
    this.domeGeo = this.trackGeo(createExplosionDomeGeometry(1.0, 28, 16));
    this.smokePuffGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.52, 2));
    this.pillarCylGeo = this.trackGeo(new THREE.CylinderGeometry(0.52, 0.88, 1.0, 20, 1, true));
    this.pillarCylGeo.translate(0, 0.5, 0);

    // 2. Build Instanced Projectile Meshes
    const boomerangGeo = this.trackGeo(createBoomerangBladeGeometry());
    const boomerangMat = this.trackMat(
      createBotwToonMaterial({
        color: '#28c7d4',
        emissive: '#10788a',
        emissiveIntensity: 0.75,
        rimColor: '#dcffff',
        rimStrength: 0.6,
      }),
    );
    this.boomerangMesh = this.makeInstanced(boomerangGeo, boomerangMat, MAX_BOOMERANGS);

    const wakeRingGeo = this.trackGeo(new THREE.RingGeometry(0.44, 0.64, 28));
    wakeRingGeo.rotateX(-Math.PI * 0.5);
    const cyanWakeMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#64fff2',
        transparent: true,
        opacity: 0.52,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.boomerangWakeMesh = this.makeInstanced(wakeRingGeo, cyanWakeMat, MAX_BOOMERANGS);

    const chakramGeo = this.trackGeo(createChakramBladeGeometry());
    const chakramMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffd24c',
        emissive: '#bf7e11',
        emissiveIntensity: 1.1,
        rimColor: '#ffffff',
        rimStrength: 0.7,
      }),
    );
    this.chakramMesh = this.makeInstanced(chakramGeo, chakramMat, MAX_CHAKRAMS);

    const goldWakeMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffe875',
        transparent: true,
        opacity: 0.62,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.chakramWakeMesh = this.makeInstanced(wakeRingGeo, goldWakeMat, MAX_CHAKRAMS);

    // Spirit Orbs
    const orbCoreGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.26, 1));
    const orbCoreMat = this.trackMat(
      createBotwToonMaterial({
        color: '#4af7e6',
        emissive: '#22e3d0',
        emissiveIntensity: 1.65,
        rimColor: '#ffffff',
        rimStrength: 0.65,
      }),
    );
    this.spiritOrbCoreMesh = this.makeInstanced(orbCoreGeo, orbCoreMat, MAX_SPIRIT_ORBS);

    const orbHaloGeo = this.trackGeo(new THREE.TorusGeometry(0.40, 0.036, 6, 20));
    const orbHaloMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffe270',
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.spiritOrbHaloMesh = this.makeInstanced(orbHaloGeo, orbHaloMat, MAX_SPIRIT_ORBS);

    // Ember Bomb & Meteor Bomb
    const bombShellGeo = this.trackGeo(new THREE.DodecahedronGeometry(0.34, 1));
    const bombShellMat = this.trackMat(
      createBotwToonMaterial({
        color: '#303b4c',
        emissive: '#291208',
        emissiveIntensity: 0.35,
        rimColor: '#ffaa44',
        rimStrength: 0.55,
      }),
    );
    this.bombShellMesh = this.makeInstanced(bombShellGeo, bombShellMat, MAX_BOMBS);

    const bombRuneCageGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.365, 0));
    const bombRuneMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        wireframe: true,
        transparent: true,
        opacity: 0.92,
      }),
    );
    this.bombCoreMesh = this.makeInstanced(bombRuneCageGeo, bombRuneMat, MAX_BOMBS);

    // Skyfall Light-Lance Arrows
    const lanceGeo = this.trackGeo(new THREE.ConeGeometry(0.16, 2.6, 6));
    lanceGeo.rotateX(Math.PI); // Point tip along -Y when vertical!
    const lanceMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#fff4a3',
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.skyfallLanceMesh = this.makeInstanced(lanceGeo, lanceMat, MAX_SKYFALL_ARROWS);
    this.skyfallTargetRingMesh = this.makeInstanced(wakeRingGeo, goldWakeMat, MAX_SKYFALL_ARROWS);

    // Enemy Calamity Malice Orbs
    const maliceCoreGeo = this.trackGeo(new THREE.SphereGeometry(0.26, 12, 10));
    const maliceCoreMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#1b0518',
      }),
    );
    this.enemyOrbCoreMesh = this.makeInstanced(maliceCoreGeo, maliceCoreMat, MAX_ENEMY_ORBS);

    const maliceAuraGeo = this.trackGeo(new THREE.OctahedronGeometry(0.38, 1));
    const maliceAuraMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ff1f6a',
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.enemyOrbMaliceMesh = this.makeInstanced(maliceAuraGeo, maliceAuraMat, MAX_ENEMY_ORBS);

    // Cyclone shared materials + warm pools for slash & cyclone projectiles
    this.cycloneOuterMat = this.trackMat(
      createWindSlashMaterial('#ffffff', '#3cf2c6', '#16877a'),
    );
    this.cycloneInnerMat = this.trackMat(
      createWindSlashMaterial('#fff9cc', '#ffd859', '#38e8c6'),
    );
    for (let i = 0; i < 10; i++) this.allocateSlashProjectileSlot();
    for (let i = 0; i < 6; i++) this.allocateCycloneProjectileSlot();

    // 3. Pre-allocate Capped Transient VFX Pools
    for (let i = 0; i < MAX_DOMES; i++) {
      const mat = this.trackMat(createExplosionDomeMaterial());
      const mesh = new THREE.Mesh(this.domeGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 8;
      this.root.add(mesh);
      this.domePool.push({
        active: false,
        age: 0,
        duration: 0.5,
        maxRadius: 2,
        mesh,
        mat,
      });
    }

    for (let i = 0; i < MAX_SMOKE_PUFFS; i++) {
      const mat = this.trackMat(createCelSmokePuffMaterial());
      const mesh = new THREE.Mesh(this.smokePuffGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 9;
      this.root.add(mesh);
      this.smokePool.push({
        active: false,
        age: 0,
        delay: 0,
        duration: 0.55,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        startScale: 0.5,
        endScale: 1.4,
        mesh,
        mat,
      });
    }

    for (let i = 0; i < MAX_SHOCK_RINGS; i++) {
      const mat = this.trackMat(createShockwaveRingMaterial());
      const mesh = new THREE.Mesh(this.shockRingGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 7;
      this.root.add(mesh);
      this.shockRingPool.push({
        active: false,
        age: 0,
        duration: 0.45,
        startRadius: 0.4,
        endRadius: 3.0,
        followPlayer: false,
        yOffset: 0.04,
        riseSpeed: 0,
        mesh,
        mat,
      });
    }

    for (let i = 0; i < MAX_DECALS; i++) {
      const mat = this.trackMat(createGroundDecalMaterial());
      const mesh = new THREE.Mesh(this.decalDiscGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.root.add(mesh);
      this.decalPool.push({
        active: false,
        age: 0,
        duration: 2.0,
        mesh,
        mat,
      });
    }

    for (let i = 0; i < MAX_PILLARS; i++) {
      const mat = this.trackMat(createLightPillarMaterial());
      const mesh = new THREE.Mesh(this.pillarCylGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 9;
      this.root.add(mesh);
      this.pillarPool.push({
        active: false,
        age: 0,
        duration: 0.9,
        baseRadius: 1.2,
        height: 14,
        followPlayer: false,
        mesh,
        mat,
      });
    }

    for (let i = 0; i < MAX_TRANSIENT_RIBBONS; i++) {
      const mat = this.trackMat(createWindSlashMaterial('#ffffff', '#4ef7d4', '#169688'));
      const mesh = new THREE.Mesh(this.slashGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 8;
      this.root.add(mesh);
      this.ribbonPool.push({
        active: false,
        age: 0,
        duration: 0.28,
        startScale: 0.9,
        endScale: 1.5,
        mesh,
        mat,
      });
    }

    // 4. Instanced Hit Sparks & Light Motes (1 draw call for up to 320 sparks)
    const sparkGeo = this.trackGeo(new THREE.OctahedronGeometry(0.085, 0));
    const sparkMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.sparkMesh = this.makeInstanced(sparkGeo, sparkMat, MAX_SPARKS);
    this.sparkMesh.renderOrder = 10;
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({
        active: false,
        age: 0,
        duration: 0.4,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: -9.8,
        scale: 1,
        stretch: 1.8,
        color: new THREE.Color('#ffffff'),
      });
    }

    // 5. Instanced Ceramic Pot Shards (1 draw call for up to 96 shards)
    const shardGeo = this.trackGeo(createCeramicShardGeometry());
    const shardMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffffff',
        rimColor: '#ffe7b2',
        rimStrength: 0.35,
      }),
    );
    this.potShardMesh = this.makeInstanced(shardGeo, shardMat, MAX_POT_SHARDS);
    const clayMain = new THREE.Color('#cc5b3d');
    const clayGold = new THREE.Color('#ebbd52');
    const clayDark = new THREE.Color('#572b22');
    for (let i = 0; i < MAX_POT_SHARDS; i++) {
      this.potShards.push({
        active: false,
        age: 0,
        duration: 0.75,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        scale: 1,
      });
      this.potShardMesh.setColorAt(
        i,
        i % 5 === 0 ? clayGold : i % 3 === 0 ? clayDark : clayMain,
      );
    }
    if (this.potShardMesh.instanceColor) this.potShardMesh.instanceColor.needsUpdate = true;

    // 6. 3 Pooled Dynamic PointLights (intensity = 0 when idle)
    for (let i = 0; i < POOLED_POINT_LIGHTS; i++) {
      const light = new THREE.PointLight('#ffd480', 0, 14, 1.8);
      light.visible = false;
      this.root.add(light);
      this.lightPool.push({
        active: false,
        age: 0,
        duration: 0.4,
        peakIntensity: 4,
        light,
      });
    }
  }

  public update(
    dt: number,
    elapsed: number,
    snapshot: WorldSnapshot,
    reducedMotion = false,
  ): void {
    const stepDt = reducedMotion ? Math.min(dt, 0.05) : Math.min(dt, 0.08);
    const animTime = reducedMotion ? 0 : elapsed;

    // 1. Trigger transient VFX bursts from new GameplayEvents
    if (snapshot.events && snapshot.events !== this.lastEventsRef) {
      this.lastEventsRef = snapshot.events;
      for (let i = 0; i < snapshot.events.length; i++) {
        this.handleGameplayEvent(snapshot.events[i], reducedMotion);
      }
    }

    // 2. Continuous wind-dash ribbon wakes while player is dashing
    if (snapshot.player.isDashing && stepDt > 0) {
      this.dashTrailCooldown -= stepDt;
      if (this.dashTrailCooldown <= 0) {
        this.dashTrailCooldown = 0.055;
        const px = snapshot.player.x;
        const pz = snapshot.player.z;
        const py = getTerrainHeight(px, pz);
        this.spawnTransientRibbon(
          px,
          py + 0.65,
          pz,
          snapshot.player.facingAngle + Math.PI,
          0.22,
          0.85,
          1.35,
          '#ffffff',
          '#62ffdc',
          '#1fa898',
        );
        if (!reducedMotion) {
          this.spawnSparkBurst(px, py + 0.55, pz, 3, 2.2, 1.5, -1.5, 0.35, '#98f56c', 1.2);
        }
      }
    } else {
      this.dashTrailCooldown = 0;
    }

    // 3. Render all active ProjectileSnapshots
    this.updateProjectiles(stepDt, animTime, snapshot.projectiles, reducedMotion);

    // 4. Advance all pooled transient bursts & instanced particle batches
    this.updateTransientPools(stepDt, animTime, snapshot.player.x, snapshot.player.z);
  }

  public reset(): void {
    this.rng = createSeededRandom(202604);
    this.lastEventsRef = null;
    this.dashTrailCooldown = 0;
    this.bombTrailTimer = 0;

    for (const d of this.domePool) {
      d.active = false;
      d.mesh.visible = false;
    }
    for (const s of this.smokePool) {
      s.active = false;
      s.mesh.visible = false;
    }
    for (const r of this.shockRingPool) {
      r.active = false;
      r.mesh.visible = false;
    }
    for (const dec of this.decalPool) {
      dec.active = false;
      dec.mesh.visible = false;
    }
    for (const p of this.pillarPool) {
      p.active = false;
      p.mesh.visible = false;
    }
    for (const rib of this.ribbonPool) {
      rib.active = false;
      rib.mesh.visible = false;
    }
    for (const sp of this.sparks) sp.active = false;
    for (const sh of this.potShards) sh.active = false;
    for (const l of this.lightPool) {
      l.active = false;
      l.light.intensity = 0;
      l.light.visible = false;
    }

    for (const sl of this.slashProjPool) sl.group.visible = false;
    for (const cy of this.cycloneProjPool) cy.group.visible = false;

    this.hideAllInstances(this.boomerangMesh, MAX_BOOMERANGS);
    this.hideAllInstances(this.boomerangWakeMesh, MAX_BOOMERANGS);
    this.hideAllInstances(this.chakramMesh, MAX_CHAKRAMS);
    this.hideAllInstances(this.chakramWakeMesh, MAX_CHAKRAMS);
    this.hideAllInstances(this.spiritOrbCoreMesh, MAX_SPIRIT_ORBS);
    this.hideAllInstances(this.spiritOrbHaloMesh, MAX_SPIRIT_ORBS);
    this.hideAllInstances(this.bombShellMesh, MAX_BOMBS);
    this.hideAllInstances(this.bombCoreMesh, MAX_BOMBS);
    this.hideAllInstances(this.skyfallLanceMesh, MAX_SKYFALL_ARROWS);
    this.hideAllInstances(this.skyfallTargetRingMesh, MAX_SKYFALL_ARROWS);
    this.hideAllInstances(this.enemyOrbCoreMesh, MAX_ENEMY_ORBS);
    this.hideAllInstances(this.enemyOrbMaliceMesh, MAX_ENEMY_ORBS);
    this.hideAllInstances(this.sparkMesh, MAX_SPARKS);
    this.hideAllInstances(this.potShardMesh, MAX_POT_SHARDS);
  }

  public dispose(): void {
    this.reset();
    this.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
    });
    this.scene.remove(this.root);
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
  }

  // ============================================================================
  // Active Projectile Rendering (All 10 ProjectileKinds)
  // ============================================================================

  private updateProjectiles(
    stepDt: number,
    animTime: number,
    projectiles: ProjectileSnapshot[],
    reducedMotion: boolean,
  ): void {
    let slashIdx = 0;
    let cycloneIdx = 0;
    let boomIdx = 0;
    let chakramIdx = 0;
    let orbIdx = 0;
    let bombIdx = 0;
    let arrowIdx = 0;
    let enemyOrbIdx = 0;

    this.cycloneOuterMat.uniforms.uTime.value = animTime;
    this.cycloneInnerMat.uniforms.uTime.value = animTime;
    this.bombTrailTimer += stepDt;
    const emitBombSparks = !reducedMotion && this.bombTrailTimer >= 0.045;
    if (emitBombSparks) this.bombTrailTimer = 0;

    for (let i = 0; i < projectiles.length; i++) {
      const pr = projectiles[i];
      const lifeRatio = pr.duration > 0 ? THREE.MathUtils.clamp(pr.age / pr.duration, 0, 1) : 0;
      const fadeOut = 1.0 - smoothstep(0.78, 1.0, lifeRatio);
      const groundY = getTerrainHeight(pr.x, pr.z);
      const py = Number.isFinite(pr.y) && pr.y !== 0 ? pr.y : groundY + 0.72;
      const heading =
        Math.hypot(pr.vx, pr.vz) > 0.08 ? Math.atan2(pr.vx, pr.vz) : pr.angle;

      switch (pr.kind) {
        case 'gale_slash':
        case 'tempest_wave': {
          const slot =
            slashIdx < this.slashProjPool.length
              ? this.slashProjPool[slashIdx]
              : this.allocateSlashProjectileSlot();
          slashIdx++;

          slot.group.visible = true;
          slot.group.position.set(pr.x, Math.max(groundY + 0.55, py), pr.z);
          slot.group.rotation.set(0, heading, 0);

          const isTempest = pr.kind === 'tempest_wave' || pr.evolved;
          const scaleR = Math.max(0.95, pr.radius * (isTempest ? 1.25 : 1.05));
          slot.group.scale.setScalar(scaleR);

          slot.primaryMat.uniforms.uTime.value = animTime + pr.id;
          slot.primaryMat.uniforms.uOpacity.value = fadeOut;
          slot.primaryMat.uniforms.uBodyColor.value.set(isTempest ? '#4effe6' : '#35f0be');
          slot.primaryMat.uniforms.uRimColor.value.set(isTempest ? '#ffd859' : '#148772');

          slot.secondaryMesh.visible = isTempest;
          if (isTempest) {
            slot.secondaryMat.uniforms.uTime.value = animTime * 1.25 + pr.id;
            slot.secondaryMat.uniforms.uOpacity.value = fadeOut * 0.85;
          }
          break;
        }

        case 'boomerang': {
          if (boomIdx < MAX_BOOMERANGS) {
            const s = Math.max(0.85, pr.radius * 1.25);
            this.dummyObj.position.set(pr.x, Math.max(groundY + 0.75, py), pr.z);
            this.dummyObj.rotation.set(0.16, animTime * 16.0 + pr.id, 0);
            this.dummyObj.scale.setScalar(s);
            this.dummyObj.updateMatrix();
            this.boomerangMesh.setMatrixAt(boomIdx, this.dummyObj.matrix);

            this.dummyObj.rotation.set(0.16, -animTime * 8.0, 0);
            this.dummyObj.scale.setScalar(s * 1.15);
            this.dummyObj.updateMatrix();
            this.boomerangWakeMesh.setMatrixAt(boomIdx, this.dummyObj.matrix);
            boomIdx++;
          }
          break;
        }

        case 'chakram': {
          if (chakramIdx < MAX_CHAKRAMS) {
            const s = Math.max(1.0, pr.radius * 1.35);
            this.dummyObj.position.set(pr.x, Math.max(groundY + 0.75, py), pr.z);
            this.dummyObj.rotation.set(0.12, animTime * 22.0 + pr.id, 0);
            this.dummyObj.scale.setScalar(s);
            this.dummyObj.updateMatrix();
            this.chakramMesh.setMatrixAt(chakramIdx, this.dummyObj.matrix);

            this.dummyObj.rotation.set(0.12, 0, 0);
            this.dummyObj.scale.setScalar(s * 1.24);
            this.dummyObj.updateMatrix();
            this.chakramWakeMesh.setMatrixAt(chakramIdx, this.dummyObj.matrix);
            chakramIdx++;
          }
          break;
        }

        case 'spirit_orb': {
          if (orbIdx < MAX_SPIRIT_ORBS) {
            const s = (pr.evolved ? 1.28 : 1.0) * Math.max(0.8, pr.radius * 1.4);
            const bobY = Math.max(groundY + 0.85, py) + Math.sin(animTime * 6.0 + pr.id) * 0.08;
            this.dummyObj.position.set(pr.x, bobY, pr.z);
            this.dummyObj.rotation.set(animTime * 3.0, animTime * 4.2 + pr.id, 0);
            this.dummyObj.scale.setScalar(s);
            this.dummyObj.updateMatrix();
            this.spiritOrbCoreMesh.setMatrixAt(orbIdx, this.dummyObj.matrix);

            this.dummyObj.rotation.set(0.85 + Math.sin(animTime * 3 + pr.id) * 0.4, animTime * 5.0, 0);
            this.dummyObj.scale.setScalar(s * (pr.evolved ? 1.35 : 1.08));
            this.dummyObj.updateMatrix();
            this.spiritOrbHaloMesh.setMatrixAt(orbIdx, this.dummyObj.matrix);
            orbIdx++;
          }
          break;
        }

        case 'ember_bomb':
        case 'meteor_bomb': {
          if (bombIdx < MAX_BOMBS) {
            const isMeteor = pr.kind === 'meteor_bomb' || pr.evolved;
            const s = isMeteor ? 1.42 : 1.0;
            const by = Math.max(groundY + 0.35, pr.y || groundY + 0.85);

            this.dummyObj.position.set(pr.x, by, pr.z);
            this.dummyObj.rotation.set(animTime * 6.5 + pr.id, animTime * 5.2, 0);
            this.dummyObj.scale.setScalar(s);
            this.dummyObj.updateMatrix();
            this.bombShellMesh.setMatrixAt(bombIdx, this.dummyObj.matrix);

            this.dummyObj.scale.setScalar(s * (1.04 + Math.sin(animTime * 18 + pr.id) * 0.08));
            this.dummyObj.updateMatrix();
            this.bombCoreMesh.setMatrixAt(bombIdx, this.dummyObj.matrix);
            this.tmpColor.set(isMeteor ? '#ffcc33' : '#ff6b24');
            this.bombCoreMesh.setColorAt(bombIdx, this.tmpColor);
            bombIdx++;

            if (emitBombSparks) {
              this.spawnSparkBurst(
                pr.x,
                by,
                pr.z,
                isMeteor ? 2 : 1,
                1.2,
                1.4,
                0.5,
                0.28,
                isMeteor ? '#ffd24d' : '#ff7b29',
                1.2,
              );
            }
          }
          break;
        }

        case 'skyfall_arrow': {
          if (arrowIdx < MAX_SKYFALL_ARROWS) {
            const ay = Math.max(groundY + 0.6, pr.y || groundY + 6.0);
            this.tmpDir.set(pr.vx, pr.vy || -22, pr.vz);
            if (this.tmpDir.lengthSq() < 0.001) this.tmpDir.set(0, -1, 0);
            else this.tmpDir.normalize();

            // Default lance points along -Y -> align (0, -1, 0) to velocity!
            this.dummyObj.position.set(pr.x, ay, pr.z);
            this.tmpNegDir.copy(this.tmpDir).negate();
            this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpNegDir);
            this.dummyObj.quaternion.copy(this.tmpQuat);
            const s = pr.evolved ? 1.35 : 1.0;
            this.dummyObj.scale.set(s, s * 1.25, s);
            this.dummyObj.updateMatrix();
            this.skyfallLanceMesh.setMatrixAt(arrowIdx, this.dummyObj.matrix);

            // Ground anticipation rune circle directly underneath plunging arrow
            this.dummyObj.position.set(pr.x, groundY + 0.05, pr.z);
            this.dummyObj.rotation.set(0, animTime * 4.0, 0);
            const ringScale = Math.max(1.1, pr.radius * 1.45);
            this.dummyObj.scale.setScalar(ringScale);
            this.dummyObj.updateMatrix();
            this.skyfallTargetRingMesh.setMatrixAt(arrowIdx, this.dummyObj.matrix);
            arrowIdx++;
          }
          break;
        }

        case 'gale_pulse': {
          const slot =
            cycloneIdx < this.cycloneProjPool.length
              ? this.cycloneProjPool[cycloneIdx]
              : this.allocateCycloneProjectileSlot();
          cycloneIdx++;

          const rad = Math.max(1.2, pr.radius);
          slot.group.visible = true;
          slot.group.position.set(pr.x, groundY + 0.04, pr.z);
          slot.group.scale.set(rad, (pr.evolved ? 1.35 : 1.0) * fadeOut + 0.25, rad);
          slot.outerRibbon.rotation.y = animTime * 8.5 + pr.id;
          slot.innerRibbon.rotation.y = -animTime * 11.0 - pr.id;
          break;
        }

        case 'enemy_orb': {
          if (enemyOrbIdx < MAX_ENEMY_ORBS) {
            const s = Math.max(0.85, pr.radius * 1.65);
            const oy = Math.max(groundY + 0.65, py);
            this.dummyObj.position.set(pr.x, oy, pr.z);
            this.dummyObj.rotation.set(0, 0, 0);
            this.dummyObj.scale.setScalar(s);
            this.dummyObj.updateMatrix();
            this.enemyOrbCoreMesh.setMatrixAt(enemyOrbIdx, this.dummyObj.matrix);

            const pulse = 1.0 + Math.sin(animTime * 16.0 + pr.id) * 0.16;
            this.dummyObj.rotation.set(animTime * 7.0 + pr.id, animTime * 9.0, 0);
            this.dummyObj.scale.setScalar(s * pulse);
            this.dummyObj.updateMatrix();
            this.enemyOrbMaliceMesh.setMatrixAt(enemyOrbIdx, this.dummyObj.matrix);
            enemyOrbIdx++;
          }
          break;
        }
      }
    }

    // Hide unused projectile slots & instances
    for (let i = slashIdx; i < this.slashProjPool.length; i++) {
      this.slashProjPool[i].group.visible = false;
    }
    for (let i = cycloneIdx; i < this.cycloneProjPool.length; i++) {
      this.cycloneProjPool[i].group.visible = false;
    }

    this.zeroRemainingInstances(this.boomerangMesh, boomIdx, MAX_BOOMERANGS);
    this.zeroRemainingInstances(this.boomerangWakeMesh, boomIdx, MAX_BOOMERANGS);
    this.zeroRemainingInstances(this.chakramMesh, chakramIdx, MAX_CHAKRAMS);
    this.zeroRemainingInstances(this.chakramWakeMesh, chakramIdx, MAX_CHAKRAMS);
    this.zeroRemainingInstances(this.spiritOrbCoreMesh, orbIdx, MAX_SPIRIT_ORBS);
    this.zeroRemainingInstances(this.spiritOrbHaloMesh, orbIdx, MAX_SPIRIT_ORBS);
    this.zeroRemainingInstances(this.bombShellMesh, bombIdx, MAX_BOMBS);
    this.zeroRemainingInstances(this.bombCoreMesh, bombIdx, MAX_BOMBS);
    if (this.bombCoreMesh.instanceColor) this.bombCoreMesh.instanceColor.needsUpdate = true;
    this.zeroRemainingInstances(this.skyfallLanceMesh, arrowIdx, MAX_SKYFALL_ARROWS);
    this.zeroRemainingInstances(this.skyfallTargetRingMesh, arrowIdx, MAX_SKYFALL_ARROWS);
    this.zeroRemainingInstances(this.enemyOrbCoreMesh, enemyOrbIdx, MAX_ENEMY_ORBS);
    this.zeroRemainingInstances(this.enemyOrbMaliceMesh, enemyOrbIdx, MAX_ENEMY_ORBS);
  }

  // ============================================================================
  // Transient GameplayEvent Choreography (All 14 Event Variants)
  // ============================================================================

  private handleGameplayEvent(ev: GameplayEvent, reducedMotion: boolean): void {
    switch (ev.type) {
      case 'weapon_cast': {
        const y = getTerrainHeight(ev.x, ev.z) + 0.78;
        if (ev.weaponId === 'gale_blade') {
          this.spawnTransientRibbon(
            ev.x,
            y,
            ev.z,
            ev.angle,
            0.26,
            Math.max(1.1, ev.radius * 0.52),
            Math.max(1.6, ev.radius * 0.75),
            '#ffffff',
            ev.evolved ? '#58ffe8' : '#3df0c2',
            ev.evolved ? '#ffd95e' : '#168c76',
          );
        } else if (ev.weaponId === 'gale_pulse') {
          this.spawnShockRing(ev.x, ev.z, 0.5, ev.radius, 0.38, '#54f7d4');
        }
        break;
      }

      case 'enemy_hit': {
        const y = getTerrainHeight(ev.x, ev.z) + 0.82;
        const hitCol = this.getWeaponSparkColor(ev.weaponId, ev.crit);
        const count = reducedMotion ? 3 : ev.crit ? 10 : 5;
        this.spawnSparkBurst(
          ev.x,
          y,
          ev.z,
          count,
          ev.crit ? 6.5 : 4.5,
          3.2,
          -12.0,
          ev.crit ? 0.36 : 0.25,
          hitCol,
          ev.crit ? 2.4 : 1.7,
        );
        if (ev.crit) {
          this.spawnShockRing(ev.x, ev.z, 0.2, 1.45, 0.24, '#ffe985', false, 0.75);
        }
        break;
      }

      case 'enemy_killed': {
        const y = getTerrainHeight(ev.x, ev.z);
        const puffCount = ev.isBoss ? 8 : ev.isElite ? 5 : 3;
        for (let p = 0; p < puffCount; p++) {
          const ang = (p / puffCount) * Math.PI * 2 + this.rng() * 0.8;
          const spd = (0.8 + this.rng() * 1.4) * (ev.isElite ? 1.35 : 1.0);
          this.spawnSmokePuff(
            ev.x + Math.cos(ang) * 0.25,
            y + 0.55 + this.rng() * 0.45,
            ev.z + Math.sin(ang) * 0.25,
            Math.cos(ang) * spd,
            1.2 + this.rng() * 1.4,
            Math.sin(ang) * spd,
            p * 0.03,
            0.48 + this.rng() * 0.2,
            ev.isElite ? 0.95 : 0.68,
            ev.isElite ? 2.1 : 1.45,
            '#ffd466',
            '#9c3587',
            '#3b1747',
          );
        }
        if (!reducedMotion) {
          this.spawnSparkBurst(
            ev.x,
            y + 0.75,
            ev.z,
            ev.isElite ? 14 : 7,
            5.2,
            4.5,
            -9.5,
            0.45,
            ev.isElite ? '#ffe066' : '#c77dff',
            1.8,
          );
        }
        if (ev.isElite || ev.isBoss) {
          this.spawnShockRing(ev.x, ev.z, 0.35, 3.2, 0.42, '#ffd466');
        }
        break;
      }

      case 'explosion': {
        const y = getTerrainHeight(ev.x, ev.z);
        const rad = Math.max(1.6, ev.radius);

        if (ev.kind === 'ember') {
          this.spawnExplosionDome(
            ev.x,
            y,
            ev.z,
            rad,
            ev.evolved ? 0.62 : 0.50,
            '#fff8cc',
            ev.evolved ? '#ff991f' : '#ff661a',
            '#3b1b18',
          );
          this.spawnShockRing(ev.x, ev.z, 0.4, rad * 1.22, 0.45, '#ff9233');
          this.spawnGroundDecal(ev.x, ev.z, rad * 0.92, 2.2, false, '#211714', '#ff7724');
          this.spawnFlashLight(ev.x, y + 1.5, ev.z, '#ff8533', 5.5, 0.38);
          if (!reducedMotion) {
            this.spawnSparkBurst(ev.x, y + 0.5, ev.z, 16, 7.5, 6.2, -13.5, 0.55, '#ffb733', 2.2);
          }
        } else if (ev.kind === 'gale') {
          this.spawnExplosionDome(
            ev.x,
            y,
            ev.z,
            rad * 0.95,
            0.45,
            '#f2fffb',
            '#35f2c4',
            '#14524a',
          );
          this.spawnShockRing(ev.x, ev.z, 0.5, rad * 1.25, 0.44, '#5cffdf');
          if (!reducedMotion) {
            this.spawnSparkBurst(ev.x, y + 0.5, ev.z, 12, 6.8, 4.5, -4.0, 0.48, '#70ffdf', 2.0);
          }
        } else if (ev.kind === 'shrine') {
          this.spawnExplosionDome(
            ev.x,
            y,
            ev.z,
            rad * 0.85,
            0.65,
            '#ffffff',
            '#42f5e6',
            '#1a5b69',
          );
          this.spawnShockRing(ev.x, ev.z, 0.8, rad * 1.35, 0.68, '#58fff0');
          this.spawnGroundDecal(ev.x, ev.z, rad * 0.85, 2.0, true, '#1a3030', '#4ef5e6');
          this.spawnFlashLight(ev.x, y + 2.2, ev.z, '#4ef5e6', 6.5, 0.65);
        } else if (ev.kind === 'boss_slam') {
          this.spawnExplosionDome(
            ev.x,
            y,
            ev.z,
            rad * 0.92,
            0.58,
            '#ffe8b3',
            '#ff2e4c',
            '#381024',
          );
          this.spawnShockRing(ev.x, ev.z, 0.6, rad * 1.25, 0.52, '#ff4757');
          this.spawnGroundDecal(ev.x, ev.z, rad * 0.96, 2.4, false, '#26141a', '#ff3b56');
          this.spawnFlashLight(ev.x, y + 1.8, ev.z, '#ff4757', 6.0, 0.45);
          if (!reducedMotion) {
            this.spawnSparkBurst(ev.x, y + 0.4, ev.z, 18, 8.2, 5.8, -14.0, 0.55, '#ff9f43', 2.2);
          }
        }
        break;
      }

      case 'skyfall_strike': {
        const y = getTerrainHeight(ev.x, ev.z);
        const rad = Math.max(1.4, ev.radius);
        this.spawnLightPillar(
          ev.x,
          y,
          ev.z,
          rad * 0.52,
          17.5,
          ev.evolved ? 0.58 : 0.44,
          '#ffe066',
          '#ffffff',
          false,
        );
        this.spawnGroundDecal(ev.x, ev.z, rad * 1.05, 1.35, true, '#2b2410', '#ffe47a');
        this.spawnShockRing(ev.x, ev.z, 0.3, rad * 1.18, 0.38, '#ffe985');
        this.spawnFlashLight(ev.x, y + 1.6, ev.z, '#ffe680', 4.8, 0.32);
        if (!reducedMotion) {
          // Ascending golden heaven motes!
          this.spawnSparkBurst(ev.x, y + 0.25, ev.z, 10, 2.2, 5.5, 2.4, 0.62, '#fff099', 2.0);
        }
        break;
      }

      case 'player_dash': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnTransientRibbon(
          ev.x,
          y + 0.68,
          ev.z,
          ev.angle + Math.PI,
          0.32,
          1.05,
          1.75,
          '#ffffff',
          '#5effdb',
          '#1fa898',
        );
        this.spawnShockRing(ev.x, ev.z, 0.35, 1.85, 0.28, '#80ffdf');
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.5, ev.z, 8, 3.8, 2.2, -2.0, 0.42, '#a3f76d', 1.6);
        }
        break;
      }

      case 'player_hurt': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnShockRing(ev.x, ev.z, 0.3, 2.2, 0.32, '#ff3b4e');
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.85, ev.z, 10, 5.5, 3.5, -11.0, 0.36, '#ff4d5e', 2.0);
        }
        break;
      }

      case 'pickup_collected': {
        if (!reducedMotion) {
          const y = getTerrainHeight(ev.x, ev.z) + 0.55;
          const col = this.getPickupSparkColor(ev.kind);
          const count = ev.kind === 'chest' ? 14 : ev.kind === 'xp_large' || ev.kind === 'heart' ? 6 : 3;
          this.spawnSparkBurst(ev.x, y, ev.z, count, 1.8, 3.4, 1.5, 0.35, col, 1.4);
        }
        break;
      }

      case 'level_up':
      case 'evolution_unlocked': {
        const isEvo = ev.type === 'evolution_unlocked';
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnLightPillar(
          ev.x,
          y,
          ev.z,
          isEvo ? 1.65 : 1.25,
          14.0,
          isEvo ? 1.35 : 0.95,
          isEvo ? '#58fff0' : '#ffe270',
          '#ffffff',
          true,
        );
        // Rising golden halo rings around the hero
        this.spawnShockRing(ev.x, ev.z, 0.6, 2.8, 0.65, '#ffe47a', true, 0.1, 2.4);
        this.spawnShockRing(ev.x, ev.z, 0.5, 3.6, 0.85, '#54f7e4', true, 0.3, 1.6);
        this.spawnGroundDecal(ev.x, ev.z, 2.4, 1.4, true, '#242010', '#ffe47a');
        this.spawnFlashLight(ev.x, y + 2.0, ev.z, '#ffe680', 5.5, 0.65);
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.3, ev.z, isEvo ? 20 : 12, 2.8, 5.8, 2.2, 0.75, '#ffe885', 1.9);
        }
        break;
      }

      case 'shrine_activated': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnLightPillar(
          ev.x,
          y,
          ev.z,
          2.1,
          24.0,
          1.45,
          '#48f5e2',
          '#fff6cc',
          false,
        );
        this.spawnShockRing(ev.x, ev.z, 1.2, 11.5, 0.85, '#52f7e4');
        this.spawnShockRing(ev.x, ev.z, 0.8, 7.5, 0.65, '#ffe480');
        this.spawnGroundDecal(ev.x, ev.z, 4.6, 2.5, true, '#142b2b', '#4ef7e6');
        this.spawnFlashLight(ev.x, y + 3.0, ev.z, '#4ef7e6', 7.5, 0.95);
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 0.6, ev.z, 22, 4.5, 7.2, 1.8, 0.9, '#80fff4', 2.2);
        }
        break;
      }

      case 'pot_broken': {
        const y = getTerrainHeight(ev.x, ev.z);
        // Ceramic terracotta shard burst + warm tan clay dust puffs!
        const shardCount = reducedMotion ? 5 : 11;
        for (let s = 0; s < shardCount; s++) {
          this.spawnPotShard(ev.x, y + 0.45, ev.z);
        }
        for (let p = 0; p < 2; p++) {
          const a = this.rng() * Math.PI * 2;
          this.spawnSmokePuff(
            ev.x + Math.cos(a) * 0.15,
            y + 0.42,
            ev.z + Math.sin(a) * 0.15,
            Math.cos(a) * 0.9,
            0.95,
            Math.sin(a) * 0.9,
            0,
            0.42,
            0.52,
            1.15,
            '#fff0d4',
            '#cfa97e',
            '#7d6347',
          );
        }
        break;
      }

      case 'boss_spawned': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnLightPillar(ev.x, y, ev.z, 2.4, 22.0, 1.25, '#ff4d6d', '#ffd166', false);
        this.spawnShockRing(ev.x, ev.z, 1.0, 9.5, 0.78, '#ff5e57');
        this.spawnGroundDecal(ev.x, ev.z, 4.2, 2.4, true, '#2b101c', '#ff4d6d');
        this.spawnFlashLight(ev.x, y + 2.8, ev.z, '#ff5e57', 7.0, 0.85);
        break;
      }

      case 'boss_defeated': {
        const y = getTerrainHeight(ev.x, ev.z);
        this.spawnExplosionDome(ev.x, y, ev.z, 5.2, 0.95, '#ffffff', '#ffd166', '#6a1b7a');
        this.spawnLightPillar(ev.x, y, ev.z, 2.6, 26.0, 1.6, '#ffe26a', '#ffffff', false);
        this.spawnShockRing(ev.x, ev.z, 1.0, 14.0, 0.95, '#ffe47a');
        this.spawnShockRing(ev.x, ev.z, 0.8, 9.5, 0.75, '#4ef5e6');
        this.spawnFlashLight(ev.x, y + 3.0, ev.z, '#ffe47a', 8.5, 1.2);
        for (let p = 0; p < 10; p++) {
          const ang = (p / 10) * Math.PI * 2;
          this.spawnSmokePuff(
            ev.x + Math.cos(ang) * 0.8,
            y + 1.2 + (p % 3) * 0.6,
            ev.z + Math.sin(ang) * 0.8,
            Math.cos(ang) * 2.8,
            1.8 + this.rng() * 2.0,
            Math.sin(ang) * 2.8,
            p * 0.04,
            0.85,
            1.25,
            2.9,
            '#ffe07d',
            '#a83894',
            '#3b1747',
          );
        }
        if (!reducedMotion) {
          this.spawnSparkBurst(ev.x, y + 1.4, ev.z, 28, 9.5, 8.0, -8.5, 0.95, '#ffe680', 2.5);
        }
        break;
      }
    }
  }

  // ============================================================================
  // Transient Pool Simulation Step
  // ============================================================================

  private updateTransientPools(
    dt: number,
    animTime: number,
    playerX: number,
    playerZ: number,
  ): void {
    const playerY = getTerrainHeight(playerX, playerZ);

    // 1. Explosion Domes
    for (let i = 0; i < MAX_DOMES; i++) {
      const d = this.domePool[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.duration) {
        d.active = false;
        d.mesh.visible = false;
        continue;
      }
      const p = d.age / d.duration;
      // Fast snap-outward expansion curve (1 - (1 - p)^3)
      const easeOut = 1.0 - Math.pow(1.0 - p, 3.2);
      const r = d.maxRadius * (0.22 + 0.78 * easeOut);
      d.mesh.scale.set(r, r * (0.85 + p * 0.25), r);
      d.mat.uniforms.uProgress.value = p;
    }

    // 2. Cel-Shaded Smoke Puffs
    for (let i = 0; i < MAX_SMOKE_PUFFS; i++) {
      const s = this.smokePool[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age < s.delay) {
        s.mesh.visible = false;
        continue;
      }
      const activeAge = s.age - s.delay;
      if (activeAge >= s.duration) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      s.mesh.visible = true;
      const p = activeAge / s.duration;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      s.vx *= Math.max(0, 1.0 - dt * 2.8);
      s.vz *= Math.max(0, 1.0 - dt * 2.8);

      const scale = THREE.MathUtils.lerp(s.startScale, s.endScale, 1.0 - Math.pow(1.0 - p, 2.2));
      s.mesh.position.set(s.x, s.y, s.z);
      s.mesh.scale.setScalar(scale);
      s.mat.uniforms.uProgress.value = p;
    }

    // 3. Shockwave & Rising Halo Rings
    for (let i = 0; i < MAX_SHOCK_RINGS; i++) {
      const r = this.shockRingPool[i];
      if (!r.active) continue;
      r.age += dt;
      if (r.age >= r.duration) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const p = r.age / r.duration;
      const ease = 1.0 - Math.pow(1.0 - p, 2.6);
      const rad = THREE.MathUtils.lerp(r.startRadius, r.endRadius, ease);
      if (r.followPlayer) {
        r.mesh.position.set(playerX, playerY + r.yOffset + r.age * r.riseSpeed, playerZ);
      } else if (r.riseSpeed !== 0) {
        r.mesh.position.y += r.riseSpeed * dt;
      }
      r.mesh.scale.set(rad, 1, rad);
      r.mesh.rotation.y += dt * 2.5;
      r.mat.uniforms.uProgress.value = p;
    }

    // 4. Ground Scorch & Hylian Rune Decals
    for (let i = 0; i < MAX_DECALS; i++) {
      const dec = this.decalPool[i];
      if (!dec.active) continue;
      dec.age += dt;
      if (dec.age >= dec.duration) {
        dec.active = false;
        dec.mesh.visible = false;
        continue;
      }
      dec.mat.uniforms.uProgress.value = dec.age / dec.duration;
    }

    // 5. Heaven / Shrine / Level-Up Light Pillars
    for (let i = 0; i < MAX_PILLARS; i++) {
      const pil = this.pillarPool[i];
      if (!pil.active) continue;
      pil.age += dt;
      if (pil.age >= pil.duration) {
        pil.active = false;
        pil.mesh.visible = false;
        continue;
      }
      const p = pil.age / pil.duration;
      if (pil.followPlayer) {
        pil.mesh.position.set(playerX, playerY, playerZ);
      }
      const widthEnv = Math.sin(Math.min(1, p * 1.15) * Math.PI * 0.85 + 0.15);
      const r = Math.max(0.15, pil.baseRadius * widthEnv);
      pil.mesh.scale.set(r, pil.height, r);
      pil.mat.uniforms.uProgress.value = p;
      pil.mat.uniforms.uTime.value = animTime;
    }

    // 6. Transient Slash / Dash Wind Ribbons
    for (let i = 0; i < MAX_TRANSIENT_RIBBONS; i++) {
      const rib = this.ribbonPool[i];
      if (!rib.active) continue;
      rib.age += dt;
      if (rib.age >= rib.duration) {
        rib.active = false;
        rib.mesh.visible = false;
        continue;
      }
      const p = rib.age / rib.duration;
      const s = THREE.MathUtils.lerp(rib.startScale, rib.endScale, 1.0 - Math.pow(1.0 - p, 2.2));
      rib.mesh.scale.setScalar(s);
      rib.mat.uniforms.uTime.value = animTime;
      rib.mat.uniforms.uOpacity.value = Math.pow(Math.max(0.0001, 1.0 - p), 1.3);
    }

    // 7. Instanced Hit Sparks & Floating Light Motes
    let activeSparkDraws = 0;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const sp = this.sparks[i];
      if (!sp.active) continue;
      sp.age += dt;
      if (sp.age >= sp.duration) {
        sp.active = false;
        continue;
      }
      sp.vy += sp.gravity * dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;

      const floorY = getTerrainHeight(sp.x, sp.z) + 0.05;
      if (sp.y < floorY && sp.vy < 0) {
        sp.y = floorY;
        sp.vy = -sp.vy * 0.35;
      }

      const fade = 1.0 - sp.age / sp.duration;
      const curScale = sp.scale * fade;

      this.tmpDir.set(sp.vx, sp.vy, sp.vz);
      if (this.tmpDir.lengthSq() > 0.001) {
        this.tmpDir.normalize();
        this.tmpQuat.setFromUnitVectors(this.upAxis, this.tmpDir);
      } else {
        this.tmpQuat.identity();
      }

      this.dummyObj.position.set(sp.x, sp.y, sp.z);
      this.dummyObj.quaternion.copy(this.tmpQuat);
      this.dummyObj.scale.set(curScale, curScale * sp.stretch, curScale);
      this.dummyObj.updateMatrix();
      this.sparkMesh.setMatrixAt(activeSparkDraws, this.dummyObj.matrix);
      this.sparkMesh.setColorAt(activeSparkDraws, sp.color);
      activeSparkDraws++;
    }
    this.zeroRemainingInstances(this.sparkMesh, activeSparkDraws, MAX_SPARKS);
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;

    // 8. Instanced Ceramic Pot Shards
    let activeShardDraws = 0;
    for (let i = 0; i < MAX_POT_SHARDS; i++) {
      const sh = this.potShards[i];
      if (!sh.active) continue;
      sh.age += dt;
      if (sh.age >= sh.duration) {
        sh.active = false;
        continue;
      }
      sh.vy -= 16.5 * dt;
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.z += sh.vz * dt;
      sh.rx += sh.vrx * dt;
      sh.ry += sh.vry * dt;

      const floorY = getTerrainHeight(sh.x, sh.z) + 0.04;
      if (sh.y < floorY) {
        sh.y = floorY;
        sh.vy = Math.abs(sh.vy) * 0.38;
        sh.vx *= 0.72;
        sh.vz *= 0.72;
      }

      const shrink = 1.0 - smoothstep(0.65, 1.0, sh.age / sh.duration);
      this.dummyObj.position.set(sh.x, sh.y, sh.z);
      this.dummyObj.rotation.set(sh.rx, sh.ry, sh.rz);
      this.dummyObj.scale.setScalar(sh.scale * shrink);
      this.dummyObj.updateMatrix();
      this.potShardMesh.setMatrixAt(activeShardDraws++, this.dummyObj.matrix);
    }
    this.zeroRemainingInstances(this.potShardMesh, activeShardDraws, MAX_POT_SHARDS);

    // 9. Pooled Flash PointLights
    for (let i = 0; i < POOLED_POINT_LIGHTS; i++) {
      const fl = this.lightPool[i];
      if (!fl.active) continue;
      fl.age += dt;
      if (fl.age >= fl.duration) {
        fl.active = false;
        fl.light.intensity = 0;
        fl.light.visible = false;
        continue;
      }
      const p = fl.age / fl.duration;
      fl.light.intensity = fl.peakIntensity * Math.pow(1.0 - p, 1.8);
    }
  }

  // ============================================================================
  // Pool Spawners & Allocators
  // ============================================================================

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private makeInstanced(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    count: number,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.frustumCulled = false;
    this.hideAllInstances(mesh, count);
    this.root.add(mesh);
    return mesh;
  }

  private hideAllInstances(mesh: THREE.InstancedMesh, count: number): void {
    this.dummyObj.position.set(0, -40, 0);
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.updateMatrix();
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private zeroRemainingInstances(
    mesh: THREE.InstancedMesh,
    startIdx: number,
    maxCount: number,
  ): void {
    this.dummyObj.position.set(0, -40, 0);
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.updateMatrix();
    for (let i = startIdx; i < maxCount; i++) {
      mesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private allocateSlashProjectileSlot(): SlashProjectileSlot {
    const group = new THREE.Group();
    group.visible = false;

    const primaryMat = this.trackMat(
      createWindSlashMaterial('#ffffff', '#35f0be', '#148772'),
    );
    const primaryMesh = new THREE.Mesh(this.slashGeo, primaryMat);
    primaryMesh.renderOrder = 8;
    group.add(primaryMesh);

    // Evolved Tempest Wave counter-banked outer golden-turquoise arc
    const secondaryMat = this.trackMat(
      createWindSlashMaterial('#fff9cc', '#ffd859', '#38f5e0'),
    );
    const secondaryMesh = new THREE.Mesh(this.slashGeo, secondaryMat);
    secondaryMesh.scale.set(1.18, 1.0, 1.12);
    secondaryMesh.rotation.z = -0.32;
    secondaryMesh.position.y = 0.08;
    secondaryMesh.renderOrder = 8;
    group.add(secondaryMesh);

    this.root.add(group);
    const slot: SlashProjectileSlot = {
      group,
      primaryMesh,
      secondaryMesh,
      primaryMat,
      secondaryMat,
    };
    this.slashProjPool.push(slot);
    return slot;
  }

  private allocateCycloneProjectileSlot(): CycloneProjectileSlot {
    const group = new THREE.Group();
    group.visible = false;

    const outerRibbon = new THREE.Mesh(this.cycloneOuterGeo, this.cycloneOuterMat);
    outerRibbon.renderOrder = 8;
    const innerRibbon = new THREE.Mesh(this.cycloneInnerGeo, this.cycloneInnerMat);
    innerRibbon.renderOrder = 8;
    const groundRing = new THREE.Mesh(this.shockRingGeo, this.cycloneOuterMat);
    groundRing.renderOrder = 7;

    group.add(outerRibbon, innerRibbon, groundRing);
    this.root.add(group);

    const slot: CycloneProjectileSlot = {
      group,
      outerRibbon,
      innerRibbon,
      groundRing,
    };
    this.cycloneProjPool.push(slot);
    return slot;
  }

  private spawnExplosionDome(
    x: number,
    y: number,
    z: number,
    maxRadius: number,
    duration: number,
    hotHex: string,
    midHex: string,
    darkHex: string,
  ): void {
    const slot = this.domePool[this.domeCursor];
    this.domeCursor = (this.domeCursor + 1) % MAX_DOMES;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.maxRadius = maxRadius;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y - 0.08, z);
    slot.mesh.rotation.y = this.rng() * Math.PI * 2;
    slot.mesh.scale.setScalar(maxRadius * 0.22);

    slot.mat.uniforms.uHotColor.value.set(hotHex);
    slot.mat.uniforms.uMidColor.value.set(midHex);
    slot.mat.uniforms.uDarkColor.value.set(darkHex);
    slot.mat.uniforms.uProgress.value = 0;
    slot.mat.uniforms.uSeed.value = this.rng() * 100;
  }

  private spawnSmokePuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    delay: number,
    duration: number,
    startScale: number,
    endScale: number,
    coreHex: string,
    midHex: string,
    darkHex: string,
  ): void {
    const slot = this.smokePool[this.smokeCursor];
    this.smokeCursor = (this.smokeCursor + 1) % MAX_SMOKE_PUFFS;

    slot.active = true;
    slot.age = 0;
    slot.delay = delay;
    slot.duration = duration;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.vx = vx;
    slot.vy = vy;
    slot.vz = vz;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.mesh.visible = delay <= 0;
    slot.mesh.position.set(x, y, z);
    slot.mesh.rotation.set(this.rng() * Math.PI, this.rng() * Math.PI, 0);
    slot.mesh.scale.setScalar(startScale);

    slot.mat.uniforms.uCoreColor.value.set(coreHex);
    slot.mat.uniforms.uMidColor.value.set(midHex);
    slot.mat.uniforms.uDarkColor.value.set(darkHex);
    slot.mat.uniforms.uProgress.value = 0;
    slot.mat.uniforms.uSeed.value = this.rng() * 50;
  }

  private spawnShockRing(
    x: number,
    z: number,
    startRadius: number,
    endRadius: number,
    duration: number,
    colorHex: string,
    followPlayer = false,
    yOffset = 0.04,
    riseSpeed = 0,
  ): void {
    const slot = this.shockRingPool[this.shockCursor];
    this.shockCursor = (this.shockCursor + 1) % MAX_SHOCK_RINGS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.startRadius = startRadius;
    slot.endRadius = endRadius;
    slot.followPlayer = followPlayer;
    slot.yOffset = yOffset;
    slot.riseSpeed = riseSpeed;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, getTerrainHeight(x, z) + yOffset, z);
    slot.mesh.scale.set(startRadius, 1, startRadius);
    slot.mat.uniforms.uColor.value.set(colorHex);
    slot.mat.uniforms.uProgress.value = 0;
  }

  private spawnGroundDecal(
    x: number,
    z: number,
    radius: number,
    duration: number,
    isRune: boolean,
    colorHex: string,
    glowHex: string,
  ): void {
    const slot = this.decalPool[this.decalCursor];
    this.decalCursor = (this.decalCursor + 1) % MAX_DECALS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, getTerrainHeight(x, z) + 0.03, z);
    slot.mesh.rotation.y = this.rng() * Math.PI * 2;
    slot.mesh.scale.set(radius, 1, radius);
    slot.mat.uniforms.uIsRune.value = isRune ? 1.0 : 0.0;
    slot.mat.uniforms.uColor.value.set(colorHex);
    slot.mat.uniforms.uGlowColor.value.set(glowHex);
    slot.mat.uniforms.uProgress.value = 0;
  }

  private spawnLightPillar(
    x: number,
    y: number,
    z: number,
    baseRadius: number,
    height: number,
    duration: number,
    colorHex: string,
    coreHex: string,
    followPlayer: boolean,
  ): void {
    const slot = this.pillarPool[this.pillarCursor];
    this.pillarCursor = (this.pillarCursor + 1) % MAX_PILLARS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.baseRadius = baseRadius;
    slot.height = height;
    slot.followPlayer = followPlayer;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.scale.set(baseRadius * 0.25, height, baseRadius * 0.25);
    slot.mat.uniforms.uColor.value.set(colorHex);
    slot.mat.uniforms.uCoreColor.value.set(coreHex);
    slot.mat.uniforms.uProgress.value = 0;
  }

  private spawnTransientRibbon(
    x: number,
    y: number,
    z: number,
    yaw: number,
    duration: number,
    startScale: number,
    endScale: number,
    coreHex: string,
    bodyHex: string,
    rimHex: string,
  ): void {
    const slot = this.ribbonPool[this.ribbonCursor];
    this.ribbonCursor = (this.ribbonCursor + 1) % MAX_TRANSIENT_RIBBONS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, z);
    slot.mesh.rotation.set(0, yaw, (this.rng() - 0.5) * 0.35);
    slot.mesh.scale.setScalar(startScale);

    slot.mat.uniforms.uCoreColor.value.set(coreHex);
    slot.mat.uniforms.uBodyColor.value.set(bodyHex);
    slot.mat.uniforms.uRimColor.value.set(rimHex);
    slot.mat.uniforms.uOpacity.value = 1.0;
  }

  private spawnSparkBurst(
    x: number,
    y: number,
    z: number,
    count: number,
    horizSpeed: number,
    upSpeed: number,
    gravity: number,
    duration: number,
    colorHex: string,
    stretch: number,
  ): void {
    for (let i = 0; i < count; i++) {
      const sp = this.sparks[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;

      const ang = this.rng() * Math.PI * 2;
      const spd = horizSpeed * (0.35 + this.rng() * 0.85);
      sp.active = true;
      sp.age = 0;
      sp.duration = duration * (0.75 + this.rng() * 0.45);
      sp.x = x + (this.rng() - 0.5) * 0.25;
      sp.y = y + (this.rng() - 0.5) * 0.2;
      sp.z = z + (this.rng() - 0.5) * 0.25;
      sp.vx = Math.cos(ang) * spd;
      sp.vy = upSpeed * (0.5 + this.rng() * 0.8);
      sp.vz = Math.sin(ang) * spd;
      sp.gravity = gravity;
      sp.scale = 0.75 + this.rng() * 0.75;
      sp.stretch = stretch;
      sp.color.set(colorHex);
    }
  }

  private spawnPotShard(x: number, y: number, z: number): void {
    const sh = this.potShards[this.shardCursor];
    this.shardCursor = (this.shardCursor + 1) % MAX_POT_SHARDS;

    const ang = this.rng() * Math.PI * 2;
    const spd = 2.4 + this.rng() * 3.8;
    sh.active = true;
    sh.age = 0;
    sh.duration = 0.65 + this.rng() * 0.35;
    sh.x = x + Math.cos(ang) * 0.2;
    sh.y = y + this.rng() * 0.3;
    sh.z = z + Math.sin(ang) * 0.2;
    sh.vx = Math.cos(ang) * spd;
    sh.vy = 3.2 + this.rng() * 3.5;
    sh.vz = Math.sin(ang) * spd;
    sh.rx = this.rng() * Math.PI * 2;
    sh.ry = this.rng() * Math.PI * 2;
    sh.rz = this.rng() * Math.PI * 2;
    sh.vrx = (this.rng() - 0.5) * 14.0;
    sh.vry = (this.rng() - 0.5) * 14.0;
    sh.scale = 0.85 + this.rng() * 0.55;
  }

  private spawnFlashLight(
    x: number,
    y: number,
    z: number,
    colorHex: string,
    peakIntensity: number,
    duration: number,
  ): void {
    const slot = this.lightPool[this.lightCursor];
    this.lightCursor = (this.lightCursor + 1) % POOLED_POINT_LIGHTS;

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.peakIntensity = peakIntensity;
    slot.light.color.set(colorHex);
    slot.light.position.set(x, y, z);
    slot.light.intensity = peakIntensity;
    slot.light.visible = true;
  }

  private getWeaponSparkColor(weaponId: WeaponId, crit: boolean): string {
    if (crit) return '#fff08a';
    switch (weaponId) {
      case 'gale_blade':
      case 'gale_pulse':
        return '#58ffdc';
      case 'rune_boomerang':
      case 'spirit_orbs':
        return '#4cf2ff';
      case 'ember_bombs':
        return '#ff8b38';
      case 'skyfall_arrows':
        return '#ffe26a';
    }
  }

  private getPickupSparkColor(kind: PickupKind): string {
    switch (kind) {
      case 'xp_small':
        return '#48ff8b';
      case 'xp_medium':
        return '#4cc2ff';
      case 'xp_large':
      case 'chest':
        return '#ffe066';
      case 'heart':
        return '#ff5277';
      case 'magnet':
        return '#4ef7e8';
    }
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
