import * as THREE from 'three';
import { getTerrainHeight, type WorldSnapshot } from '../types/contracts';
import { createSeededRandom } from '../utils/random';
import type { WorldWindState } from './WorldWind';

const TAU = Math.PI * 2;
const BUTTERFLIES = 24;
const DRAGONFLIES = 10;
const HAWKS = 3;
const BIRDS = 14;
type Point = [number, number, number];

/** Anything exposing packed instance transforms in a stable order (an InstancedMesh, or MeadowGrass's chunked view). */
export interface InstanceTransformSource {
  readonly count: number;
  getMatrixAt(index: number, matrix: THREE.Matrix4): unknown;
}

/** Wing reach (largest instance scale x span) plus flap lift, for per-frame flock bounds. */
const FLOCK_PAD = { butterfly: 0.6, dragonfly: 0.6, songbird: 1.0, hawk: 1.8 } as const;

// Faceted wing panels share a hinge at the spine. Body, primaries and markings
// use vertex colors so each species fits in a single fogged draw.
type Species = 'songbird' | 'hawk' | 'butterfly' | 'dragonfly';
function flockMesh(species: Species, count: number, step: THREE.Uniform<number>) {
  const bird = species === 'songbird' || species === 'hawk';
  const positions: number[] = [], colors: number[] = [], hinges: number[] = [];
  const color = new THREE.Color();
  function face(a: Point, b: Point, c: Point, tint: string, wing = false) {
    positions.push(...a, ...b, ...c);
    color.set(tint);
    for (let i = 0; i < 3; i++) colors.push(color.r, color.g, color.b);
    hinges.push(+wing, +wing, +wing);
  }
  for (const side of [-1, 1]) {
    const pt = (x: number, y: number, z: number): Point => [x * side, y, z];
    if (bird) {
      const neck = pt(0,.21,.18), chest = pt(.094,.13,.06), back = pt(0,.23,-.025);
      const rump = pt(.043,.13,-.17), belly = pt(0,.065,-.035);
      const brow = pt(.061,.255,.16), crown = pt(0,.28,.13);
      const hawk = species === 'hawk';
      face(chest, neck, back, hawk ? '#af783e' : '#81745d');
      face(chest, back, rump, hawk ? '#82472e' : '#766b59');
      face(chest, rump, belly, '#caab7e'); face(chest, belly, neck, '#e1c59a');
      face(neck, brow, chest, '#c6a575'); face(brow, crown, back, '#80583a');
      face(chest, brow, back, '#a17247'); face(brow, neck, pt(0, .21, .25), '#a78043');
      face(brow, pt(.061, .239, .181), pt(.065, .24, .163), '#352b24');

      // Rounded leading edge and vaulted coverts. Short secondaries overlap
      // along the back of the arm; the long outer primaries separate at the tips.
      const wingPoint = (u: number, chord: number) => {
        const camber = Math.sin(Math.PI * u);
        const sweep = .082 - .16 * u * u;
        const width = .12 * (1. - u) + .106 * camber;
        return pt(.045 + .38 * u, .172 + .075 * camber + .031 * Math.sin(Math.PI * chord),
          sweep - width * chord);
      };
      for (let j = 0; j < 8; j++) {
        const u = j / 8, next = (j + 1) / 8;
        for (let k = 0; k < 3; k++) {
          const left = wingPoint(u, k / 3), right = wingPoint(next, k / 3);
          const aft = wingPoint(u, (k + 1) / 3), far = wingPoint(next, (k + 1) / 3);
          const shade = k === 0 ? '#d0a161' : k === 1 ? '#a77140' : '#87563a';
          face(left, right, aft, shade, true); face(aft, right, far, shade, true);
        }
      }
      // Each vane has a convex quill and a swept, unequal pair of webs.
      const feather = (x: number, y: number, z: number, dx: number, dz: number, width: number, wing: boolean) => {
        const root = pt(x, y, z), tip = pt(x + dx, y - .041, z + dz);
        const len = Math.hypot(dx, dz), nx = width * dz / len, nz = -width * dx / len;
        const shaft = pt(x + dx * .53, y + .012, z + dz * .53);
        const outside = pt(x + dx * .60 + nx, y - .010, z + dz * .60 + nz);
        const inside = pt(x + dx * .56 - nx * .76, y - .014, z + dz * .56 - nz * .76);
        face(root, outside, shaft, '#ac8154', wing); face(root, shaft, inside, '#845535', wing);
        face(shaft, outside, tip, '#64452f', wing); face(shaft, tip, inside, '#4e392e', wing);
      };
      for (let j = 0; j < 9; j++) {
        const u = j / 8;
        feather(.085 + u * .285, .183 + .053 * Math.sin(Math.PI * u), .010 - .067 * u,
          .043 + u * u * (hawk ? .22 : .13), -.148 - .065 * Math.sin(Math.PI * u), .035, true);
      }
      for (let j = 0; j < 4; j++) {
        const u = j / 3;
        feather(.014 * u, .150 + .008 * u, -.095, .116 * u, -.29 + .047 * u, .029, false);
      }
    } else if (species === 'dragonfly') {
      const base = pt(.012, .012, .06);
      face(base, pt(.25, .024, .13), pt(.21, .013, .067), '#badfd7', true);
      face(base, pt(.22, .017, .068), pt(.13, .009, .039), '#71afa9', true);
      face(pt(.008, .009, .019), pt(.22, .018, .011), pt(.20, .01, -.032), '#a6cfc9', true);
      face(pt(.008, .009, .019), pt(.20, .01, -.032), pt(.11, .009, -.058), '#8cb3a6', true);
      face(pt(0, .021, .12), pt(.023, .007, .06), pt(0, .017, -.21), '#387f82');
      face(pt(0, .029, .13), pt(.03, .012, .084), pt(0, .019, .053), '#73b5a3');
    } else {
      const root = pt(0,0,.025), ridge = pt(.112,.025,.042);
      const tip = pt(.19,.012,.135), edge = pt(.175,.006,.003);
      const scallop = pt(.108,.008,-.099), tail = pt(.063,.006,-.113);
      face(root, ridge, tip, '#d1be7a', true); face(ridge, edge, tip, '#8e814f', true);
      face(root, edge, ridge, '#ead29a', true); face(root, scallop, edge, '#baa16b', true);
      face(root, tail, scallop, '#d5c596', true);
      face(pt(0,.015,.065), pt(.014,.007,.004), pt(0,.012,-.072), '#554f42');
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(hinges, 1));
  const anim = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4);
  geo.setAttribute('aAnim', anim.setUsage(THREE.DynamicDrawUsage));
  // The secondary scene-depth pass omits transparent materials. Tiny wings
  // need only the main depth buffer; keep solid coverage in one two-sided draw.
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.DoubleSide, transparent: true,
    forceSinglePass: true, blending: THREE.NoBlending,
  });
  mat.customProgramCacheKey = () => 'meadow_' + species;
  mat.onBeforeCompile = shader => {
    shader.uniforms.uStep = step;
    shader.vertexShader = `attribute vec4 aAnim;
      attribute float aWing;
      uniform float uStep;
    ` + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      float flap = sin(aAnim.x + uStep * aAnim.y);
      float spread = smoothstep(0.0, 3.0, aAnim.y);
      float angle = ${bird ? 'mix(.16, .08 + .72 * flap, spread)' : species === 'dragonfly' ? '.16 + .26*flap' : '.56 + .62 * flap'};
      float span = abs(position.x);
      transformed.y += span * sin(angle) * aWing;
      transformed.x *= mix(1.0, cos(angle) * ${bird ? 'mix(.20, 1.0, spread)' : '1.0'}, aWing);
      ${bird ? 'transformed.z -= span * (1.0 - spread) * .64 * aWing;' : ''}
      transformed *= aAnim.z;
    `).replace('#include <color_vertex>', `#include <color_vertex>
      ${species === 'butterfly' ? `
        vec3 hue = aAnim.w < .34 ? vec3(.24,.68,1.05) : aAnim.w < .68
          ? vec3(1.0,.78,.39) : vec3(.92,.97,.90);
        vColor.rgb = mix(vColor.rgb, hue*(.43+.75*color.r),aWing);`
        : 'vColor.rgb *= mix(vec3(1.05,.96,.89),vec3(.79,1.04,1.08),aAnim.w);'}
    `);
  };
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.renderOrder = -1;
  mesh.name = 'Meadow_' + species;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  // Static at the origin: skip the per-frame local matrix compose. Bounds are
  // refit from the live poses every update so off-screen flocks cost no draw.
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.frustumCulled = true;
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
  // Upload only the active (quality-limited) instances; ranges are reused, never reallocated.
  const matrixRange = { start: 0, count: count * 16 };
  const animRange = { start: 0, count: count * 4 };
  const bounds = new THREE.Box3();
  return { mesh, anim, matrixRange, animRange, bounds, pad: FLOCK_PAD[species], uploadAll: true };
}

type Flock = ReturnType<typeof flockMesh>;

/** Flags this frame's active instances for upload and refits the culling sphere. */
function commitFlock(flock: Flock): void {
  const { mesh, anim, bounds } = flock;
  const count = mesh.count;
  mesh.instanceMatrix.clearUpdateRanges();
  anim.clearUpdateRanges();
  if (flock.uploadAll) {
    // After a reseed or tier change, inactive slots hold fresh scale/hue too.
    flock.uploadAll = false;
    mesh.instanceMatrix.needsUpdate = anim.needsUpdate = true;
  } else if (count > 0) {
    flock.matrixRange.count = count * 16;
    flock.animRange.count = count * 4;
    mesh.instanceMatrix.updateRanges.push(flock.matrixRange);
    anim.updateRanges.push(flock.animRange);
    mesh.instanceMatrix.needsUpdate = anim.needsUpdate = true;
  }
  const sphere = mesh.boundingSphere!;
  if (count === 0 || bounds.isEmpty()) {
    sphere.radius = 0;
    return;
  }
  bounds.getCenter(sphere.center);
  sphere.radius = 0.5 * Math.sqrt(
    (bounds.max.x - bounds.min.x) ** 2 + (bounds.max.y - bounds.min.y) ** 2 + (bounds.max.z - bounds.min.z) ** 2,
  ) + flock.pad;
}

export class AmbientWildlife {
  private readonly step = new THREE.Uniform(0);
  private readonly butterflies = flockMesh('butterfly', BUTTERFLIES, this.step);
  private readonly birds = flockMesh('songbird', BIRDS, this.step);
  private readonly hawks = flockMesh('hawk', HAWKS, this.step);
  private readonly dragonflies = flockMesh('dragonfly', DRAGONFLIES, this.step);
  private readonly aerialPhase = new Float32Array(DRAGONFLIES + HAWKS);
  private readonly pose = new THREE.Object3D();
  private seed = 42;
  private clock = 0;
  private readonly insects = Array.from({ length: BUTTERFLIES }, () => ({
    home: new THREE.Vector3(), x: 0, z: 0, lift: 0, vx: 0, vz: 0,
    phase: 0, offset: 0, site: 0, inside: false,
  }));
  private readonly flock = Array.from({ length: BIRDS }, () => ({
    perch: new THREE.Vector3(), x: 0, z: 0, dx: 0, dz: 0, yaw: 0,
    phase: 0, offset: 0, age: -1, duration: 0,
  }));
  private perchCount = 0;
  private low = false;

  constructor(parent: THREE.Group) {
    parent.add(this.butterflies.mesh, this.birds.mesh, this.hawks.mesh, this.dragonflies.mesh);
    this.reset();
  }

  setSeed(seed: number) {
    this.seed = seed >>> 0;
    this.reset();
  }

  reset() {
    const rng = createSeededRandom(this.seed ^ 0x7be21);
    this.clock = 0;
    this.butterflies.uploadAll = this.birds.uploadAll = this.hawks.uploadAll = this.dragonflies.uploadAll = true;
    for (let i = 0; i < this.aerialPhase.length; i++) this.aerialPhase[i] = rng() * TAU;
    for (let i = 0; i < HAWKS; i++) this.hawks.anim.setXYZW(i, 0, 3.8, 2.1 + rng() * .49, .3);
    for (let i = 0; i < DRAGONFLIES; i++) this.dragonflies.anim.setXYZW(i, 0, 35, .76 + rng() * .32, .8);
    for (let i = 0; i < BUTTERFLIES; i++) {
      const b = this.insects[i];
      b.phase = rng() * TAU; b.offset = rng() * TAU; b.site = rng();
      b.x = b.home.x; b.z = b.home.z; b.vx = b.vz = b.lift = 0; b.inside = false;
      this.butterflies.anim.setXYZW(i, b.phase, 10, .78 + rng() * .45, rng());
    }
    for (let i = 0; i < BIRDS; i++) {
      const b = this.flock[i];
      b.age = -1; b.phase = rng() * TAU; b.offset = rng() * TAU; b.yaw = b.offset;
      b.x = b.perch.x; b.z = b.perch.z; b.duration = 5 + rng() * 3;
      this.birds.anim.setXYZW(i, b.phase, 0, .87 + rng() * .29, rng());
    }
  }

  // Called on layout changes only. Use packed, accepted grass/oak transforms.
  setHabitat(grass: InstanceTransformSource, crowns: THREE.InstancedMesh, ruins: THREE.Vector3[]) {
    for (const b of this.insects) {
      const index = Math.floor(b.site * Math.max(1, grass.count));
      grass.getMatrixAt(index, this.pose.matrix);
      b.home.setFromMatrixPosition(this.pose.matrix);
      b.x = b.home.x; b.z = b.home.z;
    }
    this.perchCount = Math.min(BIRDS, ruins.length + crowns.count);
    let stone = 0, oak = 0;
    for (let i = 0; i < this.perchCount; i++) {
      const b = this.flock[i];
      if (stone < ruins.length && (i % 3 !== 2 || oak === crowns.count)) {
        b.perch.copy(ruins[stone++]);
      } else {
        crowns.getMatrixAt(Math.floor(oak * crowns.count / Math.min(crowns.count, BIRDS)), this.pose.matrix);
        oak++;
        b.perch.set(-.41, 6.72, .19).applyMatrix4(this.pose.matrix);
      }
      b.x = b.perch.x; b.z = b.perch.z; b.age = -1;
    }
    this.setQuality(this.low);
  }

  setQuality(low: boolean) {
    this.low = low;
    this.butterflies.uploadAll = this.birds.uploadAll = this.hawks.uploadAll = this.dragonflies.uploadAll = true;
    this.hawks.mesh.count = low ? 1 : HAWKS;
    this.dragonflies.mesh.count = low ? 3 : DRAGONFLIES;
    this.butterflies.mesh.count = low ? 6 : BUTTERFLIES;
    this.birds.mesh.count = Math.min(this.perchCount, low ? 5 : BIRDS);
  }

  update(dt: number, snapshot: WorldSnapshot, wind: WorldWindState, calm: boolean) {
    const step = dt * (calm ? .45 : 1);
    this.step.value = step;
    this.clock += step;
    const player = snapshot.player, t = this.clock;
    const follow = 1 - Math.exp(-1.1 * step), drag = Math.exp(-1.8 * step);
    const pos = this.pose.position;
    this.butterflies.bounds.makeEmpty();
    this.dragonflies.bounds.makeEmpty();
    this.hawks.bounds.makeEmpty();
    this.birds.bounds.makeEmpty();
    for (let i = 0; i < this.butterflies.mesh.count; i++) {
      const b = this.insects[i], phase = b.offset;
      const dx = b.x - player.x, dz = b.z - player.z;
      const dist = Math.hypot(dx, dz);
      const close = dist < 4.5 && player.speed > 1.2;
      if (close && !b.inside) {
        const kick = calm ? 2 : 5;
        b.vx = (dist > .01 ? dx / dist : Math.cos(phase)) * kick;
        b.vz = (dist > .01 ? dz / dist : Math.sin(phase)) * kick;
        b.lift = calm ? .45 : 1.15;
      }
      b.inside = close;
      const drift = (.8 + Math.sin(t * .6 + phase)) * wind.baseStrength;
      b.x += (b.home.x + Math.cos(t * .68 + phase) * 1.35 + drift * wind.dirX - b.x) * follow + b.vx * step;
      b.z += (b.home.z + Math.sin(t * .81 + phase) * 1.18 + drift * wind.dirZ - b.z) * follow + b.vz * step;
      b.vx *= drag; b.vz *= drag;
      const speed = 10 + Math.abs(Math.sin(phase)) * 4 + b.lift * 10;
      this.pose.position.set(b.x, getTerrainHeight(b.x,b.z) + .75 + Math.sin(t * 2 + phase) * .14 +
        b.lift * (1 - Math.min(1, Math.hypot(b.vx,b.vz) / (calm ? 2 : 5))), b.z);
      b.lift *= Math.exp(-.6 * step);
      this.pose.rotation.set(.12, phase + .6 * Math.sin(t + phase), .22 * Math.sin(t * 1.4 + phase));
      this.pose.updateMatrix();
      this.butterflies.mesh.setMatrixAt(i, this.pose.matrix);
      this.butterflies.bounds.expandByPoint(pos);
      this.butterflies.anim.setXY(i, b.phase, speed);
      b.phase = (b.phase + step * speed) % TAU;
    }

    for (let i = 0; i < this.dragonflies.mesh.count; i++) {
      const home = this.insects[i + 4].home, phase = this.aerialPhase[i];
      // A quick lateral dart followed by a hovering pause at each end.
      const u = t * (.61 + i * .018) + phase;
      const x = home.x + Math.tanh(3.2 * Math.sin(u)) * 1.16 + .14 * Math.sin(5 * u);
      const z = home.z + .78 * Math.tanh(2.6 * Math.cos(u)) + .16 * Math.cos(3 * u);
      this.pose.position.set(x, getTerrainHeight(x, z) + .88 + .20 * Math.sin(2 * u), z);
      this.pose.rotation.set(.03, Math.atan2(Math.cos(u), -Math.sin(u)), Math.sin(2 * u) * .17);
      this.pose.updateMatrix();
      this.dragonflies.mesh.setMatrixAt(i, this.pose.matrix);
      this.dragonflies.bounds.expandByPoint(pos);
      this.dragonflies.anim.setX(i, t * 35 + phase);
    }
    for (let i = 0; i < this.hawks.mesh.count; i++) {
      const phase = this.aerialPhase[i + DRAGONFLIES], a = phase + t * (.066 + i * .014);
      const x = 38 * Math.cos(phase) + 13 * Math.cos(a);
      const z = 38 * Math.sin(phase) + 8 * Math.sin(a);
      this.pose.position.set(x, 12 + i * 2.7 + Math.sin(a * 2) * .7, z);
      this.pose.rotation.set(.04, Math.atan2(-13 * Math.sin(a), 8 * Math.cos(a)), .28 + .12 * Math.sin(a), 'YXZ');
      this.pose.updateMatrix();
      this.hawks.mesh.setMatrixAt(i, this.pose.matrix);
      this.hawks.bounds.expandByPoint(pos);
      const wingBeat = Math.max(0, Math.sin(t * .51 + phase) - .73) * 2.1 * Math.sin(t * 5.2);
      this.hawks.anim.setX(i, .08 + wingBeat);
    }
    commitFlock(this.dragonflies);
    commitFlock(this.hawks);

    for (let i = 0; i < this.birds.mesh.count; i++) {
      const b = this.flock[i], home = b.perch;
      if (b.age < 0) {
        for (let j = 0; j < snapshot.events.length; j++) {
          const e = snapshot.events[j];
          if (e.type !== 'explosion' && e.type !== 'skyfall_strike' && e.type !== 'boss_spawned') continue;
          const dx = home.x - e.x, dz = home.z - e.z, dist = Math.hypot(dx,dz);
          if (dist > 20) continue;
          b.dx = dist > .01 ? dx / dist : Math.cos(b.offset);
          b.dz = dist > .01 ? dz / dist : Math.sin(b.offset);
          b.age = 0;
          break;
        }
      }
      let flapSpeed = 0;
      if (b.age >= 0) {
        b.age += step;
        const u = Math.min(1, b.age / b.duration), arc = Math.sin(Math.PI * u);
        const travel = arc * (calm ? 3.4 : 7.5), bank = Math.sin(TAU * u) * travel * .57;
        const x = home.x + travel * b.dx - bank * b.dz + wind.dirX * travel * wind.baseStrength * .6;
        const z = home.z + travel * b.dz + bank * b.dx + wind.dirZ * travel * wind.baseStrength * .6;
        if (step > 0) b.yaw = Math.atan2(x - b.x, z - b.z);
        this.pose.position.set(x, home.y + arc * (calm ? 2.2 : 4.6), z);
        this.pose.rotation.set(-.32 * Math.cos(Math.PI * u), b.yaw, Math.sin(TAU * u) * .32, 'YXZ');
        b.x = x; b.z = z;
        flapSpeed = 3.2 + 17 * (1 - THREE.MathUtils.smoothstep(u,.13,.45)) + 6 * THREE.MathUtils.smoothstep(u,.78,1);
        if (u >= 1) b.age = -1;
      } else {
        const hop = Math.max(0, Math.sin(t * 1.3 + b.offset) - .975) * 2.4;
        this.pose.position.set(home.x, home.y + hop, home.z);
        this.pose.rotation.set(hop * .8, b.yaw, .035 * Math.sin(t * 1.1 + b.offset), 'YXZ');
      }
      this.pose.updateMatrix();
      this.birds.mesh.setMatrixAt(i, this.pose.matrix);
      this.birds.bounds.expandByPoint(pos);
      this.birds.anim.setXY(i, b.phase, flapSpeed);
      b.phase = (b.phase + step * flapSpeed) % TAU;
    }
    commitFlock(this.birds);
    commitFlock(this.butterflies);
  }

  dispose() {
    for (const { mesh } of [this.birds, this.butterflies, this.hawks, this.dragonflies]) {
      mesh.removeFromParent();
      mesh.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
