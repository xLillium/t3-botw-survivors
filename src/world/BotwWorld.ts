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
import { AmbientWildlife } from './AmbientWildlife';
import type { WorldWindState } from './WorldWind';
import { createSeededRandom } from '../utils/random';
import { createBotwToonMaterial, getBotwToonGradient } from '../utils/toonMaterial';
import {
  createMeadowTerrainTexture,
  createPotTerracottaTexture,
  createRuinsStoneTexture,
  MEADOW_TRAILS,
  meadowTrailAngle,
} from './WorldTextures';
import {
  MEADOW_CLOUD_SHADOW_GLSL,
  MEADOW_DIR_SHADOW_GLSL,
  MEADOW_NOISE_GLSL,
  MEADOW_SPRING_WIND_GLSL,
  PUSHER_COUNT,
  sampleDirtPathMask,
  sampleMeadowTone,
  samplePlazaMask,
  sampleWornPatchMask,
  type MeadowSharedUniforms,
} from './MeadowShaders';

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

interface DecorSite {
  sector: number;
  x: number;
  z: number;
  footprint: number;
  transform: THREE.Matrix4;
}

interface MoteSlot {
  ox: number;
  oy: number;
  oz: number;
  x: number;
  z: number;
  driftSpeed: number;
  bobFreq: number;
  bobPhase: number;
  scale: number;
  isLeaf: boolean;
  dayColor: THREE.Color;
}

const FOLIAGE_WIND = /* glsl */ `
  uniform float uTime, uWindStrength;
  uniform vec2 uWindDir;
  uniform vec4 uGustWave;
  float localGust(vec3 worldPos) {
    float d = (dot(worldPos.xz, uWindDir) - uGustWave.x) * uGustWave.y;
    float gust = uGustWave.z * exp(-d * d);
    return gust;
  }
  vec2 foliageBreeze(vec2 anchor, float gust) {
    float ripple = sin(dot(anchor,uWindDir)*.46 - uTime*1.65 + .42*sin(anchor.y*.31));
    return uWindDir * ((.16 + .17*ripple)*uWindStrength + .38*gust);
  }
  // Each plant has its own yaw and scale. Convert metres into its local basis.
  vec2 plantLocal(vec2 push) {
    vec2 x = instanceMatrix[0].xz, z = instanceMatrix[2].xz;
    return vec2(dot(push,x)/max(.001,dot(x,x)), dot(push,z)/max(.001,dot(z,z)));
  }
`;
const FOLIAGE_PARTING = /* glsl */ `
  uniform vec4 uPushers[16], uPusherBounds;
  uniform vec2 uWakeEnds[16];
  uniform int uPusherCount;
  vec3 plantParting(vec2 anchor) {
    vec3 strongest = vec3(0.);
    if (any(lessThan(anchor,uPusherBounds.xy)) || any(greaterThan(anchor,uPusherBounds.zw))) return strongest;
    for (int i=0; i<uPusherCount; i++) {
      vec4 p = uPushers[i];
      vec2 delta = anchor - p.xy, trail = uWakeEnds[i] - p.xy;
      float along = clamp(dot(delta,trail)/max(.0001,dot(trail,trail)),0.,1.);
      delta -= trail*along;
      float r2 = dot(delta,delta);
      if (r2 >= p.z*p.z) continue;
      float dist = sqrt(r2);
      float bend = (1.-smoothstep(.0,p.z,dist))*p.w*(1.-.78*along);
      if (bend > strongest.z) strongest = vec3(delta/max(.12,dist)*bend,bend);
    }
    return strongest;
  }
`;
const GRASS_COUNT = 9200;
const SHRINE_COUNT = 3;
const TAU = Math.PI * 2;

// Kit pieces have one material and one draw per batch, including all branches,
// stones or carved bands. Temporary construction geometries never reach the GPU.
function combine(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const triangles = parts.map(part => part.index ? part.toNonIndexed() : part);
  const merged = mergeGeometries(triangles)!;
  for (let i = 0; i < parts.length; i++) {
    if (triangles[i] !== parts[i]) triangles[i].dispose();
    parts[i].dispose();
  }
  return merged;
}

function paint(geo: THREE.BufferGeometry, base: string, light?: string): THREE.BufferGeometry {
  const dark = new THREE.Color(base);
  const sun = new THREE.Color(light ?? base);
  const tint = new THREE.Color();
  const normals = geo.attributes.normal;
  const colors = new THREE.Float32BufferAttribute(new Float32Array(normals.count * 3), 3);
  for (let i = 0; i < colors.count; i++) {
    const facing = normals.getY(i) * 0.79 - normals.getX(i) * 0.24 - normals.getZ(i) * 0.17;
    tint.copy(dark).lerp(sun, THREE.MathUtils.smoothstep(facing, -0.3, 0.85));
    colors.setXYZ(i, tint.r, tint.g, tint.b);
  }
  return geo.setAttribute('color', colors);
}

type Point3 = [number, number, number];

function limb(start: Point3, end: Point3, foot: number, tip: number, sides = 7) {
  const a = new THREE.Vector3(...start);
  const b = new THREE.Vector3(...end);
  const axis = b.clone().sub(a);
  const g = new THREE.CylinderGeometry(tip, foot, axis.length(), sides);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()));
  return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

// Two folded faces meeting along a raised midrib; a pointed silhouette with
// a sunlit and a shaded half even on a very small screen.
function leafSpray() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(
    [-1, 0, 0, .04, 0, 1, 1, 0, 0, .04, 0, -1, .12, .74, 0], 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, .5, .5, 1, 1, .5, .5, 0, .5, .5], 2));
  geo.setIndex([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]);
  geo.computeVertexNormals();
  return geo;
}

function turned(profile: number[][], sides: number, flutes = 0, depth = 0) {
  const geo = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides);
  if (flutes) {
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i);
      const inset = 1 - depth * (0.5 + 0.5 * Math.cos(Math.atan2(x, z) * flutes));
      p.setXYZ(i, x * inset, p.getY(i), z * inset);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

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
    uScroll: { value: THREE.Vector2 };
  };
  private readonly mountainUniforms: {
    uRockLit: { value: THREE.Color };
    uRockShadow: { value: THREE.Color };
    uSnowColor: { value: THREE.Color };
    uHazeColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
  };
  private readonly mistSeaMat: THREE.ShaderMaterial;

  // Foliage wind uniforms & shared meadow lighting/wind/parting uniforms
  private readonly windUniforms = {
    uTime: { value: 0 },
    uWindStrength: { value: 1.0 },
    uWindDir: { value: new THREE.Vector2(.8, .6) },
    uGustWave: { value: new THREE.Vector4() },
    uPushers: { value: Array.from({ length: PUSHER_COUNT }, () => new THREE.Vector4(0,0,1,0)) },
    uWakeEnds: { value: Array.from({ length: PUSHER_COUNT }, () => new THREE.Vector2()) },
    uPusherCount: { value: 0 },
    uPusherBounds: { value: new THREE.Vector4() },
  };

  private readonly cloudShadowStrength = new THREE.Uniform(1.0);
  private readonly meadowUniforms: MeadowSharedUniforms = {
    uTime: this.windUniforms.uTime,
    uWindStrength: this.windUniforms.uWindStrength,
    uWindDir: this.windUniforms.uWindDir,
    uWindScroll: { value: new THREE.Vector2(0, 0) },
    uGustWave: this.windUniforms.uGustWave,
    uSunDir: { value: new THREE.Vector3(-0.48, 0.72, -0.50).normalize() },
    uSunColor: { value: new THREE.Color('#FFF4CC') },
    uShadowColor: { value: new THREE.Color('#4d6c88') },
    uRimColor: { value: new THREE.Color('#fff0b3') },
    uCloudShadowStrength: this.cloudShadowStrength,
    uWarmth: { value: 0 },
    uClimax: { value: 0 },
    uPushers: this.windUniforms.uPushers,
    uWakeEnds: this.windUniforms.uWakeEnds,
    uPusherCount: this.windUniforms.uPusherCount,
    uPusherBounds: this.windUniforms.uPusherBounds,
  };
  private readonly noonShadowCol = new THREE.Color('#4d6c88');
  private readonly duskShadowCol = new THREE.Color('#5f5178');
  private readonly climaxShadowCol = new THREE.Color('#4a2838');
  private readonly noonRimCol = new THREE.Color('#fff0b3');
  private readonly duskRimCol = new THREE.Color('#ffd08a');
  private readonly climaxRimCol = new THREE.Color('#ff6e3a');
  private readonly fallbackWind: WorldWindState = {
    dirX: .8, dirZ: .6, angle: Math.atan2(.6,.8), baseStrength: .45, strength: .45,
    heroGust: 0, gustWaveFront: 0, gustWaveInvWidth: 0, gustWaveIntensity: 0,
    scrollX: 0, scrollZ: 0, reducedMotion: false,
  };
  private readonly enemyIds = new Int32Array(PUSHER_COUNT).fill(-1);
  private readonly nearest = new Int32Array(PUSHER_COUNT - 3);
  private readonly distances = new Float64Array(PUSHER_COUNT - 3);
  private readonly matched = new Uint8Array(PUSHER_COUNT);
  private readonly wildlife: AmbientWildlife;
  private readonly ruinPerches: THREE.Vector3[] = [];
  private lowQuality = false;

  private readonly grassMesh: THREE.InstancedMesh;
  private grassLimit = GRASS_COUNT;
  private fernLimit = 160;
  private availableFerns = 0;
  private availableGrass = 0;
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

  private readonly shrineCoreGeo: THREE.BufferGeometry;

  private readonly shrineTowers: THREE.InstancedMesh;
  private readonly shrineGlyphs: THREE.InstancedMesh;
  private readonly shrineBeams: THREE.InstancedMesh;
  private readonly shrineState = new THREE.InstancedBufferAttribute(new Float32Array(SHRINE_COUNT * 4), 4);
  private readonly shrineSites = new Float64Array(SHRINE_COUNT * 3).fill(NaN);
  private readonly oakSites: DecorSite[] = [];
  private readonly brackenSites: DecorSite[] = [];
  private readonly fenceSites: DecorSite[] = [];
  private readonly trees: THREE.InstancedMesh;
  private readonly crowns: THREE.InstancedMesh;
  private readonly ferns: THREE.InstancedMesh;
  private readonly fences: THREE.InstancedMesh;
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
        color: '#42696c',
        emissive: '#338a93',
        emissiveIntensity: 0.90,
        rimColor: '#ffffff',
        rimStrength: 0.4,
      }),
    );
    this.centerSunDialRuneMat = this.trackMat(
      createBotwToonMaterial({
        color: '#33666b',
        emissive: '#289aab',
        emissiveIntensity: 1.24,
        rimColor: '#7fa7a3',
        rimStrength: 0.04,
      }),
    );

    // Shared Ruin Geometries
    this.pillarShaftGeo = this.trackGeo(turned([[0, -1.375], [0.76, -1.375], [0.80, -1.30], [0.80, -1.19], [0.72, -1.13],
    [0.67, 1.12], [0.73, 1.18], [0.74, 1.28], [0.69, 1.375], [0, 1.375]], 64, 16, 0.09));
    this.pillarBaseGeo = this.trackGeo(turned([[0, -0.24], [0.98, -0.24], [1.04, -0.18], [1.04, -0.07], [0.96, 0], [0.85, 0.03],
    [0.84, 0.12], [0.90, 0.16], [0.88, 0.21], [0.79, 0.24], [0, 0.24]], 12));
    this.pillarCapBrokenGeo = this.trackGeo(this.createBrokenDrumGeometry(0.72, 0.85));
    this.pillarRuneBandGeo = this.trackGeo(combine(Array.from({ length: 12 }, (_, i) =>
      new THREE.CylinderGeometry(0.733, 0.736, 0.068, 5, 1, true, i * TAU / 12, 0.29))));
    this.mossCapGeo = this.trackGeo(this.createSculptedRockGeometry(0.76, 0.36, 71));
    this.boulderGeo = this.trackGeo(this.createSculptedRockGeometry(1.0, 0.82, 19));
    this.archBeamGeo = this.trackGeo(this.createArchStones());
    this.shrineFoundationGeo = this.trackGeo(new THREE.CylinderGeometry(1.62, 1.88, 0.28, 8));
    this.shrineCoreGeo = this.trackGeo(new THREE.OctahedronGeometry(0.34, 0));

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
    const shrines = this.buildShrines();
    this.shrineTowers = shrines.towers;
    this.shrineGlyphs = shrines.glyphs;
    this.shrineBeams = shrines.beams;
    const perimeter = this.buildPerimeter();
    this.trees = perimeter.trunks;
    this.crowns = perimeter.crowns;
    this.ferns = perimeter.ferns;
    this.fences = perimeter.fences;
    this.wildlife = new AmbientWildlife(this.root);
    this.seedPerimeterSites();
    this.placePerimeter();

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

    this.ruinPerches.length = 0;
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
    this.placePerimeter();
  }

  public getDepthPrepassExclusions(): THREE.Object3D[] {
    return [this.grassMesh, this.silentPrincessMesh, this.buttercupMesh, this.poppyMesh];
  }

  public setQuality(quality: 'high' | 'low'): void {
    this.lowQuality = quality === 'low';
    if (this.lowQuality) {
      this.enemyIds.fill(-1, 6);
      for (let i = 6; i < PUSHER_COUNT; i++) this.windUniforms.uPushers.value[i].w = 0;
    }
    this.wildlife.setQuality(this.lowQuality);
    this.moteMesh.count = this.lowQuality ? 24 : MOTE_COUNT;
    this.lastAshMix = -1;
    this.grassLimit = quality === 'low' ? 1800 : GRASS_COUNT;
    this.fernLimit = quality === 'low' ? 36 : 160;
    this.grassMesh.count = Math.min(this.grassLimit, this.availableGrass);
    this.ferns.count = Math.min(this.fernLimit, this.availableFerns);
    const size = quality === 'low' ? 1024 : 2048;
    const shadow = this.sunLight.shadow;
    if (shadow.mapSize.x === size) return;
    shadow.mapSize.set(size, size);
    shadow.dispose();
    shadow.map = null;
    shadow.mapPass = null;
    shadow.needsUpdate = true;
  }

  public setSeed(seed: number): void {
    this.wildlife.setSeed(seed);
    this.resetWindTrails();
  }

  public reset(): void {
    this.wildlife.reset();
    this.resetWindTrails();
  }

  private resetWindTrails(): void {
    this.enemyIds.fill(-1);
    for (const p of this.windUniforms.uPushers.value) p.w = 0;
    this.windUniforms.uPusherCount.value = 0;
    this.fallbackWind.scrollX = this.fallbackWind.scrollZ = 0;
    for (const m of this.moteSlots) {
      m.x = m.ox;
      m.z = m.oz;
    }
    this.wildlife.setHabitat(this.grassMesh, this.crowns, this.ruinPerches);
  }

  private updatePushers(dt: number, snapshot: WorldSnapshot, calm: boolean): void {
    const slots = this.windUniforms.uPushers.value, ends = this.windUniforms.uWakeEnds.value;
    const { player, enemies } = snapshot;
    const limit = this.lowQuality ? 6 : PUSHER_COUNT;
    const release = Math.exp(-11 * dt), attack = 1 - Math.exp(-22 * dt);
    const strength = calm ? .56 : 1;
    const hero = slots[0];
    const jump = hero.w === 0 || Math.hypot(hero.x-player.x, hero.y-player.z) > 8;
    hero.set(player.x, player.z, 1.33, hero.w + attack * (strength - hero.w));
    ends[0].set(hero.x,hero.y);
    for (let i = 1; i < 3; i++) {
      const wake = slots[i], previous = slots[i-1];
      if (jump) wake.set(hero.x, hero.y, 1.15, 0);
      wake.x += (previous.x-wake.x) * (1 - Math.exp(-dt * 8));
      wake.y += (previous.y-wake.y) * (1 - Math.exp(-dt * 8));
      const target = strength * Math.min(1, player.speed * .45) * (1 - i * .29);
      wake.w += (target - wake.w) * (target > wake.w ? attack : 1-release);
      ends[i].set(wake.x,wake.y);
    }

    // Bounded nearest-K insertion. Keep slot identity through changes in distance
    // order so an expiring footprint never teleports to a different creature.
    let count = 0;
    const capacity = limit - 3;
    this.matched.fill(0);
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.hp <= 0) continue;
      const dx = e.x-player.x, dz = e.z-player.z, dist = dx*dx + dz*dz;
      if (count === capacity && dist >= this.distances[count-1]) continue;
      let j = Math.min(count, capacity-1);
      while (j > 0 && this.distances[j-1] > dist) {
        this.distances[j] = this.distances[j-1];
        this.nearest[j] = this.nearest[j-1];
        j--;
      }
      this.nearest[j] = i;
      this.distances[j] = dist;
      count = Math.min(capacity, count+1);
    }
    for (let rank = 0; rank < count; rank++) {
      const e = enemies[this.nearest[rank]];
      let slot = -1;
      for (let j = 3; j < limit; j++) {
        if (this.enemyIds[j] === e.id) { slot = j; break; }
        if (slot < 0 && this.enemyIds[j] === -1) slot = j;
      }
      if (slot < 0) continue; // all outgoing slots are still springing back
      const p = slots[slot], end = ends[slot];
      if (this.enemyIds[slot] !== e.id || Math.hypot(e.x-p.x, e.z-p.y) > 8) {
        end.set(e.x, e.z);
        p.w = 0;
      }
      this.enemyIds[slot] = e.id;
      this.matched[slot] = 1;
      // The trail endpoint follows with a 0.4 s settling time. The shader
      // interpolates from the live contact to its recovering footprint.
      end.x += (e.x-end.x) * (1 - Math.exp(-7.5 * dt));
      end.y += (e.z-end.y) * (1 - Math.exp(-7.5 * dt));
      p.set(e.x, e.z, .55 + e.radius*1.12, p.w + attack*(strength-p.w));
    }

    let last = -1;
    let minX = 1e6, minZ = 1e6, maxX = -1e6, maxZ = -1e6;
    for (let i = 0; i < limit; i++) {
      const p = slots[i], end = ends[i];
      if (i >= 3 && !this.matched[i]) {
        p.w *= release;
        if (p.w < .012) { this.enemyIds[i] = -1; p.w = 0; }
      }
      if (p.w === 0) continue;
      last = i;
      minX = Math.min(minX, p.x - p.z, end.x - p.z);
      minZ = Math.min(minZ, p.y - p.z, end.y - p.z);
      maxX = Math.max(maxX, p.x + p.z, end.x + p.z);
      maxZ = Math.max(maxZ, p.y + p.z, end.y + p.z);
    }
    this.windUniforms.uPusherBounds.value.set(minX, minZ, maxX, maxZ);
    this.windUniforms.uPusherCount.value = last + 1;
  }

  public update(
    dt: number,
    elapsed: number,
    snapshot: WorldSnapshot,
    reducedMotion = false,
    wind?: WorldWindState,
  ): void {
    const step = Math.max(0, Math.min(.1, dt));
    if (!wind) {
      wind = this.fallbackWind;
      wind.scrollX += step * wind.dirX * (reducedMotion ? .15 : 1);
      wind.scrollZ += step * wind.dirZ * (reducedMotion ? .15 : 1);
    }
    reducedMotion ||= wind.reducedMotion;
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
    this.cloudUniforms.uScroll.value.set(wind.scrollX, wind.scrollZ);
    this.cloudShadowStrength.value = this.lowQuality ? 0 : (1 - 0.55 * climax) * (reducedMotion ? 0.45 : 1);

    // Sync shared BotW meadow lighting, wind & cloud shadow uniforms (zero allocations)
    this.meadowUniforms.uSunDir.value.copy(sunDir);
    this.meadowUniforms.uSunColor.value.copy(this.noonSunCol).lerp(this.sunsetSunCol, dusk).lerp(this.climaxSun, climax);
    this.meadowUniforms.uShadowColor.value.copy(this.noonShadowCol).lerp(this.duskShadowCol, dusk).lerp(this.climaxShadowCol, climax);
    this.meadowUniforms.uRimColor.value.copy(this.noonRimCol).lerp(this.duskRimCol, dusk).lerp(this.climaxRimCol, climax);
    this.meadowUniforms.uWindScroll.value.set(wind.scrollX, wind.scrollZ);
    this.meadowUniforms.uWarmth.value = warmth;
    this.meadowUniforms.uClimax.value = climax;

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
    this.windUniforms.uWindStrength.value = wind.baseStrength * (reducedMotion ? .4 : 1);
    this.windUniforms.uWindDir.value.set(wind.dirX, wind.dirZ);
    this.windUniforms.uGustWave.value.set(wind.gustWaveFront, wind.gustWaveInvWidth,
      reducedMotion ? 0 : wind.gustWaveIntensity, 0);
    this.updatePushers(step, snapshot, reducedMotion);

    // Subtle Sun-Dial centerpiece pulse
    this.centerSunDialRuneMat.emissiveIntensity =
      1.24 + (reducedMotion ? 0 : Math.sin(animTime * 1.45) * 0.075);

    // 3. Sync & Animate 3 Interactive Ancient Shrine Obelisks
    this.updateShrines(snapshot.shrines);

    // 4. Sync Breakable Ancient Clay Pots
    this.updatePots(animTime, snapshot.pots);

    // 5. Update Floating Golden Pollen & Wind Leaf Motes
    this.updateFloatingMotes(step, animTime, px, pz, reducedMotion, climax, wind);
    this.wildlife.update(step, snapshot, wind, reducedMotion);
  }

  public dispose(): void {
    this.wildlife.dispose();
    this.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
    });
    for (const mesh of this.obstaclesGroup.children) (mesh as THREE.Mesh).geometry.dispose();
    this.sunLight.shadow.dispose();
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
    this.root.clear();
  }

  // ============================================================================
  // Private Builders
  // ============================================================================

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    if (mat instanceof THREE.MeshToonMaterial) mat.gradientMap = getBotwToonGradient(true);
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
      uScroll: { value: new THREE.Vector2() },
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
          uniform vec2 uScroll;
          attribute vec2 aCluster;
          void main() {
            vLocalY = position.y;
            vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
            vec2 wrapped = mod(aCluster + uScroll * .78 + 152., 304.) - 152.;
            // Collapse each entire cloud beyond the horizon before it wraps.
            float edge = 1. - smoothstep(131.,151.,max(abs(wrapped.x),abs(wrapped.y)));
            worldPos.xz = wrapped + (worldPos.xz-aCluster)*edge;
            worldPos.y = mix(instanceMatrix[3].y, worldPos.y, edge);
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

    const puffGeo = this.trackGeo(new THREE.IcosahedronGeometry(1.0, 1));
    const rng = createSeededRandom(55123);
    const clusterCount = 14;

    const clouds = new THREE.InstancedMesh(puffGeo, cloudMat, clusterCount * 8);
    const centers = new THREE.InstancedBufferAttribute(new Float32Array(clusterCount * 8 * 2), 2);
    puffGeo.setAttribute('aCluster', centers);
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
        centers.setXY(clouds.count, cluster.position.x, cluster.position.z);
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

  private plateauHeight(x: number, z: number, r: number, theta: number): number {
    if (r <= 49) return getTerrainHeight(x, z);
    const edge = getTerrainHeight(Math.cos(theta) * 49, Math.sin(theta) * 49);
    const t = (r - 49) / 15;
    const fault = Math.sin(theta * 19 + r * .4) * .38 + Math.cos(theta * 31 - r * .6) * .22;
    return edge - Math.pow(t, 1.45) * 8.5 + fault * Math.sin(t * Math.PI);
  }

  private buildTerrainAndPlaza(): void {
    const terrainRadius = 64;
    const radialSegs = 76;
    const angularSegs = 128;

    const positions: number[] = [];
    const uvs: number[] = [];
    const terrainMasks: number[] = [];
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

        const y = this.plateauHeight(x, z, r, theta);

        positions.push(x, y, z);
        uvs.push(0.5 + x / (terrainRadius * 2), 0.5 - z / (terrainRadius * 2));
        terrainMasks.push(
          sampleDirtPathMask(x, z),
          samplePlazaMask(x, z),
          sampleMeadowTone(x, z, y),
          sampleWornPatchMask(x, z),
        );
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
    terrainGeo.setAttribute('aTerrainMask', new THREE.Float32BufferAttribute(terrainMasks, 4));
    terrainGeo.setIndex(indices);
    terrainGeo.computeVertexNormals();

    const meadowTex = this.trackTex(createMeadowTerrainTexture());
    const terrainMat = this.trackMat(
      new THREE.MeshToonMaterial({
        color: '#ffffff',
        gradientMap: getBotwToonGradient(true),
        map: meadowTex,
      }),
    );

    terrainMat.customProgramCacheKey = () => 'wildsong_meadow_terrain_v2';
    terrainMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.meadowUniforms);
      shader.vertexShader = `
        attribute vec4 aTerrainMask;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec4 vTerrainMask;
      ` + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vTerrainMask = aTerrainMask;`,
      ).replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);`,
      );
      shader.fragmentShader = `
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec4 vTerrainMask;
        uniform vec2 uWindScroll;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uShadowColor;
        uniform vec3 uRimColor;
        uniform float uCloudShadowStrength;
        uniform float uWarmth;
        uniform float uClimax;
        ${MEADOW_NOISE_GLSL}
        ${MEADOW_CLOUD_SHADOW_GLSL}
        ${MEADOW_SPRING_WIND_GLSL}
      ` + shader.fragmentShader.replace(
        '#include <shadowmap_pars_fragment>',
        `#include <shadowmap_pars_fragment>\n${MEADOW_DIR_SHADOW_GLSL}`,
      ).replace(
        '#include <opaque_fragment>',
        `
        vec2 wp = vWorldPos.xz;
        float radius = length(wp);
        vec3 geomN = normalize(vWorldNorm + vec3(0.0, 1e-5, 0.0));
        vec3 L = normalize(uSunDir + vec3(0.0, 1e-5, 0.0));
        vec3 toCam = cameraPosition - vWorldPos;
        float camDist = length(toCam);
        vec3 V = toCam / max(camDist, 1e-4);

        float slope = 1.0 - clamp(geomN.y, 0.0, 1.0);
        float cliffMask = max(smoothstep(0.16, 0.42, slope), smoothstep(45.5, 51.5, radius));
        float microFade = 1.0 - smoothstep(10.0, 28.0, camDist);
        float clastFade = 1.0 - smoothstep(10.0, 32.0, camDist);

        // 1. Domain-warped painterly BotW yellow-green meadow (calibrated identically to grass roots)
        vec2 domainWarp = vec2(
          botwVNoise(wp * 0.068 + vec2(2.3, -4.1)),
          botwVNoise(wp * 0.068 + vec2(-5.7, 3.2))
        ) - 0.5;
        float paintMacro = botwFbm3(wp * 0.082 + domainWarp * 1.12);
        vec2 strokeP = mat2(0.86, -0.51, 0.51, 0.86) * wp * vec2(0.22, 0.62) + domainWarp * 0.68;
        float paintStroke = botwVNoise(strokeP) * 0.66 + botwVNoise(strokeP * 2.05 + vec2(9.3, 4.7)) * 0.34;

        float meadowMix = clamp(vTerrainMask.z * 0.62 + paintMacro * 0.38, 0.0, 1.0);
        vec3 deepMeadow = vec3(0.104, 0.152, 0.034);
        vec3 midMeadow = vec3(0.208, 0.264, 0.054);
        vec3 sunlitMeadow = vec3(0.312, 0.354, 0.074);
        vec3 painterlyGrass = mix(deepMeadow, midMeadow, smoothstep(0.0, 0.52, meadowMix));
        painterlyGrass = mix(painterlyGrass, sunlitMeadow, smoothstep(0.46, 1.0, meadowMix));

        // Subtle outer rim highland sage transition near cliff
        float outerSage = smoothstep(38.0, 50.0, radius);
        painterlyGrass = mix(painterlyGrass, vec3(0.168, 0.212, 0.086), outerSage * 0.42);
        vec3 meadowBase = painterlyGrass * mix(0.89, 1.11, paintStroke);
        // Fold subtle brushstroke luma from CanvasTexture without washing out saturation
        float texLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        meadowBase *= mix(0.92, 1.08, clamp(texLuma * 1.85, 0.0, 1.0));

        // 2. Organic worn meadow earth patches
        float wornMask = vTerrainMask.w;
        float rawPath = vTerrainMask.x;
        float pathNoise = 0.0;
        float fineEdge = 0.0;
        float trailMask = 0.0;
        vec3 baseCol = meadowBase;

        if (rawPath > 0.015 || wornMask > 0.02 || cliffMask > 0.01) {
          pathNoise = botwFbm3(wp * 0.42 + vec2(3.7, -2.1)) - 0.5;
        }
        if (rawPath > 0.015 || wornMask > 0.02 || vTerrainMask.y > 0.02) {
          fineEdge = botwVNoise(wp * 1.75) - 0.5;
        }

        if (wornMask > 0.02) {
          float wornSoft = smoothstep(0.14, 0.68, wornMask + pathNoise * 0.26 + fineEdge * 0.08);
          vec3 wornCol = mix(vec3(0.245, 0.195, 0.082), vec3(0.335, 0.252, 0.108), paintMacro);
          wornCol *= mix(0.90, 1.10, paintStroke);
          baseCol = mix(baseCol, wornCol, wornSoft * 0.72);
        }

        // 3. Winding warm ochre Hyrule dirt paths + Voronoi gravel clasts + watercolor drying-edge bead
        if (rawPath > 0.015) {
          float erodedPath = rawPath + pathNoise * 0.30 + fineEdge * 0.11;
          trailMask = smoothstep(0.30, 0.56, erodedPath) * smoothstep(0.04, 0.18, rawPath);

          vec3 ochreCore = mix(vec3(0.315, 0.205, 0.086), vec3(0.455, 0.310, 0.135), paintMacro);
          vec3 dirtBase = mix(ochreCore, diffuseColor.rgb * 0.95, 0.26) * mix(0.90, 1.10, paintStroke);
          float clast = sampleGravelClasts(wp * 1.65, clastFade * trailMask);
          dirtBase += vec3(0.090, 0.082, 0.066) * max(clast, 0.0) - vec3(0.052, 0.040, 0.026) * max(-clast, 0.0);

          baseCol = mix(baseCol, dirtBase, trailMask);

          // Capillary watercolor pigment darkening along the grass-to-dirt transition
          float edgeDist = erodedPath - 0.43;
          float pigmentBead = exp(-abs(edgeDist) / 0.088) * (0.72 + 0.52 * (pathNoise + 0.5)) * smoothstep(0.05, 0.22, rawPath);
          baseCol *= exp(-pigmentBead * vec3(0.26, 0.19, 0.10) * (1.0 - cliffMask));
        }

        // 4. Central carved limestone plaza blended organically into meadow with mossy edges & stone cracks
        float plazaRaw = vTerrainMask.y;
        float plazaMask = smoothstep(0.14, 0.74, plazaRaw + fineEdge * 0.16);
        if (plazaMask > 0.005) {
          vec3 plazaTex = diffuseColor.rgb;
          // Subtle mineral grain on stone slabs
          vec2 brush = vec2(dot(wp, vec2(0.93, 0.37)), dot(wp, vec2(-0.37, 0.93)));
          float grain = (botwVNoise(brush * vec2(7.0, 19.0)) - 0.5) * microFade;
          plazaTex *= 0.88 + grain * 0.14;

          // Crisp chiseled stone slab joints + moss creeping into outer cracks
          float seamAA = max(0.005, max(fwidth(wp.x), fwidth(wp.y)) * 0.75);
          if (radius > 1.87 && radius < 10.22) {
            const float edges[7] = float[7](1.92, 3.08, 4.55, 6.05, 7.68, 9.24, 10.12);
            const float blocks[7] = float[7](6.0, 12.0, 16.0, 20.0, 24.0, 28.0, 32.0);
            int row = 0;
            float joint = abs(radius - edges[0]);
            for (int i = 0; i < 6; i++) {
              row += int(radius > edges[i]);
              joint = min(joint, abs(radius - edges[i]));
            }
            float angle = atan(wp.y, wp.x);
            float angleStep = 6.2831853 / blocks[row];
            float tile = (angle - 0.073 * float(row)) / angleStep - mod(float(row), 2.0) * 0.48;
            float radialSeam = abs(fract(tile + 0.5) - 0.5) * angleStep * radius;
            float minSeam = min(joint, radialSeam);
            float chisel = 1.0 - smoothstep(0.012, 0.012 + seamAA, minSeam);
            float mossBand = (1.0 - smoothstep(0.018, 0.095 + seamAA, minSeam)) * smoothstep(3.2, 9.5, radius);
            float mossPatch = smoothstep(0.32, 0.72, botwVNoise(wp * 1.45 + vec2(2.1, -3.7)));
            plazaTex = mix(plazaTex, vec3(0.142, 0.188, 0.048), mossBand * (0.45 + 0.55 * mossPatch));
            plazaTex *= 1.0 - 0.18 * chisel;
          }

          // Mossy overgrown skirt along plaza outer boundary so meadow blends smoothly onto stone
          float rimOvergrow = smoothstep(7.8, 10.2, radius) * smoothstep(0.38, 0.78, botwVNoise(wp * 0.85 - vec2(1.4, 2.8)) + fineEdge * 0.35);
          plazaTex = mix(plazaTex, meadowBase * 0.94, rimOvergrow * 0.72);

          baseCol = mix(baseCol, plazaTex, plazaMask);
        }

        // 5. Outer plateau limestone cliff rim (r > 45.5m)
        if (cliffMask > 0.005) {
          float yBed = vWorldPos.y - (0.35 * sin(wp.x * 0.09) + 0.25 * cos(wp.y * 0.08));
          float bedWave = botwFbm3(vec2(yBed * 0.48, (wp.x + wp.y) * 0.055));
          vec3 cliffCol = mix(vec3(0.20, 0.195, 0.175), vec3(0.39, 0.355, 0.285), smoothstep(0.18, 0.75, bedWave));
          cliffCol = mix(cliffCol, diffuseColor.rgb * 0.85, 0.35);
          baseCol = mix(baseCol, cliffCol, cliffMask * 0.86);
        }

        // 6. Subtle micro-bump normal on dirt trails & cliff faces
        vec3 N = geomN;
        if (microFade > 0.01 && (trailMask > 0.06 || cliffMask > 0.06)) {
          vec2 bp = wp * 0.92;
          float h0 = botwVNoise(bp);
          float hx = botwVNoise(bp + vec2(0.18, 0.0)) - h0;
          float hz = botwVNoise(bp + vec2(0.0, 0.18)) - h0;
          float bumpAmt = mix(0.12, 0.24, max(trailMask, cliffMask)) * microFade;
          N = normalize(geomN + vec3(-hx, 0.0, -hz) * bumpAmt);
        }

        // 7. Shared drifting cumulus cloud shadows + spring-wind shimmer + real cast shadows
        float cloudSun = uCloudShadowStrength > 0.001
          ? mix(1.0, sampleBotwCloudSun(wp, uWindScroll), uCloudShadowStrength)
          : 1.0;
        vec2 windSample = evalMeadowSpringWind(wp, 0.5);
        float windCrest = windSample.y * (1.0 - trailMask * 0.85) * (1.0 - cliffMask) * (1.0 - plazaMask * 0.92);
        float dirShadow = sampleMeadowShadowMask();

        // Soft BotW cel terrain shading (mid-low contrast so hero, enemies & telegraphs dominate)
        float NdotL = dot(N, L);
        float litStep = smoothstep(-0.06, 0.24, NdotL) * mix(0.32, 1.0, dirShadow);
        vec3 shadowFloor = mix(vec3(0.13, 0.19, 0.28), vec3(0.16, 0.08, 0.11), uClimax);
        vec3 shadowTint = mix(vec3(0.48, 0.58, 0.72), max(uShadowColor * 1.28, shadowFloor), 0.65);
        vec3 shadowTone = baseCol * shadowTint;

        float sunLightMod = mix(0.84, 1.08, cloudSun) + windCrest * 0.068;
        vec3 litTone = baseCol * mix(vec3(1.0), uSunColor, mix(0.42, 0.68, uWarmth)) * sunLightMod;
        // Cool sky-filled pockets inside drifting cloud shadows (matches grass identically!)
        litTone = mix(shadowTone * 1.12, litTone, mix(0.46, 1.0, cloudSun));

        vec3 col = mix(shadowTone, litTone, litStep);

        // Subtle warm hill-crest Fresnel highlight
        float rim = pow(max(1e-4, 1.0 - max(dot(N, V), 0.0)), 3.6) * smoothstep(0.15, 0.8, NdotL);
        col += uRimColor * rim * 0.055 * cloudSun * dirShadow;

        // Dramatic Warden sunset warmth without dark Blood Moon crush
        if (uClimax > 0.001) {
          vec3 sunsetGrade = col * vec3(1.12, 0.74, 0.62) + vec3(0.028, 0.009, 0.008) * (0.4 + 0.6 * windCrest);
          col = mix(col, sunsetGrade, uClimax * 0.52);
        }

        // Strictly sub-bloom linear clamp so BloomEffect (threshold 1.08) never blooms the ground
        outgoingLight = clamp(col, vec3(0.0), vec3(0.92));
        #include <opaque_fragment>
        `,
      );
    };
    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    terrainMesh.receiveShadow = true;
    terrainMesh.name = 'RollingMeadowTerrain';
    this.root.add(terrainMesh);

    // A flush-cut travel seal. The bevel and the recess carry most of the
    // contrast; only the broken arc strokes and small terminals emit light.
    const bezel = this.trackGeo(turned([[0, 0.014], [1.75, 0.014], [1.78, 0.032], [1.71, 0.052],
    [1.62, 0.052], [1.58, 0.037], [1.29, 0.037], [1.25, 0.054], [1.17, 0.054],
    [1.13, 0.04], [0, 0.04]], 80));
    const gate = new THREE.Mesh(bezel, this.stoneDarkMat);
    gate.name = 'CarvedTravelGate';
    gate.receiveShadow = true;
    const runes: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) {
      const a = i * TAU / 12;
      const arc = (ri: number, ro: number, start: number, sweep: number) =>
        new THREE.RingGeometry(ri, ro, 9, 1, start, sweep).rotateX(-Math.PI / 2);
      runes.push(arc(1.46, 1.49, a, 0.34), arc(1.35, 1.38, a + 0.15, 0.095),
        arc(1.35, 1.475, a + 0.15, 0.027), arc(1.48, 1.55, a + 0.30, 0.04));
    }
    // The central eye is scribed into the seal, with a triangular teardrop
    // and a split pupil. Its fine strokes stay readable when the hero departs.
    for (const sign of [-1, 1]) {
      const curve = new THREE.EllipseCurve(0, 0, .60, .25, 0, Math.PI, false);
      const points = curve.getPoints(20);
      for (let j = 0; j < points.length - 1; j++) {
        const a = points[j], b = points[j + 1];
        const stroke = new THREE.PlaneGeometry(a.distanceTo(b) + .006, .026)
          .rotateZ(Math.atan2(sign * (b.y - a.y), b.x - a.x)).translate((a.x + b.x) * .5, sign * (a.y + b.y) * .5, 0)
          .rotateX(-Math.PI / 2).translate(0, .006, 0);
        runes.push(stroke);
      }
    }
    runes.push(new THREE.RingGeometry(.105, .142, 20, 1, .28, 5.63).rotateX(-Math.PI / 2).translate(0, .006, 0),
      new THREE.CircleGeometry(.17, 3).scale(.47, 1.2, 1).rotateZ(Math.PI / 2)
        .rotateX(-Math.PI / 2).translate(0, .006, .42));
    const inlays = new THREE.Mesh(this.trackGeo(combine(runes)), this.centerSunDialRuneMat);
    inlays.position.y = 0.040;
    gate.add(inlays);
    this.root.add(gate);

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
      const dist = ARENA_RADIUS + 5.35 + rng() * 1.55;
      const rx = Math.cos(baseAngle) * dist;
      const rz = Math.sin(baseAngle) * dist;
      const ry = this.plateauHeight(rx, rz, dist, baseAngle);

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

  private createCrownLobe(phase: number): THREE.BufferGeometry {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const ripple = 1 + .15 * Math.sin(x * 6.8 + phase) * Math.cos(z * 5.2 - y * 3.9) + .065 * Math.sin(y * 12.7 - z * 8.6 + phase);
      p.setXYZ(i, x * ripple + y * .19, y * ripple, z * ripple);
      // A broad lighting mass connects neighboring leaf clusters.
      this.tmpVec3.set(x, y * .84 + .30, z).normalize();
      n.setXYZ(i, this.tmpVec3.x, this.tmpVec3.y, this.tmpVec3.z);
    }
    return g;
  }

  private buildPerimeter() {
    const rng = createSeededRandom(56629);
    const wood: THREE.BufferGeometry[] = [];
    const foliage: THREE.BufferGeometry[] = [];
    const bark = (a: Point3, b: Point3, base: number, tip: number) =>
      wood.push(paint(limb(a, b, base, tip), '#564e40', '#a28c64'));
    bark([0, -0.17, 0], [0.19, 1.42, -0.1], 0.63, 0.38);
    bark([0.19, 1.35, -0.1], [-0.28, 3.55, 0.12], 0.40, 0.25);
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6 + rng() * 0.44;
      const x = Math.cos(a), z = Math.sin(a);
      bark([0.05, 0.85, 0], [x * 1.04, -0.10, z * 1.04], 0.25, 0.08);
      const h = 2.0 + rng() * 1.12;
      bark([-0.10, h, 0], [x * 1.15, h + 0.65, z * 1.15], 0.23, 0.145);
      bark([x * 1.15, h + 0.65, z * 1.15], [x * 1.9, h + 1.6, z * 1.9], 0.15, 0.065);
      // Distinct tiers leave pockets of sky between the lower boughs.
      const lobe = this.createCrownLobe(i)
        .scale(1.42 + rng() * .42, .82 + rng() * .48, 1.33 + rng() * .41)
        .rotateY(a).translate(x * 1.66, h + 1.82, z * 1.66);
      foliage.push(paint(lobe, '#386358', i % 3 ? '#a9ad63' : '#b9b566'));
    }
    foliage.push(paint(this.createCrownLobe(17)
      .scale(2.20, 1.31, 1.99).translate(-.41, 5.52, .19), '#476e52', '#b7b76c'));
    // Loose leaf sprays soften the contour and catch sunlight over broad facets.
    for (let i = 0; i < 44; i++) {
      const a = rng() * TAU, h = 3.78 + rng() * 3.16;
      const r = Math.sqrt(Math.max(0, 1 - ((h - 4.9) / 2.32) ** 2)) * (1.9 + rng() * .82);
      const tip = leafSpray().scale(.30 + rng() * .26, .12 + rng() * .11, .17 + rng() * .12)
        .rotateZ((rng() - .5) * 1.25).rotateX(.25 + rng() * .66).rotateY(-a).translate(Math.cos(a) * r, h, Math.sin(a) * r);
      foliage.push(paint(tip, '#4d7652', i % 3 ? '#a6af62' : '#c1ba70'));
    }

    const fronds: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const a = i * TAU / 8 + rng() * .22;
      const length = .52 + rng() * .47, height = .30 + rng() * .31;
      const path = (t: number): Point3 => [Math.cos(a) * length * t,
      .03 + height * Math.sin(t * 2.35), Math.sin(a) * length * t];
      const mid = path(.52), end = path(1);
      fronds.push(paint(limb([0, .01, 0], mid, .021, .014, 3), '#687c43'),
        paint(limb(mid, end, .014, .006, 3), '#879551'));
      for (let leaf = 1; leaf <= 5; leaf++) {
        const t = leaf / 6, [x, y, z] = path(t);
        const spread = .048 + .12 * Math.sin(t * Math.PI);
        for (const sign of [-1, 1]) {
          const leaflet = leafSpray()
            .scale(spread, .036, .081 * (1 - t * .43)).rotateZ(.22)
            .rotateY(-a + sign * .84)
            .translate(x + Math.cos(a - sign * .84) * spread * .65, y, z + Math.sin(a - sign * .84) * spread * .65);
          fronds.push(paint(leaflet, '#496b46', leaf % 2 ? '#a3a456' : '#8e9f56'));
        }
      }
    }

    const rails: THREE.BufferGeometry[] = [];
    const timber = (a: Point3, b: Point3, r0: number, r1: number) =>
      rails.push(paint(limb(a, b, r0, r1, 5), '#635742', '#ad966e'));
    timber([-1.42, -.22, 0], [-1.54, 1.19, .08], .115, .096);
    timber([1.37, -.24, .05], [1.45, 1.07, -.04], .13, .089);
    timber([-1.66, .74, -.08], [1.59, .66, -.13], .085, .067);
    timber([-1.59, .28, -.04], [1.62, .38, -.08], .073, .056);
    timber([-.96, .31, -.17], [.91, .73, -.17], .052, .044);
    for (const x of [-1.5, 1.42]) for (const y of [.35, .72]) {
      rails.push(paint(new THREE.TorusGeometry(.126, .018, 4, 8)
        .rotateX(Math.PI * .5).translate(x, y, .005), '#827957', '#c0ab82'));
    }

    const timberMat = this.trackMat(createBotwToonMaterial({ color: '#ffffff', rimStrength: .07 }));
    timberMat.vertexColors = true;
    const pool = (name: string, parts: THREE.BufferGeometry[], mat: THREE.Material, n: number) => {
      const mesh = new THREE.InstancedMesh(this.trackGeo(combine(parts)), mat, n);
      mesh.name = name;
      mesh.receiveShadow = true;
      // Each batch spans the entire plateau. A per-instance bounds walk cannot usefully cull it.
      mesh.frustumCulled = false;
      this.root.add(mesh);
      return mesh;
    };
    const leaves = this.trackMat(createBotwToonMaterial({ color: '#ffffff', soft: true, vertexColors: true, rimStrength: .075 }));
    const canopyMat = this.trackMat(createBotwToonMaterial({ color: '#ffffff', soft: true, vertexColors: true, rimStrength: .045 }));
    for (const material of [leaves, canopyMat]) {
      const oak = material === canopyMat;
      const compile = material.onBeforeCompile.bind(material);
      material.customProgramCacheKey = () => oak ? 'wildsong_painted_crown_v2' : 'wildsong_leaf_sway_v2';
      material.onBeforeCompile = (shader, renderer) => {
        compile(shader, renderer);
        Object.assign(shader.uniforms, this.meadowUniforms);
        const varyings = `
          varying vec3 vFoliageWorldPos;
          varying float vFoliageCrest;
          ${oak ? 'varying vec3 vLeafMass;' : ''}
        `;
        shader.vertexShader = MEADOW_SPRING_WIND_GLSL + varyings + shader.vertexShader.replace(
          '#include <begin_vertex>', `#include <begin_vertex>
          mat4 plantToWorld = modelMatrix * instanceMatrix;
          vec3 anchor = plantToWorld[3].xyz;
          float jitter = fract(dot(anchor.xz, vec2(0.137, 0.293)));
          vec2 windSample = evalMeadowSpringWind(anchor.xz, jitter);
          float flex = ${oak ? 'smoothstep(2.6, 6.9, position.y)' : 'smoothstep(0.03, 0.48, position.y)'};
          float flutter = sin(uTime * 4.6 + position.x * 2.5 + position.z * 2.9 + jitter * 6.283)
                        * (0.028 + 0.05 * windSample.y);
          vec2 crosswind = vec2(-uWindDir.y, uWindDir.x);
          vec2 bend = uWindDir * windSample.x + crosswind * flutter * flex * smoothstep(0.0, 0.32, uWindStrength);
          bend *= flex * ${oak ? '0.72' : '0.20'};
          // Project metres onto the rotated and scaled, orthogonal instance axes.
          vec2 xAxis = plantToWorld[0].xz, zAxis = plantToWorld[2].xz;
          transformed.xz += vec2(dot(bend, xAxis) / max(0.0001, dot(xAxis, xAxis)),
                                 dot(bend, zAxis) / max(0.0001, dot(zAxis, zAxis)));
          vFoliageWorldPos = (plantToWorld * vec4(transformed, 1.0)).xyz;
          vFoliageCrest = windSample.y * flex;
          ${oak ? 'vLeafMass = position;' : ''}`);
        shader.fragmentShader = varyings + MEADOW_NOISE_GLSL + MEADOW_CLOUD_SHADOW_GLSL + `
          uniform vec2 uWindScroll;
          uniform float uCloudShadowStrength;
        ` + shader.fragmentShader.replace('#include <opaque_fragment>', `
          float cloudSun = uCloudShadowStrength > 0.001
            ? mix(1.0, sampleBotwCloudSun(vFoliageWorldPos.xz, uWindScroll), uCloudShadowStrength)
            : 1.0;
          outgoingLight *= mix(vec3(0.66, 0.73, 0.84), vec3(1.0), cloudSun);
          outgoingLight *= 1.0 + 0.045 * vFoliageCrest * cloudSun;
          #include <opaque_fragment>`);
        if (oak) {
          shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
            vec3 q = vLeafMass;
            float brushMark = sin(q.x*13. + sin(q.z*6.))*sin(q.z*11.+q.y*8.) + .42*cos(q.x*23.-q.y*18.);
            float leafLight = smoothstep(.28,.92,brushMark);
            diffuseColor.rgb *= .94 + .10*leafLight;
            diffuseColor.rgb += vec3(.010,.012,.002)*leafLight;`);
        }
      };
    }
    const trunks = pool('PerimeterOakTrunks', wood, timberMat, 24);
    const crowns = pool('PerimeterOakCrowns', foliage, canopyMat, 24);
    // Perimeter oaks sit outside the 23m player-centered shadow frustum; skip shadow pass to save GPU tris.
    crowns.castShadow = false;
    const ferns = pool('BrackenDrifts', fronds, leaves, 160);
    const fences = pool('SplitRailFence', rails, timberMat, 36);
    return { trunks, crowns, ferns, fences };
  }

  private clearForDecor(x: number, z: number, footprint: number): boolean {
    if (this.isInsideObstacle(x, z, footprint)) return false;
    for (let i = 0; i < this.shrineSites.length; i += 3) {
      const dx = x - this.shrineSites[i], dz = z - this.shrineSites[i + 1];
      if (dx * dx + dz * dz < (this.shrineSites[i + 2] + footprint) ** 2) return false;
    }
    return true;
  }

  private seedPerimeterSites(): void {
    const rng = createSeededRandom(71531);
    const site = (sites: DecorSite[], sector: number, x: number, z: number, yaw: number, w: number, h: number, footprint: number) => {
      this.dummyObj.position.set(x, getTerrainHeight(x, z) - .035, z);
      this.dummyObj.rotation.set(0, yaw, 0);
      this.dummyObj.scale.set(w, h, w);
      this.dummyObj.updateMatrix();
      sites.push({ sector, x, z, footprint, transform: this.dummyObj.matrix.clone() });
    };
    for (let i = 0; i < 24; i++) {
      for (let retry = 0; retry < 6; retry++) {
        const a = (i + rng() * .82 + .60 * Math.sin(i * 1.86)) * TAU / 24;
        const r = Math.max(47.65, ARENA_RADIUS + 1.65) + rng() * 1.28;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        const w = i % 5 === 0 ? .56 + rng() * .13 : .77 + rng() * .25;
        const h = .76 + rng() * .48 + (i % 5 === 0 ? .22 : 0), yaw = rng() * TAU;
        site(this.oakSites, i, x, z, yaw, w, h, 3.6 * w);
      }
    }
    for (let i = 0; i < 36; i++) {
      const direction = MEADOW_TRAILS[i % 3];
      const r = 13.8 + rng() * (ARENA_RADIUS - 15.5);
      const a = meadowTrailAngle(direction, r) + (i % 2 ? 1 : -1) * (2.65 + rng() * 3.0) / r;
      for (let j = 0; j < 4; j++) {
        const x = Math.cos(a) * r + (rng() - .5) * 1.8;
        const z = Math.sin(a) * r + (rng() - .5) * 1.8;
        if (Math.hypot(x, z) < 13.2) continue;
        const size = .40 + rng() * .53;
        site(this.brackenSites, -1, x, z, rng() * TAU, size, size, .85);
      }
    }
    for (let group = 0; group < 10; group++) {
      const base = (group + rng() * .46) * TAU / 10;
      const r = ARENA_RADIUS + .36 + rng() * .46;
      for (let j = 0; j < 3; j++) {
        const a = base + j * 3.13 / r;
        if (MEADOW_TRAILS.some(d => Math.abs(Math.atan2(Math.sin(a - d), Math.cos(a - d))) * r < 4)) continue;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        site(this.fenceSites, -1, x, z, -a - Math.PI / 2, 1, .77 + rng() * .23, 1.75);
      }
    }
  }

  private placePerimeter(): void {
    this.applyDecorSites(this.oakSites, this.trees);
    this.crowns.count = this.trees.count;
    this.crowns.instanceMatrix.array.set(this.trees.instanceMatrix.array);
    this.crowns.instanceMatrix.needsUpdate = true;
    this.applyDecorSites(this.brackenSites, this.ferns);
    this.availableFerns = this.ferns.count;
    this.ferns.count = Math.min(this.fernLimit, this.availableFerns);
    this.applyDecorSites(this.fenceSites, this.fences);
    this.wildlife.setHabitat(this.grassMesh, this.crowns, this.ruinPerches);
  }

  private applyDecorSites(sites: DecorSite[], mesh: THREE.InstancedMesh): void {
    let lastSector = -1;
    mesh.count = 0;
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i];
      if (site.sector >= 0 && site.sector === lastSector) continue;
      if (!this.clearForDecor(site.x, site.z, site.footprint)) continue;
      mesh.setMatrixAt(mesh.count++, site.transform);
      lastSector = site.sector;
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private buildInstancedGrass(): THREE.InstancedMesh {
    const tuftGeo = this.trackGeo(this.createGrassTuftGeometry());
    const grassMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffffff',
        soft: true,
        side: THREE.DoubleSide,
        rimColor: '#a5b382',
        rimStrength: 0.055,
        rimPower: 2.5,
      }),
    );

    const baseCompile = grassMat.onBeforeCompile.bind(grassMat);
    grassMat.customProgramCacheKey = () => 'wildsong_grass_drift_2';
    grassMat.onBeforeCompile = (shader, renderer) => {
      baseCompile(shader, renderer);
      Object.assign(shader.uniforms, this.windUniforms);
      shader.vertexShader = FOLIAGE_WIND + FOLIAGE_PARTING + 'varying float vBladeHeight, vCrest;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          vBladeHeight = uv.y;
          vec3 anchor = instanceMatrix[3].xyz;
          float gust = localGust(anchor);
          vCrest = .18 + .82*gust;
          vec3 part = plantParting(anchor.xz);
          vec2 offset = foliageBreeze(anchor.xz, gust) + part.xy*.62;
          transformed.xz += plantLocal(offset)*uv.y*uv.y;
          transformed.y -= (part.z*.18 + gust*.065)*uv.y*uv.y;
        `);
      shader.fragmentShader = 'varying float vBladeHeight, vCrest;\n' +
        shader.fragmentShader.replace('#include <color_fragment>', `
          #include <color_fragment>
          diffuseColor.rgb *= mix(vec3(.48,.62,.65),vec3(1.20,1.13,.91),
                                  smoothstep(.0,.93,vBladeHeight));
          diffuseColor.rgb += vec3(.046,.039,.006)*vCrest*vBladeHeight*vBladeHeight;
        `);
    };

    const mesh = new THREE.InstancedMesh(tuftGeo, grassMat, GRASS_COUNT);
    mesh.name = 'WindBentMeadow';
    mesh.castShadow = false;
    mesh.receiveShadow = true;

    const rng = createSeededRandom(12049);
    const grassColors = [
      new THREE.Color('#75834a'),
      new THREE.Color('#83904d'),
      new THREE.Color('#959449'),
      new THREE.Color('#708046'),
      new THREE.Color('#969755'),
    ];

    // The spare candidates fill obstacle cutouts. Both quality tiers use
    // prefixes of the same scattered sequence, uniformly covering the plateau.
    while (this.grassSlots.length < GRASS_COUNT * 1.12) {
      const r = Math.sqrt(rng()) * (ARENA_RADIUS + 0.4);
      if (r < 10.28) continue;
      const theta = rng() * TAU;
      const x = Math.cos(theta) * r, z = Math.sin(theta) * r;
      const drift = Math.sin(x * 0.41 + 1.6 * Math.sin(z * 0.21)) * Math.cos(z * 0.32 - x * 0.13);
      if (rng() > 0.66 + drift * 0.33) continue;
      if (r < 46 && MEADOW_TRAILS.some(a => Math.abs(THREE.MathUtils.euclideanModulo(
        theta - meadowTrailAngle(a, r) + Math.PI, TAU) - Math.PI) * r < 1.65) && rng() < 0.94) continue;
      const i = this.grassSlots.length;
      this.grassSlots.push({
        x, y: getTerrainHeight(x, z), z, rotY: rng() * TAU,
        scaleXZ: 0.94 + rng() * 0.77, scaleY: 0.65 + rng() * 0.62 + drift * 0.14,
        tiltX: (rng() - 0.5) * 0.18,
      });
      if (i < GRASS_COUNT) {
        this.tmpColorA.copy(grassColors[i % grassColors.length]).multiplyScalar(0.94 + rng() * 0.16);
        mesh.setColorAt(i, this.tmpColorA);
      }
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
      const offsetR = 0.080;
      const bladeHeight = b === 0 ? 0.56 : b === 1 ? 0.46 : 0.41;
      const baseHalfW = 0.061;
      const curveOut = 0.19 + b * 0.032;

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
        Object.assign(shader.uniforms, this.windUniforms);
        shader.vertexShader = FOLIAGE_WIND + FOLIAGE_PARTING + shader.vertexShader.replace(
          '#include <begin_vertex>', `#include <begin_vertex>
          vec3 anchor = instanceMatrix[3].xyz;
          float gust = localGust(anchor);
          vec3 part = plantParting(anchor.xz);
          float height = clamp(position.y/.405,0.,1.);
          transformed.xz += plantLocal(foliageBreeze(anchor.xz,gust)*.65 + part.xy*.35)*height*height;
          transformed.y -= (.10*part.z + .035*gust)*height*height;
        `);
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
    let count = 0;
    for (let i = 0; i < this.grassSlots.length && count < GRASS_COUNT; i++) {
      const g = this.grassSlots[i];
      if (!this.clearForDecor(g.x, g.z, 0.38)) continue;
      this.dummyObj.position.set(g.x, g.y - 0.02, g.z);
      this.dummyObj.rotation.set(g.tiltX, g.rotY, 0);
      this.dummyObj.scale.set(g.scaleXZ, g.scaleY, g.scaleXZ);
      this.dummyObj.updateMatrix();
      mesh.setMatrixAt(count++, this.dummyObj.matrix);
    }
    this.availableGrass = count;
    mesh.count = Math.min(this.grassLimit, count);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.needsUpdate = true;
  }

  private applyFlowerMatrices(mesh: THREE.InstancedMesh, slots: FlowerSlot[]): void {
    mesh.count = 0;
    for (let i = 0; i < slots.length; i++) {
      const f = slots[i];
      if (f.scale <= 0 || !this.clearForDecor(f.x, f.z, 0.34)) continue;
      this.dummyObj.position.set(f.x, f.y - 0.01, f.z);
      this.dummyObj.rotation.set(0, f.rotY, 0);
      this.dummyObj.scale.setScalar(f.scale);
      this.dummyObj.updateMatrix();
      mesh.setMatrixAt(mesh.count++, this.dummyObj.matrix);
    }
    mesh.frustumCulled = false;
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

  private createArchStones(): THREE.BufferGeometry {
    // Radial voussoirs follow the curve of the opening. The projecting keystone
    // and slight gaps let the bevels catch alternating light across the crown.
    const stones: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const a = i * Math.PI / 7 + .016, b = (i + 1) * Math.PI / 7 - .016;
      const shape = new THREE.Shape();
      for (const [angle, r] of [[a, 1.00], [a, 1.44], [b, 1.44], [b, 1.00]]) {
        const x = Math.cos(angle) * r, y = Math.sin(angle) * r * .60 - .50;
        if (angle === a && r === 1) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      }
      shape.closePath();
      const depth = i === 3 ? .90 : .78;
      stones.push(new THREE.ExtrudeGeometry(shape, {
        depth, bevelEnabled: true, bevelSegments: 1,
        bevelSize: .016, bevelThickness: .038, curveSegments: 1
      }).translate(0, 0, -depth / 2));
    }
    return combine(stones);
  }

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
    this.ruinPerches.push(group.localToWorld(new THREE.Vector3(.08, topY + .75, -.05)));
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

    for (let i = 0; i < 4; i++) {
      const a = 0.36 + i * 0.39;
      const drape = new THREE.Mesh(this.mossCapGeo, this.mossMat);
      drape.position.set(Math.cos(a) * .64, topY + .28 - i * .048, Math.sin(a) * .67);
      drape.scale.set(.19, .62 + rng() * .41, .16);
      group.add(drape);
    }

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

    this.ruinPerches.push(group.localToWorld(new THREE.Vector3(0, 3.33, -.12)));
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
    keystone.position.set(0, 3.18, 0.47);
    keystone.scale.set(0.85, 1.1, 0.45);
    group.add(keystone);

    // Lush emerald moss drape across arch lintel
    const mossDrape = new THREE.Mesh(this.mossCapGeo, this.mossMat);
    mossDrape.position.set(-0.50, 3.24, 0.04);
    mossDrape.scale.set(0.90, 0.40, 0.84);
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
    mossBlanket.position.set(-r * 0.18, r * 0.82, r * 0.09);
    mossBlanket.scale.set(r * 0.89, r * 0.44, r * 0.79);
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

  private buildShrines() {
    // All three obelisks share one masonry draw. The material tag identifies
    // unlit carved inlays and the suspended stone/crystal inside the crown.
    const pieces: THREE.BufferGeometry[] = [];
    const piece = (g: THREE.BufferGeometry, color: string, light: string, tag = 0) => {
      paint(g, color, light);
      g.setAttribute('shrinePart', new THREE.Float32BufferAttribute(
        new Float32Array(g.attributes.position.count).fill(tag), 1));
      pieces.push(g);
    };
    piece(turned([[0, -.15], [1.44, -.15], [1.44, .04], [1.35, .17], [1.21, .17],
    [1.19, .28], [1.10, .35], [.98, .36], [.92, .54], [.84, .61], [0, .61]], 12), '#294750', '#688282');
    piece(turned([[0, .49], [.89, .49], [.92, .63], [.81, .77], [.78, 1.08], [.89, 1.17],
    [.88, 1.41], [.76, 1.49], [.63, 2.52], [.54, 3.04], [.61, 3.13], [.58, 3.27], [.39, 3.39], [0, 3.39]],
      48, 8, .13), '#274851', '#638084');
    const brass = '#ac8650', brassEdge = '#d1b879';
    for (const [r, y] of [[1.14, .28], [.88, 1.17], [.87, 1.38], [.59, 3.16]]) {
      piece(turned([[r - .045, y - .036], [r, y - .035], [r + .024, y], [r, y + .035], [r - .045, y + .036]], 24),
        brass, brassEdge);
    }
    for (let i = 0; i < 8; i++) {
      const yaw = i * TAU / 8, cs = Math.cos(yaw), sn = Math.sin(yaw);
      // A folded buttress echoes the spiral feet of a travel pedestal.
      const fin = new THREE.Shape();
      fin.moveTo(.68, .32); fin.lineTo(1.13, .32); fin.lineTo(1.20, .47);
      fin.quadraticCurveTo(.96, .53, .90, .86); fin.lineTo(.79, 1.02); fin.closePath();
      piece(new THREE.ExtrudeGeometry(fin, {
        depth: .15, bevelEnabled: true, bevelSegments: 1,
        bevelSize: .035, bevelThickness: .036, curveSegments: 4
      }).translate(0, 0, -.075).rotateY(-yaw),
        '#38535a', '#8d9787');
      // Angular gold meander set into the broad shoulder collar.
      for (const [x, y, angle] of [[-.19, 1.27, .62], [.02, 1.27, -.62], [.19, 1.27, .62]]) {
        piece(new THREE.BoxGeometry(.033, .19, .048).rotateZ(angle).translate(x, y, .856).rotateY(yaw),
          brass, brassEdge);
      }
      const line = (y0: number, r0: number, y1: number, r1: number, width: number, offset = 0) =>
        piece(limb([cs * r0 - sn * offset, y0, sn * r0 + cs * offset],
          [cs * r1 - sn * offset, y1, sn * r1 + cs * offset], width, width, 5), '#509ba3', '#82bbbc', 1);
      line(1.54, .785, 2.07, .702, .029);
      line(2.07, .702, 2.15, .699, .043);
      line(2.24, .687, 2.94, .578, .028, .074);
      piece(new THREE.OctahedronGeometry(.088).scale(.62, 1, .62)
        .translate(cs * .586, 3.00, sn * .586), '#70a4a3', '#96c7c7', 1);
    }
    piece(new THREE.OctahedronGeometry(.29, 0).scale(.80, 1.55, .80).translate(0, 3.95, 0),
      '#54999e', '#a6d9cd', 2);
    for (let i = 0; i < 3; i++) {
      piece(new THREE.TorusGeometry(.51, .056, 6, 14, 1.65).rotateZ(i * TAU / 3)
        .translate(0, 3.95, 0), brass, brassEdge, 3);
    }

    const bodyMat = this.shrineStoneMat;
    bodyMat.color.set(0xffffff);
    bodyMat.vertexColors = true;
    const compile = bodyMat.onBeforeCompile.bind(bodyMat);
    bodyMat.customProgramCacheKey = () => 'wildsong_carved_shrine_1';
    bodyMat.onBeforeCompile = (shader, renderer) => {
      compile(shader, renderer);
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.vertexShader = `attribute float shrinePart;
        uniform float uTime;
        varying float vPart; varying vec3 vRuneTint;\n` +
        shader.vertexShader.replace('#include <color_vertex>', `#include <color_vertex>
          vColor.rgb = color;
          vRuneTint = instanceColor;
          vPart = shrinePart;`).replace('#include <begin_vertex>', `#include <begin_vertex>
          if (shrinePart > 1.5) {
            float a = uTime*.65+instanceMatrix[3].x;
            transformed.xz = mat2(cos(a),-sin(a),sin(a),cos(a))*transformed.xz;
            transformed.y += .08*sin(a*2.7);
          }`);
      shader.fragmentShader = 'varying float vPart; varying vec3 vRuneTint;\n' +
        shader.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          if (vPart > .5 && vPart < 2.5) totalEmissiveRadiance += vRuneTint*1.15;`);
    };

    const fxVertex = `
      attribute vec4 shrineState;
      varying vec4 vState;
      varying vec3 vTint;
      varying vec2 vLocal;
      varying vec2 vUv;
      varying float vFacing;
    `;
    const fx = (vertex: string, fragment: string) => this.trackMat(new THREE.ShaderMaterial({
      uniforms: { uTime: this.windUniforms.uTime },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
      vertexShader: fxVertex + `void main() {
        vState=shrineState; vTint=instanceColor; vLocal=position.xz; vUv=uv; vFacing=1.0;
        ` + vertex + `}`,
      fragmentShader: `uniform float uTime; varying vec4 vState; varying vec3 vTint;
        varying vec2 vLocal; varying vec2 vUv; varying float vFacing;\n` + fragment,
    }));
    const glyphMat = fx('gl_Position = projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);', `
      float stroke(float d,float w,float aa) { return 1.0-smoothstep(w,w+aa,abs(d)); }
      void main() {
        float r=length(vLocal);
        float a=atan(vLocal.y,vLocal.x)/6.2831853;
        float phase=fract(a*16.0-uTime*.19);
        float aa=clamp(fwidth(r),.001,.025);
        // Hook, upright and terminal form a distinct repeated carved character.
        float upright=stroke((phase-.22)*.35,.006,aa)*step(.796,r)*step(r,.886);
        float hook=stroke(r-.881,.006,aa)*step(.22,phase)*step(phase,.72);
        float end=stroke((phase-.72)*.35,.006,aa)*step(.846,r)*step(r,.884);
        float ring=stroke(r-.949,.007,aa)*.73 + stroke(r-.759,.005,aa)*.46;
        float progress=stroke(r-.980,.009,aa)*step(fract(a+.25),vState.x);
        float alpha=clamp((ring+upright+hook+end)*vState.y+progress,0.,1.);
        gl_FragColor=vec4(mix(vTint,vec3(1.,.72,.28),progress*.77),alpha);
      }`);
    const beamMat = fx(`vec3 p=position;
      p.xz*=1.0+.18*vState.x;
      vec4 eye=modelViewMatrix*instanceMatrix*vec4(p,1.0);
      vec3 n=normalize(normalMatrix*normal+vec3(1e-5));
      vFacing=abs(dot(n,normalize(-eye.xyz+vec3(1e-5))));
      gl_Position=projectionMatrix*eye;`, `
      void main() {
        float foot=smoothstep(.002,.17,vUv.y);
        float taper=1.0-smoothstep(.16,1.0,vUv.y);
        float filaments=.71+.20*sin(vUv.x*125.664+uTime*.68)+.09*cos(vUv.x*69.115-vUv.y*3.);
        float alpha=vState.z*foot*taper*filaments*smoothstep(.02,.85,vFacing);
        gl_FragColor=vec4(vTint,alpha);
      }`);
    const pool = (name: string, geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const mesh = new THREE.InstancedMesh(this.trackGeo(geo), mat, SHRINE_COUNT);
      mesh.name = name;
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.setColorAt(0, this.tmpColorA.set(0xffffff));
      this.root.add(mesh);
      return mesh;
    };
    const towers = pool('AncientShrineObelisks', combine(pieces), bodyMat);
    towers.castShadow = towers.receiveShadow = true;
    const glyphs = pool('ShrineChargeGlyphs', new THREE.RingGeometry(.73, 1, 96, 2)
      .rotateX(-Math.PI / 2), glyphMat);
    const beams = pool('ShrineLightColumns', new THREE.CylinderGeometry(.41, .70, 20, 24, 1, true)
      .translate(0, 10, 0), beamMat);
    glyphs.geometry.setAttribute('shrineState', this.shrineState);
    beams.geometry.setAttribute('shrineState', this.shrineState);
    glyphs.renderOrder = 2;
    beams.renderOrder = 3;
    return { towers, glyphs, beams };
  }

  private updateShrines(shrines: ShrineState[]): void {
    const count = Math.min(shrines.length, SHRINE_COUNT);
    let moved = this.shrineTowers.count !== count;
    let lit = false;
    let stateChanged = false;
    for (let i = 0; i < count; i++) {
      const shrine = shrines[i], k = i * 3;
      if (this.shrineSites[k] !== shrine.x || this.shrineSites[k + 1] !== shrine.z ||
        this.shrineSites[k + 2] !== shrine.radius) {
        moved = true;
        const { x, z, radius } = shrine;
        this.shrineSites[k] = x; this.shrineSites[k + 1] = z; this.shrineSites[k + 2] = radius;
        const y = getTerrainHeight(x, z), matrix = this.dummyObj.matrix;
        matrix.makeTranslation(x, y, z);
        this.shrineTowers.setMatrixAt(i, matrix);
        this.shrineBeams.setMatrixAt(i, matrix);
        const dx = (getTerrainHeight(x + radius, z) - getTerrainHeight(x - radius, z)) * .5;
        const dz = (getTerrainHeight(x, z + radius) - getTerrainHeight(x, z - radius)) * .5;
        matrix.set(radius, 0, 0, x, dx, 1, dz, y + .09, 0, 0, radius, z, 0, 0, 0, 1);
        this.shrineGlyphs.setMatrixAt(i, matrix);
      }
      const status = shrine.status, progress = THREE.MathUtils.clamp(shrine.progress, 0, 1);
      const active = status === 'active' || status === 'charging';
      const tint = status === 'completed' ? 0x94cba4 : active ? 0x41c3d5 : 0xba864e;
      const opacity = status === 'charging' ? .38 + progress * .27 : active ? .33 : status === 'completed' ? .06 : 0;
      lit ||= opacity > 0;
      const charge = Math.fround(status === 'completed' ? 1 : progress);
      if (this.shrineState.getW(i) === tint && this.shrineState.getX(i) === charge &&
        this.shrineState.getZ(i) === Math.fround(opacity)) continue;
      stateChanged = true;
      this.shrineState.setXYZW(i, charge, active ? .88 : .43, opacity, tint);
      this.tmpColorA.setHex(tint);
      this.shrineTowers.setColorAt(i, this.tmpColorA);
      this.shrineGlyphs.setColorAt(i, this.tmpColorA);
      this.shrineBeams.setColorAt(i, this.tmpColorA);
    }
    if (moved) {
      this.shrineSites.fill(NaN, count * 3);
      this.refreshFoliageMatrices();
      this.placePerimeter();
      this.shrineTowers.instanceMatrix.needsUpdate = true;
      this.shrineGlyphs.instanceMatrix.needsUpdate = true;
      this.shrineBeams.instanceMatrix.needsUpdate = true;
    }
    this.shrineTowers.count = this.shrineGlyphs.count = this.shrineBeams.count = count;
    this.shrineBeams.visible = lit;
    if (stateChanged) {
      this.shrineState.needsUpdate = true;
      this.shrineTowers.instanceColor!.needsUpdate = true;
      this.shrineGlyphs.instanceColor!.needsUpdate = true;
      this.shrineBeams.instanceColor!.needsUpdate = true;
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
    const shadowMat = this.trackMat(new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: `varying vec2 vDisk;
        void main() {
          vDisk = uv * 2.0 - 1.0;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0);
        }`,
      fragmentShader: `varying vec2 vDisk;
        void main() { gl_FragColor = vec4(.042,.058,.032,.44*(1.0-smoothstep(.04,1.0,dot(vDisk,vDisk)))); }`,
    }));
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
        x: 0, z: 0,
        driftSpeed: 1.15 + rng() * 1.35,
        bobFreq: 1.2 + rng() * 1.6,
        bobPhase: rng() * Math.PI * 2,
        scale: isLeaf ? 1.15 + rng() * 0.55 : 0.65 + rng() * 0.55,
        isLeaf,
        dayColor: isLeaf ? windLeaf : i % 2 === 0 ? goldPollen : warmSpark,
      });

      const slot = this.moteSlots[i];
      slot.x = slot.ox; slot.z = slot.oz;
      mesh.setColorAt(
        i,
        isLeaf ? windLeaf : i % 2 === 0 ? goldPollen : warmSpark,
      );
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return mesh;
  }

  private updateFloatingMotes(
    dt: number,
    animTime: number,
    playerX: number,
    playerZ: number,
    reducedMotion: boolean,
    ashMix: number,
    wind: WorldWindState,
  ): void {
    const recolor = ashMix !== this.lastAshMix;
    const span = 38;
    const halfSpan = span * 0.5;

    for (let i = 0; i < this.moteMesh.count; i++) {
      const m = this.moteSlots[i];
      const x = playerX + THREE.MathUtils.euclideanModulo(m.x - playerX + halfSpan, span) - halfSpan;
      const z = playerZ + THREE.MathUtils.euclideanModulo(m.z - playerZ + halfSpan, span) - halfSpan;
      const d = (x*wind.dirX + z*wind.dirZ - wind.gustWaveFront) * wind.gustWaveInvWidth;
      const gust = reducedMotion ? 0 : wind.gustWaveIntensity * Math.exp(-d*d);
      const drift = (wind.baseStrength + gust) * m.driftSpeed * dt * (reducedMotion ? .3 : 1);
      const wx = m.x = x + wind.dirX * drift;
      const wz = m.z = z + wind.dirZ * drift;
      const groundY = getTerrainHeight(wx, wz);
      const bob = reducedMotion ? 0 : Math.sin(animTime * m.bobFreq + m.bobPhase) * 0.32;

      const ember = i % 7 === 0;
      const rising = (m.oy + animTime * (ember ? 0.9 : 0.38)) % 4.6;
      const height = m.isLeaf && !reducedMotion ? 4.6 - ((4.6 - m.oy + animTime * .31) % 4.6) : m.oy;
      this.dummyObj.position.set(wx, groundY + THREE.MathUtils.lerp(height, rising, ashMix) + bob, wz);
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
      const leafFade = m.isLeaf && !reducedMotion
        ? THREE.MathUtils.smoothstep(Math.min(height, 4.6 - height), 0, .35) : 1;
      this.dummyObj.scale.setScalar(m.scale * (1 + ashMix * .35) * THREE.MathUtils.lerp(leafFade, 1, ashMix));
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
