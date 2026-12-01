import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  ARENA_RADIUS,
  getTerrainHeight,
  type BreakablePotState,
  type ObstacleDef,
  type ShrineState,
  type WorldSnapshot,
} from '../types/contracts';
import { createSeededRandom } from '../utils/random';
import { createBotwToonMaterial } from '../utils/toonMaterial';
import {
  createMeadowTerrainTexture,
  createPotTerracottaTexture,
  createRuinsStoneTexture,
  getSharedContactShadowTexture,
} from './WorldTextures';

interface GrassSlot {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scaleXZ: number;
  scaleY: number;
  tiltX: number;
}

interface FlowerSlot {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
}

interface ShrineVisual {
  id: string;
  group: THREE.Group;
  haloRing: THREE.Mesh;
  coreCrystal: THREE.Mesh;
  runeStripMat: THREE.MeshToonMaterial;
  groundRingMesh: THREE.Mesh;
  groundRingMat: THREE.ShaderMaterial;
  beamMesh: THREE.Mesh;
  beamMat: THREE.ShaderMaterial;
  lastRadius: number;
}

interface MoteSlot {
  ox: number;
  oy: number;
  oz: number;
  speedX: number;
  speedZ: number;
  bobFreq: number;
  bobPhase: number;
  scale: number;
  isLeaf: boolean;
  dayColor: THREE.Color;
}

const GRASS_COUNT = 2600;
const SILENT_PRINCESS_COUNT = 75;
const BUTTERCUP_COUNT = 105;
const POPPY_COUNT = 70;
const MAX_POTS = 64;
const MOTE_COUNT = 68;

// Bake fixed children in group-local coordinates; animated children are added afterwards.
function mergeStaticChildren(group: THREE.Group): void {
  group.updateWorldMatrix(true, true);
  const inverse = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const transform = new THREE.Matrix4();
  const batches = new Map<THREE.Material, { parts: THREE.BufferGeometry[]; source: THREE.Mesh }>();
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    let batch = batches.get(object.material);
    if (!batch) {
      batch = { parts: [], source: object };
      batches.set(object.material, batch);
    }
    const source = object.geometry;
    const geometry = source.index ? source.toNonIndexed() : source.clone();
    geometry.applyMatrix4(transform.multiplyMatrices(inverse, object.matrixWorld));
    batch.parts.push(geometry);
  });
  group.clear();
  for (const [material, batch] of batches) {
    const mesh = new THREE.Mesh(mergeGeometries(batch.parts)!, material);
    mesh.castShadow = batch.source.castShadow;
    mesh.receiveShadow = batch.source.receiveShadow;
    group.add(mesh);
    for (const part of batch.parts) part.dispose();
  }
}

export class BotwWorld {
  public readonly root = new THREE.Group();
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  private readonly bounceLight: THREE.DirectionalLight;
  private readonly fog: THREE.Fog;

  // Disposables tracked explicitly so shared textures/geometries clean up safely
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  // Sky, clouds, and distant mountains
  private readonly skyMesh: THREE.Mesh;
  private readonly skyUniforms: {
    uZenith: { value: THREE.Color };
    uMidSky: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uWarmth: { value: number };
  };
  private readonly cloudGroup = new THREE.Group();
  private readonly cloudUniforms: {
    uTopColor: { value: THREE.Color };
    uBellyColor: { value: THREE.Color };
    uRimColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
  };
  private readonly mountainUniforms: {
    uRockLit: { value: THREE.Color };
    uRockShadow: { value: THREE.Color };
    uSnowColor: { value: THREE.Color };
    uHazeColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
  };
  private readonly mistSeaMat: THREE.ShaderMaterial;

  // Foliage wind uniforms
  private readonly windUniforms = {
    uTime: { value: 0 },
    uWindStrength: { value: 1.0 },
    uSunWarmth: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3(0, 0, 0) },
  };

  private readonly grassMesh: THREE.InstancedMesh;
  private readonly grassSlots: GrassSlot[] = [];

  private readonly silentPrincessMesh: THREE.InstancedMesh;
  private readonly silentPrincessSlots: FlowerSlot[] = [];
  private readonly buttercupMesh: THREE.InstancedMesh;
  private readonly buttercupSlots: FlowerSlot[] = [];
  private readonly poppyMesh: THREE.InstancedMesh;
  private readonly poppySlots: FlowerSlot[] = [];

  // Ruins & Shrines
  private readonly obstaclesGroup = new THREE.Group();
  private lastObstacleKey = '';
  private cachedObstacles: ObstacleDef[] = [];

  private readonly ruinsStoneTex: THREE.CanvasTexture;
  private readonly stoneMainMat: THREE.MeshToonMaterial;
  private readonly shrineStoneMat: THREE.MeshToonMaterial;
  private readonly stoneDarkMat: THREE.MeshToonMaterial;
  private readonly mossMat: THREE.MeshToonMaterial;
  private readonly goldTrimMat: THREE.MeshToonMaterial;
  private readonly runeGlowMat: THREE.MeshToonMaterial;

  // Shared ruin building-block geometries
  private readonly pillarShaftGeo: THREE.BufferGeometry;
  private readonly pillarBaseGeo: THREE.BufferGeometry;
  private readonly pillarCapBrokenGeo: THREE.BufferGeometry;
  private readonly pillarRuneBandGeo: THREE.BufferGeometry;
  private readonly mossCapGeo: THREE.BufferGeometry;
  private readonly boulderGeo: THREE.BufferGeometry;
  private readonly archBeamGeo: THREE.BufferGeometry;
  private readonly shrineFoundationGeo: THREE.BufferGeometry;
  private readonly shrinePedestalGeo: THREE.BufferGeometry;
  private readonly shrineSpireGeo: THREE.BufferGeometry;
  private readonly shrineHaloGeo: THREE.BufferGeometry;
  private readonly shrineCoreGeo: THREE.BufferGeometry;
  private readonly shrineBeamGeo: THREE.BufferGeometry;

  private readonly shrinesGroup = new THREE.Group();
  private readonly shrineVisuals = new Map<string, ShrineVisual>();
  private readonly centerSunDialRuneMat: THREE.MeshToonMaterial;

  // Breakable Pots
  private readonly potMesh: THREE.InstancedMesh;
  private readonly potShadowMesh: THREE.InstancedMesh;

  // Ambient floating pollen & wind leaf motes
  private readonly moteMesh: THREE.InstancedMesh;
  private readonly moteSlots: MoteSlot[] = [];

  // Pre-allocated scratch math objects (zero per-frame GC)
  private readonly dummyObj = new THREE.Object3D();
  private readonly tmpColorA = new THREE.Color();
  private readonly tmpColorB = new THREE.Color();
  private readonly tmpVec3 = new THREE.Vector3();

  // Palette anchors for Noon (sunWarmth = 0) -> Warden Sunset (sunWarmth = 1)
  private readonly noonFog = new THREE.Color('#8bb4d1');
  private readonly duskFog = new THREE.Color('#c79d87');
  private readonly climaxFog = new THREE.Color('#522431');
  private readonly climaxZenith = new THREE.Color('#4a1d2b');
  private readonly climaxMidSky = new THREE.Color('#9e2a2f');
  private readonly climaxHorizon = new THREE.Color('#e8592c');
  private readonly climaxKey = new THREE.Color('#ff8880');
  private readonly climaxSun = new THREE.Color('#ff6630');
  private readonly ashColor = new THREE.Color('#1f1218');
  private readonly emberColor = new THREE.Color('#ff5a2a').multiplyScalar(5.2);
  private lastAshMix = -1;
  private readonly noonZenith = new THREE.Color('#6d9bc0');
  private readonly sunsetZenith = new THREE.Color('#75658a');
  private readonly noonMidSky = new THREE.Color('#8bb4d1');
  private readonly sunsetMidSky = new THREE.Color('#cf9386');
  private readonly noonHorizon = new THREE.Color('#c5dbe3');
  private readonly sunsetHorizon = new THREE.Color('#F7C382');
  private readonly noonSunCol = new THREE.Color('#FFF4CC');
  private readonly sunsetSunCol = new THREE.Color('#ffb17a');
  private readonly noonHemiSky = new THREE.Color('#8FD4FF');
  private readonly sunsetHemiSky = new THREE.Color('#c6a9c5');
  private readonly noonHemiGround = new THREE.Color('#838968');
  private readonly sunsetHemiGround = new THREE.Color('#916878');
  private readonly noonSunDir = new THREE.Vector3(-0.48, 0.72, -0.50).normalize();
  private readonly sunsetSunDir = new THREE.Vector3(-0.68, 0.31, -0.66).normalize();

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = 'BotwWorld';
    this.scene.add(this.root);

    // 1. Atmospheric Fog & Background fallback
    this.fog = new THREE.Fog('#c5dbe3', 54, 158);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color('#8ECDF7');

    // 2. Warm Sunlit Directional Light + Sky/Meadow Hemisphere Bounce
    this.hemiLight = new THREE.HemisphereLight('#8FD4FF', '#838968', 1.38);
    this.root.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#FFF3C6', 2.65);
    this.sunLight.position.copy(this.noonSunDir).multiplyScalar(38);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 92;
    const shadowHalf = 23;
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.028;
    this.root.add(this.sunLight);
    this.root.add(this.sunLight.target);

    this.bounceLight = new THREE.DirectionalLight('#9ED8FF', 0.48);
    this.bounceLight.position.set(18, 12, 22);
    this.root.add(this.bounceLight);

    // 3. Shared Painterly Stone & Ruin Materials
    this.ruinsStoneTex = this.trackTex(createRuinsStoneTexture());
    this.stoneMainMat = this.trackMat(
      createBotwToonMaterial({
        color: '#c2b290',
        map: this.ruinsStoneTex,
        rimColor: '#ffe7b3',
        rimStrength: 0.24,
        rimPower: 2.8,
      }),
    );
    this.shrineStoneMat = this.trackMat(createBotwToonMaterial({
      color: '#2d5466', map: this.ruinsStoneTex, rimColor: '#8bb4c1', rimStrength: 0.18,
    }));
    this.stoneDarkMat = this.trackMat(
      createBotwToonMaterial({
        color: '#6b6557',
        map: this.ruinsStoneTex,
        rimColor: '#f5dca4',
        rimStrength: 0.20,
        rimPower: 3.0,
      }),
    );
    this.mossMat = this.trackMat(
      createBotwToonMaterial({
        color: '#7c8442',
        rimColor: '#c9c878',
        rimStrength: 0.24,
        rimPower: 2.5,
        soft: true,
      }),
    );
    this.goldTrimMat = this.trackMat(
      createBotwToonMaterial({
        color: '#e5b84b',
        emissive: '#6e4c10',
        emissiveIntensity: 0.25,
        rimColor: '#fff6cc',
        rimStrength: 0.48,
        rimPower: 2.2,
      }),
    );
    this.runeGlowMat = this.trackMat(
      createBotwToonMaterial({
        color: '#d3fcff',
        emissive: '#00c8ff',
        emissiveIntensity: 2.2,
        rimColor: '#ffffff',
        rimStrength: 0.4,
      }),
    );
    this.centerSunDialRuneMat = this.trackMat(
      createBotwToonMaterial({
        color: '#d3fcff',
        emissive: '#00c8ff',
        emissiveIntensity: 1.15,
        rimColor: '#ffffff',
        rimStrength: 0.35,
      }),
    );

    // Shared Ruin Geometries
    this.pillarShaftGeo = this.trackGeo(new THREE.CylinderGeometry(0.68, 0.76, 2.75, 10, 1));
    this.pillarBaseGeo = this.trackGeo(new THREE.CylinderGeometry(0.92, 1.02, 0.48, 8, 1));
    this.pillarCapBrokenGeo = this.trackGeo(this.createBrokenDrumGeometry(0.72, 0.85));
    this.pillarRuneBandGeo = this.trackGeo(new THREE.CylinderGeometry(0.74, 0.75, 0.22, 10, 1, true));
    this.mossCapGeo = this.trackGeo(this.createSculptedRockGeometry(0.76, 0.36, 71));
    this.boulderGeo = this.trackGeo(this.createSculptedRockGeometry(1.0, 0.82, 19));
    this.archBeamGeo = this.trackGeo(new THREE.BoxGeometry(2.85, 0.62, 0.86));
    this.shrineFoundationGeo = this.trackGeo(new THREE.CylinderGeometry(1.62, 1.88, 0.28, 8));
    this.shrinePedestalGeo = this.trackGeo(new THREE.CylinderGeometry(1.05, 1.38, 1.15, 8));
    this.shrineSpireGeo = this.trackGeo(new THREE.CylinderGeometry(0.36, 0.88, 2.65, 6));
    this.shrineHaloGeo = this.trackGeo(new THREE.TorusGeometry(0.86, 0.11, 8, 28));
    this.shrineCoreGeo = this.trackGeo(new THREE.OctahedronGeometry(0.34, 0));
    this.shrineBeamGeo = this.trackGeo(new THREE.CylinderGeometry(0.45, 0.92, 22, 20, 1, true));

    // 4. Build Sky Dome + Drifting Stylized Clouds + Distant Hyrule Mountains
    const skyBuild = this.createSkyDome();
    this.skyMesh = skyBuild.mesh;
    this.skyUniforms = skyBuild.uniforms;
    this.root.add(this.skyMesh);

    this.cloudUniforms = this.buildPainterlyClouds();
    this.root.add(this.cloudGroup);

    const vistaBuild = this.buildDistantMountainsAndMist();
    this.mountainUniforms = vistaBuild.mountainUniforms;
    this.mistSeaMat = vistaBuild.mistSeaMat;

    // 5. Build Rolling Meadow Terrain, Central Sun Dial Relief, & Outer Cliff Rim Stones
    this.buildTerrainAndPlaza();

    // 6. Build Wind-Rippling Instanced Grass & 3 Wildflower Species
    this.grassMesh = this.buildInstancedGrass();
    this.root.add(this.grassMesh);

    const flowers = this.buildWildflowers();
    this.silentPrincessMesh = flowers.silentPrincess;
    this.buttercupMesh = flowers.buttercup;
    this.poppyMesh = flowers.poppy;
    this.root.add(this.silentPrincessMesh, this.buttercupMesh, this.poppyMesh);

    // 7. Ruins & Interactive Shrines containers
    this.root.add(this.obstaclesGroup);
    this.root.add(this.shrinesGroup);

    // 8. Breakable Ancient Clay Pots
    const potsBuild = this.buildBreakablePotsPool();
    this.potMesh = potsBuild.potMesh;
    this.potShadowMesh = potsBuild.shadowMesh;
    this.root.add(this.potMesh, this.potShadowMesh);

    // 9. Floating Golden Pollen & Wind Leaf Motes
    this.moteMesh = this.buildFloatingMotes();
    this.root.add(this.moteMesh);
  }

  /**
   * Rebuilds weathered ancient ruins matching obstacle colliders and clears
   * grass/wildflowers within obstacle footprints so nothing clips through stone.
   */
  public syncObstacles(obstacles: ObstacleDef[]): void {
    const sig = obstacles
      .map((o) => `${o.id}:${o.kind}:${o.x.toFixed(2)}:${o.z.toFixed(2)}:${o.radius.toFixed(2)}`)
      .join('|');
    if (sig === this.lastObstacleKey) return;
    this.lastObstacleKey = sig;
    this.cachedObstacles = obstacles.slice();

    // Clear previous ruin instances cleanly (geometries & materials are shared)
    while (this.obstaclesGroup.children.length > 0) {
      const mesh = this.obstaclesGroup.children[0] as THREE.Mesh;
      mesh.geometry.dispose();
      this.obstaclesGroup.remove(mesh);
    }

    const rng = createSeededRandom(88421);
    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      const groundY = getTerrainHeight(obs.x, obs.z);
      const rot = rng() * Math.PI * 2;

      if (obs.kind === 'pillar') {
        this.obstaclesGroup.add(this.buildRuinedPillar(obs, groundY, rot, rng));
      } else if (obs.kind === 'ruin_arch') {
        this.obstaclesGroup.add(this.buildRuinedArch(obs, groundY, rot, rng));
      } else if (obs.kind === 'boulder') {
        this.obstaclesGroup.add(this.buildMossyBoulder(obs, groundY, rot, rng));
      } else if (obs.kind === 'shrine') {
        const foundation = new THREE.Mesh(this.shrineFoundationGeo, this.stoneMainMat);
        foundation.position.set(obs.x, groundY + 0.08, obs.z);
        foundation.scale.setScalar(Math.max(0.85, obs.radius / 1.5));
        foundation.receiveShadow = true;
        foundation.castShadow = true;
        this.obstaclesGroup.add(foundation);
      }
    }

    mergeStaticChildren(this.obstaclesGroup);
    // Re-apply foliage placement culling around obstacle footprints
    this.refreshFoliageMatrices();
  }

  public update(
    dt: number,
    elapsed: number,
    snapshot: WorldSnapshot,
    reducedMotion = false,
  ): void {
    const warmth = THREE.MathUtils.clamp(snapshot.sunWarmth || 0, 0, 1);
    const dusk = THREE.MathUtils.smoothstep(warmth, 0, 0.55);
    const climax = THREE.MathUtils.smoothstep(warmth, 0.55, 1);
    const animTime = reducedMotion ? 0 : elapsed;

    // Auto-sync obstacles if snapshot provides them and they haven't been synced yet
    if (snapshot.obstacles && snapshot.obstacles.length !== this.cachedObstacles.length) {
      this.syncObstacles(snapshot.obstacles);
    }

    // 1. Update Sun, Sky, Clouds, Mountains, and Atmospheric Fog with sunWarmth (0..1)
    const sunDir = this.tmpVec3
      .copy(this.noonSunDir)
      .lerp(this.sunsetSunDir, warmth)
      .normalize();

    this.skyUniforms.uZenith.value.copy(this.noonZenith).lerp(this.sunsetZenith, dusk).lerp(this.climaxZenith, climax);
    this.skyUniforms.uMidSky.value.copy(this.noonMidSky).lerp(this.sunsetMidSky, dusk).lerp(this.climaxMidSky, climax);
    this.skyUniforms.uHorizon.value.copy(this.noonHorizon).lerp(this.sunsetHorizon, dusk).lerp(this.climaxHorizon, climax);
    this.skyUniforms.uSunColor.value.copy(this.noonSunCol).lerp(this.sunsetSunCol, dusk).lerp(this.climaxSun, climax);
    this.skyUniforms.uSunDir.value.copy(sunDir);
    this.skyUniforms.uWarmth.value = warmth;

    // Keep sky dome centered on player XZ so horizon stays infinitely vast
    const px = snapshot.player.x;
    const pz = snapshot.player.z;
    const py = getTerrainHeight(px, pz);
    this.skyMesh.position.set(px, 0, pz);

    // Update Fog & Scene fallback background
    this.fog.color.copy(this.noonFog).lerp(this.duskFog, dusk).lerp(this.climaxFog, climax);
    this.fog.near = THREE.MathUtils.lerp(20, 15, climax);
    this.fog.far = THREE.MathUtils.lerp(110, 75, climax);
    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.fog.color);
    }

    // Update Directional Sun Light & Crisp Shadow Frustum following Player (texel-snapped)
    this.sunLight.color.copy(this.noonSunCol).lerp(this.sunsetSunCol, dusk).lerp(this.climaxKey, climax);
    this.sunLight.intensity = THREE.MathUtils.lerp(2.65, 2.0, warmth);
    const snapStep = 0.5;
    const targetX = Math.round(px / snapStep) * snapStep;
    const targetZ = Math.round(pz / snapStep) * snapStep;
    this.sunLight.target.position.set(targetX, py, targetZ);
    this.sunLight.position.set(
      targetX + sunDir.x * 38,
      py + sunDir.y * 38,
      targetZ + sunDir.z * 38,
    );
    this.sunLight.target.updateMatrixWorld();

    this.hemiLight.color.copy(this.noonHemiSky).lerp(this.sunsetHemiSky, warmth);
    this.hemiLight.groundColor.copy(this.noonHemiGround).lerp(this.sunsetHemiGround, warmth);
    this.hemiLight.intensity = THREE.MathUtils.lerp(1.38, 1.24, warmth);

    // Update Painterly Clouds
    this.cloudUniforms.uTopColor.value
      .setHex(0xffffff)
      .lerp(this.tmpColorA.setHex(0xffd99e), warmth);
    this.cloudUniforms.uBellyColor.value
      .setHex(0x96c2e4)
      .lerp(this.tmpColorB.setHex(0x8f5e7e), warmth);
    this.cloudUniforms.uRimColor.value
      .setHex(0xfff6d6)
      .lerp(this.tmpColorA.setHex(0xffb057), warmth);
    this.cloudUniforms.uSunDir.value.copy(sunDir);
    this.cloudUniforms.uTime.value = animTime;
    if (!reducedMotion) {
      this.cloudGroup.rotation.y = animTime * 0.011;
    }

    // Update Distant Hyrule Mountain Ring & Valley Mist Sea
    this.mountainUniforms.uRockLit.value
      .setHex(0x7d9d98)
      .lerp(this.tmpColorA.setHex(0xb87c68), warmth);
    this.mountainUniforms.uRockShadow.value
      .setHex(0x4c6d82)
      .lerp(this.tmpColorB.setHex(0x4a3d66), warmth);
    this.mountainUniforms.uSnowColor.value
      .setHex(0xeef7fc)
      .lerp(this.tmpColorA.setHex(0xffd2a6), warmth);
    this.mountainUniforms.uHazeColor.value.copy(this.fog.color);
    this.mountainUniforms.uSunDir.value.copy(sunDir);

    this.mistSeaMat.uniforms.uMistColor.value.copy(this.fog.color);
    this.mistSeaMat.uniforms.uTime.value = animTime;

    // 2. Update Wind-Rippling Grass & Wildflowers
    this.windUniforms.uTime.value = animTime;
    this.windUniforms.uSunWarmth.value = warmth;
    this.windUniforms.uWindStrength.value = reducedMotion
      ? 0.0
      : 1.0 + Math.sin(animTime * 0.45) * 0.25;
    this.windUniforms.uPlayerPos.value.set(px, py, pz);

    // Subtle Sun-Dial centerpiece pulse
    this.centerSunDialRuneMat.emissiveIntensity =
      1.95 + (reducedMotion ? 0 : Math.sin(animTime * 2.2) * 0.15);

    // 3. Sync & Animate 3 Interactive Ancient Shrine Obelisks
    this.updateShrines(dt, animTime, snapshot.shrines, reducedMotion);

    // 4. Sync Breakable Ancient Clay Pots
    this.updatePots(animTime, snapshot.pots);

    // 5. Update Floating Golden Pollen & Wind Leaf Motes
    this.updateFloatingMotes(animTime, px, pz, reducedMotion, climax);
  }

  public dispose(): void {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
    });
    for (const mesh of this.obstaclesGroup.children) (mesh as THREE.Mesh).geometry.dispose();
    this.sunLight.shadow.map?.dispose();
    this.scene.remove(this.root);
    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
    this.shrineVisuals.clear();
  }

  // ============================================================================
  // Private Builders
  // ============================================================================

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.ownedMaterials.push(mat);
    return mat;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.ownedTextures.push(tex);
    return tex;
  }

  private createSkyDome() {
    const uniforms = {
      uZenith: { value: this.noonZenith.clone() },
      uMidSky: { value: this.noonMidSky.clone() },
      uHorizon: { value: this.noonHorizon.clone() },
      uSunColor: { value: this.noonSunCol.clone() },
      uSunDir: { value: this.noonSunDir.clone() },
      uWarmth: { value: 0 },
    };

    const geo = this.trackGeo(new THREE.SphereGeometry(155, 36, 24));
    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: true,
        fog: false,
        uniforms,
        vertexShader: /* glsl */ `
          varying vec3 vWorldDir;
          void main() {
            vWorldDir = normalize(position + vec3(1e-5));
            vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            // Project just inside far clip plane so sky never clips regardless of camera.far
            gl_Position = vec4(clipPos.xy, clipPos.w * 0.9996, clipPos.w);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vWorldDir;
          uniform vec3 uZenith;
          uniform vec3 uMidSky;
          uniform vec3 uHorizon;
          uniform vec3 uSunColor;
          uniform vec3 uSunDir;
          uniform float uWarmth;

          void main() {
            vec3 dir = normalize(vWorldDir + vec3(1e-5));
            vec3 sDir = normalize(uSunDir + vec3(1e-5));

            float up = clamp(dir.y, 0.0, 1.0);
            // Smooth 3-stop painterly sky dome gradient
            vec3 lowerBlend = mix(uHorizon, uMidSky, smoothstep(0.0, 0.28, up));
            vec3 skyCol = mix(lowerBlend, uZenith, pow(max(0.0001, smoothstep(0.18, 0.88, up)), 0.85));

            // Below-horizon soft warm mist bounce
            float below = clamp(-dir.y * 3.5, 0.0, 1.0);
            skyCol = mix(skyCol, uHorizon * 0.94, below);

            // Golden sun disc + atmospheric BotW solar corona
            float sunDot = clamp(dot(dir, sDir), 0.0, 1.0);
            float sunDisc = smoothstep(0.9965, 0.9992, sunDot);
            float sunInnerHalo = pow(max(0.0001, sunDot), 18.0) * (0.42 + uWarmth * 0.28);
            float sunWideGlow = pow(max(0.0001, sunDot), 3.2) * (0.18 + uWarmth * 0.26) * (1.0 - up * 0.55);

            skyCol += uSunColor * (sunDisc * 1.15 + sunInnerHalo + sunWideGlow);

            // Subtle painterly atmospheric horizon bands
            float wisp = sin(dir.y * 42.0 + dir.x * 6.0) * 0.5 + 0.5;
            float horizonMask = 1.0 - smoothstep(0.02, 0.32, abs(dir.y));
            skyCol += uSunColor * wisp * horizonMask * 0.035;

            gl_FragColor = vec4(skyCol / max(1.0, max(skyCol.r, max(skyCol.g, skyCol.b))), 1.0);
          }
        `,
      }),
    );

    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -1000;
    return { mesh, uniforms };
  }

  private buildPainterlyClouds() {
    const uniforms = {
      uTopColor: { value: new THREE.Color('#ffffff') },
      uBellyColor: { value: new THREE.Color('#96c2e4') },
      uRimColor: { value: new THREE.Color('#fff6d6') },
      uSunDir: { value: this.noonSunDir.clone() },
      uTime: { value: 0 },
    };

    const cloudMat = this.trackMat(
      new THREE.ShaderMaterial({
        uniforms,
        fog: false,
        depthWrite: true,
        vertexShader: /* glsl */ `
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          varying float vLocalY;
          void main() {
            vLocalY = position.y;
            vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
            vNormalW = normalize(mat3(modelMatrix * instanceMatrix) * normal + vec3(1e-5));
            vViewDir = normalize(cameraPosition - worldPos.xyz + vec3(1e-5));
            vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
            // Clamp excess clip depth smoothly so distant clouds never vanish behind tight camera.far
            float safeZ = min(clipPos.z, clipPos.w * 0.9988);
            gl_Position = vec4(clipPos.xy, safeZ, clipPos.w);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          varying float vLocalY;
          uniform vec3 uTopColor;
          uniform vec3 uBellyColor;
          uniform vec3 uRimColor;
          uniform vec3 uSunDir;

          void main() {
            vec3 n = normalize(vNormalW + vec3(1e-5));
            vec3 sDir = normalize(uSunDir + vec3(1e-5));
            vec3 vDir = normalize(vViewDir + vec3(1e-5));

            // Stylized 3-band BotW cel-cloud shading
            float ndl = dot(n, sDir) * 0.5 + 0.5;
            float upFactor = clamp(n.y * 0.55 + 0.5 + vLocalY * 0.12, 0.0, 1.0);
            float celBand = smoothstep(0.32, 0.48, ndl * 0.65 + upFactor * 0.35) * 0.6
                          + smoothstep(0.62, 0.76, ndl * 0.7 + upFactor * 0.3) * 0.4;

            vec3 col = mix(uBellyColor, uTopColor, celBand);

            // Silver-gold sunlit rim lining
            float fresnel = pow(max(0.0001, 1.0 - clamp(dot(n, vDir), 0.0, 1.0)), 2.4);
            float sunForward = pow(max(0.0001, clamp(dot(-vDir, sDir) * 0.5 + 0.5, 0.0, 1.0)), 2.0);
            col += uRimColor * fresnel * (0.28 + sunForward * 0.45);

            gl_FragColor = vec4(col / max(1.0, max(col.r, max(col.g, col.b))), 1.0);
          }
        `,
      }),
    );

    const puffGeo = this.trackGeo(new THREE.IcosahedronGeometry(1.0, 2));
    const rng = createSeededRandom(55123);
    const clusterCount = 14;

    const clouds = new THREE.InstancedMesh(puffGeo, cloudMat, clusterCount * 8);
    clouds.count = 0;
    clouds.renderOrder = -900;
    clouds.frustumCulled = false;
    this.cloudGroup.add(clouds);
    const cluster = new THREE.Object3D();
    const puff = new THREE.Object3D();
    const transform = new THREE.Matrix4();
    for (let c = 0; c < clusterCount; c++) {
      const angle = (c / clusterCount) * Math.PI * 2 + (rng() - 0.5) * 0.26;
      const dist = 82 + rng() * 38;
      const y = 19 + rng() * 18;
      cluster.position.set(Math.cos(angle) * dist, y, Math.sin(angle) * dist);
      cluster.lookAt(0, y * 0.8, 0);

      cluster.updateMatrix();
      const puffCount = 5 + Math.floor(rng() * 4);
      const baseSpan = 6.5 + rng() * 5.5;
      for (let p = 0; p < puffCount; p++) {
        const t = (p / (puffCount - 1)) * 2 - 1;
        const arch = (1 - t * t) * 2.8;
        puff.position.set(
          t * baseSpan,
          arch + (rng() - 0.35) * 1.3,
          (rng() - 0.5) * 2.6,
        );
        const sx = (3.4 + (1 - Math.abs(t)) * 2.6 + rng() * 1.4);
        const sy = sx * (0.54 + rng() * 0.18);
        const sz = sx * 0.65;
        puff.scale.set(sx, sy, sz);
        puff.updateMatrix();
        clouds.setMatrixAt(clouds.count++, transform.multiplyMatrices(cluster.matrix, puff.matrix));
      }
    }

    return uniforms;
  }

  private buildDistantMountainsAndMist() {
    const mountainUniforms = {
      uRockLit: { value: new THREE.Color('#7d9d98') },
      uRockShadow: { value: new THREE.Color('#4c6d82') },
      uSnowColor: { value: new THREE.Color('#eef7fc') },
      uHazeColor: { value: new THREE.Color('#c5dbe3') },
      uSunDir: { value: this.noonSunDir.clone() },
    };

    const mountainMaterial =
      this.trackMat(
        new THREE.ShaderMaterial({
          uniforms: mountainUniforms,
          fog: false,
          side: THREE.DoubleSide,
          vertexShader: /* glsl */ `
            varying vec3 vNormalW;
            varying float vHeight;
            attribute vec2 mountainLayer;
            varying float vHaze;
            void main() {
              vHeight = position.y;
              vHaze = mountainLayer.x;
              vec4 worldPos = modelMatrix * vec4(position, 1.0);
              vNormalW = normalize(mat3(modelMatrix) * normal + vec3(1e-5));
              vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
              float safeZ = min(clipPos.z, clipPos.w * mountainLayer.y);
              gl_Position = vec4(clipPos.xy, safeZ, clipPos.w);
            }
          `,
          fragmentShader: /* glsl */ `
            varying vec3 vNormalW;
            varying float vHeight;
            uniform vec3 uRockLit;
            uniform vec3 uRockShadow;
            uniform vec3 uSnowColor;
            uniform vec3 uHazeColor;
            uniform vec3 uSunDir;
            varying float vHaze;

            void main() {
              vec3 n = normalize(vNormalW + vec3(1e-5));
              vec3 sDir = normalize(uSunDir + vec3(1e-5));
              float ndl = dot(n, sDir) * 0.5 + 0.5;
              float band = smoothstep(0.42, 0.56, ndl);
              vec3 rock = mix(uRockShadow, uRockLit, band);

              // Alpine sunlit snow/limestone ridges on high peaks
              float snowMask = smoothstep(13.5, 21.0, vHeight) * smoothstep(0.2, 0.65, n.y + ndl * 0.35);
              rock = mix(rock, uSnowColor, snowMask * 0.78);

              // Atmospheric distance haze thicker near valley base, clearer at peaks
              float baseMist = 1.0 - smoothstep(-4.0, 14.0, vHeight);
              float haze = clamp(vHaze + baseMist * 0.42, 0.0, 0.94);
              vec3 finalCol = mix(rock, uHazeColor, haze);

              gl_FragColor = vec4(finalCol, 1.0);
            }
          `,
        }),
      );

    const inner = this.createMountainCrownGeometry(76, 128, -9.0, 14.5, 31337, false);
    const outer = this.createMountainCrownGeometry(114, 160, -11.0, 27.5, 99173, true);
    for (const geometry of [outer, inner]) {
      const count = geometry.attributes.position.count;
      const layer = new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2);
      for (let i = 0; i < count; i++) layer.setXY(i, geometry === inner ? 0.42 : 0.66, geometry === inner ? 0.9965 : 0.9978);
      geometry.setAttribute('mountainLayer', layer);
    }
    const mountains = new THREE.Mesh(this.trackGeo(mergeGeometries([outer, inner])!), mountainMaterial);
    outer.dispose();
    inner.dispose();
    mountains.frustumCulled = false;
    mountains.renderOrder = -820;
    this.root.add(mountains);

    // Sunlit Valley Cloud Sea surrounding the plateau cliff drop (radius 48..126m at y = -4.6m)
    const mistGeo = this.trackGeo(new THREE.RingGeometry(47.5, 126, 96, 4));
    mistGeo.rotateX(-Math.PI * 0.5);
    const mistSeaMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        fog: false,
        uniforms: {
          uMistColor: { value: new THREE.Color('#c5dbe3') },
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying float vRad;
          varying vec2 vWorldXZ;
          void main() {
            vRad = length(position.xz);
            vWorldXZ = position.xz;
            vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            float safeZ = min(clipPos.z, clipPos.w * 0.996);
            gl_Position = vec4(clipPos.xy, safeZ, clipPos.w);
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vRad;
          varying vec2 vWorldXZ;
          uniform vec3 uMistColor;
          uniform float uTime;
          void main() {
            float innerFade = smoothstep(48.0, 58.0, vRad);
            float outerFade = 1.0 - smoothstep(104.0, 126.0, vRad);
            float swirl = sin(vWorldXZ.x * 0.08 + uTime * 0.35) * cos(vWorldXZ.y * 0.07 - uTime * 0.25) * 0.12 + 0.88;
            float alpha = innerFade * outerFade * swirl * 0.78;
            gl_FragColor = vec4(uMistColor * 1.03, alpha);
          }
        `,
      }),
    );
    const mistMesh = new THREE.Mesh(mistGeo, mistSeaMat);
    mistMesh.position.y = -4.4;
    mistMesh.frustumCulled = false;
    mistMesh.renderOrder = -800;
    this.root.add(mistMesh);

    return { mountainUniforms, mistSeaMat };
  }

  private createMountainCrownGeometry(
    baseRadius: number,
    segsAround: number,
    baseY: number,
    maxPeakY: number,
    seed: number,
    grandPeaks: boolean,
  ): THREE.BufferGeometry {
    const rng = createSeededRandom(seed);
    const radialRows = 4;
    const positions: number[] = [];
    const indices: number[] = [];

    // Precompute ridge heights around 360 degrees (periodic!)
    const ridgeHeights: number[] = [];
    const ridgeRadii: number[] = [];
    const phase1 = rng() * Math.PI * 2;
    const phase2 = rng() * Math.PI * 2;
    const phase3 = rng() * Math.PI * 2;

    for (let i = 0; i <= segsAround; i++) {
      const u = (i % segsAround) / segsAround;
      const a = u * Math.PI * 2;

      let h =
        Math.sin(a * 5 + phase1) * 0.32 +
        Math.cos(a * 9 + phase2) * 0.24 +
        Math.abs(Math.sin(a * 14 + phase3)) * 0.28 +
        0.35;

      // Iconic Dueling Twin Peaks silhouette in the North-West / North vista!
      if (grandPeaks) {
        const twinCenter = -Math.PI * 0.58;
        const dTwin = Math.atan2(Math.sin(a - twinCenter), Math.cos(a - twinCenter));
        const leftPeak = Math.exp(-Math.pow((dTwin + 0.09) / 0.065, 2)) * 0.95;
        const rightPeak = Math.exp(-Math.pow((dTwin - 0.09) / 0.065, 2)) * 0.92;
        const canyonCleft = Math.exp(-Math.pow(dTwin / 0.028, 2)) * 0.72;
        h += Math.max(0, leftPeak + rightPeak - canyonCleft);

        // Distant volcano caldera silhouette in the North-East
        const calderaCenter = -Math.PI * 0.18;
        const dCaldera = Math.atan2(Math.sin(a - calderaCenter), Math.cos(a - calderaCenter));
        const volcano =
          Math.exp(-Math.pow(dCaldera / 0.18, 2)) * 0.85 -
          Math.exp(-Math.pow(dCaldera / 0.05, 2)) * 0.24;
        h += Math.max(0, volcano);
      }

      ridgeHeights.push(baseY + Math.max(0.12, h) * (maxPeakY - baseY));
      ridgeRadii.push(baseRadius + Math.sin(a * 7 + phase2) * 5.5);
    }

    // Row 0: inner foot, Row 1: mid-slope, Row 2: sharp peak crest, Row 3: outer back-slope
    for (let r = 0; r < radialRows; r++) {
      for (let i = 0; i <= segsAround; i++) {
        const u = (i % segsAround) / segsAround;
        const a = u * Math.PI * 2;
        const peakY = ridgeHeights[i];
        const crestR = ridgeRadii[i];

        let rad = crestR;
        let y = baseY;
        if (r === 0) {
          rad = crestR - 14.0;
          y = baseY;
        } else if (r === 1) {
          rad = crestR - 5.5;
          y = baseY + (peakY - baseY) * 0.58;
        } else if (r === 2) {
          rad = crestR;
          y = peakY;
        } else {
          rad = crestR + 12.0;
          y = baseY - 2.0;
        }
        positions.push(Math.cos(a) * rad, y, Math.sin(a) * rad);
      }
    }

    const stride = segsAround + 1;
    for (let r = 0; r < radialRows - 1; r++) {
      for (let i = 0; i < segsAround; i++) {
        const a = r * stride + i;
        const b = a + 1;
        const c = (r + 1) * stride + i;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildTerrainAndPlaza(): void {
    const terrainRadius = 64;
    const radialSegs = 76;
    const angularSegs = 128;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let ir = 0; ir <= radialSegs; ir++) {
      const vr = ir / radialSegs;
      // Concentrate radial resolution inside the playable plateau (0..49m)
      const r =
        vr <= 0.82
          ? (vr / 0.82) * 49.0
          : 49.0 + ((vr - 0.82) / 0.18) * (terrainRadius - 49.0);

      for (let ia = 0; ia <= angularSegs; ia++) {
        const ua = ia / angularSegs;
        const theta = ua * Math.PI * 2;
        const x = Math.cos(theta) * r;
        const z = Math.sin(theta) * r;

        let y: number;
        if (r <= 49.0) {
          y = getTerrainHeight(x, z);
        } else {
          // Craggy cliff bluff drop outside playable radius (49..64m)
          const edgeY = getTerrainHeight(Math.cos(theta) * 49.0, Math.sin(theta) * 49.0);
          const cliffT = (r - 49.0) / (terrainRadius - 49.0);
          const crag =
            Math.sin(theta * 19.0 + r * 0.4) * 0.38 +
            Math.cos(theta * 31.0 - r * 0.6) * 0.22;
          y = edgeY - Math.pow(cliffT, 1.45) * 8.5 + crag * Math.sin(cliffT * Math.PI);
        }

        positions.push(x, y, z);
        uvs.push(0.5 + x / (terrainRadius * 2), 0.5 + z / (terrainRadius * 2));
      }
    }

    const stride = angularSegs + 1;
    for (let ir = 0; ir < radialSegs; ir++) {
      for (let ia = 0; ia < angularSegs; ia++) {
        const a = ir * stride + ia;
        const b = a + 1;
        const c = (ir + 1) * stride + ia;
        const d = c + 1;
        // Three.js front-facing upward (+Y) winding
        indices.push(a, b, c, b, d, c);
      }
    }

    const terrainGeo = this.trackGeo(new THREE.BufferGeometry());
    terrainGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    terrainGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    terrainGeo.setIndex(indices);
    terrainGeo.computeVertexNormals();

    const meadowTex = this.trackTex(createMeadowTerrainTexture());
    const terrainMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffffff',
        map: meadowTex,
        soft: true,
        rimColor: '#fff1b8',
        rimStrength: 0.16,
        rimPower: 3.4,
      }),
    );

    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    terrainMesh.receiveShadow = true;
    terrainMesh.name = 'RollingMeadowTerrain';
    this.root.add(terrainMesh);

    // Central Ancient Sun Dial Mosaic low-relief gold & rune ring at (0, y0, 0)
    const originY = getTerrainHeight(0, 0);
    const dialGroup = new THREE.Group();
    dialGroup.position.set(0, originY + 0.014, 0);

    const outerGoldRingGeo = this.trackGeo(new THREE.RingGeometry(3.45, 3.68, 48));
    outerGoldRingGeo.rotateX(-Math.PI * 0.5);
    const outerGoldRing = new THREE.Mesh(outerGoldRingGeo, this.goldTrimMat);
    outerGoldRing.receiveShadow = true;
    dialGroup.add(outerGoldRing);

    const innerRuneRingGeo = this.trackGeo(new THREE.RingGeometry(1.42, 1.58, 36));
    innerRuneRingGeo.rotateX(-Math.PI * 0.5);
    const innerRuneRing = new THREE.Mesh(innerRuneRingGeo, this.centerSunDialRuneMat);
    dialGroup.add(innerRuneRing);

    const centerMedallionGeo = this.trackGeo(new THREE.CylinderGeometry(0.68, 0.78, 0.032, 16));
    const centerMedallion = new THREE.Mesh(centerMedallionGeo, this.goldTrimMat);
    centerMedallion.position.y = 0.01;
    centerMedallion.receiveShadow = true;
    dialGroup.add(centerMedallion);

    this.root.add(dialGroup);

    // Outer Cliff Rim Mossy Boundary Stones (natural plateau perimeter around ARENA_RADIUS)
    const rimCount = 44;
    const rimStoneMesh = new THREE.InstancedMesh(this.boulderGeo, this.stoneMainMat, rimCount);
    const rimMossMesh = new THREE.InstancedMesh(this.mossCapGeo, this.mossMat, rimCount);
    rimStoneMesh.castShadow = true;
    rimStoneMesh.receiveShadow = true;
    rimMossMesh.receiveShadow = true;

    const rng = createSeededRandom(61904);
    for (let i = 0; i < rimCount; i++) {
      const baseAngle = (i / rimCount) * Math.PI * 2 + (rng() - 0.5) * 0.06;
      const dist = ARENA_RADIUS + 1.55 + rng() * 1.35;
      const rx = Math.cos(baseAngle) * dist;
      const rz = Math.sin(baseAngle) * dist;
      const ry = getTerrainHeight(rx, rz);

      const sx = 1.05 + rng() * 0.95;
      const sy = 0.55 + rng() * 0.65;
      const sz = 0.85 + rng() * 0.75;

      this.dummyObj.position.set(rx, ry + sy * 0.25, rz);
      this.dummyObj.rotation.set(
        (rng() - 0.5) * 0.18,
        baseAngle + rng() * Math.PI,
        (rng() - 0.5) * 0.18,
      );
      this.dummyObj.scale.set(sx, sy, sz);
      this.dummyObj.updateMatrix();
      rimStoneMesh.setMatrixAt(i, this.dummyObj.matrix);

      this.dummyObj.position.set(rx, ry + sy * 0.62, rz);
      this.dummyObj.scale.set(sx * 0.92, sy * 0.45, sz * 0.92);
      this.dummyObj.updateMatrix();
      rimMossMesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    rimStoneMesh.instanceMatrix.needsUpdate = true;
    rimMossMesh.instanceMatrix.needsUpdate = true;
    this.root.add(rimStoneMesh, rimMossMesh);
  }

  private buildInstancedGrass(): THREE.InstancedMesh {
    const tuftGeo = this.trackGeo(this.createGrassTuftGeometry());
    const grassMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffffff',
        soft: true,
        side: THREE.DoubleSide,
        rimColor: '#fff2a6',
        rimStrength: 0.25,
        rimPower: 2.5,
      }),
    );

    grassMat.customProgramCacheKey = () => 'botw_wind_grass_tuft_v1';
    grassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.uniforms.uWindStrength = this.windUniforms.uWindStrength;
      shader.uniforms.uSunWarmth = this.windUniforms.uSunWarmth;
      shader.uniforms.uPlayerPos = this.windUniforms.uPlayerPos;
      shader.uniforms.uRimColor = { value: new THREE.Color('#fff2a6') };
      shader.uniforms.uRimStrength = { value: 0.25 };
      shader.uniforms.uRimPower = { value: 2.5 };

      shader.vertexShader =
        `
        uniform float uTime;
        uniform float uWindStrength;
        uniform vec3 uPlayerPos;
        varying float vGrassH;
        varying float vWindCrest;
        ` + shader.vertexShader;

      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        vGrassH = clamp(uv.y, 0.0, 1.0);
        float bendFactor = vGrassH * vGrassH;
        #ifdef USE_INSTANCING
          vec3 instWorld = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #else
          vec3 instWorld = vec3(0.0);
        #endif

        // Layered BotW rolling meadow wind gusts
        float waveA = sin(instWorld.x * 0.21 + instWorld.z * 0.15 + uTime * 2.35);
        float waveB = cos(instWorld.x * 0.09 - instWorld.z * 0.13 + uTime * 1.45);
        float gust = (waveA * 0.65 + waveB * 0.35) * uWindStrength;
        vWindCrest = clamp(gust * 0.5 + 0.5, 0.0, 1.0);

        transformed.x += (gust * 0.28 + 0.06 * uWindStrength) * bendFactor;
        transformed.z += (waveB * 0.18 * uWindStrength) * bendFactor;
        transformed.y -= abs(gust) * 0.05 * bendFactor;

        // Subtle interactive parting under the hero's boots
        vec2 toBlade = instWorld.xz - uPlayerPos.xz;
        float distSq = dot(toBlade, toBlade);
        if (distSq < 1.96 && distSq > 0.0001) {
          float dist = sqrt(distSq);
          vec2 pushDir = toBlade / dist;
          float pushAmt = (1.0 - dist / 1.4) * 0.42 * bendFactor;
          transformed.x += pushDir.x * pushAmt;
          transformed.z += pushDir.y * pushAmt;
          transformed.y -= pushAmt * 0.25;
        }
        `,
      );

      shader.fragmentShader =
        `
        uniform float uSunWarmth;
        uniform vec3 uRimColor;
        uniform float uRimStrength;
        uniform float uRimPower;
        varying float vGrassH;
        varying float vWindCrest;
        ` + shader.fragmentShader;

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        `
        // Root ambient occlusion + calm BotW sunlit olive-gold tip gradient
        float rootAo = mix(0.76, 1.04, smoothstep(0.0, 0.65, vGrassH));
        gl_FragColor.rgb *= rootAo;

        vec3 tipGold = mix(vec3(0.74, 0.72, 0.36), vec3(0.86, 0.56, 0.30), uSunWarmth);
        float tipMask = vGrassH * vGrassH * (0.16 + 0.22 * vWindCrest);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, tipGold, tipMask);

        vec3 botwViewDir = normalize(vViewPosition + vec3(1e-5));
        float botwNdotV = clamp(dot(normalize(normal + vec3(1e-5)), botwViewDir), 0.0, 1.0);
        float botwRim = pow(max(0.0001, 1.0 - botwNdotV), uRimPower) * uRimStrength;
        gl_FragColor.rgb += uRimColor * botwRim * vGrassH * 0.6;
        gl_FragColor.rgb = min(gl_FragColor.rgb, vec3(1.0));
        #include <dithering_fragment>
        `,
      );
    };

    const mesh = new THREE.InstancedMesh(tuftGeo, grassMat, GRASS_COUNT);
    mesh.castShadow = false;
    mesh.receiveShadow = true;

    const rng = createSeededRandom(12049);
    const grassColors = [
      new THREE.Color('#848842'),
      new THREE.Color('#929347'),
      new THREE.Color('#9f9a4b'),
      new THREE.Color('#7c833f'),
      new THREE.Color('#a39a50'),
    ];

    let placed = 0;
    let attempts = 0;
    while (placed < GRASS_COUNT && attempts < GRASS_COUNT * 4) {
      attempts++;
      const u = rng();
      const r = Math.sqrt(u) * (ARENA_RADIUS + 0.4);
      if (r < 10.4) continue; // Keep central Sun Dial Mosaic Plaza clear & readable!

      const theta = rng() * Math.PI * 2;
      // Lightly thin grass right along the 3 cardinal dirt trails
      const dNW = Math.abs(Math.atan2(Math.sin(theta + Math.PI * 0.75), Math.cos(theta + Math.PI * 0.75)));
      const dNE = Math.abs(Math.atan2(Math.sin(theta + Math.PI * 0.25), Math.cos(theta + Math.PI * 0.25)));
      const dS = Math.abs(Math.atan2(Math.sin(theta - Math.PI * 0.5), Math.cos(theta - Math.PI * 0.5)));
      if ((dNW < 0.075 || dNE < 0.075 || dS < 0.075) && r < 37 && rng() < 0.68) {
        continue;
      }

      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      const y = getTerrainHeight(x, z);

      this.grassSlots.push({
        x,
        y,
        z,
        rotY: rng() * Math.PI * 2,
        scaleXZ: 0.78 + rng() * 0.52,
        scaleY: 0.68 + rng() * 0.66,
        tiltX: (rng() - 0.5) * 0.14,
      });

      const baseCol = grassColors[placed % grassColors.length];
      this.tmpColorA.copy(baseCol).offsetHSL((rng() - 0.5) * 0.03, 0, (rng() - 0.5) * 0.05);
      mesh.setColorAt(placed, this.tmpColorA);
      placed++;
    }

    // Pad any remaining slots safely
    while (this.grassSlots.length < GRASS_COUNT) {
      const theta = rng() * Math.PI * 2;
      const r = 12 + rng() * 32;
      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      this.grassSlots.push({
        x,
        y: getTerrainHeight(x, z),
        z,
        rotY: rng() * Math.PI * 2,
        scaleXZ: 0.9,
        scaleY: 0.85,
        tiltX: 0,
      });
      mesh.setColorAt(this.grassSlots.length - 1, grassColors[0]);
    }

    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.applyGrassMatrices(mesh);
    return mesh;
  }

  private createGrassTuftGeometry(): THREE.BufferGeometry {
    // 3 curved, tapered grass blades arranged in a lush 3D tuft (24 triangles total)
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const bladeCount = 3;
    const segs = 3;

    for (let b = 0; b < bladeCount; b++) {
      const yaw = (b / bladeCount) * Math.PI * 2 + (b === 1 ? 0.35 : -0.2);
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const offsetR = 0.055;
      const bladeHeight = b === 0 ? 0.56 : b === 1 ? 0.46 : 0.41;
      const baseHalfW = 0.048;
      const curveOut = 0.14 + b * 0.025;

      const baseVertex = positions.length / 3;

      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const y = t * bladeHeight;
        const droop = t * t * curveOut;
        const halfW = baseHalfW * (1.0 - t * 0.92);

        const cx = cosY * (offsetR + droop);
        const cz = sinY * (offsetR + droop);
        const perpX = -sinY;
        const perpZ = cosY;

        positions.push(cx - perpX * halfW, y, cz - perpZ * halfW);
        positions.push(cx + perpX * halfW, y, cz + perpZ * halfW);

        const ny = 0.72;
        normals.push(cosY * 0.68, ny, sinY * 0.68);
        normals.push(cosY * 0.68, ny, sinY * 0.68);

        uvs.push(0, t);
        uvs.push(1, t);
      }

      for (let s = 0; s < segs; s++) {
        const row = baseVertex + s * 2;
        indices.push(row, row + 1, row + 2, row + 1, row + 3, row + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  private buildWildflowers() {
    const flowerGeo = this.trackGeo(this.createWildflowerGeometry());

    const makeWindFlowerMat = (
      color: string,
      emissive: string,
      emissiveIntensity: number,
      cacheId: string,
    ) => {
      const mat = this.trackMat(
        createBotwToonMaterial({
          color,
          emissive,
          emissiveIntensity,
          side: THREE.DoubleSide,
          rimColor: '#ffffff',
          rimStrength: 0.35,
          soft: true,
        }),
      );
      const baseCompile = mat.onBeforeCompile.bind(mat);
      mat.customProgramCacheKey = () => `botw_flower_${cacheId}`;
      mat.onBeforeCompile = (shader, renderer) => {
        baseCompile(shader, renderer);
        shader.uniforms.uTime = this.windUniforms.uTime;
        shader.uniforms.uWindStrength = this.windUniforms.uWindStrength;
        shader.vertexShader =
          `uniform float uTime;\nuniform float uWindStrength;\n` + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            vec3 flwWorld = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
          #else
            vec3 flwWorld = vec3(0.0);
          #endif
          float h = max(0.0, position.y);
          float sway = sin(flwWorld.x * 0.22 + flwWorld.z * 0.16 + uTime * 2.35) * uWindStrength;
          transformed.x += sway * 0.22 * h;
          transformed.z += cos(flwWorld.z * 0.18 + uTime * 1.65) * 0.14 * uWindStrength * h;
          `,
        );
      };
      return mat;
    };

    // Low-contrast BotW meadow blossoms so decor never competes with pickups or projectiles
    const silentPrincessMat = makeWindFlowerMat('#a9c2ba', '#3e7872', 0.08, 'silent_princess');
    const buttercupMat = makeWindFlowerMat('#c6ad58', '#5e4b16', 0.04, 'buttercup');
    const poppyMat = makeWindFlowerMat('#b5664b', '#4d1f14', 0.04, 'poppy');

    const silentPrincess = new THREE.InstancedMesh(
      flowerGeo,
      silentPrincessMat,
      SILENT_PRINCESS_COUNT,
    );
    const buttercup = new THREE.InstancedMesh(flowerGeo, buttercupMat, BUTTERCUP_COUNT);
    const poppy = new THREE.InstancedMesh(flowerGeo, poppyMat, POPPY_COUNT);

    const rng = createSeededRandom(30811);
    const populateFlowerCluster = (count: number, slots: FlowerSlot[], minScale: number, maxScale: number) => {
      let clusterX = 0;
      let clusterZ = 0;
      for (let i = 0; i < count; i++) {
        if (i % 7 === 0) {
          const ang = rng() * Math.PI * 2;
          const rad = 11.8 + rng() * (ARENA_RADIUS - 13.5);
          clusterX = Math.cos(ang) * rad;
          clusterZ = Math.sin(ang) * rad;
        }
        const x = clusterX + (rng() - 0.5) * 4.2;
        const z = clusterZ + (rng() - 0.5) * 4.2;
        const r = Math.hypot(x, z);
        const clampedScale = r > 10.6 && r < ARENA_RADIUS ? minScale + rng() * (maxScale - minScale) : 0;
        slots.push({
          x,
          y: getTerrainHeight(x, z),
          z,
          rotY: rng() * Math.PI * 2,
          scale: clampedScale,
        });
      }
    };

    populateFlowerCluster(SILENT_PRINCESS_COUNT, this.silentPrincessSlots, 0.65, 0.92);
    populateFlowerCluster(BUTTERCUP_COUNT, this.buttercupSlots, 0.58, 0.86);
    populateFlowerCluster(POPPY_COUNT, this.poppySlots, 0.62, 0.88);

    this.applyFlowerMatrices(silentPrincess, this.silentPrincessSlots);
    this.applyFlowerMatrices(buttercup, this.buttercupSlots);
    this.applyFlowerMatrices(poppy, this.poppySlots);

    return { silentPrincess, buttercup, poppy };
  }

  private createWildflowerGeometry(): THREE.BufferGeometry {
    // Slender stem + 5-petal star blossom cup facing skyward
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];

    const stemH = 0.34;
    // Thin vertical stem ribbon
    positions.push(-0.018, 0, 0, 0.018, 0, 0, -0.014, stemH, 0.02, 0.014, stemH, 0.02);
    normals.push(0, 0.4, 0.9, 0, 0.4, 0.9, 0, 0.4, 0.9, 0, 0.4, 0.9);
    indices.push(0, 1, 2, 1, 3, 2);

    // 5 cupped star petals around blossom center
    const centerIdx = positions.length / 3;
    positions.push(0, stemH + 0.01, 0.02);
    normals.push(0, 1, 0);

    const petals = 5;
    for (let p = 0; p < petals; p++) {
      const a = (p / petals) * Math.PI * 2;
      const aL = a - 0.36;
      const aR = a + 0.36;
      const innerR = 0.085;
      const tipR = 0.165;

      const idx0 = positions.length / 3;
      positions.push(
        Math.cos(aL) * innerR,
        stemH + 0.035,
        0.02 + Math.sin(aL) * innerR,
        Math.cos(aR) * innerR,
        stemH + 0.035,
        0.02 + Math.sin(aR) * innerR,
        Math.cos(a) * tipR,
        stemH + 0.065,
        0.02 + Math.sin(a) * tipR,
      );
      normals.push(0, 0.95, 0.1, 0, 0.95, 0.1, 0, 0.92, 0.15);

      indices.push(centerIdx, idx0 + 1, idx0);
      indices.push(idx0, idx0 + 1, idx0 + 2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setIndex(indices);
    return geo;
  }

  private isInsideObstacle(x: number, z: number, margin: number): boolean {
    for (let i = 0; i < this.cachedObstacles.length; i++) {
      const o = this.cachedObstacles[i];
      const dx = x - o.x;
      const dz = z - o.z;
      const r = o.radius + margin;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private applyGrassMatrices(mesh: THREE.InstancedMesh): void {
    for (let i = 0; i < this.grassSlots.length; i++) {
      const g = this.grassSlots[i];
      if (this.isInsideObstacle(g.x, g.z, 0.45)) {
        this.dummyObj.position.set(g.x, -20, g.z);
        this.dummyObj.scale.set(0, 0, 0);
      } else {
        this.dummyObj.position.set(g.x, g.y - 0.02, g.z);
        this.dummyObj.rotation.set(g.tiltX, g.rotY, 0);
        this.dummyObj.scale.set(g.scaleXZ, g.scaleY, g.scaleXZ);
      }
      this.dummyObj.updateMatrix();
      mesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private applyFlowerMatrices(mesh: THREE.InstancedMesh, slots: FlowerSlot[]): void {
    for (let i = 0; i < slots.length; i++) {
      const f = slots[i];
      if (f.scale <= 0 || this.isInsideObstacle(f.x, f.z, 0.55)) {
        this.dummyObj.position.set(f.x, -20, f.z);
        this.dummyObj.scale.set(0, 0, 0);
      } else {
        this.dummyObj.position.set(f.x, f.y - 0.01, f.z);
        this.dummyObj.rotation.set(0, f.rotY, 0);
        this.dummyObj.scale.setScalar(f.scale);
      }
      this.dummyObj.updateMatrix();
      mesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private refreshFoliageMatrices(): void {
    this.applyGrassMatrices(this.grassMesh);
    this.applyFlowerMatrices(this.silentPrincessMesh, this.silentPrincessSlots);
    this.applyFlowerMatrices(this.buttercupMesh, this.buttercupSlots);
    this.applyFlowerMatrices(this.poppyMesh, this.poppySlots);
  }

  // ============================================================================
  // Weathered Ancient Ruins Builders
  // ============================================================================

  private createBrokenDrumGeometry(radius: number, height: number): THREE.BufferGeometry {
    const geo = new THREE.CylinderGeometry(radius * 0.96, radius, height, 10, 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (y > 0) {
        // Diagonal weathered fracture plane across top of column
        const slant = (x * 0.42 + z * 0.25) * 0.55;
        pos.setY(i, y + slant);
      }
    }
    geo.computeVertexNormals();
    return geo;
  }

  private createSculptedRockGeometry(
    radius: number,
    heightScale: number,
    seed: number,
  ): THREE.BufferGeometry {
    const base = new THREE.IcosahedronGeometry(radius, 1);
    const rng = createSeededRandom(seed);
    const pos = base.attributes.position;

    // Group coincident vertices so displacements stay watertight
    const offsets = new Map<string, [number, number, number]>();
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const key = `${vx.toFixed(3)},${vy.toFixed(3)},${vz.toFixed(3)}`;
      let delta = offsets.get(key);
      if (!delta) {
        const s = 0.84 + rng() * 0.30;
        delta = [vx * s, vy * heightScale * (0.85 + rng() * 0.28), vz * s];
        // Flatten bottom slightly so boulders sit firmly in grass
        if (delta[1] < -radius * 0.35) delta[1] = -radius * 0.38;
        offsets.set(key, delta);
      }
      pos.setXYZ(i, delta[0], delta[1], delta[2]);
    }
    base.computeVertexNormals();
    return base;
  }

  private buildRuinedPillar(
    obs: ObstacleDef,
    groundY: number,
    rot: number,
    rng: () => number,
  ): THREE.Group {
    const group = new THREE.Group();
    group.position.set(obs.x, groundY, obs.z);
    group.rotation.y = rot;
    const scale = Math.max(0.8, obs.radius / 1.05);
    group.scale.setScalar(scale);

    // Octagonal plinth base
    const base = new THREE.Mesh(this.pillarBaseGeo, this.stoneDarkMat);
    base.position.y = 0.2;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);

    // Fluted limestone column shaft
    const hScale = 0.85 + rng() * 0.45;
    const shaft = new THREE.Mesh(this.pillarShaftGeo, this.stoneMainMat);
    shaft.scale.y = hScale;
    shaft.position.y = 0.4 + 1.375 * hScale;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    group.add(shaft);

    // Glowing carved turquoise Sheikah rune collar
    const runeBand = new THREE.Mesh(this.pillarRuneBandGeo, this.runeGlowMat);
    runeBand.position.y = 0.65 + 0.95 * hScale;
    group.add(runeBand);

    // Fractured upper drum + emerald moss cushion on top
    const topY = 0.4 + 2.75 * hScale;
    const brokenTop = new THREE.Mesh(this.pillarCapBrokenGeo, this.stoneMainMat);
    brokenTop.position.y = topY + 0.25;
    brokenTop.rotation.y = 0.6;
    brokenTop.castShadow = true;
    brokenTop.receiveShadow = true;
    group.add(brokenTop);

    const moss = new THREE.Mesh(this.mossCapGeo, this.mossMat);
    moss.position.set(0.08, topY + 0.56, -0.05);
    moss.scale.set(0.92, 0.65, 0.88);
    moss.receiveShadow = true;
    group.add(moss);

    // Fallen column drum rubble nestled in grass beside base
    const rubble = new THREE.Mesh(this.pillarCapBrokenGeo, this.stoneMainMat);
    rubble.position.set(0.88, 0.22, 0.32);
    rubble.rotation.set(Math.PI * 0.44, 0.5, 0.3);
    rubble.scale.setScalar(0.62);
    rubble.castShadow = true;
    rubble.receiveShadow = true;
    group.add(rubble);

    return group;
  }

  private buildRuinedArch(
    obs: ObstacleDef,
    groundY: number,
    rot: number,
    rng: () => number,
  ): THREE.Group {
    const group = new THREE.Group();
    group.position.set(obs.x, groundY, obs.z);
    group.rotation.y = rot;
    const scale = Math.max(0.78, obs.radius / 1.55);
    group.scale.setScalar(scale);

    const span = 1.02;
    for (const side of [-1, 1]) {
      const base = new THREE.Mesh(this.pillarBaseGeo, this.stoneDarkMat);
      base.position.set(side * span, 0.18, 0);
      base.scale.setScalar(0.82);
      base.castShadow = true;
      base.receiveShadow = true;
      group.add(base);

      const col = new THREE.Mesh(this.pillarShaftGeo, this.stoneMainMat);
      col.position.set(side * span, 1.55, 0);
      col.scale.set(0.78, 0.92, 0.78);
      col.castShadow = true;
      col.receiveShadow = true;
      group.add(col);
    }

    // Spanning weathered stone architrave lintel
    const lintel = new THREE.Mesh(this.archBeamGeo, this.stoneMainMat);
    lintel.position.set(0, 2.95, 0);
    lintel.rotation.z = (rng() - 0.5) * 0.05;
    lintel.castShadow = true;
    lintel.receiveShadow = true;
    group.add(lintel);

    // Burnished gold & turquoise keystone emblem
    const keystone = new THREE.Mesh(this.shrineCoreGeo, this.goldTrimMat);
    keystone.position.set(0, 2.95, 0.46);
    keystone.scale.set(0.85, 1.1, 0.45);
    group.add(keystone);

    // Lush emerald moss drape across arch lintel
    const mossDrape = new THREE.Mesh(this.mossCapGeo, this.mossMat);
    mossDrape.position.set(-0.35, 3.28, 0.04);
    mossDrape.scale.set(1.55, 0.55, 0.95);
    mossDrape.receiveShadow = true;
    group.add(mossDrape);

    return group;
  }

  private buildMossyBoulder(
    obs: ObstacleDef,
    groundY: number,
    rot: number,
    rng: () => number,
  ): THREE.Group {
    const group = new THREE.Group();
    group.position.set(obs.x, groundY, obs.z);
    group.rotation.y = rot;
    const r = Math.max(0.75, obs.radius);

    const mainRock = new THREE.Mesh(this.boulderGeo, this.stoneMainMat);
    mainRock.position.y = r * 0.42;
    mainRock.scale.set(r * 1.08, r * (0.78 + rng() * 0.25), r * 0.96);
    mainRock.castShadow = true;
    mainRock.receiveShadow = true;
    group.add(mainRock);

    const mossBlanket = new THREE.Mesh(this.mossCapGeo, this.mossMat);
    mossBlanket.position.set(0, r * 0.86, 0);
    mossBlanket.scale.set(r * 1.05, r * 0.55, r * 0.94);
    mossBlanket.receiveShadow = true;
    group.add(mossBlanket);

    const sideStone = new THREE.Mesh(this.boulderGeo, this.stoneDarkMat);
    sideStone.position.set(r * 0.68, r * 0.22, r * 0.34);
    sideStone.scale.setScalar(r * 0.48);
    sideStone.rotation.y = 1.4;
    sideStone.castShadow = true;
    sideStone.receiveShadow = true;
    group.add(sideStone);

    return group;
  }

  // ============================================================================
  // Interactive Ancient Shrine Obelisks (3 Cardinal Shrines)
  // ============================================================================

  private getOrCreateShrineVisual(shrine: ShrineState): ShrineVisual {
    const existing = this.shrineVisuals.get(shrine.id);
    if (existing) return existing;

    const group = new THREE.Group();
    const groundY = getTerrainHeight(shrine.x, shrine.z);
    group.position.set(shrine.x, groundY, shrine.z);

    // Per-shrine rune material so each shrine reflects its own dormant/active/charging/completed color
    const runeStripMat = this.trackMat(
      createBotwToonMaterial({
        color: '#d3fcff',
        emissive: '#00c8ff',
        emissiveIntensity: 1.2,
        rimColor: '#ffffff',
        rimStrength: 0.45,
      }),
    );

    // Tiered Zonai/Sheikah stone pedestal
    const pedestal = new THREE.Mesh(this.shrinePedestalGeo, this.shrineStoneMat);
    pedestal.position.y = 0.58;
    pedestal.castShadow = true;
    pedestal.receiveShadow = true;
    group.add(pedestal);

    // Gold bezel collar
    const collarGeo = this.trackGeo(new THREE.CylinderGeometry(1.12, 1.16, 0.14, 8));
    const collar = new THREE.Mesh(collarGeo, this.goldTrimMat);
    collar.position.y = 1.14;
    group.add(collar);

    // Tapered carved obelisk spire
    const spire = new THREE.Mesh(this.shrineSpireGeo, this.shrineStoneMat);
    spire.position.y = 2.45;
    spire.castShadow = true;
    spire.receiveShadow = true;
    group.add(spire);

    // 4 inlaid vertical glowing rune conduits up the obelisk sides
    const conduitGeo = this.trackGeo(new THREE.BoxGeometry(0.11, 2.25, 0.14));
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const conduit = new THREE.Mesh(conduitGeo, runeStripMat);
      conduit.position.set(Math.cos(a) * 0.56, 2.32, Math.sin(a) * 0.56);
      conduit.rotation.y = -a;
      conduit.rotation.x = Math.cos(a) === 0 ? (Math.sin(a) > 0 ? -0.18 : 0.18) : 0;
      conduit.rotation.z = Math.sin(a) === 0 ? (Math.cos(a) > 0 ? 0.18 : -0.18) : 0;
      group.add(conduit);
    }

    mergeStaticChildren(group);
    for (const mesh of group.children) this.trackGeo((mesh as THREE.Mesh).geometry);

    // Levitating rotating stone/gold ring halo + central crystal core above apex
    const haloRing = new THREE.Mesh(this.shrineHaloGeo, runeStripMat);
    haloRing.position.y = 4.25;
    haloRing.castShadow = true;
    group.add(haloRing);

    const coreCrystal = new THREE.Mesh(this.shrineCoreGeo, runeStripMat);
    coreCrystal.position.y = 4.25;
    group.add(coreCrystal);

    // Animated Ground Progress Rune Ring (polar cupped disc hugging rolling hills)
    const groundRingGeo = this.trackGeo(this.createCuppedDiscGeometry(1.0, 64));
    const groundRingMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color('#4ce8d6') },
          uAccentColor: { value: new THREE.Color('#ffe484') },
          uProgress: { value: 0 },
          uTime: { value: 0 },
          uIntensity: { value: 0.8 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vPolarUv;
          varying vec2 vLocalXZ;
          void main() {
            vPolarUv = uv;
            vLocalXZ = position.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vPolarUv;
          varying vec2 vLocalXZ;
          uniform vec3 uColor;
          uniform vec3 uAccentColor;
          uniform float uProgress;
          uniform float uTime;
          uniform float uIntensity;

          void main() {
            float r = length(vLocalXZ);
            if (r > 1.0 || r < 0.18) discard;

            float ang = atan(vLocalXZ.x, -vLocalXZ.y); // -PI..PI, 0 at North (-Z)
            float normAng = fract((ang + 3.14159265) / 6.2831853);

            // Outer Sheikah boundary ring + inner rune ring
            float outerLine = 1.0 - smoothstep(0.008, 0.045, abs(r - 0.95));
            float innerLine = 1.0 - smoothstep(0.008, 0.035, abs(r - 0.80));

            // 16 rotating ancient glyph ticks between 0.82..0.93
            float tickWave = abs(sin((normAng * 16.0 + uTime * 0.12) * 3.14159265));
            float ticks = smoothstep(0.82, 0.95, tickWave) * step(0.81, r) * step(r, 0.93);

            // Charge progress arc (fills 0..1 clockwise!)
            float progMask = step(normAng, clamp(uProgress, 0.0, 1.0));
            float progBand = (1.0 - smoothstep(0.012, 0.065, abs(r - 0.875))) * progMask;

            // Gentle inward ripple when active/charging
            float ripple = (1.0 - smoothstep(0.0, 0.05, abs(fract(r * 2.5 + uTime * 0.55) - 0.5))) * 0.22 * (1.0 - r);

            vec3 baseGlow = mix(uColor, uAccentColor, progBand * 0.72);
            float alpha = (outerLine * 0.72 + innerLine * 0.42 + ticks * 0.48 + progBand * 0.95 + ripple) * uIntensity;
            gl_FragColor = vec4(baseGlow, clamp(alpha, 0.0, 1.0));
          }
        `,
      }),
    );

    const groundRingMesh = new THREE.Mesh(groundRingGeo, groundRingMat);
    groundRingMesh.position.y = 0.06;
    groundRingMesh.scale.set(shrine.radius, 1, shrine.radius);
    groundRingMesh.renderOrder = 2;
    group.add(groundRingMesh);

    // Vertical Beam of Ancient Light (visible when 'active' or 'charging')
    const beamMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color('#4ce8d6') },
          uTime: { value: 0 },
          uOpacity: { value: 0.45 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vNormalV = normalize(normalMatrix * normal + vec3(1e-5));
            vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          uniform vec3 uColor;
          uniform float uTime;
          uniform float uOpacity;

          void main() {
            float edgeSoft = pow(max(0.0001, abs(dot(normalize(vNormalV + vec3(1e-5)), normalize(vViewDir + vec3(1e-5))))), 1.45);
            float vFade = smoothstep(0.0, 0.14, vUv.y) * pow(max(0.0001, 1.0 - vUv.y), 1.35);
            float streak = 0.78 + 0.22 * sin(vUv.x * 37.699 + uTime * 3.2 - vUv.y * 8.0);
            float alpha = edgeSoft * vFade * streak * uOpacity;
            gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 1.0));
          }
        `,
      }),
    );

    const beamMesh = new THREE.Mesh(this.shrineBeamGeo, beamMat);
    beamMesh.position.y = 12.2;
    beamMesh.renderOrder = 3;
    group.add(beamMesh);

    this.shrinesGroup.add(group);

    const visual: ShrineVisual = {
      id: shrine.id,
      group,
      haloRing,
      coreCrystal,
      runeStripMat,
      groundRingMesh,
      groundRingMat,
      beamMesh,
      beamMat,
      lastRadius: shrine.radius,
    };
    this.shrineVisuals.set(shrine.id, visual);
    return visual;
  }

  private createCuppedDiscGeometry(radius: number, segs: number): THREE.BufferGeometry {
    const positions: number[] = [0, 0.04, 0];
    const uvs: number[] = [0.5, 0.5];
    const indices: number[] = [];
    const rings = 4;

    for (let ir = 1; ir <= rings; ir++) {
      const vr = ir / rings;
      const r = radius * vr;
      // Gentle upward lift toward rim prevents terrain slope clipping
      const y = 0.03 + vr * vr * 0.12;
      for (let ia = 0; ia <= segs; ia++) {
        const ua = ia / segs;
        const a = ua * Math.PI * 2;
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        positions.push(x, y, z);
        uvs.push(ua, vr);
      }
    }

    const stride = segs + 1;
    // Center fan
    for (let ia = 0; ia < segs; ia++) {
      indices.push(0, 1 + ia + 1, 1 + ia);
    }
    // Outer rings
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
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private updateShrines(
    dt: number,
    animTime: number,
    shrines: ShrineState[],
    reducedMotion: boolean,
  ): void {
    for (let i = 0; i < shrines.length; i++) {
      const s = shrines[i];
      const vis = this.getOrCreateShrineVisual(s);
      const groundY = getTerrainHeight(s.x, s.z);
      vis.group.position.set(s.x, groundY, s.z);

      if (Math.abs(vis.lastRadius - s.radius) > 0.01) {
        vis.groundRingMesh.scale.set(s.radius, 1, s.radius);
        vis.lastRadius = s.radius;
      }

      const prog = THREE.MathUtils.clamp(s.progress, 0, 1);

      let mainHex = 0x4ce8d6;
      let accentHex = 0xffe484;
      let ringIntensity = 0.65;
      let beamOpacity = 0.0;
      let spinRate = 0.65;

      if (s.status === 'dormant') {
        mainHex = 0xe09843;
        accentHex = 0xffd27d;
        ringIntensity = 0.28;
        beamOpacity = 0.0;
        spinRate = 0.35;
      } else if (s.status === 'active') {
        mainHex = 0x00c8ff;
        accentHex = 0xd3fcff;
        ringIntensity = 0.82;
        beamOpacity = 0.36 + (reducedMotion ? 0 : Math.sin(animTime * 2.5 + i) * 0.06);
        spinRate = 1.05;
      } else if (s.status === 'charging') {
        mainHex = 0x48daff;
        accentHex = 0xffe26a;
        ringIntensity = 1.05 + prog * 0.35;
        beamOpacity = 0.52 + prog * 0.38;
        spinRate = 1.8 + prog * 2.6;
      } else if (s.status === 'completed') {
        mainHex = 0x8df5a6;
        accentHex = 0xffe999;
        ringIntensity = 0.42;
        beamOpacity = 0.08;
        spinRate = 0.55;
      }

      const active = s.status === 'active' || s.status === 'charging';
      vis.runeStripMat.color.setHex(active ? 0xd3fcff : mainHex);
      vis.runeStripMat.emissive.setHex(mainHex);
      vis.runeStripMat.emissiveIntensity =
        active ? 2.2 + prog * 0.4 : 0.75;

      // Levitating rotating stone halo & Spirit Core
      const bob = reducedMotion ? 0 : Math.sin(animTime * 2.1 + i * 1.7) * 0.14;
      const chargeLift = s.status === 'charging' ? prog * 0.42 : 0;
      vis.haloRing.position.y = 4.22 + bob + chargeLift;
      vis.coreCrystal.position.y = 4.22 + bob * 1.15 + chargeLift;

      if (!reducedMotion) {
        vis.haloRing.rotation.y += dt * spinRate;
        vis.haloRing.rotation.x = Math.sin(animTime * 1.3 + i) * 0.42 + 0.35;
        vis.coreCrystal.rotation.y -= dt * (spinRate * 1.4);
        vis.coreCrystal.rotation.z = Math.cos(animTime * 1.7 + i) * 0.25;
      } else {
        vis.haloRing.rotation.set(0.35, i * 0.8, 0);
      }

      // Ground progress rune circle
      vis.groundRingMat.uniforms.uColor.value.setHex(mainHex).multiplyScalar(active ? 2.6 : 1);
      vis.groundRingMat.uniforms.uAccentColor.value.setHex(accentHex).multiplyScalar(active ? 2 : 1);
      vis.groundRingMat.uniforms.uProgress.value = s.status === 'completed' ? 1.0 : prog;
      vis.groundRingMat.uniforms.uTime.value = animTime;
      vis.groundRingMat.uniforms.uIntensity.value = ringIntensity;

      // Vertical Ancient Light Beam
      vis.beamMesh.visible = beamOpacity > 0.01;
      if (vis.beamMesh.visible) {
        vis.beamMat.uniforms.uColor.value.setHex(s.status === 'charging' && prog > 0.65 ? accentHex : mainHex);
        vis.beamMat.uniforms.uTime.value = animTime;
        vis.beamMat.uniforms.uOpacity.value = beamOpacity;
        const beamWidthScale = s.status === 'charging' ? 1.0 + prog * 0.45 : 1.0;
        vis.beamMesh.scale.set(beamWidthScale, 1, beamWidthScale);
      }
    }
  }

  // ============================================================================
  // Breakable Ancient Clay Pots (Terracotta Lathed Amphorae)
  // ============================================================================

  private buildBreakablePotsPool() {
    // Classic Hylian terracotta amphora profile via LatheGeometry
    const profile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.24, 0.0),
      new THREE.Vector2(0.39, 0.16),
      new THREE.Vector2(0.45, 0.38),
      new THREE.Vector2(0.41, 0.58),
      new THREE.Vector2(0.24, 0.74),
      new THREE.Vector2(0.22, 0.84),
      new THREE.Vector2(0.31, 0.92),
      new THREE.Vector2(0.26, 0.95),
      new THREE.Vector2(0.18, 0.82),
    ];
    const potGeo = this.trackGeo(new THREE.LatheGeometry(profile, 14));
    const potTex = this.trackTex(createPotTerracottaTexture());
    const potMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffffff',
        map: potTex,
        rimColor: '#ffe9b5',
        rimStrength: 0.36,
        rimPower: 2.5,
      }),
    );

    const potMesh = new THREE.InstancedMesh(potGeo, potMat, MAX_POTS);
    potMesh.castShadow = true;
    potMesh.receiveShadow = true;
    potMesh.frustumCulled = false;

    const shadowGeo = this.trackGeo(new THREE.PlaneGeometry(1.15, 1.15));
    shadowGeo.rotateX(-Math.PI * 0.5);
    const shadowMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: getSharedContactShadowTexture(),
        transparent: true,
        depthWrite: false,
      }),
    );
    const shadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, MAX_POTS);
    shadowMesh.frustumCulled = false;
    shadowMesh.renderOrder = 1;

    // Initialize hidden
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.updateMatrix();
    for (let i = 0; i < MAX_POTS; i++) {
      potMesh.setMatrixAt(i, this.dummyObj.matrix);
      shadowMesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    potMesh.instanceMatrix.needsUpdate = true;
    shadowMesh.instanceMatrix.needsUpdate = true;

    return { potMesh, shadowMesh };
  }

  private updatePots(animTime: number, pots: BreakablePotState[]): void {
    const count = Math.min(pots.length, MAX_POTS);
    let active = 0;
    for (let i = 0; i < count; i++) {
      if (!pots[i].broken) {
        const p = pots[i];
        const y = getTerrainHeight(p.x, p.z);
        const seedRot = (p.id * 1.61803) % (Math.PI * 2);
        const seedTilt = ((p.id % 5) - 2) * 0.025;
        // Subtle wobble if cracked/damaged
        const wobble = p.hp < 2 ? Math.sin(animTime * 18 + p.id) * 0.03 : 0;

        this.dummyObj.position.set(p.x, y, p.z);
        this.dummyObj.rotation.set(seedTilt + wobble, seedRot, -seedTilt);
        this.dummyObj.scale.setScalar(0.96 + (p.id % 3) * 0.06);
        this.dummyObj.updateMatrix();
        this.potMesh.setMatrixAt(active, this.dummyObj.matrix);

        this.dummyObj.position.set(p.x, y + 0.025, p.z);
        this.dummyObj.rotation.set(0, 0, 0);
        this.dummyObj.scale.setScalar(1.0);
        this.dummyObj.updateMatrix();
        this.potShadowMesh.setMatrixAt(active, this.dummyObj.matrix);
        active++;
      }
    }
    this.potMesh.count = this.potShadowMesh.count = active;
    this.potMesh.instanceMatrix.needsUpdate = true;
    this.potShadowMesh.instanceMatrix.needsUpdate = true;
  }

  // ============================================================================
  // Ambient Floating Golden Pollen & Wind Leaf Motes
  // ============================================================================

  private buildFloatingMotes(): THREE.InstancedMesh {
    // Tapered leaf/diamond mote geometry
    const moteGeo = this.trackGeo(new THREE.OctahedronGeometry(0.065, 0));
    moteGeo.scale(1.45, 0.55, 0.85);

    const moteMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      }),
    );

    const mesh = new THREE.InstancedMesh(moteGeo, moteMat, MOTE_COUNT);
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;

    const rng = createSeededRandom(77219);
    const goldPollen = new THREE.Color('#ded3a2');
    const warmSpark = new THREE.Color('#ccb984');
    const windLeaf = new THREE.Color('#8e9654');

    for (let i = 0; i < MOTE_COUNT; i++) {
      const isLeaf = i % 4 === 0;
      this.moteSlots.push({
        ox: (rng() - 0.5) * 38,
        oy: 0.55 + rng() * 3.8,
        oz: (rng() - 0.5) * 38,
        speedX: 1.15 + rng() * 1.35,
        speedZ: 0.35 + (rng() - 0.5) * 0.65,
        bobFreq: 1.2 + rng() * 1.6,
        bobPhase: rng() * Math.PI * 2,
        scale: isLeaf ? 1.15 + rng() * 0.55 : 0.65 + rng() * 0.55,
        isLeaf,
        dayColor: isLeaf ? windLeaf : i % 2 === 0 ? goldPollen : warmSpark,
      });

      mesh.setColorAt(
        i,
        isLeaf ? windLeaf : i % 2 === 0 ? goldPollen : warmSpark,
      );
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return mesh;
  }

  private updateFloatingMotes(
    animTime: number,
    playerX: number,
    playerZ: number,
    reducedMotion: boolean,
    ashMix: number,
  ): void {
    const recolor = ashMix !== this.lastAshMix;
    const span = 38;
    const halfSpan = span * 0.5;

    for (let i = 0; i < MOTE_COUNT; i++) {
      const m = this.moteSlots[i];
      const rawX = m.ox + animTime * m.speedX;
      const rawZ = m.oz + animTime * m.speedZ;

      // Wrap seamlessly in a 38x38m wind box centered around the player
      const wx =
        playerX + ((((rawX - playerX + halfSpan) % span) + span) % span) - halfSpan;
      const wz =
        playerZ + ((((rawZ - playerZ + halfSpan) % span) + span) % span) - halfSpan;
      const groundY = getTerrainHeight(wx, wz);
      const bob = reducedMotion ? 0 : Math.sin(animTime * m.bobFreq + m.bobPhase) * 0.32;

      const ember = i % 7 === 0;
      const rising = (m.oy + animTime * (ember ? 0.9 : 0.38)) % 4.6;
      this.dummyObj.position.set(wx, groundY + THREE.MathUtils.lerp(m.oy, rising, ashMix) + bob, wz);
      if (recolor) {
        this.tmpColorA.copy(m.dayColor).lerp(ember ? this.emberColor : this.ashColor, ashMix);
        this.moteMesh.setColorAt(i, this.tmpColorA);
      }
      if (m.isLeaf && !reducedMotion) {
        this.dummyObj.rotation.set(
          animTime * 1.8 + m.bobPhase,
          animTime * 1.3,
          Math.sin(animTime * 2.4 + m.bobPhase) * 0.6,
        );
      } else {
        this.dummyObj.rotation.set(0.3, m.bobPhase, 0.2);
      }
      this.dummyObj.scale.setScalar(m.scale * (1 + ashMix * 0.35));
      this.dummyObj.updateMatrix();
      this.moteMesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    if (recolor) {
      this.lastAshMix = ashMix;
      if (this.moteMesh.instanceColor) this.moteMesh.instanceColor.needsUpdate = true;
      (this.moteMesh.material as THREE.MeshBasicMaterial).opacity = 0.42 + ashMix * 0.49;
    }
    this.moteMesh.instanceMatrix.needsUpdate = true;
  }
}
