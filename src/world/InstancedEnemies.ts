import * as THREE from 'three';
import type { EnemySnapshot } from '../types/contracts';
import { createBotwToonMaterial, type BotwToonOptions } from '../utils/toonMaterial';
import { createEnemyRig, enemyNoise, type EnemyGeometryBank, type EnemyRigInstance, type HitPose } from './EnemyRigs';

export type SwarmKind = 'chuchu' | 'boko' | 'keese' | 'lizal';
export const SWARM_CAPACITY = 220;
const CAPACITY = SWARM_CAPACITY;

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

  append(mesh: THREE.Mesh, rig: EnemyRigInstance, nodes: ReturnType<typeof joints>) {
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
          palette?.climaxRimBoost ?? 0,
        );
      }
      const index = geo.index;
      const length = index?.count ?? geo.attributes.position.count;
      for (let i = 0; i < length; i += 3) {
        const a = index?.getX(i) ?? i,
          b = index?.getX(i + 1) ?? i + 1,
          c = index?.getX(i + 2) ?? i + 2;
        this.indices.push(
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
    g.setIndex(this.indices);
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
      float wave=sin(phase*1.4)*uMotion, air=max(0.0,wave);
      height+=air*0.28-max(0.0,-wave)*0.24;
      bob=air*0.38;
      if(tag==10.0){ ry=localTime*2.2; p.y+=air*0.08-0.01; }
    #elif defined(KEESE)
      float flap=sin(localTime*14.0)*0.72*uMotion+0.12;
      if(tag==6.0) rz=flap;
      if(tag==7.0) rz=-flap;
      bob=1.55+sin(localTime*4.2)*0.14*uMotion;
      lean=0.22*move; sway=sin(localTime*3.1)*0.14*uMotion;
    #elif defined(BOKO)
      float stride=sin(phase*1.8)*0.68*move;
      bob=0.42+abs(cos(phase*1.8))*0.09*move; lean=0.18*move; sway=cos(phase*1.8)*0.08*uMotion;
      if(tag==1.0) rx=stride;
      if(tag==2.0) rx=-stride;
      if(tag==3.0) rx=-stride*0.85;
      if(tag==4.0){rx=tele>0.02 ? -1.85*tele : -0.35+stride*0.75; rz=tele>0.02 ? -0.25 : -0.12;}
      if(tag==5.0) ry=sin(phase*0.9)*0.14*uMotion;
    #else
      float stride=sin(phase*2.1)*0.74*move;
      bob=tele>0.01 ? 0.34-tele*0.08 : 0.48+abs(cos(phase*2.1))*0.08*uMotion;
      lean=tele>0.01 ? 0.45+tele*0.25 : 0.15*move;
      if(tag==1.0) rx=stride;
      if(tag==2.0) rx=-stride;
      if(tag==3.0) rx=tele>0.01 ? -0.65 : -stride*0.65;
      if(tag==4.0) rx=tele>0.01 ? 0.55+tele*0.55 : -0.18+stride*0.45;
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

const surfaceVaryings = 'varying vec4 vEmission, vRim, vSurface; varying vec2 vHit;';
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
  private readonly baseColor: THREE.Color;
  private readonly eliteColor: THREE.Color;
  private readonly depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  private count = 0;

  constructor(kind: SwarmKind, bank: EnemyGeometryBank, parent: THREE.Group) {
    const rig = createEnemyRig(kind, bank);
    this.baseColor = new THREE.Color(rig.basePrimaryHex);
    this.eliteColor = new THREE.Color(rig.elitePrimaryHex);
    rig.bodyPivot.position.y = 0;
    rig.root.updateMatrixWorld(true);
    const nodes = joints(rig);
    const opaque = new Surface(),
      hull = new Surface(),
      dome = new Surface(),
      highlight = new Surface();
    rig.root.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const target = node.userData.hullWidth
        ? hull
        : !node.material.transparent
          ? opaque
          : node.material === rig.primaryMat
            ? dome
            : highlight;
      target.append(node, rig, nodes);
    });
    this.depth.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.time;
      shader.uniforms.uMotion = this.motion;
      shader.vertexShader = animateShader(shader.vertexShader, kind);
    };
    this.depth.customProgramCacheKey = () => 'swarm-depth-' + kind;
    for (const surface of [opaque, hull, dome, highlight]) {
      if (!surface.indices.length) continue;
      const geometry = surface.bake();
      geometry.setAttribute('gait', this.gait);
      geometry.setAttribute('impactState', this.impact);
      geometry.setAttribute('aFlinch', this.flinch);
      const material = createBotwToonMaterial({
        color: 0xffffff,
        soft: surface === dome,
        transparent: surface === dome || surface === highlight,
        opacity: surface === dome ? rig.primaryMat.opacity : surface === highlight ? 0.86 : 1,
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
            vEmission=emission; vEmission.rgb*=1.0-eyeClosure;
            vRim=rimPalette; vSurface=surface; vHit=impactState.xz;`,
          );
        shader.fragmentShader =
          surfaceVaryings +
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
            else outgoingLight+=vEmission.rgb*(vEmission.w+(vSurface.y>1.5 ? 2.4*uClimax : 0.0));
            float flash=vHit.x*vHit.x*vHit.x;
            outgoingLight+=mix(vec3(3.2),vec3(4.0,2.95,1.35),vHit.y)*flash;
            #include <opaque_fragment>`,
            );
      };
      material.customProgramCacheKey = () => 'swarm-toon-' + kind;
      const mesh = new THREE.InstancedMesh(geometry, material, CAPACITY);
      mesh.name =
        kind +
        (surface === hull
          ? ' outline'
          : surface === dome
            ? ' jelly'
            : surface === highlight
              ? ' highlight'
              : ' body');
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = surface === (kind === 'chuchu' ? dome : opaque);
      mesh.customDepthMaterial = this.depth;
      mesh.renderOrder = surface === hull ? -1 : surface === highlight ? 1 : 0;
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
    // InstancedMesh initializes the buffer to identity. Only yaw and translation vary.
    const matrix = this.meshes[0].instanceMatrix.array;
    const offset = i * 16;
    const cos = Math.cos(e.facingAngle);
    const sin = Math.sin(e.facingAngle);
    matrix[offset] = matrix[offset + 10] = cos;
    matrix[offset + 2] = -sin;
    matrix[offset + 8] = sin;
    matrix[offset + 12] = e.x + (flinch?.offsetX ?? 0);
    matrix[offset + 13] = y;
    matrix[offset + 14] = e.z + (flinch?.offsetZ ?? 0);
    this.meshes[0].setColorAt(i, e.isElite ? this.eliteColor : this.baseColor);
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
    this.count = 0;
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
