import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getTerrainHeight, type GameplayEvent, type PickupKind, type PickupSnapshot } from '../types/contracts';
import { createBotwToonMaterial } from '../utils/toonMaterial';

interface MagnetVisualSlot {
  group: THREE.Group;
  core: THREE.Mesh;
  outerRing: THREE.Mesh;
  innerRing: THREE.Mesh;
}

interface ChestVisualSlot {
  group: THREE.Group;
  lidGroup: THREE.Group;
  lockGem: THREE.Mesh;
  raysMesh: THREE.Mesh;
  raysMat: THREE.ShaderMaterial;
}

const MAX_XP_SMALL = 380;
const MAX_XP_MEDIUM = 180;
const MAX_XP_LARGE = 90;
const MAX_HEARTS = 48;
const MAX_GROUND_HALOS = 460;
const MAX_RARE_PICKUPS = 24;
const MAX_COLLECT_POPS = 64;
const PICKUP_SCALE: Record<PickupKind, number> = {
  xp_small: 0.88, xp_medium: 1.12, xp_large: 1.38, heart: 1.05, magnet: 1.12, chest: 1.38,
};

interface CollectBatch {
  mesh: THREE.InstancedMesh;
  alpha: THREE.InstancedBufferAttribute;
}

// Pose one authored template, then upload each part into a fixed GPU instance pool.
class PickupParts {
  private readonly parts: { source: THREE.Mesh; batch: THREE.InstancedMesh }[] = [];
  constructor(
    private readonly template: THREE.Group,
    parent: THREE.Group,
    capacity = MAX_RARE_PICKUPS,
  ) {
    template.traverse(source => {
      if (!(source instanceof THREE.Mesh)) return;
      const batch = new THREE.InstancedMesh(source.geometry, source.material, capacity);
      batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      batch.count = 0;
      batch.frustumCulled = false;
      batch.castShadow = source.castShadow;
      batch.receiveShadow = source.receiveShadow;
      batch.renderOrder = source.renderOrder;
      this.parts.push({ source, batch });
      parent.add(batch);
    });
  }

  write(index: number) {
    this.template.updateMatrixWorld(true);
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      part.batch.setMatrixAt(index, part.source.matrixWorld);
    }
  }

  submit(count: number) {
    for (let i = 0; i < this.parts.length; i++) {
      const mesh = this.parts[i].batch;
      mesh.count = count;
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = count > 0;
    }
  }

  dispose() {
    for (const part of this.parts) part.batch.dispose();
  }
}

export class PickupVisualPool {
  public readonly root = new THREE.Group();

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  // Instanced faceted Rupee / Spirit Shard meshes
  private readonly shardMesh: THREE.InstancedMesh;

  // Instanced faceted Crimson Heart Crystal + Golden Filigree Collar
  private readonly heartRubyMesh: THREE.InstancedMesh;
  private readonly heartGoldMesh: THREE.InstancedMesh;
  private readonly collectJewels: CollectBatch;
  private readonly collectHearts: CollectBatch;
  private readonly pops = Array.from({ length: MAX_COLLECT_POPS }, () => ({
    kind: 'xp_small' as PickupKind, age: 0, active: false, x: 0, y: 0, z: 0, rotation: 0,
  }));
  private popCapacity = MAX_COLLECT_POPS;
  private popCursor = 0;
  private lastEvents?: GameplayEvent[];

  // Instanced jewel ground glow discs
  private readonly groundHaloMesh: THREE.InstancedMesh;

  // Pooled multi-part Ancient Magnet Orbs & Relic Chests
  private readonly magnetCoreGeo: THREE.BufferGeometry;
  private readonly magnetOuterRingGeo: THREE.BufferGeometry;
  private readonly magnetInnerRingGeo: THREE.BufferGeometry;
  private readonly magnetCoreMat: THREE.MeshToonMaterial;
  private readonly goldMat: THREE.MeshToonMaterial;
  private readonly stoneChestMat: THREE.MeshToonMaterial;
  private readonly chestBoxGeo: THREE.BufferGeometry;
  private readonly chestLidGeo: THREE.BufferGeometry;
  private readonly chestBandGeo: THREE.BufferGeometry;
  private readonly chestGemGeo: THREE.BufferGeometry;
  private readonly chestRaysGeo: THREE.BufferGeometry;

  private readonly magnet: MagnetVisualSlot;
  private readonly chest: ChestVisualSlot;
  private readonly magnetParts: PickupParts;
  private readonly chestParts: PickupParts;

  // Scratch math objects
  private readonly dummyObj = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  private readonly haloPalette: Record<PickupKind, THREE.Color> = {
    xp_small: new THREE.Color('#00c8ff'),
    xp_medium: new THREE.Color('#53deff'),
    xp_large: new THREE.Color('#9aefff'),
    heart: new THREE.Color('#ff4268'),
    magnet: new THREE.Color('#42f5e6'),
    chest: new THREE.Color('#ffe066'),
  };

  constructor(private readonly scene: THREE.Scene) {
    this.root.name = 'PickupVisualPool';
    this.scene.add(this.root);

    // 1. Faceted Hylian Rupee / Spirit Shard Geometry
    const rupeeGeo = this.trackGeo(this.createFacetedRupeeGeometry());

    const jewelMat = this.trackMat(new THREE.ShaderMaterial({
      vertexColors: true,
      vertexShader: `
        varying vec3 vFacet;
        varying vec3 vEye;
        varying vec3 vGem;
        varying float vPolish;
        void main() {
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vFacet = normalMatrix * mat3(instanceMatrix) * normal;
          vEye = -mv.xyz;
          vGem = instanceColor;
          vPolish = color.r;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vFacet;
        varying vec3 vEye;
        varying vec3 vGem;
        varying float vPolish;
        void main() {
          vec3 n = normalize(vFacet + vec3(1e-5));
          vec3 eye = normalize(vEye + vec3(1e-5));
          float light = dot(n, vec3(-0.49, 0.74, 0.45));
          float band = step(-0.18, light) * 0.37 + step(0.47, light) * 0.38;
          float bevel = smoothstep(0.91, 1.62, vPolish);
          float glint = smoothstep(0.85, 0.94, dot(n, normalize(eye + vec3(-0.55,0.77,0.32))));
          vec3 cut = mix(vec3(0.014,0.09,0.14), vGem, min(1.0, vPolish * (0.32 + band)));
          gl_FragColor = vec4(mix(cut, vec3(1.18,1.43,1.40), max(bevel * 0.82, glint)), 1.0);
        }`,
    }));
    this.shardMesh = new THREE.InstancedMesh(rupeeGeo, jewelMat, MAX_XP_SMALL + MAX_XP_MEDIUM + MAX_XP_LARGE);
    this.shardMesh.setColorAt(0, this.haloPalette.xp_small);
    this.shardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shardMesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.shardMesh.count = 0;
    this.shardMesh.castShadow = true;
    this.shardMesh.frustumCulled = false;
    this.root.add(this.shardMesh);

    // 2. Faceted Crimson Heart Crystal + Golden Hylian Crown Collar
    const heartGeo = this.trackGeo(this.createFacetedHeartGeometry());
    this.collectJewels = this.createCollectBatch(rupeeGeo);
    this.collectHearts = this.createCollectBatch(heartGeo);
    const heartCollarGeo = this.trackGeo(this.createHeartCrown());

    const heartMat = this.trackMat(
      createBotwToonMaterial({
        color: '#ff2e55',
        emissive: '#990d2c',
        emissiveIntensity: 0.85,
        rimColor: '#ffd4de',
        rimStrength: 0.65,
        rimPower: 2.0,
      }),
    );
    this.goldMat = this.trackMat(
      createBotwToonMaterial({
        color: '#f0bd48',
        emissive: '#78500a',
        emissiveIntensity: 0.42,
        rimColor: '#fff8d4',
        rimStrength: 0.55,
        rimPower: 2.1,
      }),
    );

    this.heartRubyMesh = new THREE.InstancedMesh(heartGeo, heartMat, MAX_HEARTS);
    this.heartGoldMesh = new THREE.InstancedMesh(heartCollarGeo, this.goldMat, MAX_HEARTS);
    this.heartRubyMesh.castShadow = true;
    this.heartRubyMesh.frustumCulled = false;
    this.heartGoldMesh.frustumCulled = false;
    this.hideAllInstances(this.heartRubyMesh, MAX_HEARTS);
    this.hideAllInstances(this.heartGoldMesh, MAX_HEARTS);
    this.root.add(this.heartRubyMesh, this.heartGoldMesh);

    // 3. Soft Jewel Ground Glow Halos (1 single draw call across all pickups)
    const haloGeo = this.trackGeo(new THREE.PlaneGeometry(1.0, 1.0));
    haloGeo.rotateX(-Math.PI * 0.5);
    const haloTex = this.trackTex(this.createRadialGlowTexture());
    const haloMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        map: haloTex,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.groundHaloMesh = new THREE.InstancedMesh(haloGeo, haloMat, MAX_GROUND_HALOS);
    this.groundHaloMesh.frustumCulled = false;
    this.groundHaloMesh.renderOrder = 2;
    this.groundHaloMesh.setColorAt(0, this.tmpColor);
    this.hideAllInstances(this.groundHaloMesh, MAX_GROUND_HALOS);
    this.root.add(this.groundHaloMesh);

    // 4. Ancient Magnet Orb & Ornate Relic Chest Shared Geometries
    this.magnetCoreGeo = this.trackGeo(new THREE.IcosahedronGeometry(0.24, 1));
    this.magnetOuterRingGeo = this.trackGeo(new THREE.TorusGeometry(0.42, 0.048, 8, 24));
    this.magnetInnerRingGeo = this.trackGeo(new THREE.TorusGeometry(0.32, 0.038, 8, 20));
    this.magnetCoreMat = this.trackMat(
      createBotwToonMaterial({
        color: '#3df5e5',
        emissive: '#1de0cf',
        emissiveIntensity: 1.65,
        rimColor: '#ffffff',
        rimStrength: 0.55,
      }),
    );

    this.stoneChestMat = this.trackMat(
      createBotwToonMaterial({
        color: '#524e48',
        rimColor: '#ffe7b0',
        rimStrength: 0.35,
      }),
    );
    this.chestBoxGeo = this.trackGeo(this.chestSection([[-0.32,0],[0.32,0],[0.39,0.12],[0.39,0.47],
      [0.33,0.54],[-0.33,0.54],[-0.39,0.47],[-0.39,0.12]], 1.05, 0.035));
    const vault = [[-0.395,0],[0.395,0],[0.37,0.13],[0.23,0.28],[0.09,0.32],[-0.09,0.32],[-0.23,0.28],[-0.37,0.13]];
    this.chestLidGeo = this.trackGeo(this.chestSection(vault, 1.10, 0.033));
    const fittings: THREE.BufferGeometry[] = [];
    for (const x of [-0.39, 0.39]) {
      // Raised saddle follows the vault and descends into a diamond-tipped latch.
      const saddle = this.chestSection(vault, 0.095, 0.032).scale(1,1.08,1.07).translate(x,0.55,0);
      fittings.push(saddle);
      for (const side of [-1, 1]) {
        fittings.push(this.chestSection([[-0.035,0],[0.035,0.06],[0.035,0.30],[-0.035,0.32]],0.10,0.014)
          .translate(x,0.25,side * 0.40));
        fittings.push(this.chestSection([[-0.07,0],[0.07,0],[0.07,0.14],[0,0.21],[-0.07,0.14]],0.17,0.018)
          .translate(Math.sign(x)*0.46,0.03,side*0.32));
      }
    }
    const escutcheon = this.chestSection([[-0.03,0],[0.03,0],[0.03,0.23],[-0.03,0.23]],0.25,0.035)
      .translate(0,0.37,0.407);
    fittings.push(escutcheon);
    this.chestBandGeo = this.trackGeo(mergeGeometries(fittings)!);
    for (const geo of fittings) geo.dispose();
    this.chestGemGeo = this.trackGeo(new THREE.OctahedronGeometry(0.14, 0));
    this.chestRaysGeo = this.trackGeo(new THREE.CylinderGeometry(1.18, 0.42, 4.2, 20, 1, true));
    this.chestRaysGeo.translate(0, 2.1, 0);

    this.chest = this.buildChest();
    this.magnet = this.buildMagnet();
    const magnetRays = new THREE.Mesh(this.chestRaysGeo, this.chest.raysMat);
    magnetRays.scale.set(0.54, 0.34, 0.54);
    magnetRays.position.y = -0.5;
    this.magnet.group.add(magnetRays);
    this.magnetParts = new PickupParts(this.magnet.group, this.root);
    this.chestParts = new PickupParts(this.chest.group, this.root);
  }

  private createCollectBatch(geometry: THREE.BufferGeometry): CollectBatch {
    const alpha = new THREE.InstancedBufferAttribute(new Float32Array(MAX_COLLECT_POPS), 1);
    alpha.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aAlpha', alpha);
    const material = this.trackMat(new THREE.MeshLambertMaterial({
      transparent: true, depthWrite: false, vertexColors: geometry.hasAttribute('color'),
    }));
    material.onBeforeCompile = shader => {
      shader.vertexShader = 'attribute float aAlpha; varying float vCollectAlpha;\n' + shader.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n vCollectAlpha = aAlpha;');
      shader.fragmentShader = 'varying float vCollectAlpha;\n' + shader.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.a *= vCollectAlpha;');
    };
    const mesh = new THREE.InstancedMesh(geometry, material, MAX_COLLECT_POPS);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, this.tmpColor);
    mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    this.root.add(mesh);
    return { mesh, alpha };
  }

  public setQuality(quality: 'high' | 'low'): void {
    this.popCapacity = quality === 'low' ? 24 : MAX_COLLECT_POPS;
    this.popCursor %= this.popCapacity;
    for (let i = this.popCapacity; i < MAX_COLLECT_POPS; i++) this.pops[i].active = false;
  }

  public reset(): void {
    this.lastEvents = undefined;
    this.popCursor = 0;
    for (const pop of this.pops) pop.active = false;
    this.collectHearts.mesh.visible = this.collectJewels.mesh.visible = false;
    this.collectHearts.mesh.count = this.collectJewels.mesh.count = 0;
    this.shardMesh.count = 0;
    this.heartGoldMesh.count = this.heartRubyMesh.count = this.groundHaloMesh.count = 0;
    this.chestParts.submit(0);
    this.magnetParts.submit(0);
  }

  private updateCollectPops(
    dt: number, elapsed: number, events: GameplayEvent[] | undefined,
    playerX: number | undefined, playerZ: number | undefined, reducedMotion: boolean,
  ): void {
    if (events && events !== this.lastEvents) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.type !== 'pickup_collected') continue;
        const pop = this.pops[this.popCursor];
        this.popCursor = (this.popCursor + 1) % this.popCapacity;
        pop.active = true;
        pop.age = 0;
        pop.kind = ev.kind;
        pop.x = ev.x;
        pop.y = getTerrainHeight(ev.x, ev.z) + 0.45;
        pop.z = ev.z;
        pop.rotation = elapsed * 2.6 + i * 0.9;
      }
    }
    this.lastEvents = events;
    const chestY = playerX !== undefined && playerZ !== undefined ? getTerrainHeight(playerX, playerZ) + 1 : undefined;
    this.collectJewels.mesh.count = this.collectHearts.mesh.count = 0;
    for (let i = 0; i < this.popCapacity; i++) {
      const pop = this.pops[i];
      if (!pop.active) continue;
      pop.age += dt;
      const t = pop.age / (reducedMotion ? 0.18 : 0.26);
      if (t >= 1) {
        pop.active = false;
        continue;
      }
      const glide = t * t;
      const turn = pop.rotation + glide * 4.8;
      const swirl = reducedMotion ? 0 : 0.32 * Math.sin(Math.PI * t);
      const back = Math.min(1, t / 0.40) - 1;
      const crest = reducedMotion ? 1.18 : 1.55;
      const tuck = THREE.MathUtils.smoothstep(t, 0.4, 1);
      const scale = 1 + (crest - 1) * (1 + back * back * (2.70158 * back + 1.70158)) - (crest - 0.45) * tuck;
      const arc = 4 * t * (1 - t) * (reducedMotion ? 0.24 : 0.85);
      this.dummyObj.position.set(
        THREE.MathUtils.lerp(pop.x, playerX ?? pop.x, glide) + Math.cos(turn) * swirl,
        THREE.MathUtils.lerp(pop.y, chestY ?? (pop.y + 0.55), glide) + arc,
        THREE.MathUtils.lerp(pop.z, playerZ ?? pop.z, glide) + Math.sin(turn) * swirl,
      );
      this.dummyObj.rotation.set(0, pop.rotation + (reducedMotion ? 0 : t * 1.2), 0);
      this.dummyObj.scale.setScalar(PICKUP_SCALE[pop.kind] * scale);
      this.dummyObj.updateMatrix();
      const batch = pop.kind === 'heart' ? this.collectHearts : this.collectJewels;
      const index = batch.mesh.count++;
      batch.mesh.setMatrixAt(index, this.dummyObj.matrix);
      batch.mesh.setColorAt(index, this.haloPalette[pop.kind]);
      batch.alpha.setX(index, 1 - glide);
    }
    this.submitCollectBatch(this.collectJewels);
    this.submitCollectBatch(this.collectHearts);
  }

  private submitCollectBatch({ mesh, alpha }: CollectBatch): void {
    mesh.visible = mesh.count > 0;
    if (mesh.visible) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
      alpha.needsUpdate = true;
    }
  }

  public update(
    dt: number, elapsed: number, pickups: PickupSnapshot[], events?: GameplayEvent[],
    playerX?: number, playerZ?: number, reducedMotion = false,
  ): void {
    this.chest.raysMat.uniforms.uTime.value = reducedMotion ? 0 : elapsed;
    this.updateCollectPops(dt, elapsed, events, playerX, playerZ, reducedMotion);
    let shardCount = 0;
    let heartIdx = 0;
    let magnetIdx = 0;
    let chestIdx = 0;
    let haloIdx = 0;

    for (let i = 0; i < pickups.length; i++) {
      const p = pickups[i];
      const groundY = getTerrainHeight(p.x, p.z);
      const phase = p.id * 1.37 + elapsed * 3.2;
      const spawnPop = Math.min(1, p.age * 5.5);
      const magBoost = p.magnetized ? 1.18 : 1.0;

      // Ground jewel glow pool
      if (haloIdx < MAX_GROUND_HALOS) {
        const haloScale =
          p.kind === 'chest'
            ? 2.6
            : p.kind === 'xp_large' || p.kind === 'magnet'
              ? 1.45
              : p.kind === 'heart'
                ? 1.35
                : 0.95;
        this.dummyObj.position.set(p.x, groundY + 0.03, p.z);
        this.dummyObj.rotation.set(0, 0, 0);
        this.dummyObj.scale.setScalar(haloScale * spawnPop);
        this.dummyObj.updateMatrix();
        this.groundHaloMesh.setMatrixAt(haloIdx, this.dummyObj.matrix);
        this.tmpColor.copy(this.haloPalette[p.kind]);
        this.groundHaloMesh.setColorAt(haloIdx, this.tmpColor);
        haloIdx++;
      }

      if (p.kind === 'xp_small' || p.kind === 'xp_medium' || p.kind === 'xp_large') {
        const hoverY =
          groundY + 0.48 + Math.sin(phase) * 0.10 + (p.magnetized ? 0.18 : 0);
        const spin = elapsed * (p.magnetized ? 7.5 : 2.6) + p.id * 0.9;
        const tilt = p.magnetized ? 0.28 : 0.12;
        const baseScale = PICKUP_SCALE[p.kind];

        this.dummyObj.position.set(p.x, hoverY, p.z);
        this.dummyObj.rotation.set(tilt, spin, 0);
        this.dummyObj.scale.setScalar(baseScale * spawnPop * magBoost);
        this.dummyObj.updateMatrix();

        if (shardCount < this.shardMesh.instanceMatrix.count) {
          this.shardMesh.setMatrixAt(shardCount, this.dummyObj.matrix);
          this.shardMesh.setColorAt(shardCount++, this.haloPalette[p.kind]);
        }
      } else if (p.kind === 'heart') {
        if (heartIdx < MAX_HEARTS) {
          const pulse = 1.0 + Math.sin(elapsed * 5.2 + p.id) * 0.07;
          const hoverY = groundY + 0.62 + Math.sin(phase) * 0.12;
          const spin = elapsed * 2.1 + p.id;

          this.dummyObj.position.set(p.x, hoverY, p.z);
          this.dummyObj.rotation.set(0, spin, 0);
          this.dummyObj.scale.setScalar(1.05 * pulse * spawnPop);
          this.dummyObj.updateMatrix();
          this.heartRubyMesh.setMatrixAt(heartIdx, this.dummyObj.matrix);
          this.heartGoldMesh.setMatrixAt(heartIdx, this.dummyObj.matrix);
          heartIdx++;
        }
      } else if (p.kind === 'magnet') {
        if (magnetIdx >= MAX_RARE_PICKUPS) continue;
        const slot = this.magnet;
        slot.group.position.set(p.x, groundY + 0.72 + Math.sin(phase) * 0.14, p.z);
        slot.group.scale.setScalar(spawnPop);
        slot.core.scale.setScalar(1.0 + Math.sin(elapsed * 6.5 + p.id) * 0.12);
        slot.outerRing.rotation.set(elapsed * 2.4, elapsed * 1.7, 0);
        slot.innerRing.rotation.set(-elapsed * 1.9, 0, elapsed * 2.8);
        this.magnetParts.write(magnetIdx++);
      } else if (p.kind === 'chest') {
        if (chestIdx >= MAX_RARE_PICKUPS) continue;
        const slot = this.chest;
        slot.group.position.set(p.x, groundY, p.z);
        slot.group.rotation.y = Math.sin(elapsed * 0.6 + p.id) * 0.08;
        slot.group.scale.setScalar(spawnPop);
        slot.lockGem.rotation.y = elapsed * 2.5;
        this.chestParts.write(chestIdx++);
      }
    }

    // Submit only active instances to the GPU (zero wasted shadow/main draw triangles!)
    this.shardMesh.count = shardCount;
    this.heartRubyMesh.count = heartIdx;
    this.heartGoldMesh.count = heartIdx;
    this.groundHaloMesh.count = haloIdx;

    if (shardCount > 0) {
      this.shardMesh.instanceMatrix.needsUpdate = true;
      this.shardMesh.instanceColor!.needsUpdate = true;
    }
    if (heartIdx > 0) {
      this.heartRubyMesh.instanceMatrix.needsUpdate = true;
      this.heartGoldMesh.instanceMatrix.needsUpdate = true;
    }
    if (haloIdx > 0) {
      this.groundHaloMesh.instanceMatrix.needsUpdate = true;
      if (this.groundHaloMesh.instanceColor) this.groundHaloMesh.instanceColor.needsUpdate = true;
    }

    this.magnetParts.submit(magnetIdx);
    this.chestParts.submit(chestIdx);
  }

  public dispose(): void {
    this.scene.remove(this.root);
    this.collectHearts.mesh.dispose();
    this.collectJewels.mesh.dispose();
    this.shardMesh.dispose();
    this.heartRubyMesh.dispose();
    this.heartGoldMesh.dispose();
    this.groundHaloMesh.dispose();
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedGeometries.length = 0;
    this.ownedMaterials.length = 0;
    this.ownedTextures.length = 0;
    this.magnetParts.dispose();
    this.chestParts.dispose();
  }

  // ============================================================================
  // Geometry & Pool Helpers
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

  private hideAllInstances(mesh: THREE.InstancedMesh, count: number): void {
    this.dummyObj.position.set(0, -30, 0);
    this.dummyObj.scale.set(0, 0, 0);
    this.dummyObj.updateMatrix();
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  private createFacetedRupeeGeometry(): THREE.BufferGeometry {
    // Opposed hexagonal tables, stepped girdle and a narrow polished inner facet on each face.
    const corners = [[0,0.33],[-0.17,0.17],[-0.17,-0.17],[0,-0.33],[0.17,-0.17],[0.17,0.17]];
    const profiles = [[0.59,-0.114],[0.68,-0.107],[1,-0.030],[1,0.030],[0.68,0.107],[0.59,0.114]];
    const positions: number[] = [], colors: number[] = [];
    const vertex = (ring: number, corner: number, tint: number) => {
      const [x,y] = corners[corner % 6], [size, z] = profiles[ring];
      positions.push(x*size, y*size, z);
      colors.push(tint, tint, tint);
    };
    for (let ring = 0; ring < profiles.length-1; ring++) {
      for (let j = 0; j < 6; j++) {
        const tint = ring === 0 || ring === 4 ? 1.7 : ring === 2 ? 0.32 : 0.53 + 0.1 * (j % 4);
        for (const [layer, corner] of [[ring,j],[ring,j+1],[ring+1,j+1],[ring,j],[ring+1,j+1],[ring+1,j]]) {
          vertex(layer, corner, tint);
        }
      }
    }
    for (let i=1; i<5; i++) {
      for (const j of [0,i,i+1]) vertex(5,j,0.87);
      for (const j of [0,i+1,i]) vertex(0,j,0.87);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions,3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors,3));
    geo.computeVertexNormals();
    return geo;
  }

  private chestSection(points: number[][], width: number, bevel: number) {
    const shape = new THREE.Shape(points.map(([x,y]) => new THREE.Vector2(x,y)));
    const geo = new THREE.ExtrudeGeometry(shape, {depth:width, bevelThickness:bevel, bevelSize:bevel, bevelSegments:1});
    return geo.translate(0,0,-width/2).rotateY(Math.PI/2);
  }

  private createHeartCrown() {
    const outline = new THREE.Shape();
    outline.moveTo(-0.26,0.02);
    outline.quadraticCurveTo(-0.24,-0.16,0,-0.32);
    outline.quadraticCurveTo(0.24,-0.16,0.26,0.02);
    outline.lineTo(0.14,-0.09);
    outline.lineTo(0.13,-0.02);
    outline.lineTo(0,-0.18);
    outline.lineTo(-0.13,-0.02);
    outline.lineTo(-0.14,-0.09);
    outline.closePath();
    const crown = new THREE.ExtrudeGeometry(outline,{depth:0.19, bevelSize:0.012, bevelThickness:0.012, bevelSegments:1, curveSegments:5});
    crown.translate(0,0,-0.095);
    const filigree: THREE.BufferGeometry[] = [crown];
    for (const face of [-1, 1]) {
      for (const side of [-1, 1]) {
        const curl = new THREE.TorusGeometry(0.064, 0.012, 4, 12, Math.PI * 1.68).toNonIndexed();
        curl.scale(1, 0.75, 1).rotateZ(side * 0.63).translate(side * 0.115, -0.095, face * 0.109);
        filigree.push(curl);
      }
    }
    const collar = mergeGeometries(filigree)!;
    for (const part of filigree) part.dispose();
    return collar;
  }

  private createFacetedHeartGeometry(): THREE.BufferGeometry {
    const s = new THREE.Shape();
    s.moveTo(0, -0.26);
    s.bezierCurveTo(0.32, -0.02, 0.36, 0.24, 0.17, 0.30);
    s.bezierCurveTo(0.06, 0.33, 0, 0.22, 0, 0.16);
    s.bezierCurveTo(0, 0.22, -0.06, 0.33, -0.17, 0.30);
    s.bezierCurveTo(-0.36, 0.24, -0.32, -0.02, 0, -0.26);

    const extruded = new THREE.ExtrudeGeometry(s, {
      depth: 0.07,
      bevelEnabled: true,
      bevelThickness: 0.065,
      bevelSize: 0.045,
      bevelSegments: 1,
    });
    extruded.center();
    extruded.computeVertexNormals();
    return extruded;
  }

  private createRadialGlowTexture(): THREE.CanvasTexture {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to create 2D context for pickup radial glow texture.');
    }

    const c = size * 0.5;
    const grad = ctx.createRadialGradient(c, c, 2, c, c, c);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.95)');
    grad.addColorStop(0.42, 'rgba(255, 255, 255, 0.42)');
    grad.addColorStop(0.82, 'rgba(255, 255, 255, 0.08)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255,255,255,0.58)';
    ctx.lineWidth = 3;
    for (let j = 0; j < 3; j++) {
      const start = j * Math.PI * 2 / 3;
      ctx.beginPath();
      ctx.arc(c, c, c * 0.69, start, start + Math.PI * 0.49);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private buildMagnet(): MagnetVisualSlot {
    const group = new THREE.Group();
    group.visible = false;

    const core = new THREE.Mesh(this.magnetCoreGeo, this.magnetCoreMat);
    const outerRing = new THREE.Mesh(this.magnetOuterRingGeo, this.goldMat);
    const innerRing = new THREE.Mesh(this.magnetInnerRingGeo, this.goldMat);

    group.add(core, outerRing, innerRing);

    const slot = { group, core, outerRing, innerRing };
    return slot;
  }

  private buildChest(): ChestVisualSlot {
    const group = new THREE.Group();
    group.visible = false;

    // Stone base chest box
    const baseBox = new THREE.Mesh(this.chestBoxGeo, this.stoneChestMat);
    baseBox.position.y = 0.035;
    baseBox.castShadow = true;
    baseBox.receiveShadow = true;
    group.add(baseBox);

    // Vaulted arched lid
    const lidGroup = new THREE.Group();
    lidGroup.position.y = 0.58;
    const lid = new THREE.Mesh(this.chestLidGeo, this.stoneChestMat);
    lid.castShadow = true;
    lidGroup.add(lid);
    group.add(lidGroup);

    // Burnished gold strapping bands
    const fittings = new THREE.Mesh(this.chestBandGeo, this.goldMat);
    group.add(fittings);

    // Glowing Sheikah turquoise lock gem on front & back
    const lockGem = new THREE.Mesh(this.chestGemGeo, this.magnetCoreMat);
    lockGem.position.set(0, 0.52, 0.49);
    group.add(lockGem);

    // Gentle ascending golden-turquoise light rays
    const raysMat = this.trackMat(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            vNormalV = normalize(normalMatrix * mat3(instanceMatrix) * normal + vec3(1e-5));
            vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          uniform float uTime;
          void main() {
            float softSide = pow(max(0.0001, abs(dot(normalize(vNormalV + vec3(1e-5)), normalize(vViewDir + vec3(1e-5))))), 1.35);
            float vFade = smoothstep(0.0, 0.18, vUv.y) * pow(max(0.0001, 1.0 - vUv.y), 1.6);
            float stripe = 0.5 + 0.5 * cos(vUv.x * 50.26548 - uTime * 0.65);
            float filaments = smoothstep(0.75, 0.98, 0.5 + 0.5 * sin(vUv.x * 81.6814 + uTime * 0.32));
            float rays = 0.08 + 0.70 * smoothstep(0.46, 0.98, stripe) + 0.22 * filaments;
            vFade *= 1.0 - smoothstep(0.60, 1.0, vUv.y);
            vec3 gold = vec3(1.0, 0.86, 0.38);
            vec3 cyan = vec3(0.32, 0.96, 0.88);
            vec3 col = mix(gold, cyan, vUv.y * 0.65);
            float alpha = softSide * vFade * rays * 0.48;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
          }
        `,
      }),
    );

    const raysMesh = new THREE.Mesh(this.chestRaysGeo, raysMat);
    raysMesh.position.y = 0.35;
    raysMesh.renderOrder = 4;
    group.add(raysMesh);

    const slot = { group, lidGroup, lockGem, raysMesh, raysMat };
    return slot;
  }
}
