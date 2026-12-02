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
  TELEGRAPH_ZONE_COUNT,
  sampleDirtPathMask,
  sampleMeadowTone,
  samplePlazaMask,
  sampleWornPatchMask,
  type MeadowSharedUniforms,
} from './MeadowShaders';
import { MeadowGrass } from './MeadowGrass';

interface DecorSite {
  sector: number;
  x: number;
  z: number;
  footprint: number;
  transform: THREE.Matrix4;
}

const shadowFootprint = new THREE.Box3();

/**
 * True when a caster is inside the view, or when the shadow it throws along
 * the sun beam can land inside it. The beam sweeps a narrow rectangle from the
 * caster to the end of its shadow; an enlarged sphere would also retain props
 * far across the beam.
 */
function seenOrShading(view: THREE.Frustum, sun: THREE.Vector3, bound: THREE.Sphere, caster: THREE.Box3 | null): boolean {
  if (view.intersectsSphere(bound)) return true;
  if (!caster) return false;
  const footprint = shadowFootprint.copy(caster);
  const reach = (footprint.max.y - footprint.min.y) / Math.max(.05, sun.y);
  const dx = -sun.x * reach, dz = -sun.z * reach;
  footprint.min.x += Math.min(0, dx);
  footprint.max.x += Math.max(0, dx);
  footprint.min.z += Math.min(0, dz);
  footprint.max.z += Math.max(0, dz);
  return view.intersectsBox(footprint);
}

// Keep habitat/layout matrices intact while packing just the plants inside the
// view into the GPU buffer. One instanced draw per species on all WebGL2 GPUs.
// Re-packing is skipped while the view, the sun and the layout stand still, and
// only the slots that actually changed are re-uploaded.
class CulledDecor {
  private readonly transforms: THREE.Matrix4[] = [];
  private readonly bounds: THREE.Sphere[] = [];
  private readonly tints: THREE.Color[] = [];
  private readonly visibleIds: Int32Array;
  private readonly casterBounds: THREE.Box3[] = [];
  private sourceCount = 0;
  private lastLimit = -1;
  private stale = true;

  private readonly offscreen: Uint8Array;
  private viewCount = 0;
  private allCount = 0;

  constructor(readonly mesh: THREE.InstancedMesh, private readonly sway = .85, private readonly casterPad = .35,
    private readonly splitPasses = true) {
    this.visibleIds = new Int32Array(mesh.instanceMatrix.count).fill(-1);
    this.offscreen = new Uint8Array(mesh.instanceMatrix.count);
    if (splitPasses) {
      // The colour/depth passes draw the in-view prefix, the sun pass all packed casters.
      mesh.onBeforeRender = () => { if (mesh.count === this.allCount) mesh.count = this.viewCount; };
      mesh.onBeforeShadow = () => { if (this.viewCount === mesh.count) mesh.count = this.allCount; };
    }
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
    mesh.geometry.computeBoundingSphere();
    mesh.geometry.computeBoundingBox();
    mesh.frustumCulled = false;
  }

  captureLayout(): void {
    this.sourceCount = this.mesh.count;
    for (let i = 0; i < this.sourceCount; i++) {
      this.mesh.getMatrixAt(i, this.transforms[i] ??= new THREE.Matrix4());
      this.refreshBounds(i);
      if (this.mesh.instanceColor) this.mesh.getColorAt(i, this.tints[i] ??= new THREE.Color());
    }
    this.invalidate();
  }

  /** Source layout written by the owner instead of read back from the GPU buffer. */
  setLayoutCount(count: number): void {
    if (count === this.sourceCount) return;
    for (let i = this.sourceCount; i < count; i++) {
      this.transforms[i] ??= new THREE.Matrix4();
      this.tints[i] ??= new THREE.Color(1, 1, 1);
      this.refreshBounds(i);
    }
    this.sourceCount = count;
    this.stale = true;
  }

  setLayoutAt(i: number, transform: THREE.Matrix4): void {
    (this.transforms[i] ??= new THREE.Matrix4()).copy(transform);
    this.refreshBounds(i);
    this.invalidate();
  }

  setTintAt(i: number, tint: THREE.Color): void {
    (this.tints[i] ??= new THREE.Color()).copy(tint);
    this.invalidate();
  }

  private refreshBounds(i: number): void {
    const pose = this.transforms[i];
    const sphere = this.bounds[i] ??= new THREE.Sphere();
    sphere.copy(this.mesh.geometry.boundingSphere!).applyMatrix4(pose);
    sphere.radius += this.sway; // Maximum wind/vertex displacement.
    if (this.mesh.castShadow) {
      const box = this.casterBounds[i] ??= new THREE.Box3();
      box.copy(this.mesh.geometry.boundingBox!).applyMatrix4(pose).expandByScalar(this.casterPad);
    }
  }

  private invalidate(): void {
    this.visibleIds.fill(-1);
    this.stale = true;
  }

  cull(view: THREE.Frustum, sun: THREE.Vector3, viewChanged: boolean, limit = this.sourceCount): void {
    // Owners may overwrite mesh.count (quality changes); re-pack after that too.
    const owned = this.mesh.count === this.allCount || this.mesh.count === this.viewCount;
    if (!viewChanged && !this.stale && limit === this.lastLimit && owned) return;
    this.stale = false;
    this.lastLimit = limit;
    let count = 0, firstDirty = -1;
    const caster = this.mesh.castShadow;
    const n = Math.min(this.sourceCount, limit);
    const pack = (i: number) => {
      if (this.visibleIds[count] !== i) {
        this.mesh.setMatrixAt(count, this.transforms[i]);
        if (this.mesh.instanceColor) this.mesh.setColorAt(count, this.tints[i]);
        this.visibleIds[count] = i;
        if (firstDirty < 0) firstDirty = count;
      }
      count++;
    };
    if (this.splitPasses && caster) {
      // In-view instances first; casters that only shade the view follow and
      // are drawn by the shadow pass alone.
      for (let i = 0; i < n; i++) {
        this.offscreen[i] = 0;
        if (view.intersectsSphere(this.bounds[i])) pack(i);
        else if (seenOrShading(view, sun, this.bounds[i], this.casterBounds[i])) this.offscreen[i] = 1;
      }
      this.viewCount = count;
      for (let i = 0; i < n; i++) if (this.offscreen[i]) pack(i);
    } else {
      for (let i = 0; i < n; i++) {
        if (seenOrShading(view, sun, this.bounds[i], caster ? this.casterBounds[i] : null)) pack(i);
      }
      this.viewCount = count;
    }
    this.mesh.count = this.allCount = count;
    if (firstDirty >= 0) {
      // Upload just the re-packed tail. Ranges accumulate until the next draw.
      const matrices = this.mesh.instanceMatrix;
      matrices.addUpdateRange(firstDirty * 16, (count - firstDirty) * 16);
      matrices.needsUpdate = true;
      const colors = this.mesh.instanceColor;
      if (colors) {
        colors.addUpdateRange(firstDirty * 3, (count - firstDirty) * 3);
        colors.needsUpdate = true;
      }
    }
  }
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

const SHRINE_COUNT = 3;
const TAU = Math.PI * 2;
const FIR_LIGHT_GLSL = `
  vec3 firIrradiance(vec3 n, vec3 l) {
    float wrapped = (dot(n,l)+.48)/1.48;
    return vec3(mix(.51,.91,smoothstep(.22,.38,wrapped)));
  }
`;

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

// A swept fir spray with a raised spine and three irregular pendant tips.
// Closed faces read from underneath in the vista and from above at a shrine.
function firBough(): THREE.BufferGeometry {
  const outline: Point3[] = [[0,.22,0],[.32,.08,.28],[.82,-.18,.49],
    [.72,-.09,.22],[1.11,-.29,.19],[.94,-.12,-.02],[1.26,-.21,-.14],
    [.76,-.07,-.20],[.90,-.19,-.43],[.37,.05,-.36]];
  const positions = outline.flat();
  positions.push(.48,.27,-.015, .57,-.15,0);
  const indices: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    const next = (i+1) % outline.length;
    indices.push(10,i,next, 11,next,i);
  }
  const g = new THREE.BufferGeometry();
  g.setIndex(indices);
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(positions.length/3*2),2));
  g.computeVertexNormals();
  return g;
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

const MAX_POTS = 64;
const DAY_MOTES = 108;
const MOTE_COUNT = DAY_MOTES * 3;

/**
 * Split a non-indexed panorama into azimuth wedges around the origin. Every
 * triangle keeps its exact vertices and normals; only the wedges facing the
 * camera reach the GPU once each wedge is frustum culled on its own.
 */
function splitByAzimuth(source: THREE.BufferGeometry, wedges: number): THREE.BufferGeometry[] {
  const position = source.attributes.position;
  const triangles = position.count / 3;
  const owner = new Uint16Array(triangles);
  const sizes = new Uint32Array(wedges);
  for (let t = 0; t < triangles; t++) {
    let x = 0, z = 0;
    for (let v = t * 3; v < t * 3 + 3; v++) { x += position.getX(v); z += position.getZ(v); }
    const angle = Math.atan2(z, x) / TAU + .5;
    const wedge = Math.min(wedges - 1, Math.floor(angle * wedges));
    owner[t] = wedge;
    sizes[wedge]++;
  }
  const names = Object.keys(source.attributes);
  return Array.from({ length: wedges }, (_, w) => {
    const geometry = new THREE.BufferGeometry();
    for (const name of names) {
      const from = source.attributes[name] as THREE.BufferAttribute;
      const stride = from.itemSize * 3;
      const data = new Float32Array(sizes[w] * stride);
      let offset = 0;
      for (let t = 0; t < triangles; t++) {
        if (owner[t] !== w) continue;
        data.set((from.array as Float32Array).subarray(t * stride, t * stride + stride), offset);
        offset += stride;
      }
      geometry.setAttribute(name, new THREE.BufferAttribute(data, from.itemSize, from.normalized));
    }
    geometry.computeBoundingSphere();
    return geometry;
  });
}

/**
 * Static scenery never moves after construction. Skip its per-frame local
 * matrix compose and world matrix multiply inside scene.updateMatrixWorld().
 */
function freezeStatic(object: THREE.Object3D): void {
  object.updateWorldMatrix(true, true);
  object.traverse(node => {
    node.matrixAutoUpdate = false;
    node.matrixWorldAutoUpdate = false;
  });
}

interface RuinSite {
  bound: THREE.Sphere;
  caster: THREE.Box3 | null;
  shown: boolean;
}

/** One merged draw per material; its index lists only the vertex runs of shown sites. */
interface RuinBatch {
  geometry: THREE.BufferGeometry;
  runs: { site: number; start: number; count: number }[];
}

/**
 * Bake fixed children in group-local coordinates into one plain mesh per
 * material, holding exactly the vertices the former single merge held, grouped
 * per site. A site that can neither be seen nor shade the view is dropped from
 * the index (and so from both the colour and the shadow pass). Plain meshes keep
 * the shared materials on their existing shader programs.
 * `siteOf` maps each direct child of the group to its site index.
 */
function batchStaticSites(group: THREE.Group, siteCount: number, siteOf: (child: THREE.Object3D) => number) {
  group.updateWorldMatrix(true, true);
  const inverse = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const transform = new THREE.Matrix4();
  const parts = new Map<THREE.Material, { sites: THREE.BufferGeometry[][]; cast: boolean; receive: boolean }>();
  const boxes = Array.from({ length: siteCount }, () => new THREE.Box3());
  const casts = new Uint8Array(siteCount);
  for (const child of group.children) {
    const site = siteOf(child);
    child.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      let batch = parts.get(object.material);
      if (!batch) {
        batch = { sites: Array.from({ length: siteCount }, () => []), cast: false, receive: false };
        parts.set(object.material, batch);
      }
      batch.cast ||= object.castShadow;
      batch.receive ||= object.receiveShadow;
      const source = object.geometry;
      const geometry = source.index ? source.toNonIndexed() : source.clone();
      geometry.applyMatrix4(transform.multiplyMatrices(inverse, object.matrixWorld));
      geometry.computeBoundingBox();
      boxes[site].union(geometry.boundingBox!);
      batch.sites[site].push(geometry);
    });
  }
  group.clear();
  const sites: RuinSite[] = boxes.map(box => ({
    bound: box.getBoundingSphere(new THREE.Sphere()),
    caster: null,
    shown: true,
  }));
  const batches: RuinBatch[] = [];
  for (const [material, batch] of parts) {
    const runs: RuinBatch['runs'] = [];
    const ordered: THREE.BufferGeometry[] = [];
    let start = 0;
    for (let s = 0; s < siteCount; s++) {
      for (const part of batch.sites[s]) {
        const count = part.attributes.position.count;
        runs.push({ site: s, start, count });
        ordered.push(part);
        start += count;
      }
      // A merged batch casts as a whole: any site with parts in it shades.
      if (batch.cast && batch.sites[s].length) casts[s] = 1;
    }
    const geometry = mergeGeometries(ordered)!;
    for (const part of ordered) part.dispose();
    const index = new Uint32Array(start);
    for (let v = 0; v < start; v++) index[v] = v;
    geometry.setIndex(new THREE.BufferAttribute(index, 1).setUsage(THREE.DynamicDrawUsage));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = batch.cast;
    mesh.receiveShadow = batch.receive;
    group.add(mesh);
    batches.push({ geometry, runs });
  }
  for (let s = 0; s < siteCount; s++) {
    if (casts[s]) sites[s].caster = boxes[s].clone().expandByScalar(.35);
  }
  return { sites, batches };
}

/** Rewrite the index with the runs of shown sites; upload just that prefix. */
function packRuinBatch(batch: RuinBatch, sites: RuinSite[]): void {
  const index = batch.geometry.index!;
  const array = index.array as Uint32Array;
  let n = 0;
  for (const run of batch.runs) {
    if (!sites[run.site].shown) continue;
    for (let v = run.start, end = run.start + run.count; v < end; v++) array[n++] = v;
  }
  batch.geometry.setDrawRange(0, n);
  if (n) {
    index.addUpdateRange(0, n);
    index.needsUpdate = true;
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
  private readonly groundCover = new THREE.Group();
  private readonly shafts: THREE.InstancedMesh;
  private readonly skyMesh: THREE.Mesh;
  private readonly skyUniforms: {
    uZenith: { value: THREE.Color };
    uMidSky: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uWarmth: { value: number };
  };
  private readonly horizon = new THREE.Group();
  private readonly cornerRay = new THREE.Vector3();
  private readonly distantScenery = new THREE.Group();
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
  private readonly shrineSpill = new THREE.Uniform(Array.from({ length: SHRINE_COUNT }, () => new THREE.Vector4()));
  private readonly shrineBounce = new THREE.PointLight(0x15caff, 0, 12, 1.45);
  private readonly groundMist: THREE.InstancedMesh;
  private readonly meadowUniforms: MeadowSharedUniforms = {
    uTime: this.windUniforms.uTime,
    uWindStrength: this.windUniforms.uWindStrength,
    uWindDir: this.windUniforms.uWindDir,
    uWindScroll: { value: new THREE.Vector2(0, 0) },
    uGustWave: this.windUniforms.uGustWave,
    uSunDir: { value: new THREE.Vector3(-0.62, 0.44, -0.65).normalize() },
    uSunColor: { value: new THREE.Color('#fff1c2') },
    uShadowColor: { value: new THREE.Color('#497a91') },
    uRimColor: { value: new THREE.Color('#fff0b3') },
    uCloudShadowStrength: this.cloudShadowStrength,
    uWarmth: { value: 0 },
    uClimax: { value: 0 },
    uShrineSpill: this.shrineSpill,
    uPushers: this.windUniforms.uPushers,
    uWakeEnds: this.windUniforms.uWakeEnds,
    uPusherCount: this.windUniforms.uPusherCount,
    uPusherBounds: this.windUniforms.uPusherBounds,
    uTelegraphZones: { value: Array.from({ length: TELEGRAPH_ZONE_COUNT }, () => new THREE.Vector4(0, 0, 1, 0)) },
    uTelegraphEnds: { value: Array.from({ length: TELEGRAPH_ZONE_COUNT }, () => new THREE.Vector2()) },
    uTelegraphCount: { value: 0 },
    uTelegraphBounds: { value: new THREE.Vector4() },
  };
  private readonly noonShadowCol = new THREE.Color('#5986ac');
  private readonly duskShadowCol = new THREE.Color('#786d9f');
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

  private readonly meadowGrass: MeadowGrass;
  private fernLimit = 160;
  private availableFerns = 0;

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
  private readonly ivyGeo: THREE.BufferGeometry;
  private readonly contactGeo: THREE.BufferGeometry;
  private readonly contactMat: THREE.MeshBasicMaterial;
  private readonly rubbleGeo: THREE.BufferGeometry;
  private readonly mossCapGeo: THREE.BufferGeometry;
  private readonly lichenOutcropGeo: THREE.BufferGeometry;
  private readonly boulderGeo: THREE.BufferGeometry;
  private readonly archBeamGeo: THREE.BufferGeometry;
  private readonly shrineFoundationGeo: THREE.BufferGeometry;

  private readonly shrineCoreGeo: THREE.BufferGeometry;

  private readonly shrineGlyphs: THREE.InstancedMesh;
  private readonly shrineBeams: THREE.InstancedMesh;
  private readonly shrineState = new THREE.InstancedBufferAttribute(new Float32Array(SHRINE_COUNT * 4), 4);
  private readonly shrineSites = new Float64Array(SHRINE_COUNT * 3).fill(NaN);
  private readonly oakSites: DecorSite[] = [];
  private readonly brackenSites: DecorSite[] = [];
  private readonly fenceSites: DecorSite[] = [];
  private readonly cloudBounds: THREE.Sphere[] = [];
  private readonly cloudSphere = new THREE.Sphere();
  private readonly decorCulling = new Map<THREE.InstancedMesh, CulledDecor>();
  private readonly decorFrustum = new THREE.Frustum();
  private readonly clipMatrix = new THREE.Matrix4();
  private readonly previousSceneRender: THREE.Scene['onBeforeRender'];
  private readonly prepareScene: THREE.Scene['onBeforeRender'] = (renderer, scene, camera, geometry, material, group) => {
    this.previousSceneRender.call(scene, renderer, scene, camera, geometry, material, group);
    this.clipMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(this.root.matrixWorld);
    const sun = this.meadowUniforms.uSunDir.value;
    // Re-cull only when the view or the sun beam moved past float noise.
    const viewChanged = !this.clipMatrix.equals(this.lastClipMatrix) || !sun.equals(this.lastCullSun);
    if (viewChanged) {
      this.lastClipMatrix.copy(this.clipMatrix);
      this.lastCullSun.copy(sun);
      this.decorFrustum.setFromProjectionMatrix(this.clipMatrix);
    }
    // A convex ground disk under all four corner rays occludes the entire horizon.
    // Test below the lowest meadow elevation to include margin for the rolling terrain.
    let seesHorizon = false;
    for (let i = 0; i < 4; i++) {
      const ray = this.cornerRay.set(i & 1 ? 1 : -1, i & 2 ? 1 : -1, .5)
        .unproject(camera).sub(camera.position);
      if (ray.y >= 0) { seesHorizon = true; break; }
      const t = (-2 - camera.position.y) / ray.y;
      const x = camera.position.x + ray.x * t, z = camera.position.z + ray.z * t;
      if (x * x + z * z > 42 * 42) { seesHorizon = true; break; }
    }
    this.horizon.visible = seesHorizon;
    if (seesHorizon) {
      // Each cloud batch draws only while one of its drifting banks is in view.
      const drift = this.cloudUniforms.uScroll.value;
      for (let c = 0; c < this.cloudBatches.length; c++) {
        const batch = this.cloudBatches[c];
        let cloudsVisible = false;
        for (let i = 0; i < batch.banks.length; i++) {
          const bound = this.cloudSphere.copy(this.cloudBounds[batch.banks[i]]);
          bound.center.x = THREE.MathUtils.euclideanModulo(bound.center.x + drift.x * .14 + 152, 304) - 152;
          bound.center.z = THREE.MathUtils.euclideanModulo(bound.center.z + drift.y * .14 + 152, 304) - 152;
          if (this.decorFrustum.intersectsSphere(bound)) { cloudsVisible = true; break; }
        }
        batch.mesh.visible = cloudsVisible;
      }
    }
    for (let i = 0; i < this.culledBatches.length; i++) {
      const batch = this.culledBatches[i];
      batch.cull(this.decorFrustum, sun, viewChanged, batch.mesh === this.ferns ? this.fernLimit : undefined);
    }
    // Ruins are one merged draw per material. Drop each site that can neither
    // be seen nor shade the view from its index; repack only on a flip.
    if (viewChanged || this.ruinSitesStale) {
      this.ruinSitesStale = false;
      let flipped = false;
      for (let s = 0; s < this.ruinSites.length; s++) {
        const site = this.ruinSites[s];
        const show = seenOrShading(this.decorFrustum, sun, site.bound, site.caster);
        if (show === site.shown) continue;
        site.shown = show;
        flipped = true;
      }
      if (flipped) for (const batch of this.ruinBatches) packRuinBatch(batch, this.ruinSites);
    }
  };
  private readonly lastClipMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly lastCullSun = new THREE.Vector3();
  private readonly cloudBatches: { mesh: THREE.Mesh; banks: number[] }[] = [];
  private readonly ruinSites: RuinSite[] = [];
  private readonly ruinBatches: RuinBatch[] = [];
  private ruinSitesStale = false;
  private towerCulling!: CulledDecor;
  private readonly culledBatches: CulledDecor[] = [];
  private readonly groves: { sites: DecorSite[]; mesh: THREE.InstancedMesh }[] = [];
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
  private readonly noonFog = new THREE.Color('#89c7cf');
  private readonly duskFog = new THREE.Color('#c79d87');
  private readonly climaxFog = new THREE.Color('#522431');
  private readonly climaxZenith = new THREE.Color('#38213f');
  private readonly climaxMidSky = new THREE.Color('#9e2a2f');
  private readonly climaxHorizon = new THREE.Color('#e8592c');
  private readonly climaxKey = new THREE.Color('#ff8880');
  private readonly climaxSun = new THREE.Color('#ff6630');
  private readonly ashColor = new THREE.Color('#1f1218');
  private readonly emberColor = new THREE.Color('#ff431b').multiplyScalar(4.6);
  private readonly hotEmberColor = new THREE.Color('#ffdaa0').multiplyScalar(5);
  private lastAshMix = -1;
  private readonly noonZenith = new THREE.Color('#4b9be0');
  private readonly sunsetZenith = new THREE.Color('#75658a');
  private readonly noonMidSky = new THREE.Color('#8ad0ee');
  private readonly sunsetMidSky = new THREE.Color('#cf9386');
  private readonly noonHorizon = new THREE.Color('#c4ddcf');
  private readonly sunsetHorizon = new THREE.Color('#F7C382');
  private readonly noonSunCol = new THREE.Color('#fff1c2');
  private readonly sunsetSunCol = new THREE.Color('#ff9e52');
  private readonly noonHemiSky = new THREE.Color('#63b0ee');
  private readonly sunsetHemiSky = new THREE.Color('#908bc5');
  private readonly noonHemiGround = new THREE.Color('#415340');
  private readonly sunsetHemiGround = new THREE.Color('#514559');
  private readonly noonSunDir = new THREE.Vector3(-0.62, 0.44, -0.65).normalize();
  private readonly sunsetSunDir = new THREE.Vector3(-0.78, 0.25, -0.57).normalize();

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = 'BotwWorld';
    this.scene.add(this.root);
    this.root.add(this.groundCover);

    // 1. Atmospheric Fog & Background fallback
    this.fog = new THREE.Fog('#c5dbe3', 54, 158);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color('#8ECDF7');

    // 2. Warm Sunlit Directional Light + Sky/Meadow Hemisphere Bounce
    this.hemiLight = new THREE.HemisphereLight(this.noonHemiSky, this.noonHemiGround, .66);
    this.root.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(this.noonSunCol, 3.55);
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
    this.sunLight.shadow.bias = -0.00018;
    this.sunLight.shadow.normalBias = .018;
    this.sunLight.shadow.intensity = .95;
    this.sunLight.shadow.radius = 1.6;
    this.root.add(this.sunLight);
    this.root.add(this.sunLight.target);
    this.root.add(this.shrineBounce);

    this.bounceLight = new THREE.DirectionalLight('#9ED8FF', 0.48);
    this.bounceLight.position.set(18, 12, 22);
    this.root.add(this.bounceLight);

    // 3. Shared Painterly Stone & Ruin Materials
    this.ruinsStoneTex = this.trackTex(createRuinsStoneTexture());
    this.stoneMainMat = this.trackMat(
      createBotwToonMaterial({
        color: '#c2b290',
        map: this.ruinsStoneTex,
        rimColor: '#ffe7b3', climaxRimBoost: .24,
        rimStrength: 0.24,
        rimPower: 2.8,
      }),
    );
    this.shrineStoneMat = this.trackMat(createBotwToonMaterial({
      color: '#2d5466', map: this.ruinsStoneTex, rimColor: '#8bb4c1', rimStrength: 0.18,
    }));
    this.stoneDarkMat = this.trackMat(
      createBotwToonMaterial({
        color: '#8b8877', emissive: '#687063', emissiveIntensity: .20,
        map: this.ruinsStoneTex,
        rimColor: '#f5dca4', climaxRimBoost: .18,
        rimStrength: 0.20,
        rimPower: 3.0,
      }),
    );
    this.mossMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ffffff', vertexColors: true,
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
    [.71, -.79], [.681, -.77], [.707, -.737], [.69, .13], [.659, .157], [.687, .184],
    [.675, .78], [.644, .804], [.672, .824], [0.67, 1.12], [0.73, 1.18], [0.74, 1.28], [0.69, 1.375], [0, 1.375]], 64, 16, 0.09));
    this.pillarBaseGeo = this.trackGeo(turned([[0, -0.24], [0.98, -0.24], [1.04, -0.18], [1.04, -0.07], [0.96, 0], [0.85, 0.03],
    [0.84, 0.12], [0.90, 0.16], [0.88, 0.21], [0.79, 0.24], [0, 0.24]], 12));
    this.pillarCapBrokenGeo = this.trackGeo(this.createBrokenDrumGeometry(0.72, 0.85));
    this.pillarRuneBandGeo = this.trackGeo(combine(Array.from({ length: 12 }, (_, i) =>
      new THREE.CylinderGeometry(0.733, 0.736, 0.068, 5, 1, true, i * TAU / 12, 0.29))));
    this.mossCapGeo = this.trackGeo(this.buildMossCushion());
    this.ivyGeo = this.trackGeo(this.buildIvy());
    const contact = new THREE.RingGeometry(.19, 1, 24, 4).rotateX(-Math.PI * .5);
    const groundPoints = contact.attributes.position;
    const rgba = new THREE.Float32BufferAttribute(new Float32Array(groundPoints.count * 4), 4);
    for (let i = 0; i < groundPoints.count; i++) {
      const radius = Math.hypot(groundPoints.getX(i), groundPoints.getZ(i));
      rgba.setXYZW(i, .074, .146, .196, .22 * (1 - THREE.MathUtils.smoothstep(radius, .32, 1)));
    }
    this.contactGeo = this.trackGeo(contact.setAttribute('color', rgba));
    this.contactMat = this.trackMat(new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true,
      polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    this.rubbleGeo = this.trackGeo(this.createBrokenDrumGeometry(.54, .65));
    this.boulderGeo = this.trackGeo(this.createSculptedRockGeometry(1.0, 0.82, 19));
    this.lichenOutcropGeo = this.trackGeo(this.buildLichenOutcrop());
    this.archBeamGeo = this.trackGeo(this.createArchStones());
    this.shrineFoundationGeo = this.trackGeo(new THREE.CylinderGeometry(1.62, 1.88, 0.28, 8));
    this.shrineCoreGeo = this.trackGeo(new THREE.OctahedronGeometry(0.34, 0));

    // 4. Build Sky Dome + Drifting Stylized Clouds + Distant Hyrule Mountains
    const skyBuild = this.createSkyDome();
    this.skyMesh = skyBuild.mesh;
    this.skyUniforms = skyBuild.uniforms;
    this.root.add(this.horizon);
    this.horizon.add(this.skyMesh);

    this.cloudUniforms = this.buildPainterlyClouds();
    this.horizon.add(this.cloudGroup);

    const vistaBuild = this.buildDistantMountainsAndMist();
    this.mountainUniforms = vistaBuild.mountainUniforms;
    this.mistSeaMat = vistaBuild.mistSeaMat;

    // 5. Build Rolling Meadow Terrain, Central Sun Dial Relief, & Outer Cliff Rim Stones
    this.buildTerrainAndPlaza();
    this.shafts = this.buildSunShafts();
    this.groundMist = this.buildGroundMist();

    // 6. Build Continuous Lush Grass Carpet, Plaza Crack Tufts & 3 Wildflower Species
    this.meadowGrass = new MeadowGrass({
      uniforms: this.meadowUniforms,
      arenaRadius: ARENA_RADIUS,
      isClearForDecor: (x, z, footprint) => this.clearForDecor(x, z, footprint),
    });
    this.root.add(this.meadowGrass.group);

    // 7. Ruins & Interactive Shrines containers
    this.root.add(this.obstaclesGroup);
    const shrines = this.buildShrines();
    this.shrineGlyphs = shrines.glyphs;
    this.shrineBeams = shrines.beams;
    const perimeter = this.buildPerimeter();
    this.trees = perimeter.trunks;
    this.crowns = perimeter.crowns;
    this.ferns = perimeter.ferns;
    this.fences = perimeter.fences;
    const beforeWildlife = new Set(this.root.children);
    this.wildlife = new AmbientWildlife(this.root);
    const wildlifeNodes = this.root.children.filter(child => !beforeWildlife.has(child));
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

    // Freeze the static scene graph. The sun rig, the player-centred sky dome,
    // wildlife and the self-managed grass keep their automatic matrices.
    const animated = new Set<THREE.Object3D>([this.sunLight, this.sunLight.target, this.shrineBounce,
      this.horizon, this.meadowGrass.group, ...wildlifeNodes]);
    for (const child of this.root.children) if (!animated.has(child)) freezeStatic(child);
    for (const child of this.horizon.children) if (child !== this.skyMesh) freezeStatic(child);
    for (const node of [this.root, this.horizon]) {
      node.updateMatrix();
      node.matrixAutoUpdate = false;
    }
    this.previousSceneRender = scene.onBeforeRender;
    scene.onBeforeRender = this.prepareScene;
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

    // Clear previous ruin batches cleanly (source geometries & materials are shared)
    this.clearRuinBatches();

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

    // Warp the contact gradients to the actual landscape, including shrine bases.
    // These are temporary source geometries; batchStaticSites bakes one draw.
    const contacts: THREE.BufferGeometry[] = [];
    for (const obs of obstacles) {
      const contact = this.contactGeo.clone();
      const p = contact.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = obs.x + p.getX(i) * obs.radius * 1.52;
        const z = obs.z + p.getZ(i) * obs.radius * 1.42;
        p.setXYZ(i, x, getTerrainHeight(x, z) + .024, z);
      }
      contacts.push(contact);
      this.obstaclesGroup.add(new THREE.Mesh(contact, this.contactMat));
    }
    // Site i owns ruin child i and contact child obstacles.length + i.
    this.batchRuinSites(obstacles.length);
    for (const contact of contacts) contact.dispose();
    // Re-apply foliage placement culling around obstacle footprints
    this.meadowGrass.refreshPlacement((x, z, footprint) => this.clearForDecor(x, z, footprint));
    this.placePerimeter();
  }

  private batchRuinSites(siteCount: number): void {
    const children = this.obstaclesGroup.children;
    const siteOf = new Map<THREE.Object3D, number>();
    // Ruin i was added first, its contact gradient after all ruins.
    for (let i = 0; i < children.length; i++) siteOf.set(children[i], i % siteCount);
    const { sites, batches } = batchStaticSites(this.obstaclesGroup, siteCount, child => siteOf.get(child)!);
    this.ruinSites.length = 0;
    this.ruinSites.push(...sites);
    this.ruinBatches.length = 0;
    this.ruinBatches.push(...batches);
    this.ruinSitesStale = true;
    freezeStatic(this.obstaclesGroup);
  }

  private clearRuinBatches(): void {
    for (const child of this.obstaclesGroup.children) (child as THREE.Mesh).geometry.dispose();
    this.obstaclesGroup.clear();
    this.ruinSites.length = 0;
    this.ruinBatches.length = 0;
  }

  public getDepthPrepassExclusions(): THREE.Object3D[] {
    return [...this.meadowGrass.getDepthPrepassExclusions(), this.groundCover, this.skyMesh, this.cloudGroup, this.distantScenery];
  }

  public setQuality(quality: 'high' | 'low'): void {
    this.lowQuality = quality === 'low';
    if (this.lowQuality) {
      this.enemyIds.fill(-1, 6);
      for (let i = 6; i < PUSHER_COUNT; i++) this.windUniforms.uPushers.value[i].w = 0;
    }
    this.wildlife.setQuality(this.lowQuality);
    this.shafts.visible = !this.lowQuality;
    this.moteMesh.count = this.lowQuality ? 24 : DAY_MOTES;
    this.lastAshMix = -1;
    this.meadowGrass.setQuality(quality);
    this.fernLimit = quality === 'low' ? 36 : 160;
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
    for (const z of this.meadowUniforms.uTelegraphZones.value) z.w = 0;
    this.meadowUniforms.uTelegraphCount.value = 0;
    this.fallbackWind.scrollX = this.fallbackWind.scrollZ = 0;
    for (const m of this.moteSlots) {
      m.x = m.ox;
      m.z = m.oz;
    }
    this.wildlife.setHabitat(this.meadowGrass.grassMesh, this.trees, this.ruinPerches);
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
    this.updateTelegraphZones(snapshot);
  }

  private updateTelegraphZones(snapshot: WorldSnapshot): void {
    const zones = this.meadowUniforms.uTelegraphZones.value;
    const ends = this.meadowUniforms.uTelegraphEnds.value;
    const enemies = snapshot.enemies;
    let count = 0;
    let minX = 1e6, minZ = 1e6, maxX = -1e6, maxZ = -1e6;

    // Two passes: bosses first so Warden/Stalker danger rings always get a slot, then other telegraphs.
    for (let pass = 0; pass < 2 && count < TELEGRAPH_ZONE_COUNT; pass++) {
      const wantBoss = pass === 0;
      for (let i = 0; i < enemies.length && count < TELEGRAPH_ZONE_COUNT; i++) {
        const e = enemies[i];
        if (e.hp <= 0 || e.isBoss !== wantBoss) continue;
        if (e.telegraphKind === 'none' || e.telegraphProgress <= 0.01) continue;

        const strength = THREE.MathUtils.smoothstep(e.telegraphProgress, 0.01, 0.10);
        let sx = e.x;
        let sz = e.z;
        let ex = sx;
        let ez = sz;
        let radius = 1.5;

        if (e.telegraphKind === 'slam') {
          sx = ex = e.telegraphTargetX;
          sz = ez = e.telegraphTargetZ;
          radius = Math.max(1.5, e.telegraphRadius || 3.5) + 0.35;
        } else if (e.telegraphKind === 'laser') {
          sx = ex = e.telegraphTargetX;
          sz = ez = e.telegraphTargetZ;
          radius = Math.max(0.85, e.telegraphRadius || 1.15) + 0.25;
        } else if (e.telegraphKind === 'lunge') {
          const dx = e.telegraphTargetX - e.x;
          const dz = e.telegraphTargetZ - e.z;
          const len = Math.sqrt(dx * dx + dz * dz);
          const dist = Math.max(1.8, len);
          const nx = len > 1e-4 ? dx / len : Math.sin(e.facingAngle);
          const nz = len > 1e-4 ? dz / len : Math.cos(e.facingAngle);
          ex = sx + nx * dist;
          ez = sz + nz * dist;
          radius = Math.max(0.75, (e.telegraphRadius || 0.65) * 1.6) * 0.5 + 0.34;
        } else if (e.telegraphKind === 'volley') {
          radius = Math.max(e.kind === 'stalker' ? 6.2 : 5.5, e.telegraphRadius) + 0.35;
        } else {
          continue;
        }

        zones[count].set(sx, sz, radius, strength);
        ends[count].set(ex, ez);
        const pad = radius + 0.5;
        minX = Math.min(minX, sx - pad, ex - pad);
        minZ = Math.min(minZ, sz - pad, ez - pad);
        maxX = Math.max(maxX, sx + pad, ex + pad);
        maxZ = Math.max(maxZ, sz + pad, ez + pad);
        count++;
      }
    }

    for (let i = count; i < TELEGRAPH_ZONE_COUNT; i++) zones[i].w = 0;
    this.meadowUniforms.uTelegraphCount.value = count;
    this.meadowUniforms.uTelegraphBounds.value.set(minX, minZ, maxX, maxZ);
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
    // Wave two starts at 60 s. Its 84 s swarm is only .08 along the simulation's warmth curve.
    const dusk = .78 * THREE.MathUtils.smoothstep(warmth, .006, .11)
      + .22 * THREE.MathUtils.smoothstep(warmth, .11, .55);
    const climax = THREE.MathUtils.smoothstep(warmth, 0.55, 1);
    const animTime = reducedMotion ? 0 : elapsed;

    // Auto-sync obstacles if snapshot provides them and they haven't been synced yet
    if (snapshot.obstacles && snapshot.obstacles.length !== this.cachedObstacles.length) {
      this.syncObstacles(snapshot.obstacles);
    }

    // 1. Update Sun, Sky, Clouds, Mountains, and Atmospheric Fog with sunWarmth (0..1)
    const sunDir = this.tmpVec3
      .copy(this.noonSunDir)
      .lerp(this.sunsetSunDir, dusk)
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
    this.sunLight.intensity = (3.55 + .22 * dusk) * (1 - .33 * climax);
    const snapStep = 46 / this.sunLight.shadow.mapSize.x;
    const targetX = Math.round(px / snapStep) * snapStep;
    const targetZ = Math.round(pz / snapStep) * snapStep;
    this.sunLight.target.position.set(targetX, py, targetZ);
    this.sunLight.position.set(
      targetX + sunDir.x * 38,
      py + sunDir.y * 38,
      targetZ + sunDir.z * 38,
    );
    this.sunLight.target.updateMatrixWorld();

    this.hemiLight.color.copy(this.noonHemiSky).lerp(this.sunsetHemiSky, dusk);
    this.hemiLight.groundColor.copy(this.noonHemiGround).lerp(this.sunsetHemiGround, dusk);
    this.hemiLight.intensity = THREE.MathUtils.lerp(.66, .56, dusk);

    // Update Painterly Clouds
    this.cloudUniforms.uTopColor.value
      .setHex(0xffedcc)
      .lerp(this.tmpColorA.setHex(0xffd99e), warmth);
    this.cloudUniforms.uBellyColor.value
      .setHex(0x9caec9)
      .lerp(this.tmpColorB.setHex(0x8f5e7e), warmth);
    this.cloudUniforms.uRimColor.value
      .setHex(0xfff6d6)
      .lerp(this.tmpColorA.setHex(0xffb057), warmth);
    this.cloudUniforms.uSunDir.value.copy(sunDir);
    this.cloudUniforms.uScroll.value.set(wind.scrollX, wind.scrollZ);
    this.cloudShadowStrength.value = (this.lowQuality ? .85 : 1) * (1 - 0.55 * climax) * (reducedMotion ? 0.45 : 1);

    // Sync shared BotW meadow lighting, wind & cloud shadow uniforms (zero allocations)
    this.meadowUniforms.uSunDir.value.copy(sunDir);
    this.meadowUniforms.uSunColor.value.copy(this.noonSunCol).lerp(this.sunsetSunCol, dusk).lerp(this.climaxSun, climax);
    this.meadowUniforms.uShadowColor.value.copy(this.noonShadowCol).lerp(this.duskShadowCol, dusk).lerp(this.climaxShadowCol, climax);
    this.meadowUniforms.uRimColor.value.copy(this.noonRimCol).lerp(this.duskRimCol, dusk).lerp(this.climaxRimCol, climax);
    this.meadowUniforms.uWindScroll.value.set(wind.scrollX, wind.scrollZ);
    this.meadowUniforms.uWarmth.value = dusk;
    this.meadowUniforms.uClimax.value = climax;
    this.groundMist.visible = climax > .015;

    // Update Distant Hyrule Mountain Ring & Valley Mist Sea
    this.mountainUniforms.uRockLit.value
      .setHex(0x899f98)
      .lerp(this.tmpColorA.setHex(0xb87c68), warmth);
    this.mountainUniforms.uRockShadow.value
      .setHex(0x415e75)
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
    this.updateShrines(snapshot.shrines, px, pz);

    // 4. Sync Breakable Ancient Clay Pots
    this.updatePots(animTime, snapshot.pots);

    // 5. Update Floating Golden Pollen & Wind Leaf Motes
    this.updateFloatingMotes(step, animTime, px, pz, reducedMotion, climax, wind);
    this.wildlife.update(step, snapshot, wind, reducedMotion);
  }

  public dispose(): void {
    if (this.scene.onBeforeRender === this.prepareScene) this.scene.onBeforeRender = this.previousSceneRender;
    this.wildlife.dispose();
    this.meadowGrass.dispose();
    this.root.remove(this.meadowGrass.group);
    this.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
    });
    this.clearRuinBatches();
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
      uDrift: this.meadowUniforms.uWindScroll,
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
          uniform vec2 uDrift;
          ${MEADOW_NOISE_GLSL}

          void main() {
            vec3 dir = normalize(vWorldDir + vec3(1e-5));
            vec3 sDir = normalize(vec3(uSunDir.x, mix(.114, .11, uWarmth), uSunDir.z));

            float up = clamp(dir.y, 0.0, 1.0);
            // Smooth 3-stop painterly sky dome gradient
            vec3 lowerBlend = mix(uHorizon, uMidSky, smoothstep(-0.02, 0.13, up));
            vec3 skyCol = mix(lowerBlend, uZenith, pow(max(0.0001, smoothstep(0.055, 0.34, up)), 0.85));

            // Below-horizon soft warm mist bounce
            float below = clamp(-dir.y * 3.5, 0.0, 1.0);
            skyCol = mix(skyCol, uHorizon * 0.94, below);

            // Golden sun disc + atmospheric BotW solar corona
            float sunDot = clamp(dot(dir, sDir), 0.0, 1.0);
            float sunDisc = smoothstep(.99965, .99980, sunDot);
            float sunInnerHalo = pow(max(0.0001, sunDot), 160.0) * (1.08 + uWarmth * 0.28);
            float sunWideGlow = pow(max(0.0001, sunDot), 10.0) * (0.18 + uWarmth * 0.26) * (1.0 - up * 0.55);

            skyCol *= mix(vec3(.89,1.08,1.25),vec3(1.),uWarmth);
            float aureole = pow(sunDot, 145.);
            float innerCorona = pow(sunDot, 690.);
            skyCol *= mix(vec3(1.),vec3(1.,.79,.42),pow(sunDot,35.));
            skyCol += uSunColor * (vec3(1.,.94,.76) * sunDisc * 7.5
              + vec3(2.8,1.48,.46) * innerCorona
              + vec3(1.36,.71,.18) * sunInnerHalo + vec3(.79,.58,.34) * sunWideGlow);
            skyCol = mix(skyCol, skyCol*vec3(1.1,.94,.71),aureole*.48);

            // Subtle painterly atmospheric horizon bands
            vec2 sheet = dir.xz / max(.12, up + .14);
            sheet += uDrift * .0008;
            float shear = botwVNoise(sheet * 1.8);
            float veil = botwFbm3(vec2(sheet.x * 2.4, sheet.y * 11. + shear * 3.));
            float wisps = smoothstep(.49, .74, veil) * smoothstep(.015,.25,up);
            skyCol = mix(skyCol, mix(uMidSky,uSunColor,.72), wisps * .28 * (1.-innerCorona));

            gl_FragColor = vec4(skyCol, 1.0);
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
          varying vec3 vPaint;
          uniform vec2 uScroll;
          attribute vec2 aCluster;
          void main() {
            vLocalY = normal.y;
            vPaint = vec3(position.x-aCluster.x,position.y,position.z-aCluster.y);
            vec4 worldPos = modelMatrix * vec4(position, 1.0);
            vec2 wrapped = mod(aCluster + uScroll * .14 + 152., 304.) - 152.;
            // Collapse each entire cloud beyond the horizon before it wraps.
            float edge = 1. - smoothstep(131.,151.,max(abs(wrapped.x),abs(wrapped.y)));
            worldPos.xz = wrapped + (worldPos.xz-aCluster)*edge;
            worldPos.y *= edge;
            vNormalW = normalize(mat3(modelMatrix) * normal + vec3(1e-5));
            vViewDir = normalize(cameraPosition - worldPos.xyz + vec3(1e-5));
            vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
            gl_Position = clipPos;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          varying float vLocalY;
          varying vec3 vPaint;
          ${MEADOW_NOISE_GLSL}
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

            vec2 panel = vec2(vPaint.x*.38+vPaint.z*.22, vPaint.y*.62);
            float billow = botwFbm3(panel+1.6*botwVNoise(panel*.64));
            celBand = clamp(celBand*.82 + .25*smoothstep(.33,.69,billow+ndl*.13-.09),0.,1.);
            vec3 col = mix(uBellyColor, uTopColor, celBand);

            // Silver-gold sunlit rim lining
            float fresnel = pow(max(0.0001, 1.0 - clamp(dot(n, vDir), 0.0, 1.0)), 2.4);
            float sunForward = pow(max(0.0001, clamp(dot(-vDir, sDir) * 0.5 + 0.5, 0.0, 1.0)), 2.0);
            col += uRimColor * fresnel * (.045 + sunForward * .14);

            gl_FragColor = vec4(col * 1.48, 1.0);
          }
        `,
      }),
    );

    // Build contiguous banks on closed cross sections. Broad convective domes
    // share one shadow shelf. Small lateral lobes break the sunlit contour.
    const rng = createSeededRandom(55123);
    const banks: THREE.BufferGeometry[] = [];
    for (let bank = 0; bank < 29; bank++) {
      const bearing = bank * 2.39996 + rng() * .24;
      const angle = bank === 1 ? -2.55 : bank === 2 ? -1.25 : bearing;
      const radius = 107 + rng() * 31;
      // Leave a sunbreak in the bank between the northern mesas.
      const sunbreak = Math.max(0, Math.cos(angle + 1.66));
      const highBank = 14 + rng() * 18 + 28 * sunbreak ** 32 + 27 * Math.max(0, Math.cos(angle + 2.35)) ** 36;
      const altitude = bank === 1 ? 17 : bank === 2 ? 19 : highBank;
      const cx = Math.cos(angle) * radius, cz = Math.sin(angle) * radius;
      const width = 8 + rng() * 14, depth = 3 + rng() * 5, height = 3.6 + rng() * 6.8;
      const g = new THREE.BufferGeometry();
      const loops = 42, slices = 16;
      const coords: number[] = [], indices: number[] = [];
      const centers = new THREE.Float32BufferAttribute(new Float32Array((loops + 1) * slices * 2), 2);
      const lobes = Array.from({ length: 11 }, (_, i) => ({
        x: (i / 10 - .5) * 1.48 + (rng() - .5) * .11,
        width: .15 + rng() * .22, h: .38 + rng() * .63, z: (rng() - .5) * .68,
        y: .12 + rng() * .24,
      }));
      for (let j = 0; j <= loops; j++) {
        const x = j * 2 / loops - 1;
        const edge = Math.sqrt(Math.max(0, 1 - x * x));
        for (let k = 0; k < slices; k++) {
          const a = k * TAU / slices, sy = Math.sin(a), lateral = Math.cos(a);
          let profile = edge * .43;
          for (const l of lobes) {
            const dx = (x - l.x) / l.width;
            const along = l.y * sy + l.z * lateral, across = l.y * lateral - l.z * sy;
            const section = l.h * l.h * (1 - dx * dx) - across * across;
            if (section > 0) profile = Math.max(profile, along + Math.sqrt(section));
          }
          profile *= Math.min(1, edge * 2);
          const roll = .045 * Math.sin(x * 21 + lateral * 4) * edge;
          coords.push(x * width, (sy < 0 ? sy * .26 : sy) * profile * height + roll,
            lateral * profile * depth + x * x * .6);
          centers.setXY(j * slices + k, cx, cz);
          if (j > 0) {
            const k1 = (k + 1) % slices;
            const h = j * slices + k, n = j * slices + k1, prev = h - slices;
            indices.push(h, n, prev, prev, n, n - slices);
          }
        }
      }
      g.setIndex(indices);
      g.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
      g.rotateY(-angle + Math.PI / 2).translate(cx, altitude, cz);
      g.computeVertexNormals();
      g.setAttribute('aCluster', centers);
      this.cloudBounds.push(new THREE.Sphere(new THREE.Vector3(cx, altitude, cz), width + height + depth));
      banks.push(g);
    }
    // Six draws by bearing, each shown only while one of its drifting banks is
    // inside the view. The banks keep their exact geometry and wrap behaviour.
    const groups = 6;
    for (let g = 0; g < groups; g++) {
      const members: number[] = [];
      for (let bank = 0; bank < banks.length; bank++) {
        const center = this.cloudBounds[bank].center;
        const bearing = Math.atan2(center.z, center.x) / TAU + .5;
        if (Math.min(groups - 1, Math.floor(bearing * groups)) === g) members.push(bank);
      }
      if (!members.length) continue;
      const clouds = new THREE.Mesh(this.trackGeo(combine(members.map(bank => banks[bank]))), cloudMat);
      clouds.name = 'SunlitCumulusBanks';
      clouds.renderOrder = -900;
      clouds.frustumCulled = false;
      this.cloudGroup.add(clouds);
      this.cloudBatches.push({ mesh: clouds, banks: members });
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
            varying vec2 vRidgeXZ;
            varying float vHeight;
            attribute float mountainLayer;
            varying float vHaze;
            void main() {
              vRidgeXZ = position.xz;
              vHeight = position.y;
              vHaze = mountainLayer;
              vec4 worldPos = modelMatrix * vec4(position, 1.0);
              vNormalW = normalize(mat3(modelMatrix) * normal + vec3(1e-5));
              vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
              gl_Position = clipPos;
            }
          `,
          fragmentShader: /* glsl */ `
            varying vec3 vNormalW;
            varying vec2 vRidgeXZ;
            varying float vHeight;
            ${MEADOW_NOISE_GLSL}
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

              vec2 face = vec2(vRidgeXZ.x*.31+vRidgeXZ.y*.22,vHeight*.82);
              float bedding=botwVNoise(face*vec2(.31,1.8)) + .45*botwVNoise(face*vec2(.72,4.2));
              float gully=botwVNoise(face*vec2(1.7,.26)+bedding*.53);
              rock *= .77 + .24*smoothstep(.32,.89,bedding) + .11*gully;
              rock = mix(rock,uRockShadow,.23*smoothstep(.58,.82,gully));
              if (vHaze > .32 && vHaze < .35) {
                rock = mix(vec3(.085,.156,.139), vec3(.19,.28,.22), band);
              }
              if (vHaze < .18) {
                vec3 green = mix(vec3(.044,.114,.092),vec3(.20,.28,.11),
                  smoothstep(.3,.72,ndl)*(.84+.16*gully));
                rock = mix(rock,green, vHaze < .14 ? .97 : smoothstep(.05,.67,n.y));
              }
              if (vHaze > .13 && vHaze < .16) {
                float clearing = smoothstep(.44,.67,botwVNoise(vRidgeXZ*.075)) * smoothstep(.15,.80,n.y);
                rock = mix(rock, vec3(.38,.354,.17)*(.64+.36*band), clearing*.74);
              }
              // Alpine sunlit snow/limestone ridges on high peaks
              float snowMask = smoothstep(15., 24., vHeight+2.*gully) * smoothstep(0.25, 0.75, n.y + ndl * 0.30);
              float rimAngle = atan(vRidgeXZ.y,vRidgeXZ.x) + 2.35;
              float caldera = vHaze > .54 && vHaze < .70 ? 1.-smoothstep(.028,.095,abs(rimAngle)) : 0.;
              float cone = vHaze > .54 && vHaze < .70 ? (1.-smoothstep(.15,.23,abs(rimAngle)))*smoothstep(8.,18.,vHeight) : 0.;
              rock = mix(rock, uSnowColor, snowMask * .67 * (1.-cone));
              float spur = .5+.5*cos(rimAngle*96.+gully*2.7+vHeight*.19);
              rock = mix(rock, mix(vec3(.065,.092,.139),vec3(.49,.38,.31),spur*(.32+.68*band)),cone);

              // Atmospheric distance haze thicker near valley base, clearer at peaks
              float baseMist = 1.0 - smoothstep(-4.0, 8.0+2.*gully, vHeight);
              float haze = clamp(.035 + vHaze * .80 + baseMist * (.15 + .07*gully), 0.0, .90);
              vec3 aerial = mix(uHazeColor * vec3(.65,1.05,1.19),uHazeColor*1.52,vHaze);
              float solar = pow(max(.001,dot(normalize(vRidgeXZ),normalize(uSunDir.xz))), 24.);
              aerial += vec3(.32,.18,.045)*solar*vHaze;
              vec3 finalCol = mix(rock, aerial, haze*(1.-.53*cone));
              finalCol += vec3(2.3,.57,.055)*caldera*smoothstep(24.4,26.,vHeight) * (.19+.81*pow(spur,3.));

              gl_FragColor = vec4(finalCol, 1.0);
            }
          `,
        }),
      );

    const ridges = [this.buildRidge(0), this.buildRidge(1), this.buildRidge(2), this.buildRidge(3), this.buildRidge(4)];
    const ring = combine(ridges);
    // Eight 45-degree wedges: a view toward the horizon draws two to four.
    for (const wedge of splitByAzimuth(ring, 8)) {
      const mountains = new THREE.Mesh(this.trackGeo(wedge), mountainMaterial);
      mountains.renderOrder = -820;
      this.distantScenery.add(mountains);
    }
    ring.dispose();
    this.horizon.add(this.distantScenery);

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
          uniform float uTime;
          void main() {
            vRad = length(position.xz);
            vWorldXZ = position.xz;
            vec3 p = position;
            p.y += 1.15*sin(p.x*.095+uTime*.045)*cos(p.z*.071);
            vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
            gl_Position = clipPos;
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vRad;
          varying vec2 vWorldXZ;
          ${MEADOW_NOISE_GLSL}
          uniform vec3 uMistColor;
          uniform float uTime;
          void main() {
            float innerFade = smoothstep(48.0, 58.0, vRad);
            float outerFade = 1.0 - smoothstep(104.0, 126.0, vRad);
            float swirl = sin(vWorldXZ.x * 0.08 + uTime * 0.35) * cos(vWorldXZ.y * 0.07 - uTime * 0.25) * 0.12 + 0.88;
            float bank = botwFbm3(vWorldXZ * vec2(.09,.15) + vec2(uTime*.018,0.));
            float alpha = .63 * innerFade * outerFade * swirl * smoothstep(.18,.76,bank);
            gl_FragColor = vec4(uMistColor * 1.03, alpha);
          }
        `,
      }),
    );
    const mistMesh = new THREE.Mesh(mistGeo, mistSeaMat);
    mistMesh.position.y = -4.4;
    mistMesh.frustumCulled = false;
    mistMesh.renderOrder = -800;
    this.distantScenery.add(mistMesh);
    this.buildPlume();

    return { mountainUniforms, mistSeaMat };
  }

  private buildSunShafts(): THREE.InstancedMesh {
    const geo = this.trackGeo(new THREE.CylinderGeometry(1, 1, 1, 20, 1, true).translate(0, .5, 0));
    const mat = this.trackMat(new THREE.ShaderMaterial({
      uniforms: {
        uSun: this.skyUniforms.uSunDir, uColor: this.skyUniforms.uSunColor,
        uTime: this.windUniforms.uTime
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `
        uniform vec3 uSun;
        varying vec3 vSurface, vEye;
        varying float vGround;
        void main() {
          vec3 foot = instanceMatrix[3].xyz;
          vec3 size = vec3(instanceMatrix[0].x,instanceMatrix[1].y,instanceMatrix[2].z);
          vec3 p = position * size;
          p.xz += p.y * uSun.xz / max(.24,uSun.y);
          vec3 surface = foot + p;
          vEye = cameraPosition - foot;
          vEye.xz -= vEye.y * uSun.xz / max(.24,uSun.y);
          vEye /= size;
          vSurface = position;
          vGround = length(cameraPosition-surface);
          gl_Position = projectionMatrix * viewMatrix * vec4(surface,1.);
        }`,
      fragmentShader: `
        varying vec3 vSurface, vEye;
        varying float vGround;
        uniform vec3 uColor; uniform float uTime;
        void main() {
          // Integrate the chord inside the shaft up to its lower/upper plane.
          vec3 viewRay = normalize(vSurface-vEye+vec3(.00001));
          float sideExit = -2.*dot(vSurface.xz,viewRay.xz) / max(.001,dot(viewRay.xz,viewRay.xz));
          float capExit = viewRay.y < 0. ? -vSurface.y/min(-.0001,viewRay.y)
                                           : (1.-vSurface.y)/max(.0001,viewRay.y);
          float chord = clamp(min(sideExit,capExit),0.,3.);
          vec3 mid = vSurface + .5*chord*viewRay;
          float density = max(0.,1.-dot(mid.xz,mid.xz));
          float veil = chord*density*density * smoothstep(0.,.16,mid.y)
                     * (1.-smoothstep(.59,1.,mid.y)) * smoothstep(2.,11.,vGround);
          float dust = .87+.13*sin(mid.x*21.+mid.z*11.+uTime*.24);
          gl_FragColor = vec4(uColor * vec3(1.42,.84,.30), .085*veil*dust);
        }`,
    }));
    const feet = [[-30, -34, 1.2, 6], [-28.4, -36, .58, 7.4],
      [15.5, -44, 1.05, 7.6], [17.6, -45.8, .63, 8.3]];
    const mesh = new THREE.InstancedMesh(geo, mat, feet.length);
    mesh.name = 'SunThroughCanopy';
    for (let i = 0; i < feet.length; i++) {
      const [x, z, r, h] = feet[i];
      mesh.setMatrixAt(i, this.dummyObj.matrix.makeScale(r, h, r * .73)
        .setPosition(x, getTerrainHeight(x, z) - .1, z));
    }
    mesh.frustumCulled = false;
    this.root.add(mesh);
    return mesh;
  }

  private buildPlume(): void {
    const azimuth = -2.35, phi = azimuth + 3.62;
    const r = 151 + 3.8 * Math.sin(phi * 6) + 2 * Math.cos(phi * 13);
    const billows: THREE.BufferGeometry[] = [];
    // A narrow vent widens into a sheared bank of overlapping ash billows.
    for (let i = 0; i < 17; i++) {
      const t = i / 16, overhang = Math.max(0, t - .54);
      const width = .77 + 2.45*t + 1.86*overhang;
      const x = t*t*8.6 + Math.sin(i*1.72)*width*.36;
      const y = Math.min(t*13.4, 8.9) + Math.sin(i*1.12)*.57;
      billows.push(this.createCrownLobe(i, 1).scale(width, .82+1.10*t, width*.76)
        .translate(x, y, Math.sin(i*2.39)*width*.6));
    }
    const geo = this.trackGeo(combine(billows));
    const mat = this.trackMat(new THREE.ShaderMaterial({
      uniforms: { uTime: this.windUniforms.uTime, uHaze: this.skyUniforms.uMidSky },
      transparent: true, depthWrite: false,
      vertexShader: `varying vec3 vLocal; varying vec3 vNormal; uniform float uTime;
        void main() {
          vLocal=position; vNormal=normal;
          vec3 p=position;
          p.x+=.12*p.y*sin(p.y*.38-uTime*.22);
          gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
        }`,
      fragmentShader: `varying vec3 vLocal; varying vec3 vNormal; uniform float uTime; uniform vec3 uHaze;
        ${MEADOW_NOISE_GLSL}
        void main() {
          float eddy=botwVNoise(vLocal.xz*.54+vec2(vLocal.y*.45,-uTime*.095));
          float light=smoothstep(-.40,.75,vNormal.y+.58*eddy);
          vec3 ash=mix(vec3(.09,.112,.15),uHaze,.18+.36*light);
          gl_FragColor=vec4(ash,.44+.30*eddy);
        }`,
    }));
    const plume = new THREE.Mesh(geo, mat);
    plume.name = 'CalderaPlume';
    plume.position.set(Math.cos(azimuth) * r, 24.7, Math.sin(azimuth) * r);
    plume.frustumCulled = false;
    this.distantScenery.add(plume);
  }

  private buildGroundMist(): THREE.InstancedMesh {
    const geo = this.trackGeo(new THREE.PlaneGeometry(1, 1, 16, 3).rotateX(-Math.PI / 2));
    const mat = this.trackMat(new THREE.ShaderMaterial({
      uniforms: { uTime: this.windUniforms.uTime, uClimax: this.meadowUniforms.uClimax },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      vertexShader: `
        varying vec2 vUv;
        varying vec2 vWorld;
        uniform float uTime;
        void main() {
          vUv = uv;
          vec4 p = instanceMatrix * vec4(position,1.);
          float drift = p.x*.31 + p.z*.16 + uTime*.29;
          p.xz += vec2(.85,.46)*sin(drift);
          p.y += .21*sin(drift+uv.y*1.9);
          vWorld = p.xz;
          gl_Position = projectionMatrix * modelViewMatrix * p;
        }`,
      fragmentShader: `
        varying vec2 vUv;
        varying vec2 vWorld;
        uniform float uTime, uClimax;
        ${MEADOW_NOISE_GLSL}
        void main() {
          vec2 offset = (vUv-.5)*2.;
          float feather = 1.-smoothstep(.07,1.,dot(offset,offset));
          float wisp = botwFbm3(vWorld*vec2(.18,.46)+vec2(-uTime*.08,uTime*.025));
          vec3 mist = mix(vec3(.104,.048,.161),vec3(.39,.071,.128),wisp);
          gl_FragColor = vec4(mist,uClimax*.68*feather*smoothstep(.20,.66,wisp));
        }`,
    }));
    const mesh = new THREE.InstancedMesh(geo, mat, 22);
    mesh.name = 'WardenGroundMist';
    const rng = createSeededRandom(0x415348);
    for (let i = 0; i < mesh.count; i++) {
      const a = i * 2.4, r = 9 + rng() * 16;
      const x = Math.cos(a)*r, z = Math.sin(a)*r;
      this.dummyObj.position.set(x, getTerrainHeight(x,z) + .55 + rng()*.43, z);
      this.dummyObj.rotation.set(0, -a - .9 + rng()*.50, 0);
      this.dummyObj.scale.set(8+rng()*6, 1, 2.4+rng()*2.9);
      this.dummyObj.updateMatrix();
      mesh.setMatrixAt(i,this.dummyObj.matrix);
    }
    mesh.visible = false;
    this.root.add(mesh);
    return mesh;
  }

  private buildRidge(layer: number): THREE.BufferGeometry {
    const rng = createSeededRandom(5243 + layer * 457);
    const radius = [69, 103, 151, 187, 225][layer], floor = [-11, -13, -18, -20, -23][layer];
    const haze = [.14, .37, .63, .76, .93][layer];
    const segments = 600;
    const forest: number[] = [];
    const crownShape = layer < 2 ? this.createCrownLobe(2.4, 0) : null;
    const pos: number[] = [], indices: number[] = [], tags: number[] = [];
    // Multiple elevations across the slope give the profiles folded buttresses,
    // small benches and an undercut escarpment beneath each grassy shoulder.
    const keepSite = new THREE.Vector3();
    const rowR = [-17, -10, -6, -5.7, -2.8, -1.7, 0, 9];
    const rowH = [0, .28, .48, .64, .65, .88, 1, .12];
    // Cross-section of the caldera from the long western talus to its broken
    // eastern lip. Near-vertical cuts alternate with weathered benches.
    const skyline = [[-.30,4],[-.23,9],[-.19,10],[-.16,15],[-.12,16],
      [-.096,23],[-.061,23.8],[-.049,29],[-.029,23],[.000,23.5],[.015,27.3],
      [.031,21.6],[.041,18.3],[.045,12],[.115,11],[.19,6],[.26,4]];
    const crag = (a: number, center: number, left: number, right: number, height: number) => {
      const d = Math.atan2(Math.sin(a - center), Math.cos(a - center));
      return height * Math.max(0, 1 - Math.abs(d) / (d < 0 ? left : right));
    };
    for (let i = 0; i <= segments; i++) {
      const a = i % segments * TAU / segments;
      const phi = a + layer * 1.81;
      const ridge = .5 + .21 * Math.sin(phi * 4) + .15 * Math.sin(phi * 7 + .9) + .09 * Math.cos(phi * 17);
      const teeth = .9 * Math.sin(phi * 46) + .54 * Math.sin(phi * 83 + .8) + .35 * Math.sin(phi * 111);
      let summit = -3 + ridge * [10, 15, 23, 30, 43][layer] + teeth * [.43, .64, .88, 1.15, .95][layer];
      // Offset the steep face from its long talus shoulder. Break the skyline
      // with unequal spires and notches, including the lip beneath the plume.
      if (layer === 1) {
        summit += crag(a, -1.32,.19,.075,14) + crag(a, -1.39,.14,.026,7)
          + crag(a, -1.27,.025,.085,6) - crag(a, -1.405,.027,.014,4);
        summit += crag(a, -1.95,.16,.03,6) + crag(a, -1.9,.05,.10,4);
      } else if (layer === 2) {
        const offset = Math.atan2(Math.sin(a + 2.35), Math.cos(a + 2.35));
        for (let k = 1; k < skyline.length; k++) {
          const [left, low] = skyline[k-1], [right, high] = skyline[k];
          if (offset < left || offset > right) continue;
          const height = 1.04 * THREE.MathUtils.lerp(low, high, (offset-left)/(right-left));
          const blend = THREE.MathUtils.smoothstep(offset, -.30, -.21)
            * (1-THREE.MathUtils.smoothstep(offset, .15, .26));
          summit = THREE.MathUtils.lerp(summit, height, blend);
          break;
        }
      }
      if (layer > 0) summit += .9 * Math.sin(phi*87) + .58 * Math.sin(phi*173 + .3);
      const ridgeRadius = radius + 3.8 * Math.sin(phi * 6) + 2 * Math.cos(phi * 13);
      const flute = Math.sin(phi * 37) + .6 * Math.cos(phi * 67);
      for (let j = 0; j < rowR.length; j++) {
        const r = ridgeRadius + rowR[j] + flute * Math.sin(j * .76) * 2.1;
        const y = floor + (summit - floor) * rowH[j] + Math.sin(j) * flute;
        pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
        tags.push(haze);
        if (j && i) {
          const k = pos.length / 3 - 1, prev = k - rowR.length;
          indices.push(k, prev, k - 1, prev, prev - 1, k - 1);
        }
      }
      if (layer === 1 && i === Math.round(segments * .755)) {
        keepSite.fromArray(pos, pos.length-6);
      }
      // Overlapping broadleaf crowns grow in stands along two foothill benches.
      // Append them to the ridge batch so they share its depth and aerial haze.
      if (crownShape && i % 2 === 0 && i < segments && Math.cos(phi * 17) + Math.sin(phi * 7) > -.85) {
        for (const row of [4, 6]) {
          const index = pos.length - (rowR.length - row) * 3;
          const cx = pos[index], cy = pos[index + 1], cz = pos[index + 2];
          const w = 1.48 + rng() * 1.15, h = .83 + rng() * .91;
          const crown = crownShape.attributes.position;
          for (let k = 0; k < crown.count; k++) {
            forest.push(cx + crown.getX(k) * w, cy + crown.getY(k) * h, cz + crown.getZ(k) * w);
          }
        }
      }
      // Individual distant fir spires rooted into the actual near crest.
      if (layer === 0 && i < segments && rng() < .72 + .26 * Math.sin(phi * 11)) {
        // Keep the regular slope grid contiguous before appending the forest.
        const crest = pos.length - 6;
        const x = pos[crest], z = pos[crest + 2];
        const h = .46 + rng() * .87, w = h * (.25 + rng() * .15), y = pos[crest + 1] - .15;
        for (let k = 0; k < 4; k++) {
          const t = k * Math.PI * .5;
          forest.push(x + w * Math.cos(t), y, z + w * Math.sin(t), x, y + h, z,
            x - w * Math.sin(t), y, z + w * Math.cos(t));
        }
      }
    }
    crownShape?.dispose();
    const geo = new THREE.BufferGeometry();
    for (let i = 0; i < forest.length; i += 3) {
      indices.push(pos.length / 3);
      pos.push(forest[i], forest[i + 1], forest[i + 2]);
      tags.push(layer === 0 ? .11 : .34);
    }
    geo.setIndex(indices);
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('mountainLayer', new THREE.Float32BufferAttribute(tags, 1));
    const facets = geo.toNonIndexed();
    geo.dispose();
    facets.computeVertexNormals();
    if (layer !== 1) return facets;
    // A keep on the second ridge gives the overlapping valleys a familiar scale cue.
    const citadel: THREE.BufferGeometry[] = [];
    for (const [x, z, width, height] of [[-1.6, .9, .64, 3.8], [0, 0, .90, 6.7], [1.9, -.6, .63, 4.7]]) {
      citadel.push(turned([[width, -3], [width, height], [width * 1.16, height + .18],
      [width * .89, height + .7], [width * .78, height + .78], [.05, height + width * 3.4]], 7)
        .translate(x, 0, z));
    }
    citadel.push(new THREE.BoxGeometry(4.6, 3.5, 1.65).translate(0, .68, 0));
    const keep = combine(citadel).scale(.76, .80, .76).translate(keepSite.x, keepSite.y - .85, keepSite.z);
    keep.deleteAttribute('uv');
    keep.setAttribute('mountainLayer', new THREE.Float32BufferAttribute(
      new Float32Array(keep.attributes.position.count).fill(.30), 1));
    return combine([facets, keep]);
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
      shader.uniforms.uHero = { value: this.windUniforms.uPushers.value[0] };
      shader.vertexShader = `
        attribute vec4 aTerrainMask;
        uniform vec4 uShrineSpill[3];
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;
        varying vec4 vTerrainMask;
        varying float vShrineLight;
      ` + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vTerrainMask = aTerrainMask;
         vShrineLight = 0.;
         for (int i = 0; i < 3; i++) {
           vec4 lamp = uShrineSpill[i];
           vec2 offset = (position.xz - lamp.xy) * lamp.z;
           vShrineLight = max(vShrineLight, lamp.w * (1.-smoothstep(.07, 1., dot(offset,offset))));
         }`,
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
        varying float vShrineLight;
        uniform vec2 uWindScroll;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uShadowColor;
        uniform vec3 uRimColor;
        uniform float uCloudShadowStrength;
        uniform float uWarmth;
        uniform float uClimax;
        uniform vec4 uHero;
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

        float meadowMix = clamp(vTerrainMask.z * 0.84 + paintMacro * 0.16, 0.0, 1.0);
        vec3 deepMeadow = vec3(.071,.142,.076);
        vec3 midMeadow = vec3(.200, .217, .076);
        vec3 sunlitMeadow = vec3(.316,.297,.096);
        vec3 painterlyGrass = mix(deepMeadow, midMeadow, smoothstep(0.0, 0.52, meadowMix));
        painterlyGrass = mix(painterlyGrass, sunlitMeadow, smoothstep(0.46, 1.0, meadowMix));

        // Subtle outer rim highland sage transition near cliff
        float outerSage = smoothstep(38.0, 50.0, radius);
        painterlyGrass = mix(painterlyGrass, vec3(0.168, 0.212, 0.086), outerSage * 0.42);
        vec3 meadowBase = painterlyGrass * mix(0.94, 1.06, paintStroke);
        // Fold subtle brushstroke luma from CanvasTexture without drifting away from grass roots
        float texLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        meadowBase *= mix(0.95, 1.05, clamp(texLuma * 1.85, 0.0, 1.0));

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
          float erodedPath = rawPath + pathNoise * .33 + floor(fineEdge * 6.) * .027;
          trailMask = smoothstep(0.14, 0.81, erodedPath) * smoothstep(0.04, 0.18, rawPath);

          vec3 ochreCore = mix(vec3(.187,.102,.040), vec3(.298,.185,.077), paintMacro);
          vec3 dirtBase = mix(ochreCore, diffuseColor.rgb * .76, .27) * mix(0.90, 1.10, paintStroke);
          float clast = sampleGravelClasts(wp * 1.65, clastFade * trailMask);
          dirtBase += vec3(0.090, 0.082, 0.066) * max(clast, 0.0) - vec3(0.052, 0.040, 0.026) * max(-clast, 0.0);

          baseCol = mix(baseCol, dirtBase, trailMask);

          // Capillary watercolor pigment darkening along the grass-to-dirt transition
          float edgeDist = erodedPath - 0.43;
          float pigmentBead = exp(-abs(edgeDist) / 0.088) * (0.72 + 0.52 * (pathNoise + 0.5)) * smoothstep(0.05, 0.22, rawPath);
          baseCol *= exp(-pigmentBead * vec3(0.12, 0.09, 0.05) * (1.0 - cliffMask));
        }

        // 4. Central carved limestone plaza blended organically into meadow with mossy edges & stone cracks
        // Hoist derivative out of pixel-dependent branch so fragment-quad seam AA stays well-defined
        float seamAA = max(0.005, max(fwidth(wp.x), fwidth(wp.y)) * 0.75);
        float plazaRaw = vTerrainMask.y;
        float plazaMask = smoothstep(0.14, 0.74, plazaRaw + fineEdge * 0.16);
        if (plazaMask > 0.005) {
          vec3 plazaTex = diffuseColor.rgb;
          // Subtle mineral grain on stone slabs
          vec2 brush = vec2(dot(wp, vec2(0.93, 0.37)), dot(wp, vec2(-0.37, 0.93)));
          float grain = (botwVNoise(brush * vec2(7.0, 19.0)) - 0.5) * microFade;
          float flake = botwVNoise(brush*vec2(4.,14.)+2.6*botwVNoise(brush*2.));
          plazaTex *= .94 + grain*.24 + .11*smoothstep(.72,.86,flake);
          float dust = smoothstep(.44,.74,botwVNoise(brush*vec2(.37,1.3)+paintMacro))
                     * (.6+.4*paintStroke);
          plazaTex = mix(plazaTex, vec3(.38,.275,.146), dust*.25);

          // Crisp chiseled stone slab joints + moss creeping into outer cracks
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
            float slab = botwHash12(vec2(floor(tile+.5),float(row)));
            plazaTex *= .94 + .12*slab;
            float minSeam = min(joint, radialSeam) - .039 * smoothstep(.47,.80,botwVNoise(wp*9.));
            float chisel = 1.0 - smoothstep(0.024, 0.040 + seamAA, minSeam);
            float mossBand = (1.0 - smoothstep(0.018, 0.095 + seamAA, minSeam)) * smoothstep(3.2, 9.5, radius);
            float mossPatch = smoothstep(0.32, 0.72, botwVNoise(wp * 1.45 + vec2(2.1, -3.7)));
            vec3 mortar = mix(vec3(.16,.134,.09), vec3(.115,.161,.075), mossPatch * mossBand);
            plazaTex = mix(plazaTex, mortar, chisel * (.40 + .29 * mossPatch));
            plazaTex = mix(plazaTex, vec3(.27,.29,.145), mossBand * mossPatch * .40);
          }

          // Mossy overgrown skirt along plaza outer boundary so meadow blends smoothly onto stone
          float rimOvergrow = smoothstep(5.8, 9.6, radius) * smoothstep(0.38, 0.78, botwVNoise(wp * 0.85 - vec2(1.4, 2.8)) + fineEdge * 0.35);
          vec3 driftedSoil = mix(vec3(.32,.23,.118), meadowBase, smoothstep(.27,.67,paintStroke));
          plazaTex = mix(plazaTex, driftedSoil, rimOvergrow * .92);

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
          : 0.86;
        vec2 windSample = evalMeadowSpringWind(wp, 0.5);
        float windCrest = windSample.y * (1.0 - trailMask * 0.85) * (1.0 - cliffMask) * (1.0 - plazaMask * 0.92);
        float dirShadow = sampleMeadowShadowMask();

        // Soft BotW cel terrain shading (mid-low contrast so hero, enemies & telegraphs dominate)
        float NdotL = dot(N, L);
        float litStep = smoothstep(-0.06, 0.24, NdotL) * mix(.035, 1.0, dirShadow);
        vec3 shadowFloor = mix(vec3(0.12, 0.18, 0.26), vec3(0.16, 0.08, 0.11), uClimax);
        vec3 shadowTint = mix(vec3(0.44, 0.55, 0.68), max(uShadowColor * 1.22, shadowFloor), 0.65);
        vec3 shadowTone = baseCol * shadowTint;

        float sunLightMod = mix(.87, mix(1.40, 1.06, uClimax), cloudSun) + windCrest * 0.072;
        vec3 litTone = baseCol * mix(vec3(1.0), uSunColor, mix(.38, .82, uWarmth)) * sunLightMod;
        // Cool sky-filled pockets inside drifting cloud shadows (matches grass identically!)
        litTone = mix(shadowTone * 1.10, litTone, mix(.42, 1.0, cloudSun));

        vec3 col = mix(shadowTone, litTone, litStep) + meadowShadowBounce(dirShadow, uClimax);

        // Subtle warm hill-crest Fresnel highlight
        float rim = pow(max(1e-4, 1.0 - max(dot(N, V), 0.0)), 3.6) * smoothstep(0.15, 0.8, NdotL);
        col += uRimColor * rim * 0.055 * cloudSun * dirShadow;

        // Dramatic Warden sunset warmth without dark Blood Moon crush
        if (uClimax > 0.001) {
          vec3 sunsetGrade = col * vec3(1.12, 0.74, 0.62) + vec3(0.028, 0.009, 0.008) * (0.4 + 0.6 * windCrest);
          float mineralValue = dot(baseCol, vec3(.30,.58,.12));
          vec3 slate = mineralValue * vec3(.36,.43,.66) * (.58 + .42 * cloudSun * dirShadow);
          sunsetGrade = mix(sunsetGrade, slate, plazaMask * (.78 - .20 * cloudSun * dirShadow));
          col = mix(col, sunsetGrade, uClimax * (.52 + .4 * plazaMask));
          float wash = dot(baseCol, vec3(.30,.58,.12)) * (.63+.37*cloudSun*dirShadow);
          col = mix(col, vec3(.025,.015,.033) + wash*vec3(.44,.16,.37), uClimax*(1.-plazaMask));
          float grazing = smoothstep(.028,.16,dot(geomN.xz,L.xz));
          col += vec3(.092,.014,.006)*grazing*dirShadow*uClimax;

        }

        // Strictly sub-bloom linear base clamp, then apply dynamic VFX point lights
        col = clamp(col, vec3(0.0), vec3(0.92));
        col = shadeShrineClearing(col, wp, vShrineLight, uWindScroll);
        vec2 boot = (wp-uHero.xy)*vec2(2.6,3.8);
        col *= 1.-.52*exp(-dot(boot,boot));
        vec3 viewN = normalize((viewMatrix * vec4(N, 0.0)).xyz + vec3(0.0, 1e-5, 0.0));
        outgoingLight = min(col + evalMeadowPointLights(viewN, baseCol), vec3(0.98));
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
    this.groundCover.add(gate);

    // Outer Cliff Rim Mossy Boundary Stones (natural plateau perimeter around ARENA_RADIUS)
    this.buildPlazaKerbs();
    const rimCount = 136;
    const rimStoneMesh = new THREE.InstancedMesh(this.lichenOutcropGeo, this.mossMat, rimCount);
    rimStoneMesh.receiveShadow = true;


    const rng = createSeededRandom(61904);
    for (let i = 0; i < rimCount; i++) {
      const baseAngle = Math.floor(i / 4) * TAU / (rimCount / 4) + (rng() - .5) * .11;
      const dist = ARENA_RADIUS + 4.4 + rng() * 3.8;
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

    }
    rimStoneMesh.instanceMatrix.needsUpdate = true;
    this.distantScenery.add(rimStoneMesh);
    this.cacheDecorLayout(rimStoneMesh);
  }

  private buildPlazaKerbs(): void {
    const parts: THREE.BufferGeometry[] = [];
    const rng = createSeededRandom(66211);
    for (let i = 0; i < 88; i++) {
      const a = i * TAU / 88;
      const r = 9.47 + .19 * Math.sin(7 * a) + .28 * (rng() - .5);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (rng() < .22 || MEADOW_TRAILS.some(trail =>
        Math.abs(Math.atan2(Math.sin(a - trail), Math.cos(a - trail))) < .17)) continue;
      const length = .43 + rng() * .30, width = .30 + rng() * .44;
      const shape = new THREE.Shape();
      shape.moveTo(-length * .48, -width * .30); shape.lineTo(-length * .37, -width * .5);
      shape.lineTo(length * .5, -width * .46); shape.lineTo(length * .43, width * .28);
      shape.lineTo(length * .22, width * .5); shape.lineTo(-length * .5, width * .47); shape.closePath();
      const depth = .09 + rng() * .11;
      const g = new THREE.ExtrudeGeometry(shape, { depth, bevelSize: .024, bevelThickness: .018, bevelSegments: 1 });
      const pose = this.dummyObj;
      pose.position.set(x, getTerrainHeight(x, z) - .055, z);
      pose.rotation.set((rng() - .5) * .17, -a - Math.PI * .5, (rng() - .5) * .11, 'YZX');
      pose.scale.setScalar(1);
      pose.updateMatrix();
      parts.push(paint(g.rotateX(-Math.PI * .5).applyMatrix4(pose.matrix),
        '#575643', i % 4 ? '#a69578' : '#89958a'));
      if (i % 3 === 0) {
        // Plant the clover directly on the bevelled top before tilting each stone.
        const top = depth + .018;
        for (let j = 0; j < 6; j++) {
          const yaw = j * 2.4 + a;
          const cx = length * .22 * Math.cos(yaw), cz = width * .23 * Math.sin(yaw);
          for (let k = 0; k < 3; k++) {
            const leafAngle = yaw + k * TAU / 3;
            parts.push(paint(leafSpray().scale(.071, .032, .052).rotateY(-leafAngle)
              .translate(cx + .044 * Math.cos(leafAngle), top, cz + .044 * Math.sin(leafAngle))
              .applyMatrix4(pose.matrix), '#557044', '#a4ad66'));
          }
          if (j === 3 && i % 2) parts.push(paint(new THREE.IcosahedronGeometry(.056)
            .translate(cx, top + .027, cz).applyMatrix4(pose.matrix), '#927366', '#e9c9ad'));
        }
        parts.push(paint(this.mossCapGeo.clone().scale(.27, .20, .16)
          .translate(0, top - .011, 0).applyMatrix4(pose.matrix), '#627449', '#91975e'));
      }
    }
    for (let i = 0; i < 8; i++) {
      const a = i * TAU / 8, r = 8.74;
      const dart = leafSpray().scale(i % 2 ? .28 : .49, .019, .079).rotateY(-a)
        .translate(r * Math.cos(a), .018, r * Math.sin(a));
      parts.push(paint(dart, '#7c7151', '#bfac79'));
    }
    for (const [cx, cz, size] of [[-5.8, -3.15, .42], [5.3, -2.7, .44], [-7.6, -4.2, .36]]) {
      for (let j = 0; j < 4; j++) {
        const a = j * 2.4, r = j * .27, x = cx + r * Math.cos(a), z = cz + r * Math.sin(a);
        const w = size / (1 + j * .35);
        parts.push(paint(this.boulderGeo.clone().scale(w * 1.32, w * .36, w).rotateY(a)
          .translate(x, getTerrainHeight(x, z) + .014, z), '#595d50', '#aaa080'));
        for (let k = 0; k < 6; k++) parts.push(paint(leafSpray().scale(.21, .055, .073)
          .rotateZ(.68).rotateY(k * 2.4).translate(x + w * .8, .11, z), '#546842', '#9b9f62'));
      }
    }
    const mat = this.trackMat(createBotwToonMaterial({ color: '#cabfab', map: this.ruinsStoneTex, vertexColors: true, rimStrength: .035 }));
    const kerbs = new THREE.Mesh(this.trackGeo(combine(parts)), mat);
    kerbs.name = 'FracturedPlazaEdging';
    kerbs.receiveShadow = true;
    this.groundCover.add(kerbs);
  }

  private createCrownLobe(phase: number, detail = 1): THREE.BufferGeometry {
    const g = new THREE.IcosahedronGeometry(1, detail);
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
      for (let j = 0; j < 4; j++) {
        const yaw = a + (j - 1.5) * .51;
        const shelf = this.createCrownLobe(i + j + .5).scale(.83, .45, .69)
          .translate(Math.cos(yaw) * 2.53, h + 1.50 + j * .12, Math.sin(yaw) * 2.53);
        foliage.push(paint(shelf, '#36594c', j % 2 ? '#9fac5b' : '#afb96b'));
      }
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
      mesh.castShadow = name !== 'BrackenDrifts' && name !== 'FloweringScrub';
      mesh.receiveShadow = true;
      // Per-plant culling packs the visible subset before the draw.
      mesh.frustumCulled = false;
      this.root.add(mesh);
      return mesh;
    };
    const leaves = this.trackMat(createBotwToonMaterial({ color: '#ffffff', soft: true, vertexColors: true, rimStrength: .075 }));
    const canopyMat = this.trackMat(createBotwToonMaterial({ color: '#ffffff', soft: true, vertexColors: true, rimStrength: .045 }));
    const firMat = this.trackMat(createBotwToonMaterial({ color: '#ffffff', vertexColors: true, rimStrength: .015 }));
    for (const material of [leaves, canopyMat, firMat]) {
      const oak = material !== leaves;
      const compile = material.onBeforeCompile.bind(material);
      material.customProgramCacheKey = () => material === firMat ? 'wildsong_fir_bough' :
        oak ? 'wildsong_painted_crown_v2' : 'wildsong_leaf_sway_v2';
      material.onBeforeCompile = (shader, renderer) => {
        compile(shader, renderer);
        if (material === firMat) {
          shader.fragmentShader = shader.fragmentShader.replace('#include <gradientmap_pars_fragment>',
            FIR_LIGHT_GLSL + 'vec3 getGradientIrradiance(vec3 n,vec3 l){ return firIrradiance(n,l); }');
        }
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
          #ifdef USE_FOG
            outgoingLight = mix(outgoingLight, fogColor,
              .38*smoothstep(29.,74.,distance(vFoliageWorldPos,cameraPosition)));
          #endif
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
    // Place neighboring species in stands separated by exposed cliff and open sky.
    const addGrove = (name: string, parts: THREE.BufferGeometry[], material: THREE.Material,
      stands: number, siblings: number, radius: number, spread: number, footprint: number) => {
      const n = stands * siblings;
      const mesh = pool(name, parts, material, n);
      const sites: DecorSite[] = [];
      const start = rng() * TAU;
      for (let k = 0; k < stands; k++) {
        const a = start + (k + rng() * .49) * TAU / stands;
        const center = radius + rng() * spread;
        for (let j = 0; j < siblings; j++) {
          const yaw = a + (rng() - .5) * siblings * .067;
          const r = center + (rng() - .5) * spread;
          const x = r * Math.cos(yaw), z = r * Math.sin(yaw);
          const size = .64 + rng() * .60;
          const ground = this.plateauHeight(x, z, r, yaw);
          this.dummyObj.position.set(x, ground - .1 * size, z);
          this.dummyObj.rotation.set(0, rng() * TAU, 0);
          this.dummyObj.scale.set(size, size * (.85 + rng() * .35), size);
          this.dummyObj.updateMatrix();
          sites.push({ sector: -1, x, z, footprint: footprint * size, transform: this.dummyObj.matrix.clone() });
        }
      }
      if (name === 'MeadowBoundaryRuins') {
        // Fallen eastern approach wall. The opening faces the trail to the shrine.
        const x = 11.35, z = -4.4;
        this.dummyObj.position.set(x, getTerrainHeight(x, z), z);
        this.dummyObj.rotation.set(0, -.41, -.035);
        this.dummyObj.scale.set(1.07, 1.46, 1.07);
        this.dummyObj.updateMatrix();
        sites[0] = { sector: -1, x, z, footprint: 2.3, transform: this.dummyObj.matrix.clone() };
      }
      if (name === 'FloweringScrub') this.groundCover.add(mesh);
      this.groves.push({ sites, mesh });
    };
    const pine: THREE.BufferGeometry[] = [
      paint(limb([0, -.4, 0], [.12, 8.5, .04], .41, .026, 8), '#514a44', '#957b5b')];
    for (let tier = 0; tier < 7; tier++) {
      const t = tier / 7, branches = 5 + tier % 2;
      for (let i = 0; i < branches; i++) {
        const a = (i + .37*tier + rng()*.41) * TAU / branches;
        const r = ((1-t)*1.85+.22) * (.63+rng()*.60+.18*Math.cos(a));
        const y = 1.83 + t*7.1 + .55*Math.sin(a+.83*tier);
        const fan = firBough().scale(r*1.14, .75+r*.48, r*1.12)
          .rotateZ(-.12).rotateY(-a).translate(.13*t,y,0);
        pine.push(paint(fan, '#345d57', i % 3 ? '#708765' : '#7b9270'));
      }
    }
    pine.push(paint(this.createCrownLobe(.7).scale(.32,.68,.39).rotateZ(-.24)
      .translate(.13,8.27,0), '#426955', '#90a17c'));
    addGrove('HighlandFirGroves', pine, firMat, 12, 4, 50, 5, 1.7);

    const birch: THREE.BufferGeometry[] = [];
    for (let stem = 0; stem < 3; stem++) {
      const a = stem * 2.39, dx = Math.cos(a), dz = Math.sin(a);
      const h = 3.35 + rng() * 1.14;
      birch.push(paint(limb([dx * .08, -.22, dz * .08], [dx * .58, h, dz * .58], .125, .038), '#8f9280', '#e4dfb9'));
      for (let j = 1; j <= 6; j++) {
        const u = j / 7;
        birch.push(paint(limb([dx * (.08 + .50 * u), h * u, dz * (.08 + .50 * u)],
          [dx * (.08 + .50 * u) + .014, h * u + .059, dz * (.08 + .5 * u)], .133 - .080 * u, .125 - .078 * u, 6), '#655e52'));
      }
      for (let j = 0; j < 4; j++) {
        const yaw = a + j * 1.73, tipX = dx * .53 + Math.cos(yaw) * .58, tipZ = dz * .53 + Math.sin(yaw) * .58;
        const y = h - .76 + j * .31;
        birch.push(paint(limb([dx * .39, y - .75, dz * .39], [tipX, y, tipZ], .057, .019), '#9d9682'),
          paint(this.createCrownLobe(yaw).scale(.72, .58, .68).translate(tipX, y + .22, tipZ),
            '#507952', j % 3 ? '#bdd18a' : '#e5cab1'));
        for (let l = 0; l < 6; l++) {
          const spin = rng() * TAU;
          birch.push(paint(leafSpray().scale(.15, .12, .17).rotateY(spin)
            .translate(tipX + Math.cos(spin) * .57, y + .47 + rng() * .18, tipZ + Math.sin(spin) * .54),
            '#d1b3a5', '#f2dfc2'));
        }
      }
    }
    addGrove('FloweringSilverSaplings', birch, canopyMat, 13, 2, 47.5, 2.1, 1.3);

    const thicket: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 13; i++) {
      const yaw = i * 2.40, r = Math.sqrt(i / 13) * .92;
      const x = Math.cos(yaw) * r, z = Math.sin(yaw) * r, h = 1.04 - r * .52;
      thicket.push(paint(limb([0, -.12, 0], [x, h, z], .05, .018, 5), '#605c40'));
      for (let j = 0; j < 13; j++) {
        const a = yaw + j * 2.39, t = j / 13;
        const reach = .14 + .26 * Math.sqrt(t);
        const leaf = leafSpray().scale(.21 + rng() * .09, .065, .09 + rng() * .04)
          .rotateZ(.97 - t * 1.6).rotateY(-a)
          .translate(x + reach * Math.cos(a), h + .18 - t * .38, z + reach * Math.sin(a));
        thicket.push(paint(leaf, '#416b4c', j % 3 ? '#83994f' : '#a2ac6b'));
      }
      if (i % 3 === 0) thicket.push(paint(new THREE.DodecahedronGeometry(.078)
        .translate(x, h + .31, z), '#a78079', '#efccac'));
    }
    addGrove('FloweringScrub', thicket, leaves, 29, 3, 22, 17, 1.1);

    const fieldstone = this.trackMat(createBotwToonMaterial({
      color: '#b7ac97', vertexColors: true, ancientStone: true, rimStrength: .045, climaxRimBoost: .14,
      emissive: '#64705c', emissiveIntensity: .16,
    }));
    const campMat = this.trackMat(createBotwToonMaterial({ color: '#ffffff', vertexColors: true, rimStrength: .045 }));
    const campCompile = campMat.onBeforeCompile.bind(campMat);
    campMat.customProgramCacheKey = () => 'lookout-coals';
    campMat.onBeforeCompile = (shader, renderer) => {
      campCompile(shader, renderer);
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.fragmentShader = 'uniform float uTime;\n' + shader.fragmentShader.replace(
        '#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float heat = max(vColor.r - 1., 0.);
        totalEmissiveRadiance += vec3(1.,.21,.012) * heat * (.90+.10*sin(uTime*3.8+heat*6.));`);
    };
    const lookout = pool('EasternLookout', this.createLookout(), campMat, 1);
    // Stand on the former split-rail footprint. A shallow fire pit can be crossed.
    const campX = 15.9, campZ = -4.7;
    this.dummyObj.position.set(campX, getTerrainHeight(campX, campZ), campZ);
    this.dummyObj.rotation.set(0, -.52, 0);
    this.dummyObj.scale.setScalar(1);
    this.dummyObj.updateMatrix();
    this.groves.push({ mesh: lookout, sites: [{ x: campX, z: campZ, footprint: 1.35,
      sector: -1, transform: this.dummyObj.matrix.clone() }] });
    this.buildWeatheredProps((name, parts, stands, radius, spread, footprint) =>
      addGrove(name, parts, name === 'MeadowBoundaryRuins' ? fieldstone : timberMat,
        stands, 1, radius, spread, footprint));
    const trunks = pool('PerimeterOakTrunks', wood, timberMat, 24);
    const crowns = pool('PerimeterOakCrowns', foliage, canopyMat, 24);
    crowns.castShadow = trunks.castShadow = true;
    const ferns = pool('BrackenDrifts', fronds, leaves, 160);
    this.groundCover.add(ferns);
    const fences = pool('SplitRailFence', rails, timberMat, 36);
    return { trunks, crowns, ferns, fences };
  }

  private createLookout(): THREE.BufferGeometry[] {
    const parts: THREE.BufferGeometry[] = [];
    const timber = (a: Point3, b: Point3, r: number, tip = r) =>
      parts.push(paint(limb(a, b, r, tip), '#584132', '#a88557'));
    for (const x of [-.89, .89]) {
      for (const z of [-.63, .63]) {
        timber([x * 1.15, -.32, z * 1.18], [x, 2.77 + .09 * x, z], .115, .083);
        for (const h of [1.68, 1.77, 2.37]) parts.push(paint(new THREE.TorusGeometry(.11, .024, 4, 8)
          .rotateX(Math.PI / 2).translate(x, h, z), '#8e7854', '#d2ad71'));
      }
      timber([x, 1.73, -.84], [x, 1.76, .86], .105);
      timber([x, .32, -.69], [x, 1.64, .66], .062);
    }
    timber([-.96, .22, -.65], [.90, 1.69, -.65], .073);
    timber([.93, .31, -.64], [-.90, 1.65, -.64], .069);
    timber([-1.12, 2.48, -.64], [1.08, 2.40, -.64], .087);
    for (let i = 0; i < 8; i++) {
      const z = -.72 + i * .21;
      parts.push(paint(new THREE.BoxGeometry(2.19 + .13 * Math.cos(i), .13, .205)
        .rotateY(.012 * Math.sin(i)).translate(.03 * Math.sin(i), 1.87, z), '#654a33', '#b79562'));
    }
    // A split hide hangs from the back rail, with a pale horned mask lashed to its post.
    for (let i = 0; i < 5; i++) {
      const x = -.60 + .21 * i, h = .68 + .16 * Math.cos(i * 1.6);
      parts.push(paint(new THREE.BoxGeometry(.222, h, .055).rotateZ(.025 * i)
        .translate(x, 2.45 - h / 2, -.68), '#753f30', '#af6241'));
    }
    parts.push(paint(new THREE.DodecahedronGeometry(.25).scale(.94, 1.15, .59)
      .translate(.9, 2.73, .65), '#968267', '#ecd6a5'));
    for (const sign of [-1, 1]) {
      parts.push(paint(limb([.9 + .15 * sign, 2.8, .65], [.9 + .31 * sign, 3.04, .61], .094, .019),
        '#9c8865', '#eed9a3'), paint(new THREE.IcosahedronGeometry(.071)
          .scale(1, .70, .37).translate(.9 + .095 * sign, 2.74, .79), '#483a30'));
      timber([-.19 + .23 * sign, -.22, 1.31], [-.19 + .23 * sign, 1.86, .75], .05);
    }
    for (let i = 1; i <= 5; i++) timber([-.48, i * .32, 1.33 - i * .10], [.10, i * .32, 1.31 - i * .10], .038);
    const fireX = 1.86, fireZ = .46;
    for (let i = 0; i < 10; i++) {
      const a = i * TAU / 10;
      parts.push(paint(new THREE.DodecahedronGeometry(.156 + .022 * Math.sin(i * 2.7))
        .scale(1.35, .72, .95).rotateY(-a).translate(fireX + .49 * Math.cos(a), .039, fireZ + .49 * Math.sin(a)),
        '#514c44', '#a49b85'));
    }
    for (let i = 0; i < 3; i++) {
      const a = i * 2.12;
      parts.push(paint(limb([fireX + .43 * Math.cos(a), .075, fireZ + .43 * Math.sin(a)],
        [fireX - .31 * Math.cos(a), .165, fireZ - .31 * Math.sin(a)], .096, .072), '#3a302a', '#6e5341'));
    }
    for (let i = 0; i < 13; i++) {
      const a = i * 2.4, r = .33 * Math.sqrt(i / 13);
      const coal = paint(new THREE.IcosahedronGeometry(.09).scale(1.1, .71, 1.)
        .translate(fireX + r * Math.cos(a), .14 + .025 * Math.cos(i), fireZ + r * Math.sin(a)), '#e97629');
      const tint = coal.attributes.color;
      for (let v = 0; v < tint.count; v++) tint.setX(v, 2.7 + .75 * Math.sin(v * .7 + i));
      parts.push(coal);
    }
    return parts;
  }

  private buildWeatheredProps(place: (name: string, pieces: THREE.BufferGeometry[], count: number,
    radius: number, spread: number, footprint: number) => void): void {
    // Bark and pale fractured end grain share a real dark, open bore.
    const log: THREE.BufferGeometry[] = [];
    const timber = turned([[.25, -1.7], [.46, -1.73], [.54, -1.61], [.51, .7], [.46, 1.57],
    [.31, 1.67], [.25, 1.56], [.25, -1.7]], 17, 7, .13).rotateZ(Math.PI * .5).translate(0, .35, 0);
    log.push(paint(timber, '#584b3d', '#918360'));
    for (let i = 0; i < 9; i++) {
      const x = -1.42 + i * .33;
      log.push(paint(this.createCrownLobe(i).scale(.42, .12, .27)
        .translate(x, .77 + .045 * Math.sin(i), .07 * Math.cos(i)), '#526240', '#9caa66'));
    }
    log.push(paint(limb([.65, .53, 0], [.94, 1.08, -.42], .15, .095), '#685741', '#93805f'));
    place('HollowNurseLogs', log, 11, 17.6, 9.0, 2.1);

    const wall: THREE.BufferGeometry[] = [];
    // The foundation course and right buttress support a small ruined culvert.
    wall.push(paint(this.archBeamGeo.clone().scale(.97,1.52,.83)
      .translate(.29,1.36,-.04), '#69735e', '#aba488'));
    for (const x of [-.90, 1.48]) {
      wall.push(paint(this.pillarBaseGeo.clone().scale(.36, 2.1, .41).translate(x, .24, -.04), '#646754', '#9e9c82'));
      for (let j = 0; j < 5; j++) wall.push(paint(leafSpray().scale(.20, .05, .083)
        .rotateZ(-.62).rotateY(j * 1.21).translate(x + .1 * Math.sin(j), .82 - j * .12, .34),
        '#455a39', '#899455'));
    }
    for (let course = 0; course < 2; course++) {
      for (let i = 0; i < 5 - 2 * course; i++) {
        const x = (i - 2 + .47 * course) * .81, y = course * .32;
        // Chamfered/chipped block corners avoid a straight rectangular silhouette.
        const block = turned([[0, -.17], [.56, -.17], [.62, -.11], [.61, .12], [.55, .18], [0, .18]], 4)
          .rotateY(Math.PI / 4).scale(.96, 1, .80).rotateZ(.09 * Math.sin(i * 9.)).translate(x, y + .10, 0);
        wall.push(paint(block, '#545d55', i % 3 ? '#aa9e80' : '#8c9887'));
        if (course || i === 4) wall.push(paint(this.mossCapGeo.clone().scale(.40, .16, .29)
          .translate(x, y + .23, .04), '#566746', '#989e66'));
      }
    }
    wall.push(paint(this.pillarCapBrokenGeo.clone().scale(.56, .91, .56)
      .rotateZ(1.33).translate(1.3, .24, .89), '#626662', '#ab9d80'),
      paint(this.lichenOutcropGeo.clone().scale(.90, .59, .78).translate(-1.6, .03, .35), '#5f6b58', '#9da17b'));
    for (let i = 0; i < 5; i++) {
      wall.push(paint(this.createCrownLobe(i).scale(.47, .39, .43)
        .rotateY(i * 2.4).translate(-1.39 + .24 * i, .32 + .07 * Math.sin(i), -.48), '#435d49', '#869668'));
    }
    for (let i = 0; i < 44; i++) {
      const t = i / 44, a = i * 2.4;
      wall.push(paint(leafSpray().scale(.15 + .06 * t, .055, .074)
        .rotateZ(.4 - t).rotateY(-a)
        .translate(-1.08 + (.58 - .29*t)*Math.cos(a), .38 + .47*t, -.43 + .42*Math.sin(a)),
        '#425c47', i % 3 ? '#8a9b61' : '#697c53'));
    }
    place('MeadowBoundaryRuins', wall, 17, 13.4, 11, 2.3);

    const stump: THREE.BufferGeometry[] = [
      paint(turned([[0, -.18], [.77, -.18], [.64, .12], [.44, .35], [.42, .78], [.37, .84], [0, .81]],
        17, 9, .17), '#67523e', '#b39b74')];
    for (let i = 1; i <= 3; i++) {
      stump.push(paint(new THREE.TorusGeometry(i * .092, .008, 3, 20)
        .rotateX(Math.PI * .5).translate(0, .82 + i * .004, 0), '#837054'));
    }
    for (let i = 0; i < 6; i++) {
      const a = i * .59 - 1.1;
      stump.push(paint(new THREE.SphereGeometry(1, 9, 4).scale(.15, .052, .13)
        .translate(Math.cos(a) * .41, .27 + .07 * i, Math.sin(a) * .41), '#8f6138', '#d6ae5b'));
    }
    place('BracketFungusStumps', stump, 17, 46.6, 2.3, .7);

    const husk: THREE.BufferGeometry[] = [];
    const shell = (g: THREE.BufferGeometry) => husk.push(paint(g, '#474e4b', '#92745c'));
    shell(turned([[0, -.55], [1.55, -.55], [1.68, .22], [1.45, .64], [1.25, 1.18],
    [.94, 1.39], [.57, 1.5], [0, 1.51]], 24, 6, .12));
    shell(turned([[0, 1.32], [.80, 1.32], [.86, 1.69], [.71, 2.15], [.40, 2.38], [0, 2.42]], 16)
      .rotateZ(.12).translate(.12, -.14, 0));
    // Dead lens, recessed bronze scrolls and broken articulated legs.
    husk.push(paint(new THREE.TorusGeometry(.24, .076, 5, 14).translate(-.14, 1.68, .72), '#6b5243', '#ba8f60'),
      paint(new THREE.SphereGeometry(.195, 10, 7).scale(1, 1, .41).translate(-.14, 1.68, .74), '#1e3536', '#547471'));
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6, cs = Math.cos(a), sn = Math.sin(a), reach = i % 3 === 1 ? 1.86 : 2.55;
      const joint: Point3 = [cs * 1.66, .52 + Math.sin(i) * .19, sn * 1.66];
      shell(limb([cs * 1.04, .63, sn * 1.04], joint, .27, .21));
      shell(limb(joint, [cs * reach, -.04, sn * reach], .19, .12));
      shell(new THREE.SphereGeometry(.25, 8, 6).translate(...joint));
      husk.push(paint(new THREE.TorusGeometry(.29, .067, 5, 13, 5.51).rotateY(Math.PI * .5 - a)
        .translate(cs * 1.42, .62, sn * 1.42), '#5f5647', '#af875e'),
        paint(this.createCrownLobe(i).scale(.54, .18, .4).translate(cs * .99, 1.21, sn * .99), '#505b3c', '#8b9556'));
    }
    place('BuriedGuardianCarapaces', husk, 3, 49.5, .9, 2.7);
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
      if (i % 5 === 1 || i % 7 === 0) continue;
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
      const direction = MEADOW_TRAILS[i % MEADOW_TRAILS.length];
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
      const r = group % 3 === 0 ? ARENA_RADIUS + .7 : 18 + rng() * 12;
      for (let j = 0; j < 3; j++) {
        const a = base + j * 3.13 / r;
        if (MEADOW_TRAILS.some(d => Math.abs(Math.atan2(Math.sin(a - d), Math.cos(a - d))) * r < 4)) continue;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        site(this.fenceSites, -1, x, z, -a - Math.PI / 2, 1, .77 + rng() * .23, 1.75);
      }
    }
    site(this.fenceSites, -1, 18.5, -3.1, -.59, .93, .61, 1.35);
  }

  private placePerimeter(): void {
    for (const grove of this.groves) {
      this.applyDecorSites(grove.sites, grove.mesh);
      this.cacheDecorLayout(grove.mesh);
    }
    this.applyDecorSites(this.oakSites, this.trees);
    this.crowns.count = this.trees.count;
    for (let i = 0; i < this.trees.count; i++) {
      this.trees.getColorAt(i, this.tmpColorA);
      this.crowns.setColorAt(i, this.tmpColorA);
    }
    if (this.crowns.instanceColor) this.crowns.instanceColor.needsUpdate = true;
    this.crowns.instanceMatrix.array.set(this.trees.instanceMatrix.array);
    this.crowns.instanceMatrix.needsUpdate = true;
    this.cacheDecorLayout(this.crowns);
    this.applyDecorSites(this.brackenSites, this.ferns);
    this.cacheDecorLayout(this.ferns);
    this.availableFerns = this.ferns.count;
    this.ferns.count = Math.min(this.fernLimit, this.availableFerns);
    this.applyDecorSites(this.fenceSites, this.fences);
    this.cacheDecorLayout(this.fences);
    this.wildlife.setHabitat(this.meadowGrass.grassMesh, this.trees, this.ruinPerches);
  }

  private cacheDecorLayout(mesh: THREE.InstancedMesh): void {
    let batch = this.decorCulling.get(mesh);
    if (!batch) {
      batch = new CulledDecor(mesh);
      this.decorCulling.set(mesh, batch);
      this.culledBatches.push(batch);
    }
    batch.captureLayout();
  }

  private applyDecorSites(sites: DecorSite[], mesh: THREE.InstancedMesh): void {
    let lastSector = -1;
    mesh.count = 0;
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i];
      if (site.sector >= 0 && site.sector === lastSector) continue;
      if (!this.clearForDecor(site.x, site.z, site.footprint)) continue;
      const variation = .88 + .10 * Math.sin(site.x * .9 + site.z * .73);
      this.tmpColorA.setRGB(variation * 1.05, .96 + .04 * variation, .84 + .12 * variation);
      mesh.setColorAt(mesh.count, this.tmpColorA);
      mesh.setMatrixAt(mesh.count++, site.transform);
      lastSector = site.sector;
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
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

  private buildMossCushion(): THREE.BufferGeometry {
    const pieces: THREE.BufferGeometry[] = [];
    const rng = createSeededRandom(4428);
    for (let i = 0; i < 15; i++) {
      const a = i * 2.39, r = .57 * Math.sqrt(i / 15);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const stone = this.createSculptedRockGeometry(1, .7, i + 73, 0);
      const w = .23 + rng() * .16;
      stone.scale(w, .13 + rng() * .12, w * (.76 + rng() * .32))
        .translate(x, .1 - r * .19 + x * .12, z);
      pieces.push(paint(stone, '#536346', i % 3 ? '#8e9a5c' : '#a8a968'));
      if (i % 2 === 0) pieces.push(paint(leafSpray().scale(.13, .072, .077)
        .rotateY(a).translate(x, .16 - r * .15 + x * .12, z), '#6b7b4b', '#acb274'));
    }
    return combine(pieces);
  }

  private buildLichenOutcrop(): THREE.BufferGeometry {
    // Split bedding planes at the base, and cushion moss fitted to the actual
    // top facets. One model owns both surfaces through every instance transform.
    const pieces = [paint(this.boulderGeo.clone(), '#5a5b51', '#a6a18a')];
    pieces.push(paint(this.boulderGeo.clone().scale(.83, .43, .79).rotateY(.73)
      .translate(.29, -.09, .11), '#505b48', '#87906a'));
    const stone = new THREE.Mesh(this.boulderGeo, this.stoneMainMat);
    const probe = new THREE.Raycaster();
    probe.ray.direction.set(0, -1, 0);
    const crown = this.mossCapGeo.clone();
    const points = crown.attributes.position;
    for (let i = 0; i < points.count; i++) {
      const x = points.getX(i) * .93 - .10, z = points.getZ(i) * .86 + .07;
      probe.ray.origin.set(x, 2, z);
      const top = probe.intersectObject(stone, false)[0];
      points.setXYZ(i, x, (top?.point.y ?? 0) + points.getY(i) * .47 - .029, z);
    }
    crown.computeVertexNormals();
    pieces.push(crown);
    return combine(pieces);
  }

  private buildIvy(): THREE.BufferGeometry {
    const pieces: THREE.BufferGeometry[] = [];
    for (let vine = 0; vine < 3; vine++) {
      const n = 6 + vine * 2;
      let start: Point3 = [vine * .17, 0, .03];
      for (let j = 1; j <= n; j++) {
        const end: Point3 = [vine * .17 + .072 * Math.sin(j * .73 + vine), -j * .115, .035 + .035 * Math.sin(j * .94)];
        pieces.push(paint(limb(start, end, .014, .011, 4), '#596747'));
        const side = j % 2 ? 1 : -1;
        pieces.push(paint(leafSpray().scale(.084, .038, .113).rotateX(1.09).rotateZ(side * .52)
          .translate(end[0] + side * .058, end[1] - .035, end[2] + .025), '#4a694d', j % 3 ? '#8a9959' : '#a3aa67'));
        start = end;
      }
    }
    return combine(pieces);
  }

  private dressRuinFoot(group: THREE.Group, radius: number, rng: () => number): void {
    // All coordinates returned to group-local space after sampling the slope.
    const place = (mesh: THREE.Mesh, x: number, z: number, embed: number) => {
      const point = group.localToWorld(new THREE.Vector3(x, 0, z));
      point.y = getTerrainHeight(point.x, point.z);
      mesh.position.copy(group.worldToLocal(point));
      mesh.position.y += embed;
      mesh.receiveShadow = mesh.castShadow = true;
      group.add(mesh);
    };
    for (let i = 0; i < 7; i++) {
      const a = i * 2.40 + rng() * .52, r = radius * (.86 + rng() * .40);
      const size = radius * (.10 + rng() * .16);
      const rubble = new THREE.Mesh(this.boulderGeo, i % 3 ? this.stoneDarkMat : this.stoneMainMat);
      rubble.scale.set(size * 1.41, size * .63, size);
      rubble.rotation.y = a;
      place(rubble, Math.cos(a) * r, Math.sin(a) * r, size * .09);
    }
    // A dark broken course around the foot casts a narrow contact lip.
    const sill = new THREE.Mesh(this.pillarBaseGeo, this.stoneDarkMat);
    sill.scale.set(radius * 1.02, .37, radius * .92);
    place(sill, 0, 0, -.013);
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
        const fracture = .096 * Math.sin(11 * x + 7 * z) + .049 * Math.cos(19 * z - 6 * x);
        const slant = (x * 0.42 + z * 0.25) * 0.55 + fracture;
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
    detail = 1,
  ): THREE.BufferGeometry {
    const base = new THREE.IcosahedronGeometry(radius, detail);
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
    const easternDrum = obs.x > 8 && Math.hypot(obs.x, obs.z) < 18;
    const hScale = (0.85 + rng() * 0.45) * (easternDrum ? .57 : 1);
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
    moss.position.set(0.03, topY + 0.69, -0.03);
    moss.rotation.z = .19;
    moss.scale.set(0.92, 0.65, 0.88);
    moss.receiveShadow = true;
    group.add(moss);

    const ivy = new THREE.Mesh(this.ivyGeo, this.mossMat);
    ivy.position.set(-.14, topY + .64, .66);
    ivy.scale.set(1, hScale * 1.29, 1);
    group.add(ivy);
    this.dressRuinFoot(group, 1.02, rng);

    // Fallen column drum rubble nestled in grass beside base
    const rubble = new THREE.Mesh(this.rubbleGeo, this.stoneMainMat);
    rubble.position.set(0.96, 0.13, 0.32);
    rubble.rotation.set(Math.PI * 0.44, 0.5, 0.3);
    rubble.scale.setScalar(0.62);
    rubble.castShadow = true;
    rubble.receiveShadow = true;
    group.add(rubble);

    if (easternDrum) {
      // Angular fallen voussoirs form a short talus apron underneath the fracture.
      for (let i = 0; i < 8; i++) {
        const a = rot + i * 2.40, r = .84 + .45 * (i % 3);
        const block = new THREE.Mesh(this.rubbleGeo, i % 3 ? this.stoneMainMat : this.stoneDarkMat);
        const size = .28 + .21 * (1 - i / 8);
        block.scale.set(size * 1.24, size * .75, size * .89);
        block.rotation.set(.25 + i * .49, a, .39 * Math.cos(i));
        const site = group.localToWorld(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
        site.y = getTerrainHeight(site.x, site.z);
        block.position.copy(group.worldToLocal(site));
        block.position.y += size * .19;
        block.castShadow = block.receiveShadow = true;
        group.add(block);
      }
    }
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
    const seal = new THREE.Mesh(this.pillarRuneBandGeo, this.runeGlowMat);
    seal.rotation.x = Math.PI * .5;
    seal.scale.set(.36, .38, .45);
    seal.position.set(0, 3.10, .486);
    group.add(seal);

    // Lush emerald moss drape across arch lintel
    const mossDrape = new THREE.Mesh(this.mossCapGeo, this.mossMat);
    mossDrape.position.set(-0.50, 3.24, 0.04);
    mossDrape.scale.set(0.90, 0.40, 0.84);
    mossDrape.receiveShadow = true;
    mossDrape.rotation.z = .20;
    group.add(mossDrape);
    const ivy = new THREE.Mesh(this.ivyGeo, this.mossMat);
    ivy.position.set(-.69, 3.20, .42);
    ivy.scale.set(1.4, 1.16, 1);
    group.add(ivy);
    this.dressRuinFoot(group, 1.29, rng);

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

    const mainRock = new THREE.Mesh(this.lichenOutcropGeo, this.mossMat);
    mainRock.position.y = r * 0.19;
    mainRock.scale.set(r * 1.08, r * (0.78 + rng() * 0.25), r * 0.96);
    mainRock.castShadow = true;
    mainRock.receiveShadow = true;
    group.add(mainRock);

    const sideStone = new THREE.Mesh(this.boulderGeo, this.stoneDarkMat);
    sideStone.position.set(r * 0.68, r * 0.22, r * 0.34);
    sideStone.scale.setScalar(r * 0.48);
    sideStone.rotation.y = 1.4;
    sideStone.castShadow = true;
    sideStone.receiveShadow = true;
    group.add(sideStone);
    this.dressRuinFoot(group, r * .98, rng);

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
    const brass = '#99643c', brassEdge = '#e3a15c';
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
          '#d68032', '#ffc676');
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

    // Broken landing slabs and debris share the obelisk draw. Only the ground
    // dressing conforms to the slope; the masonry courses stay plumb.
    const dress = createSeededRandom(8047);
    for (let i = 0; i < 17; i++) {
      const a = i * TAU / 17 + dress() * .07, r = 2.92 + dress() * .15;
      const x = r * Math.cos(a), z = r * Math.sin(a);
      if (i % 5 !== 0) {
        piece(this.boulderGeo.clone().scale(.45 + dress() * .16, .10 + dress() * .08, .37)
          .rotateY(-a).translate(x, -.025, z), '#45534b', i % 3 ? '#8a9783' : '#a49371', 4);
      }
      for (let j = 0; j < 5; j++) {
        piece(leafSpray().scale(.10 + dress() * .055, .022, .054).rotateY(dress() * TAU)
          .translate(x + (dress() - .5) * .8, .032, z + (dress() - .5) * .8), '#674c2e', '#b48f43', 4);
      }
    }
    piece(limb([-2.35, .17, .81], [-1.60, .15, 2.38], .23, .17, 9), '#504539', '#878258', 4);
    for (let i = 0; i < 5; i++) {
      const x = .46 + .66*i, z = 2.97 - .15*i + .17*Math.sin(i);
      piece(this.boulderGeo.clone().scale(.56,.10,.53).rotateY(i*1.71)
        .translate(x,-.018,z), '#536154', '#9d977d', 4);
    }
    for (let i = 0; i < 6; i++) {
      piece(this.mossCapGeo.clone().scale(.24, .11, .21)
        .translate(-2.34 + .14 * i, .31, .83 + .27 * i), '#475941', '#889452', 4);
      const a = i * 2.4;
      piece(leafSpray().scale(.35, .07, .07).rotateZ(.30).rotateY(-a)
        .translate(2.42 + .2 * Math.cos(a), .16, -1.34 + .2 * Math.sin(a)), '#496642', '#97a75c', 4);
    }

    // A coppiced woodland edge: low roots trace the bank and overhead boughs
    // leave a window onto the seal. Bake these into the shrine's existing draw.
    for (const [x, z, height, hand] of [[-5.3, -2.1, 3.8, 1], [4.8, -4.1, 3.05, -1]]) {
      piece(limb([x, -.27, z], [x + .22 * hand, height * .72, z - .15], .30, .16), '#544c40', '#918369', 4);
      for (let j = 0; j < 5; j++) {
        const a = j * 2.40 + height, reach = .85 + .69 * dress();
        const tx = x + hand * .64 + Math.cos(a) * reach, tz = z + Math.sin(a) * reach;
        piece(limb([x + .12 * hand, height * .5, z], [tx, height + .29 * Math.sin(j), tz], .15, .048),
          '#5f5746', '#957f63', 4);
        const leafY = height + .43 + .45 * Math.sin(j + hand);
        piece(this.createCrownLobe(a, 1).scale(.92 + .26 * dress(), .43 + .16 * dress(), .90)
          .rotateY(a).translate(tx, leafY, tz), '#344e3a', j % 3 ? '#738750' : '#93a065', 5);
        // Smaller irregular leaf fans at the crown edge break the silhouette and
        // overlap the darker interior. Each leaflet has its own folded midrib.
        for (let k = 0; k < 16; k++) {
          const yaw = k * 2.40 + j, r = .54 + .48 * dress(), lift = leafY + .21 + (dress() - .5) * .49;
          const bx = tx + Math.cos(yaw) * r, bz = tz + Math.sin(yaw) * r;
          for (let l = 0; l < 3; l++) {
            const fan = yaw + (l - 1) * .92;
            piece(leafSpray().scale(.19 + .09 * dress(), .075, .095 + .066 * dress())
              .rotateZ(.25 + .35 * Math.cos(yaw)).rotateY(-fan)
              .translate(bx + .14 * Math.cos(fan), lift, bz + .14 * Math.sin(fan)),
              '#445c43', k % 3 ? '#94a469' : '#b0b37a', 5);
          }
        }
        piece(limb([x, .17, z], [x + 1.25 * Math.cos(a), .02, z + 1.25 * Math.sin(a)], .14, .026),
          '#4b503b', '#7a8254', 4);
        for (let k = 0; k < 8; k++) {
          const u = dress() * TAU, r = .85 + dress() * 2.2;
          piece(leafSpray().scale(.12 + dress() * .07, .021, .057).rotateY(u)
            .translate(x + r * Math.cos(u), .035, z + r * Math.sin(u)), '#754e34', '#bc9955', 4);
        }
      }
    }

    // Same height field used by the simulation, evaluated only on shrine vertices.
    const groundHeight = `
      float shrineGround(vec2 p) {
        float r=length(p);
        float hills=.65*sin(p.x*.085)*cos(p.y*.075)+.35*sin((p.x+p.y)*.045);
        return hills*smoothstep(9.5,17.5,r)+.014*pow(max(r-42.,0.),2.);
      }`;
    const bodyMat = this.shrineStoneMat;
    bodyMat.color.set(0xffffff);
    bodyMat.vertexColors = true;
    const compile = bodyMat.onBeforeCompile.bind(bodyMat);
    bodyMat.customProgramCacheKey = () => 'wildsong_carved_shrine_1';
    bodyMat.onBeforeCompile = (shader, renderer) => {
      compile(shader, renderer);
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.vertexShader = `${groundHeight}
        attribute float shrinePart;
        uniform float uTime;
        varying float vPart; varying vec3 vRuneTint; varying vec3 vSlatePos;\n` +
        shader.vertexShader.replace('#include <color_vertex>', `#include <color_vertex>
          vColor.rgb = color;
          vRuneTint = instanceColor;
          vPart = shrinePart; vSlatePos = position;`).replace('#include <begin_vertex>', `#include <begin_vertex>
          if (shrinePart > 3.5) {
            transformed.y += shrineGround(instanceMatrix[3].xz+position.xz)-instanceMatrix[3].y;
          } else if (shrinePart > 1.5) {
            float a = uTime*.65+instanceMatrix[3].x;
            transformed.xz = mat2(cos(a),-sin(a),sin(a),cos(a))*transformed.xz;
            transformed.y += .08*sin(a*2.7);
          }`);
      shader.fragmentShader = 'varying float vPart; varying vec3 vRuneTint; varying vec3 vSlatePos;\n' + MEADOW_NOISE_GLSL +
        shader.fragmentShader.replace('#include <gradientmap_pars_fragment>', `
          #define getGradientIrradiance stoneIrradiance
          #include <gradientmap_pars_fragment>
          #undef getGradientIrradiance
          ${FIR_LIGHT_GLSL}
          vec3 getGradientIrradiance(vec3 n, vec3 l) {
            return vPart > 4.5 ? firIrradiance(n,l) : stoneIrradiance(n,l);
          }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          if (vPart > 4.5) {
            vec2 bough = vSlatePos.xz + vSlatePos.y*vec2(.35,.52);
            float brush = botwVNoise(bough*9. + botwVNoise(bough*2.8));
            diffuseColor.rgb = vColor.rgb * (.74+.31*smoothstep(.35,.68,brush));
          }
          if (vPart < .5) {
            vec2 face = vec2(vSlatePos.x + .71*vSlatePos.z, vSlatePos.y);
            float bed = botwVNoise(face * vec2(5.,40.) + botwVNoise(face*4.));
            diffuseColor.rgb *= .82 + .36 * bed;
          }`).replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          if (vPart > .5 && vPart < 2.5) totalEmissiveRadiance += vRuneTint * 1.13;
          if (vPart > 2.5 && vPart < 3.5) totalEmissiveRadiance += vec3(.79,.19,.012);`);
    };

    const fxVertex = `
      ${groundHeight}
      uniform float uTime;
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
    const glyphMat = fx(`vec4 p=instanceMatrix*vec4(position,1.);
      p.y=shrineGround(p.xz)+.031;
      gl_Position=projectionMatrix*modelViewMatrix*p;`, `
      float stroke(float d,float w,float aa) { return 1.0-smoothstep(w,w+aa,abs(d)); }
      void main() {
        float r=length(vLocal);
        float a=atan(vLocal.y,vLocal.x)/6.2831853;
        float angle = a * 6.2831853;
        float aa=clamp(fwidth(r),.001,.014);
        float sector=fract(a*12.);
        float sweep=fract(a*8.-uTime*.019);
        // Eight coiled copper traces spiral into individual round sockets.
        float cellAngle=(sweep-.5)*.785398;
        vec2 cell=vec2(r*cos(cellAngle)-.668,r*sin(cellAngle));
        float winding=fract(atan(cell.y,cell.x)/6.2831853-length(cell)*8.);
        float coil=stroke(min(winding,1.-winding)*.122,.013,aa)
                  *(1.-smoothstep(.128,.156,length(cell)));
        float lines=stroke(r-.829,.013,aa)+stroke(r-.955,.020,aa)+stroke(r-.495,.015,aa);
        float hook=stroke((sector-.21)*.43,.011,aa)*step(.855,r)*step(r,.917)
                  +stroke(r-.916,.011,aa)*step(.21,sector)*step(sector,.68)
                  +stroke((sector-.68)*.43,.011,aa)*step(.890,r)*step(r,.919);
        float chargeArc=stroke(r-.992,.008,aa)*step(fract(a+.25),vState.x);
        float core=clamp(coil+lines+hook+chargeArc,0.,1.);
        float halo=exp(-31.*abs(r-.95))+.76*exp(-28.*abs(r-.67));
        float spill=exp(-10.*abs(r-.91));
        float grout=min(abs(fract(a*14.+step(.742,r)*.46)-.5)*.42,abs(r-.742));
        float grain=.5+.5*sin(vLocal.x*44.+sin(vLocal.y*35.))*sin(vLocal.y*57.);
        vec3 patina=mix(vec3(.048,.096,.105),vec3(.11,.15,.111),grain);
        patina *= mix(.48,1.,smoothstep(.007,.018,grout));
        float dormant=1.-step(.6,vState.y);
        vec3 ion=mix(vec3(.58,3.8,5.2),vec3(.045,.76,1.56),dormant);
        vec3 lineColor=mix(ion,vec3(3.1,.60,.036),dormant*step(r,.76));
        float pulse=.93+.07*cos(angle*3.-uTime*2.);
        vec3 light=lineColor*(core*.97 + halo*.12 + spill*.043)*pulse;
        light += vec3(.0,.13,.61) * (4.*core*(1.-core));
        float hairline = max(stroke(min(winding,1.-winding)*.122,.002,aa*.55)
          *(1.-smoothstep(.128,.156,length(cell))),stroke(r-.955,.003,aa*.55));
        light+=vec3(1.75,1.44,.63)*hairline*(1.-dormant);
        light+=vec3(.0,.11,.44)*halo*(1.-dormant);
        float skirt=1.-smoothstep(.98,1.13,r);
        gl_FragColor=vec4(patina*(1.-core)+light,skirt);
      }`);
    glyphMat.toneMapped = false;
    glyphMat.blending = THREE.NormalBlending;
    const beamMat = fx(`vec3 p=position;
      if (position.y < -.4 && position.y > -.7) {
        vec4 ground = instanceMatrix*vec4(p,1.);
        ground.y=shrineGround(ground.xz)+.042;
        vFacing=-2.;
        gl_Position=projectionMatrix*modelViewMatrix*ground;
        return;
      }
      if (position.y < -1.) {
        float phase=fract(-position.y*.137+uTime*.26);
        p.y=.12+phase*2.15;
        p.xz+=phase*.26*vec2(sin(phase*4.+position.y),cos(phase*4.+position.y));
        vec4 eye=modelViewMatrix*instanceMatrix*vec4(p,1.);
        eye.xy+=(uv-.5)*vec2(.092,.235)*sin(phase*3.14159);
        vFacing=-1.;
        gl_Position=projectionMatrix*eye;
        return;
      }
      p.xz*=1.0+.18*vState.x;
      vec4 eye=modelViewMatrix*instanceMatrix*vec4(p,1.0);
      vec3 n=normalize(normalMatrix*normal+vec3(1e-5));
      vFacing=abs(dot(n,normalize(-eye.xyz+vec3(1e-5))));
      gl_Position=projectionMatrix*eye;`, `
      void main() {
        if (vFacing < -1.5) {
          float d=length(vLocal);
          float pool=(1.-smoothstep(.2,5.25,d))*.21 + .32*exp(-2.2*abs(d-2.85));
          gl_FragColor=vec4(.008,.51,1.46,pool*mix(.24,1.,step(.6,vState.y)));
          return;
        }
        if(vFacing<0.) {
          float spark=1.-smoothstep(.15,.50,length(vUv-.5));
          gl_FragColor=vec4(.21,2.52,3.5,spark*step(.6,vState.y)); return;
        }
        float foot=smoothstep(.002,.17,vUv.y);
        float taper=1.0-smoothstep(.16,1.0,vUv.y);
        float strand=.5+.5*cos(vUv.x*50.265+vUv.y*13.-uTime*.89+sin(vUv.y*8.-uTime*.35));
        float packet=.5+.5*sin(vUv.y*51.-uTime*2.4+vUv.x*18.85);
        float filaments=.25+.87*pow(max(.0001,strand),8.)*(.44+.56*packet);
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
    // Shrines off screen whose shadows cannot reach the view skip both passes.
    // The vertex shader conforms the dressing to the slope and spins the crown.
    this.towerCulling = new CulledDecor(towers, 1.3, 1.3);
    this.culledBatches.push(this.towerCulling);
    const glyphs = pool('ShrineChargeGlyphs', new THREE.RingGeometry(.30, 1.13, 96, 9)
      .rotateX(-Math.PI / 2), glyphMat);
    // Encode the conforming ground halo in the additive beam batch.
    const glowPool = new THREE.PlaneGeometry(10.8,10.8,12,12).rotateX(-Math.PI/2).translate(0,-.55,0);
    const lightParts: THREE.BufferGeometry[] = [glowPool, new THREE.CylinderGeometry(.41, .70, 20, 24, 1, true).translate(0, 10, 0)];
    for (let i = 0; i < 39; i++) {
      const a = dress() * TAU, r = 1.6 + dress() * 1.38;
      const spark = new THREE.PlaneGeometry(1, 1);
      const pos = spark.attributes.position;
      for (let j = 0; j < pos.count; j++) pos.setXYZ(j, Math.cos(a) * r, -2 - i * .61, Math.sin(a) * r);
      lightParts.push(spark);
    }
    const beams = pool('ShrineLightColumns', combine(lightParts), beamMat);
    glyphs.geometry.setAttribute('shrineState', this.shrineState);
    beams.geometry.setAttribute('shrineState', this.shrineState);
    glyphs.renderOrder = 2;
    beams.renderOrder = 3;
    return { towers, glyphs, beams };
  }

  private updateShrines(shrines: ShrineState[], playerX: number, playerZ: number): void {
    const count = Math.min(shrines.length, SHRINE_COUNT);
    let moved = this.shrineGlyphs.count !== count;
    this.towerCulling.setLayoutCount(count);
    let lit = false;
    let nearestEmitter = Infinity;
    this.shrineBounce.intensity = 0;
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
        this.towerCulling.setLayoutAt(i, matrix);
        this.shrineBeams.setMatrixAt(i, matrix);
        matrix.makeScale(radius, 1, radius).setPosition(x, y, z);
        this.shrineSpill.value[i].set(x, z, 1 / (radius + 5.3), 0);
        this.shrineGlyphs.setMatrixAt(i, matrix);
      }
      const status = shrine.status, progress = THREE.MathUtils.clamp(shrine.progress, 0, 1);
      const active = status === 'active' || status === 'charging';
      const dx = shrine.x - playerX, dz = shrine.z - playerZ;
      const distanceSq = dx*dx + dz*dz;
      if ((active || status === 'completed') && distanceSq < nearestEmitter) {
        nearestEmitter = distanceSq;
        this.shrineBounce.position.set(shrine.x, getTerrainHeight(shrine.x, shrine.z)+1.2, shrine.z);
        this.shrineBounce.intensity = 8 + .5 * progress;
      }
      this.shrineSpill.value[i].w = status === 'dormant' ? .33 : .94 + progress * .06;
      const tint = 0x00d4ff;
      const opacity = status === 'charging' ? .38 + progress * .27 : active ? .33 : status === 'completed' ? .15 : .04;
      lit ||= opacity > 0;
      const charge = Math.fround(status === 'completed' ? 1 : progress);
      if (this.shrineState.getW(i) === tint && this.shrineState.getX(i) === charge &&
        this.shrineState.getZ(i) === Math.fround(opacity)) continue;
      stateChanged = true;
      this.shrineState.setXYZW(i, charge, status === 'dormant' ? .43 : .95, opacity, tint);
      this.tmpColorA.setHex(tint);
      this.towerCulling.setTintAt(i, this.tmpColorA);
      this.shrineGlyphs.setColorAt(i, this.tmpColorA);
      this.shrineBeams.setColorAt(i, this.tmpColorA);
    }
    if (moved) {
      this.shrineSites.fill(NaN, count * 3);
      for (let i = count; i < SHRINE_COUNT; i++) this.shrineSpill.value[i].w = 0;
      this.meadowGrass.refreshPlacement((x, z, footprint) => this.clearForDecor(x, z, footprint));
      this.placePerimeter();
      this.shrineGlyphs.instanceMatrix.needsUpdate = true;
      this.shrineBeams.instanceMatrix.needsUpdate = true;
    }
    this.shrineGlyphs.count = this.shrineBeams.count = count;
    this.shrineBeams.visible = lit;
    if (stateChanged) {
      this.shrineState.needsUpdate = true;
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
    moteMat.onBeforeCompile = shader => {
      shader.uniforms.uClimax = this.meadowUniforms.uClimax;
      shader.vertexShader = 'varying float vMoteDepth;\n' + shader.vertexShader
        .replace('#include <project_vertex>', '#include <project_vertex>\nvMoteDepth = -mvPosition.z;');
      shader.fragmentShader = 'varying float vMoteDepth; uniform float uClimax;\n' + shader.fragmentShader
        .replace('#include <opaque_fragment>', `diffuseColor.a *= 1.-uClimax*.65*smoothstep(9.,29.,vMoteDepth);
          #include <opaque_fragment>`);
    };
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;

    const rng = createSeededRandom(77219);
    const goldPollen = new THREE.Color('#ded3a2');
    const warmSpark = new THREE.Color('#ccb984');
    const windLeaf = new THREE.Color('#91a460');
    const blossom = new THREE.Color('#f8caba');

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
        dayColor: isLeaf ? (i % 12 === 0 ? blossom : windLeaf) : i % 2 === 0 ? goldPollen : warmSpark,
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
    const dayCount = this.lowQuality ? 24 : DAY_MOTES;
    this.moteMesh.count = dayCount + Math.round(2 * dayCount * THREE.MathUtils.smoothstep(ashMix, .2, .85));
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
      const eddy = reducedMotion ? 0 : dt * Math.sin(animTime * m.bobFreq + m.bobPhase)
        * (.17 + gust * .65 + ashMix * .7) * (m.isLeaf ? 1 : .47);
      const wx = m.x = x + wind.dirX * drift - wind.dirZ * eddy;
      const wz = m.z = z + wind.dirZ * drift + wind.dirX * eddy;
      const groundY = getTerrainHeight(wx, wz);
      const bob = reducedMotion ? 0 : Math.sin(animTime * m.bobFreq + m.bobPhase) * 0.32;

      const ember = i % 3 === 0;
      const cycle = (m.oy + animTime * (ember ? .72 : .34)) % 4.6;
      const rising = ember ? cycle : 4.6 - cycle;
      const height = m.isLeaf && !reducedMotion ? 4.6 - ((4.6 - m.oy + animTime * .31) % 4.6) : m.oy;
      this.dummyObj.position.set(wx, groundY + THREE.MathUtils.lerp(height, rising, ashMix) + bob, wz);
      if (recolor) {
        this.tmpColorA.copy(m.dayColor).lerp(ember ? (i % 15 === 0 ? this.hotEmberColor : this.emberColor) : this.ashColor, ashMix);
        this.moteMesh.setColorAt(i, this.tmpColorA);
      }
      if ((m.isLeaf || (ashMix > .2 && !ember)) && !reducedMotion) {
        this.dummyObj.rotation.set(
          animTime * 1.8 + m.bobPhase,
          animTime * 1.3 + m.bobPhase,
          Math.sin(animTime * 2.4 + m.bobPhase) * 0.6,
        );
      } else {
        this.dummyObj.rotation.set(0.3, m.bobPhase, 0.2);
      }
      const leafFade = m.isLeaf && !reducedMotion
        ? THREE.MathUtils.smoothstep(Math.min(height, 4.6 - height), 0, .35) : 1;
      const size = m.scale * (1 + ashMix * (ember ? -.10 : .78)) *
        THREE.MathUtils.lerp(leafFade, 1, ashMix);
      const petal = i % 12 === 0;
      this.dummyObj.scale.set(size * (m.isLeaf && !petal ? 1.45 : .78),
        size * (m.isLeaf ? .55 : 1), size * (petal ? 1.38 : .85));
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
