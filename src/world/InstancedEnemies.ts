import * as THREE from 'three';
import type { EnemySnapshot } from '../types/contracts';
import { createBotwToonMaterial, type BotwToonOptions } from '../utils/toonMaterial';
import { createEnemyRig, enemyNoise, type EnemyGeometryBank, type EnemyRigInstance, type HitPose } from './EnemyRigs';

export type SwarmKind = 'chuchu' | 'boko' | 'keese' | 'lizal';
export const SWARM_CAPACITY = 220;
const CAPACITY = SWARM_CAPACITY;

// Each pair is a pigment range within one clan. IDs survive pool reordering.
const clanColors = {
  boko: [0xae4934,0xd66a48, 0x425878,0x597c92, 0x985e37,0xb38754],
  chuchu: [0x087d9f,0x149cb3, 0x28a796,0x3fbab4, 0x175c99,0x1b79b2],
  keese: [0x372950,0x574576, 0x43344b,0x4c4460, 0x383052,0x554080],
  lizal: [0x346449,0x537248, 0x366351,0x47806e, 0x52613b,0x707444],
};

// Order is shared with the pose shader. Descendants inherit the closest animated joint.
function joints(rig: EnemyRigInstance) {
  return [
    undefined,
    rig.leftLeg,
    rig.rightLeg,
    rig.leftArm,
    rig.rightArm,
    rig.headPivot,
    rig.leftWing,
    rig.rightWing,
    rig.tailBase,
    rig.tailTip,
    rig.coreMesh,
  ];
}

class Surface {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly colors: number[] = [];
  readonly joint: number[] = [];
  readonly emission: number[] = [];
  readonly rim: number[] = [];
  readonly surface: number[] = [];
  readonly indices: number[] = [];
  readonly shadowIndices: number[] = [];

  append(mesh: THREE.Mesh, rig: EnemyRigInstance, nodes: ReturnType<typeof joints>, castsSilhouette: boolean) {
    const mat = mesh.material as THREE.MeshToonMaterial | THREE.MeshBasicMaterial;
    const palette = mat.userData.palette as BotwToonOptions | undefined;
    const color = mat.color;
    const rim = new THREE.Color(palette?.rimColor ?? '#fff1be');
    const emission = new THREE.Color(palette?.emissive ?? 0);
    let joint = 0;
    for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
      const index = nodes.findIndex((n) => n === node);
      if (index > 0) {
        joint = index;
        break;
      }
    }
    const pivot = new THREE.Vector3();
    nodes[joint]?.getWorldPosition(pivot);
    const geo = mesh.geometry;
    const pos = new THREE.Vector3(),
      normal = new THREE.Vector3();
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const start = this.positions.length / 3;
    // Nonnegative surface.x blends the palette. A negative value encodes a blinkable
    // eye's center Y in baked coordinates, sharing one attribute on 16-slot GPUs.
    const paletteWeight = mesh.userData.blinkable ? -2 - mesh.matrixWorld.elements[13]
      : Number(mat === rig.primaryMat);
    const indices = castsSilhouette ? this.shadowIndices : this.indices;
    const reversed = mesh.matrixWorld.determinant() < 0;
    // Explicit back faces let the thin bat membranes and inverted hulls share front-sided batches.
    const sides = mat.side === THREE.DoubleSide ? 2 : 1;
    for (let face = 0; face < sides; face++) {
      const back = mat.side === THREE.BackSide || face === 1;
      const offset = start + face * geo.attributes.position.count;
      for (let i = 0; i < geo.attributes.position.count; i++) {
        normal.fromBufferAttribute(geo.attributes.normal, i);
        pos
          .fromBufferAttribute(geo.attributes.position, i)
          .addScaledVector(normal, mesh.userData.hullWidth ?? 0);
        pos.applyMatrix4(mesh.matrixWorld);
        normal.applyNormalMatrix(normalMatrix);
        if (back) normal.negate();
        this.positions.push(pos.x, pos.y, pos.z);
        this.normals.push(normal.x, normal.y, normal.z);
        this.colors.push(color.r, color.g, color.b);
        this.joint.push(pivot.x, pivot.y, pivot.z, joint);
        this.emission.push(emission.r, emission.g, emission.b, palette?.emissiveIntensity ?? 0);
        this.rim.push(rim.r, rim.g, rim.b, palette?.rimStrength ?? 0.32);
        this.surface.push(
          paletteWeight,
          mat === rig.glowMat ? 2 : palette ? 1 : 0,
          palette?.rimPower ?? 2.6,
          palette?.climaxRimBoost ?? (palette ? 0.35 : 0),
        );
      }
      const index = geo.index;
      const length = index?.count ?? geo.attributes.position.count;
      for (let i = 0; i < length; i += 3) {
        const a = index?.getX(i) ?? i,
          b = index?.getX(i + 1) ?? i + 1,
          c = index?.getX(i + 2) ?? i + 2;
        indices.push(
          offset + a,
          offset + (reversed !== back ? c : b),
          offset + (reversed !== back ? b : c),
        );
      }
    }
  }

  bake() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setAttribute('joint', new THREE.Float32BufferAttribute(this.joint, 4));
    g.setAttribute('emission', new THREE.Float32BufferAttribute(this.emission, 4));
    g.setAttribute('rimPalette', new THREE.Float32BufferAttribute(this.rim, 4));
    g.setAttribute('surface', new THREE.Float32BufferAttribute(this.surface, 4));
    g.setIndex(this.shadowIndices.concat(this.indices));
    return g;
  }
}

const poseFunctions = /* glsl */ `
  attribute vec4 joint;
  attribute vec4 surface;
  // varied walk phase, move factor, lunge progress, normalized id hash
  attribute vec4 gait;
  // hit flash, animation speed, crit flag, elite flag
  attribute vec4 impactState;
  uniform float uTime;
  uniform float uMotion;
  // local lean toward X/Z, squash, blink allowed
  attribute vec4 aFlinch;
  float eyeClosure;
  mat2 rotate2(float a) { float c=cos(a), s=sin(a); return mat2(c,s,-s,c); }
  void pose(inout vec3 p, inout vec3 n) {
    float phase=gait.x, move=gait.y*uMotion, tele=gait.z;
    float localTime=uTime*impactState.y+gait.w*6.2831853;
    eyeClosure=0.0;
    if(surface.x<0.0 && aFlinch.w>0.5){
      // Jitter one blink within each 4.4 s cell: neighboring blinks are 2.6–6.2 s apart.
      float clock=uTime+gait.w*4.4, cycle=floor(clock/4.4);
      float jitter=fract(sin(cycle*12.9898+gait.w*78.233)*4375.8545);
      float distanceToBlink=abs(mod(clock,4.4)-(1.3+1.8*jitter));
      eyeClosure=(1.0-smoothstep(0.0,0.065,distanceToBlink))*uMotion;
      p.y=mix(p.y,-surface.x-2.0,eyeClosure*0.9);
    }
    float tag=joint.w, height=1.0, bob=0.0, lean=0.0, sway=0.0;
    float rx=0.0, ry=0.0, rz=0.0;
    #if defined(CHUCHU)
      float wave=sin(phase*(1.30 + 0.18*gait.w))*uMotion, air=max(0.0,wave);
      sway=0.075*cos(phase*1.4)*air;
      height+=air*0.28-max(0.0,-wave)*0.24;
      bob=air*0.38;
      if(tag==10.0){ ry=localTime*2.2; p.y+=air*0.08-0.01; }
    #elif defined(KEESE)
      float beat=localTime*13.0;
      float span=abs(p.x-joint.x);
      float tipDelay=smoothstep(0.26,0.88,span)*0.67;
      float flap=(sin(beat-tipDelay)*0.86+sin(2.0*beat-tipDelay)*0.13)*uMotion+0.13;
      if(tag==6.0) rz=flap;
      if(tag==7.0) rz=-flap;
      bob=1.55+(sin(localTime*4.2)*0.19-cos(beat)*0.08)*uMotion;
      lean=0.22*move; sway=sin(localTime*3.1)*0.14*uMotion;
    #elif defined(BOKO)
      float stride=sin(phase*1.8)*0.68*move;
      bob=0.42+abs(cos(phase*1.8))*0.09*move; lean=0.18*move; sway=cos(phase*1.8)*0.08*uMotion;
      if(tag==1.0) rx=stride;
      if(tag==2.0) rx=-stride;
      if(tag==3.0) rx=-stride*0.85;
      if(tag==4.0){rx=tele>0.02 ? -1.85*tele : -0.35+stride*0.75; rz=tele>0.02 ? -0.25 : -0.12;}
      if(tag==5.0){
        ry=sin(phase*0.9)*0.17*uMotion;
        // Longer ears and taller crown horns vary independently of the clan pigment.
        p.x*=1.0+smoothstep(0.22,0.50,abs(p.x))*(gait.w-0.5)*0.52;
        p.y+=max(0.0,p.y-joint.y-0.34)*(fract(gait.w*7.13)-0.5)*0.75;
      }
    #else
      float stride=sin(phase*2.1)*0.74*move;
      float coil=smoothstep(0.0,0.75,tele);
      bob=tele>0.01 ? 0.34-tele*0.08 : 0.48+abs(cos(phase*2.1))*0.08*uMotion;
      lean=tele>0.01 ? 0.20+coil*0.15 : 0.15*move;
      if(tag==1.0) rx=stride;
      if(tag==2.0) rx=-stride;
      if(tag==3.0) rx=tele>0.01 ? -0.65 : -stride*0.65;
      if(tag==4.0){
        rx=tele>0.01 ? -lean-0.18 : -0.18+stride*0.45;
        p.z-=0.28*coil;
        p.y+=0.12*coil;
      }
      if(tag==9.0) ry=sin(localTime*6.5-0.8)*0.38*uMotion;
    #endif
    p-=joint.xyz;
    p.xy=rotate2(rz)*p.xy; n.xy=rotate2(rz)*n.xy;
    p.xz=rotate2(-ry)*p.xz; n.xz=rotate2(-ry)*n.xz;
    p.yz=rotate2(rx)*p.yz; n.yz=rotate2(rx)*n.yz;
    p+=joint.xyz;
    #ifdef LIZAL
      if(tag==8.0 || tag==9.0){
        vec2 base=vec2(0.0,-0.14);
        mat2 turn=rotate2(-sin(localTime*6.5)*0.32*uMotion);
        p.xz=base+turn*(p.xz-base); n.xz=turn*n.xz;
      }
    #endif
    height*=1.0-aFlinch.z;
    float width=inversesqrt(max(0.001,height));
    vec3 scale=vec3(width,height,width);
    p*=scale; n/=scale;
    p.xy=rotate2(sway)*p.xy; n.xy=rotate2(sway)*n.xy;
    p.yz=rotate2(lean)*p.yz; n.yz=rotate2(lean)*n.yz;
    p.y+=bob;
    // Shear the body from its feet; apply the inverse transpose to its normal.
    p.xz+=p.y*aFlinch.xy;
    n.y-=dot(n.xz,aFlinch.xy);
    // Preserve floor contact while varying the height/width ratio across a clan.
    float build = 0.94 + 0.12 * gait.w;
    p.y *= build;
    n.y /= build;
    p*=1.0+0.22*impactState.w;
  }
`;

function animateShader(source: string, kind: SwarmKind) {
  return (
    '#define ' +
    kind.toUpperCase() +
    '\n' +
    poseFunctions +
    source
      .replace(
        'void main() {',
        'void main() { vec3 posed=position, posedNormal=normal; pose(posed,posedNormal);',
      )
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal=posedNormal;')
      .replace('#include <begin_vertex>', 'vec3 transformed=posed;')
  );
}

const surfaceVaryings = 'varying vec4 vEmission, vRim, vSurface; varying vec3 vHit;';
function instanceAttribute() {
  return new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(
    THREE.DynamicDrawUsage,
  );
}

export class InstancedEnemies {
  private readonly meshes: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshToonMaterial>[] = [];
  private readonly gait = instanceAttribute();
  private readonly impact = instanceAttribute();
  private readonly flinch = instanceAttribute();
  private readonly time = new THREE.Uniform(0);
  private readonly motion = new THREE.Uniform(1);
  private readonly pigments: THREE.Color[];
  private readonly skin = new THREE.Color();
  private readonly eliteColor: THREE.Color;
  private readonly depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  private submitted = 0;
  private readonly bounds = new THREE.Sphere(new THREE.Vector3(), 3.2);
  private readonly streams: THREE.InstancedBufferAttribute[] = [];
  private count = 0;

  constructor(kind: SwarmKind, bank: EnemyGeometryBank, parent: THREE.Group) {
    const rig = createEnemyRig(kind, bank);
    this.pigments = clanColors[kind].map(hex => new THREE.Color(hex));
    this.eliteColor = new THREE.Color(rig.elitePrimaryHex);
    rig.bodyPivot.position.y = 0;
    rig.root.updateMatrixWorld(true);
    const nodes = joints(rig);
    const opaque = new Surface(), dome = new Surface();
    // Put the silhouette triangles first. The shadow pass needs the same pose,
    // ears, weapons and wings, but its texels cannot resolve trim and pupils.
    const casters = new Set([
      bank.chuchuJellyGeo, bank.bokoTorsoGeo, bank.bokoHeadGeo, bank.bokoLimbGeo, bank.bokoEarGeo,
      bank.bokoClubHeadGeo, bank.bokoHornGeo, bank.buckler, bank.keeseBodyGeo, bank.keeseWingGeo,
      bank.keeseEarGeo, bank.lizalTorsoGeo, bank.lizalHeadGeo, bank.lizalTailSegGeo,
      bank.lizalTailTipGeo, bank.lizalLimbGeo, bank.lizalCrestGeo, bank.lizalSpearBladeGeo,
      bank.lizalSpearShaftGeo,
    ]);
    rig.root.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      // Winding, extrusion and ink pigments are baked by Surface. Hull triangles can
      // share the opaque draw while staying outside the shadow silhouette range.
      const target = node.material.transparent ? dome : opaque;
      target.append(node, rig, nodes, !node.userData.hullWidth && casters.has(node.geometry));
    });
    this.depth.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.time;
      shader.uniforms.uMotion = this.motion;
      shader.vertexShader = animateShader(shader.vertexShader, kind);
    };
    this.depth.customProgramCacheKey = () => 'swarm-depth-' + kind;
    for (const surface of [opaque, dome]) {
      if (!surface.indices.length && !surface.shadowIndices.length) continue;
      const geometry = surface.bake();
      geometry.setAttribute('gait', this.gait);
      geometry.setAttribute('impactState', this.impact);
      geometry.setAttribute('aFlinch', this.flinch);
      const material = createBotwToonMaterial({
        color: 0xffffff,
        soft: surface === dome,
        jellyGlaze: surface === dome,
        transparent: surface === dome,
        opacity: surface === dome ? rig.primaryMat.opacity : 1,
      });
      material.vertexColors = true;
      const toon = material.onBeforeCompile.bind(material);
      material.onBeforeCompile = (shader, renderer) => {
        toon(shader, renderer);
        shader.uniforms.uTime = this.time;
        shader.uniforms.uMotion = this.motion;
        shader.vertexShader =
          surfaceVaryings +
          'attribute vec4 emission, rimPalette;\n' +
          animateShader(shader.vertexShader, kind).replace(
            '#include <color_vertex>',
            `
            vColor = vec4(mix(color, instanceColor, max(0.0,surface.x)), 1.0);
            vColor.rgb=mix(vColor.rgb,vec3(0.11,0.075,0.08),eyeClosure);
            #ifdef KEESE
            if (surface.y==1.0 && surface.x==0.0) vColor.rgb=mix(color,instanceColor,0.40);
            #endif
            vEmission=emission; vEmission.rgb*=1.0-eyeClosure;
            vRim=rimPalette; vSurface=surface; vHit=vec3(impactState.xz, position.y);`,
          );
        shader.fragmentShader =
          '#define ' + kind.toUpperCase() + '\n' + surfaceVaryings +
          shader.fragmentShader
            .replace(
              '#include <normal_fragment_begin>',
              `
            #include <normal_fragment_begin>
            // The shared toon shader reads these per-surface values after computing its normal.
            #define uRimColor vRim.rgb
            #define uRimStrength vRim.w
            #define uRimPower vSurface.z
            #define uClimaxRimBoost vSurface.w`,
            )
            .replace(
              '#include <opaque_fragment>',
              `
            if(vSurface.y<0.5) outgoingLight=diffuseColor.rgb;
            else {
              vec3 radiance = vEmission.rgb;
              float malice = smoothstep(0.35, 0.66, uClimax);
              if (vSurface.y > 1.5) radiance = mix(radiance, vec3(1.0, 0.018, 0.13) * max(radiance.r,max(radiance.g,radiance.b)), malice);
              // Keep three distinct value planes on skin and scales at swarm distance.
              #if !defined(CHUCHU)
                float sunPlane = dot(normal, normalize(mat3(viewMatrix) * vec3(-0.49, 0.80, 0.34)));
                vec3 band = mix(vec3(0.72, 0.81, 0.93), vec3(1.10, 1.02, 0.90),
                                smoothstep(0.20, 0.30, sunPlane));
                outgoingLight *= band;
              #endif
              #ifdef JELLY_GLAZE
                float belly = 1.0 - smoothstep(0.09, 0.53, vHit.z);
                outgoingLight *= mix(vec3(1.0), vec3(0.16, 0.33, 0.57), belly);
                float meniscus = pow(1.0 - ndv, 2.2);
                outgoingLight += vec3(0.02, 0.29, 0.34) * meniscus * (1.0 - malice);
                vec3 lightDir = normalize(mat3(viewMatrix) * vec3(-0.49, 0.80, 0.34));
                float glint = smoothstep(0.969, 0.991, dot(normal, normalize(lightDir + botwViewDir + vec3(1e-5))));
                outgoingLight += vec3(0.47, 0.77, 0.81) * glint;
                diffuseColor.a = clamp(diffuseColor.a - 0.04 + 0.20 * meniscus + 0.08 * belly, 0.25, 0.94);
              #endif
              float contour = (1.0 - smoothstep(0.13, 0.38, ndv)) * malice;
              outgoingLight += vec3(1.75, 0.10, 0.095) * contour;
              outgoingLight += radiance * (vEmission.w + (vSurface.y > 1.5 ? 7.2 * malice : 0.0));
            }
            float flash=vHit.x*vHit.x*vHit.x;
            outgoingLight+=mix(vec3(3.2),vec3(4.0,2.95,1.35),vHit.y)*flash;
            #include <opaque_fragment>`,
            );
      };
      material.customProgramCacheKey = () => 'swarm-toon-' + kind + (surface === dome ? '-glaze' : '');
      const mesh = new THREE.InstancedMesh(geometry, material, CAPACITY);
      mesh.name = kind + (surface === dome ? ' jelly' : ' body');
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = surface === (kind === 'chuchu' ? dome : opaque);
      if (mesh.castShadow) {
        const shadowCount = surface.shadowIndices.length;
        mesh.onBeforeShadow = () => geometry.setDrawRange(0, shadowCount);
        mesh.onAfterShadow = () => geometry.setDrawRange(0, Infinity);
      }
      mesh.customDepthMaterial = this.depth;
      if (this.meshes.length) {
        mesh.instanceMatrix = this.meshes[0].instanceMatrix;
        mesh.instanceColor = this.meshes[0].instanceColor;
      } else {
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.setColorAt(0, this.eliteColor);
        mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      }
      parent.add(mesh);
      this.meshes.push(mesh);
    }
    this.streams.push(this.meshes[0].instanceMatrix, this.meshes[0].instanceColor!,
      this.gait, this.impact, this.flinch);
    for (const material of rig.ownedMaterials) material.dispose();
  }

  add(e: EnemySnapshot, y: number, crit: boolean, flinch?: HitPose) {
    if (this.count === CAPACITY) return;
    const i = this.count++;
    const hit = THREE.MathUtils.clamp(e.hitFlash, 0, 1);
    const speed = Math.sqrt(e.vx * e.vx + e.vz * e.vz);
    const seed = enemyNoise(e.id);
    const rate = 0.86 + enemyNoise(~e.id) * 0.30;
    const phase = e.walkPhase * rate + seed * Math.PI * 2;
    const lungeProg = e.telegraphKind === 'lunge' ? THREE.MathUtils.clamp(e.telegraphProgress, 0, 1) : 0;
    this.gait.setXYZW(i, phase, THREE.MathUtils.clamp(speed / 3.5, 0.2, 1.2), lungeProg, seed);
    this.impact.setXYZW(i, hit, rate, Number(crit), Number(e.isElite));
    this.flinch.setXYZW(i, flinch?.leanX ?? 0, flinch?.leanZ ?? 0, flinch?.squash ?? 0,
      Number(e.telegraphProgress <= 0.05 && hit === 0));
    // Write the scaled yaw basis directly into the shared instance matrix.
    const matrix = this.meshes[0].instanceMatrix.array;
    const offset = i * 16;
    const size = (0.91 + 0.20 * enemyNoise(e.id ^ 0x62ef)) * (e.kind === 'keese' ? 1 : 1.12);
    const cos = Math.cos(e.facingAngle) * size;
    const sin = Math.sin(e.facingAngle) * size;
    matrix[offset + 5] = size;
    matrix[offset] = matrix[offset + 10] = cos;
    matrix[offset + 2] = -sin;
    matrix[offset + 8] = sin;
    matrix[offset + 12] = e.x + (flinch?.offsetX ?? 0);
    matrix[offset + 13] = y;
    matrix[offset + 14] = e.z + (flinch?.offsetZ ?? 0);
    const first = seed < 0.53 ? 0 : seed < 0.84 ? 2 : 4;
    this.skin.lerpColors(this.pigments[first], this.pigments[first+1], enemyNoise(e.id ^ 0x996c));
    this.meshes[0].setColorAt(i, e.isElite ? this.eliteColor : this.skin);
  }

  submit(time: number, motion = 1) {
    this.time.value = time;
    this.motion.value = motion;
    for (let i = 0; i < this.meshes.length; i++) {
      this.meshes[i].count = this.count;
      this.meshes[i].visible = this.count > 0;
    }
    if (this.count) {
      this.gait.needsUpdate = this.impact.needsUpdate = this.flinch.needsUpdate = true;
      this.meshes[0].instanceMatrix.needsUpdate = true;
      this.meshes[0].instanceColor!.needsUpdate = true;
    }
    this.submitted = this.count;
    this.count = 0;
  }

  cull(view: THREE.Frustum): void {
    // Pack the visible prefix without losing hidden poses. A second render from
    // another camera can repartition the same data before the next simulation tick.
    const matrices = this.meshes[0].instanceMatrix.array;
    let visible = 0, dirty = false;
    for (let i = 0; i < this.submitted; i++) {
      const t = i * 16;
      this.bounds.center.set(matrices[t+12], matrices[t+13]+1, matrices[t+14]);
      if (!view.intersectsSphere(this.bounds)) continue;
      if (visible !== i) {
        for (let j = 0; j < this.streams.length; j++) {
          const stream = this.streams[j], data = stream.array;
          const from = i * stream.itemSize, to = visible * stream.itemSize;
          for (let k = 0; k < stream.itemSize; k++) {
            const saved = data[to+k];
            data[to+k] = data[from+k];
            data[from+k] = saved;
          }
        }
        dirty = true;
      }
      visible++;
    }
    for (let j = 0; j < this.meshes.length; j++) this.meshes[j].count = visible;
    if (dirty) for (let j = 0; j < this.streams.length; j++) this.streams[j].needsUpdate = true;
  }

  dispose() {
    this.depth.dispose();
    for (const mesh of this.meshes) {
      mesh.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
