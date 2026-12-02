import { DEPTH_FADE_GLSL, makeDepthUniforms, type DepthSharedUniforms } from './DepthShared';
import * as THREE from 'three';
import type { ProceduralVfxTextures } from './ProceduralVfxTextures';

/**
 * Parametric motion-aligned 3D VFX geometries and NaN-safe BotW cel-shaded
 * ShaderMaterial factories for projectiles, slashes, explosions, smoke puffs,
 * skyfall lances, purification pillars, rune sigils, billboard glints, jelly
 * splats and gust walls.
 *
 * HDR safety contract (HalfFloat composer + luminance-threshold bloom @ 1.12):
 * every fractional pow() is guarded with max(0.0001, x), every normalize() gets
 * a +1e-5 bias and every alpha is clamped, so no fragment can emit NaN/Inf.
 */

// ============================================================================
// Zero-allocation colour helpers
// ============================================================================

// Three clears updateRanges after each GPU upload. Keep one range per stream so
// resubmitting a prefix (including several updates before a draw) creates no garbage.
const prefixRange = Symbol('poolUploadRange');
type PoolAttribute = THREE.BufferAttribute & { [prefixRange]?: { start: number; count: number } };

function prepareAttribute(attribute: PoolAttribute): void {
  if (attribute[prefixRange]) return;
  attribute.setUsage(THREE.DynamicDrawUsage);
  attribute.addUpdateRange(0, 0);
  attribute[prefixRange] = attribute.updateRanges[0];
  attribute.clearUpdateRanges();
}

export function preparePoolBuffers(root: THREE.Object3D): void {
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    if (node instanceof THREE.InstancedMesh) {
      // These batch transforms live entirely in instanceMatrix.
      node.matrixAutoUpdate = false;
      node.visible = node.count > 0;
      prepareAttribute(node.instanceMatrix);
      if (node.instanceColor) prepareAttribute(node.instanceColor);
    }
    for (const attr of Object.values(node.geometry.attributes)) {
      if (attr instanceof THREE.BufferAttribute &&
          (attr instanceof THREE.InstancedBufferAttribute || attr.usage === THREE.DynamicDrawUsage)) {
        prepareAttribute(attr);
      }
    }
  });
}

export function uploadPrefix(attribute: PoolAttribute, count: number): void {
  if (count === 0) return;
  const range = attribute[prefixRange]!;
  range.count = count * attribute.itemSize;
  attribute.updateRanges[0] = range;
  attribute.needsUpdate = true;
}

export function commitInstances(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.visible = count > 0;
  uploadPrefix(mesh.instanceMatrix, count);
  if (mesh.instanceColor) uploadPrefix(mesh.instanceColor, count);
}

/**
 * Expose idle batches for synchronous offscreen rendering. On a cold r184
 * renderer, draw twice inside the innermost callback: the first main pass
 * establishes lighting state used by the next shadow pass.
 */
export function withPoolWarmup(root: THREE.Object3D, draw: () => void): void {
  const restore: (() => void)[] = [];
  try {
    root.traverse(node => {
      const visible = node.visible, culled = node.frustumCulled;
      restore.push(() => { node.visible = visible; node.frustumCulled = culled; });
      node.visible = true;
      node.frustumCulled = false;
      if (node instanceof THREE.InstancedMesh || node instanceof THREE.SkinnedMesh) {
        // Sorting can cache bounds from a dummy instance or an unposed skeleton.
        const sphere = node.boundingSphere;
        restore.push(() => { node.boundingSphere = sphere; });
      }
      if (node instanceof THREE.InstancedMesh) {
        const count = node.count;
        restore.push(() => { node.count = count; });
        node.count = Math.max(1, count);
      } else if (node instanceof THREE.Mesh && node.geometry instanceof THREE.InstancedBufferGeometry) {
        const geometry = node.geometry, count = geometry.instanceCount;
        restore.push(() => { geometry.instanceCount = count; });
        geometry.instanceCount = Math.max(1, count);
      }
    });
    draw();
  } finally {
    for (let i = restore.length - 1; i >= 0; i--) restore[i]();
  }
}

/** Parses '#rrggbb' without regex/string allocation. */
export function hexToInt(hex: string): number {
  let n = 0;
  const start = hex.charCodeAt(0) === 35 ? 1 : 0;
  for (let i = start; i < hex.length; i++) {
    const c = hex.charCodeAt(i);
    let d = 0;
    if (c >= 48 && c <= 57) d = c - 48;
    else if (c >= 97 && c <= 102) d = c - 87;
    else if (c >= 65 && c <= 70) d = c - 55;
    n = n * 16 + d;
  }
  return n;
}

/** Zero-allocation replacement for `color.set('#rrggbb')` (sRGB -> working space). */
export function setHexColor(target: THREE.Color, hex: string): THREE.Color {
  return target.setHex(hexToInt(hex));
}

// Crossfade two half-cycle-offset samples so the flow can loop without a reset seam.
const FLOW_GLSL = /* glsl */ `
  uniform sampler2D uNoise;
  uniform sampler2D uFlow;
  vec4 flowingInk(vec2 uv, float time) {
    vec2 velocity = (texture2D(uFlow, uv * 0.5).rg * 2.0 - 1.0) * 0.32;
    float phase = fract(time);
    float other = fract(time + 0.5);
    return mix(texture2D(uNoise, uv - velocity * phase),
               texture2D(uNoise, uv - velocity * other), abs(2.0 * phase - 1.0));
  }
  float flowingNoise(vec2 uv, float time) {
    return flowingInk(uv, time).r;
  }
`;

function flowUniforms(textures: ProceduralVfxTextures) {
  return { uNoise: { value: textures.noiseTex }, uFlow: { value: textures.flowmapTex } };
}

// Vertex-side counterpart to getTerrainHeight in contracts.ts. Large blasts and
// decals can span the slope outside the plaza even when their center is flat.
const TERRAIN_GLSL = /* glsl */ `
  float terrainY(vec2 xz) {
    float distanceFromCenter = length(xz);
    float plaza = smoothstep(9.5, 17.5, distanceFromCenter);
    float hills = sin(xz.x * 0.085) * cos(xz.y * 0.075) * 0.65 + sin((xz.x + xz.y) * 0.045) * 0.35;
    float rim = max(0.0, distanceFromCenter - 42.0) * 0.1;
    return hills * plaza + rim * rim * 1.4;
  }
`;

// Shared GLSL helpers for InstancedMesh-driven ShaderMaterials. three.js injects
// `attribute mat4 instanceMatrix` under USE_INSTANCING for non-raw shaders.
const INSTANCE_GLSL = /* glsl */ `
  vec4 vfxInstanceLocal(vec3 p) {
  #ifdef USE_INSTANCING
    return instanceMatrix * vec4(p, 1.0);
  #else
    return vec4(p, 1.0);
  #endif
  }
  vec3 vfxInstanceNormal(vec3 n) {
  #ifdef USE_INSTANCING
    return mat3(instanceMatrix) * n;
  #else
    return n;
  #endif
  }
`;

// ============================================================================
// Geometries
// ============================================================================

/** Flat-shaded copy (ExtrudeGeometry / Tetrahedron are already non-indexed in r184). */
function toFaceted(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const faceted = geo.index ? geo.toNonIndexed() : geo;
  if (faceted !== geo) geo.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

export function createCrescentSlashGeometry(
  radius = 1.15,
  width = 0.68,
  arcSpan = Math.PI * 0.92,
  bankAngle = 0.22,
  segsU = 40,
  segsV = 4,
): THREE.BufferGeometry {
  // Centered around local +Z (theta = 0 -> (0, 0, +radius)) so rotation.y = atan2(dx, dz) aligns apex forward!
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU; // 0 = left tip, 0.5 = forward apex (+Z), 1 = right tip
    const theta = (u - 0.5) * arcSpan;
    const centerDist = Math.abs(u * 2.0 - 1.0); // 0 at apex, 1 at tips
    const taper = Math.max(0.02, 1.0 - Math.pow(centerDist, 1.85));

    const rMid = radius * (1.0 - centerDist * centerDist * 0.14);
    const cx = Math.sin(theta) * rMid;
    const cz = Math.cos(theta) * rMid - radius * 0.45;
    const cy = Math.cos(centerDist * Math.PI * 0.5) * 0.06;

    const radX = Math.sin(theta);
    const radZ = Math.cos(theta);
    const cosB = Math.cos(bankAngle);
    const sinB = Math.sin(bankAngle);

    const halfW = width * 0.5 * taper;
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV; // v = 0 inner trailing edge, v = 1 outer leading edge!
      const off = (v - 0.5) * 2.0 * halfW;
      positions.push(cx + radX * cosB * off, cy + sinB * off, cz + radZ * cosB * off);
      uvs.push(u, v);
    }
  }

  const stride = segsV + 1;
  for (let iu = 0; iu < segsU; iu++) {
    for (let iv = 0; iv < segsV; iv++) {
      const a = iu * stride + iv;
      const b = a + 1;
      const c = (iu + 1) * stride + iv;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createCycloneRibbonGeometry(
  radiusStart = 0.72,
  radiusEnd = 1.05,
  height = 0.62,
  turns = 1.65,
  width = 0.28,
  segsU = 56,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    const theta = u * Math.PI * 2 * turns;
    const r = radiusStart + (radiusEnd - radiusStart) * u;
    const y = u * height + 0.08;
    const taper = Math.sin(u * Math.PI);
    const halfW = width * 0.5 * (0.25 + 0.75 * taper);

    const cx = Math.cos(theta) * r;
    const cz = Math.sin(theta) * r;
    const nx = Math.cos(theta) * 0.35;
    const nz = Math.sin(theta) * 0.35;

    positions.push(cx - nx * halfW, y - halfW, cz - nz * halfW);
    positions.push(cx + nx * halfW, y + halfW, cz + nz * halfW);
    uvs.push(u, 0, u, 1);
  }

  for (let iu = 0; iu < segsU; iu++) {
    const a = iu * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createPolarCuppedRingGeometry(
  innerR = 0.0,
  outerR = 1.0,
  thetaSegs = 56,
  radSegs = 6,
  cupHeight = 0.14,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let ir = 0; ir <= radSegs; ir++) {
    const v = ir / radSegs;
    const r = innerR + (outerR - innerR) * v;
    const y = 0.03 + cupHeight * v * v;
    for (let it = 0; it <= thetaSegs; it++) {
      const u = it / thetaSegs;
      const ang = u * Math.PI * 2;
      positions.push(Math.cos(ang) * r, y, Math.sin(ang) * r);
      uvs.push(u, v);
    }
  }

  const stride = thetaSegs + 1;
  for (let ir = 0; ir < radSegs; ir++) {
    for (let it = 0; it < thetaSegs; it++) {
      const a = ir * stride + it;
      const b = a + 1;
      const c = (ir + 1) * stride + it;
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

export function createExplosionDomeGeometry(
  radius = 1.0,
  segsW = 32,
  segsH = 18,
): THREE.BufferGeometry {
  return new THREE.SphereGeometry(radius, segsW, segsH, 0, Math.PI * 2, 0, Math.PI * 0.52);
}

export function createBoomerangBladeGeometry(): THREE.BufferGeometry {
  // Carved Sheikah V-crescent boomerang
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.14);
  shape.quadraticCurveTo(0.32, 0.12, 0.54, -0.24);
  shape.quadraticCurveTo(0.58, -0.32, 0.46, -0.34);
  shape.quadraticCurveTo(0.22, -0.06, 0, -0.04);
  shape.quadraticCurveTo(-0.22, -0.06, -0.46, -0.34);
  shape.quadraticCurveTo(-0.58, -0.32, -0.54, -0.24);
  shape.quadraticCurveTo(-0.32, 0.12, 0, 0.14);

  const extruded = new THREE.ExtrudeGeometry(shape, {
    depth: 0.045,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 1,
  });
  extruded.rotateX(Math.PI * 0.5);
  extruded.center();
  return toFaceted(extruded);
}

export function createChakramBladeGeometry(): THREE.BufferGeometry {
  // 8-point Astral Chakram ring blade
  const outer = new THREE.Shape();
  const teeth = 8;
  for (let i = 0; i < teeth * 2; i++) {
    const a = (i / (teeth * 2)) * Math.PI * 2;
    const r = i % 2 === 0 ? 0.62 : 0.46;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) outer.moveTo(x, y);
    else outer.lineTo(x, y);
  }
  outer.closePath();

  const hole = new THREE.Path();
  hole.absarc(0, 0, 0.28, 0, Math.PI * 2, true);
  outer.holes.push(hole);

  const extruded = new THREE.ExtrudeGeometry(outer, {
    depth: 0.04,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 1,
  });
  extruded.rotateX(Math.PI * 0.5);
  extruded.center();
  return toFaceted(extruded);
}

export function createCeramicShardGeometry(): THREE.BufferGeometry {
  const base = new THREE.TetrahedronGeometry(0.16, 0);
  base.scale(1.25, 0.45, 0.95);
  return toFaceted(base);
}

/**
 * Faceted hexagonal Sheikah rune-lantern crystal (elongated bipyramid with a
 * carved waist band) - replaces the old flat spirit-orb spheres.
 */
export function createRuneLanternCrystalGeometry(): THREE.BufferGeometry {
  const sides = 6;
  const rings: Array<[number, number]> = [
    [0.4, 0.0], // top apex
    [0.16, 0.17],
    [0.04, 0.2],
    [-0.06, 0.15], // carved waist
    [-0.14, 0.18],
    [-0.34, 0.0], // bottom apex
  ];
  const positions: number[] = [];
  const pushV = (ri: number, si: number) => {
    const [y, r] = rings[ri];
    const a = (si / sides) * Math.PI * 2 + (ri % 2) * (Math.PI / sides) * 0.5;
    positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
  };
  for (let ri = 0; ri < rings.length - 1; ri++) {
    for (let si = 0; si < sides; si++) {
      const sn = (si + 1) % sides;
      // Quad between ring ri and ri+1 (two tris), degenerate at apex rings
      pushV(ri, si);
      pushV(ri + 1, si);
      pushV(ri, sn);
      pushV(ri, sn);
      pushV(ri + 1, si);
      pushV(ri + 1, sn);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals(); // non-indexed -> crisp facets
  return geo;
}

export function createCupolaWaveGeometry(segments = 48): THREE.BufferGeometry {
  const profile = [
    new THREE.Vector2(1.09, 0), new THREE.Vector2(0.99, 0.09),
    new THREE.Vector2(0.86, 0.29), new THREE.Vector2(0.78, 0.56),
    new THREE.Vector2(0.79, 0.82), new THREE.Vector2(0.86, 0.98),
    new THREE.Vector2(0.94, 1.02), new THREE.Vector2(0.98, 0.93),
  ];
  return new THREE.LatheGeometry(profile, segments);
}

export function createFractureMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vFacet;
      varying vec3 vEye;
      varying vec3 vPigment;
      void main() {
        vec3 scale2 = vec3(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz),
                           dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz),
                           dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz));
        vFacet = normalMatrix * mat3(instanceMatrix) * (normal / max(vec3(0.0001), scale2));
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vEye = -mv.xyz;
        vPigment = instanceColor;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vFacet;
      varying vec3 vEye;
      varying vec3 vPigment;
      void main() {
        vec3 n = normalize(vFacet + vec3(1e-5));
        float facing = abs(dot(n, normalize(vEye + vec3(1e-5))));
        float band = step(0.06, dot(n, vec3(-0.45, 0.8, 0.39)));
        float rim = 1.0 - smoothstep(0.06, 0.26, facing);
        float crystal = step(0.45, vPigment.g);
        vec3 stone = vec3(0.036, 0.034, 0.049) + vPigment * (0.035 + crystal * 0.26);
        vec3 lit = stone + vPigment * band * (0.18 + crystal * 0.39);
        gl_FragColor = vec4(mix(lit, vPigment * 2.45, rim), 1.0);
      }`,
  });
}

export function createBeamHelixGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(1, 1, 1, 40);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getY(i) + 0.5;
    const theta = t * Math.PI * 4.5;
    const radius = 0.06 + Math.sin(t * Math.PI) * 0.26;
    const y = t * 4.3 - 1.45 + pos.getX(i) * 0.18;
    pos.setXYZ(i, radius * Math.cos(theta), y, radius * Math.sin(theta));
  }
  geo.computeVertexNormals();
  return geo;
}

/** Uneven bevels and a pointed crown catch light as a slab tumbles. */
export function createDebrisChunkGeometry(): THREE.BufferGeometry {
  const geo = new THREE.LatheGeometry([
    new THREE.Vector2(0, -0.5), new THREE.Vector2(0.39, -0.42),
    new THREE.Vector2(0.54, -0.20), new THREE.Vector2(0.47, 0.24),
    new THREE.Vector2(0.27, 0.43), new THREE.Vector2(0, 0.66),
  ], 5);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    pos.setX(i, pos.getX(i) * (1 + pos.getZ(i) * 0.36) + y * 0.23);
  }
  return toFaceted(geo);
}

/** Open cylinder band (radius 1, height 1, base at y=0) for gust wave walls. */
export function createGustWallGeometry(segs = 48): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(1, 1.06, 1, segs, 1, true);
  geo.translate(0, 0.5, 0);
  return geo;
}

/** Flat XZ disc (radius 1) used by the instanced rune / sigil batch. */
export function createFlatDiscGeometry(segs = 40): THREE.BufferGeometry {
  const geo = new THREE.CircleGeometry(1, segs);
  geo.rotateX(-Math.PI * 0.5);
  return geo;
}

/**
 * Builds an InstancedBufferGeometry billboard quad ([-0.5, 0.5]^2 in xy) with
 * the requested per-instance float attributes (name -> itemSize).
 */
export function createBillboardQuadGeometry(
  capacity: number,
  attributes: Record<string, number>,
): THREE.InstancedBufferGeometry {
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  for (const name of Object.keys(attributes)) {
    const size = attributes[name];
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(name, attr);
  }
  geo.instanceCount = 0;
  base.dispose();
  return geo;
}

/** Adds dynamic per-instance float attributes to a geometry used by an InstancedMesh. */
export function addInstanceAttributes(
  geo: THREE.BufferGeometry,
  capacity: number,
  attributes: Record<string, number>,
): void {
  for (const name of Object.keys(attributes)) {
    const size = attributes[name];
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(name, attr);
  }
}

// ============================================================================
// NaN-Safe Stylized BotW VFX Shaders
// ============================================================================

/**
 * Wind crescent: dark rim -> emerald body -> white-hot leading edge, with
 * a travelling hot sweep head (uHead), level-driven body fill (uFill) and an
 * HDR multiplier (uIntensity > 1.2 lets only the leading edge bloom).
 */
export function createWindSlashMaterial(
  textures: ProceduralVfxTextures,
  coreColorHex: string,
  bodyColorHex: string,
  rimColorHex: string,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: {
      ...flowUniforms(textures),
      uCoreColor: { value: new THREE.Color(coreColorHex) },
      uBodyColor: { value: new THREE.Color(bodyColorHex) },
      uRimColor: { value: new THREE.Color(rimColorHex) },
      uTime: { value: 0 },
      uOpacity: { value: 1.0 },
      uIntensity: { value: 1.0 },
      uFill: { value: 0.85 },
      uHead: { value: -1.0 },
      uSweepFocus: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      ${INSTANCE_GLSL}
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vfxInstanceLocal(position);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform vec3 uCoreColor;
      uniform vec3 uBodyColor;
      uniform vec3 uRimColor;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uIntensity;
      uniform float uFill;
      uniform float uHead;
      uniform float uSweepFocus;
      ${FLOW_GLSL}

      void main() {
        float arcMask = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
        float tipFade = pow(max(0.0001, arcMask), 1.36);
        float innerEdge = clamp(1.0 - uFill, 0.0, 0.85);

        // Thin continuous nib, two broken bristle marks and a translucent wash.
        float aa = max(0.012, fwidth(vUv.y) * 0.55);
        vec4 ink = flowingInk(vec2(vUv.x * 2.3 - uTime * 0.19, vUv.y * 1.4), uTime * 0.46);
        float nibY = 0.946 - 0.018 * sin(vUv.x * 9.0);
        float nib = 1.0 - smoothstep(0.014, 0.019 + aa, abs(vUv.y - nibY) / (1.0 + 1.8 * arcMask));
        float bend = 0.075 * sin(vUv.x * 10.0 + ink.r * 3.0);
        float stroke = min(abs(vUv.y - 0.68 - bend), abs(vUv.y - 0.44 + bend));
        float bristle = (1.0 - smoothstep(0.012, 0.019 + aa, stroke)) * smoothstep(0.39, 0.64, ink.g);
        float wash = smoothstep(innerEdge, innerEdge + 0.22, vUv.y) * (1.0 - smoothstep(0.94, 1.0, vUv.y));
        float head = uHead < 0.0 ? 0.0 : exp(-abs(vUv.x - uHead) * 9.0);
        vec3 pigment = mix(uRimColor, uBodyColor, 0.28 + 0.52 * step(0.49, ink.r));
        float strokeLength = smoothstep(0.06, 0.30, vUv.x) * (1.0 - smoothstep(0.69, 0.98, vUv.x));
        vec3 edge = mix(uBodyColor, uCoreColor, 0.08 + 0.28 * head) * min(2.8, uIntensity + head);
        vec3 col = mix(pigment, edge, max(nib, 0.48 * bristle));
        float coverage = max(nib, max(wash * (0.23 + 0.31 * ink.r), 0.38 * bristle));
        float swept = mix(1.0, smoothstep(0.30,0.73,head) * smoothstep(0.72,0.88,vUv.y), uSweepFocus);
        float alpha = coverage * tipFade * uOpacity * strokeLength * swept;
        if (alpha < 0.01) discard;
        // Preserve the colored edge when the climax grade compresses highlights.
        float peak = max(0.001, max(col.r, max(col.g, col.b)));
        vec3 chroma = col / peak;
        vec3 tip = uCoreColor * nib * smoothstep(0.68,0.96,head) * (1.0-uSweepFocus) * 3.2;
        gl_FragColor = vec4(chroma * chroma * min(peak, 2.7) + tip, clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}

/**
 * Normal-blended dark backing crescent drawn just behind/outside the additive
 * wind slash, so the blade reads as a dark-to-bright silhouette with bloom off.
 */
export function createSlashBackingMaterial(darkHex: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(darkHex) },
      uOpacity: { value: 1.0 },
      uFill: { value: 0.85 },
    },
    vertexShader: /* glsl */ `
      ${INSTANCE_GLSL}
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vfxInstanceLocal(position);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uFill;
      void main() {
        float arcMask = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
        float tipFade = pow(max(0.0001, arcMask), 1.1);
        float inner = clamp(1.0 - uFill, 0.0, 0.85);
        float edge = smoothstep(0.6, 0.88, vUv.y) * (1.0 - smoothstep(0.96, 1.0, vUv.y));
        float body = smoothstep(inner, inner + 0.3, vUv.y) * 0.3;
        float a = max(edge * 0.31, body * 0.18) * tipFade * uOpacity;
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor, clamp(a, 0.0, 1.0));
      }
    `,
  });
}

// A single open cylinder integrates a bright narrow core inside a softer plasma envelope.
// Looking along the emitter axis changes the projected length, but preserves the cross section.
export function createGuardianBeamMaterial(depth: DepthSharedUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { ...depth, uEnergy: { value: 1 } },
    vertexShader: `
      varying vec3 vNormal, vEye, vAxis;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vEye = -mv.xyz;
        vNormal = normalMatrix * normal;
        vAxis = normalize(modelViewMatrix[1].xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      ${DEPTH_FADE_GLSL}
      varying vec3 vNormal, vEye, vAxis;
      uniform float uEnergy;
      void main() {
        vec3 across = normalize(vEye - vAxis * dot(vEye, vAxis) + vec3(1e-5));
        float chord = clamp(dot(normalize(vNormal + vec3(1e-5)), across), 0.0, 1.0);
        float radiusSq = 1.0 - chord * chord;
        float core = exp(-46.0 * radiusSq);
        float halo = exp(-4.2 * radiusSq) * chord;
        vec3 radiance = vec3(0.018, 1.56, 4.8) * halo + vec3(7.7, 8.3, 8.7) * core;
        gl_FragColor = vec4(radiance, uEnergy * smoothstep(0.0, 0.22, getSceneDepthDiff()));
      }`,
  });
}

export function createExplosionDomeMaterial(textures: ProceduralVfxTextures, depthShared?: DepthSharedUniforms | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { ...makeDepthUniforms(depthShared),
      ...flowUniforms(textures),
      uHotColor: { value: new THREE.Color('#fff7cc') },
      uMidColor: { value: new THREE.Color('#ff6b1a') },
      uDarkColor: { value: new THREE.Color('#3a1c1a') },
      uProgress: { value: 0 },
      uSeed: { value: 0 },
      uHotBoost: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      ${INSTANCE_GLSL}
      ${TERRAIN_GLSL}
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vObjPos;
      varying float vGroundClearance;
      uniform float uProgress;
      uniform float uSeed;

      void main() {
        vUv = uv;
        vObjPos = position;
        float billow = sin(position.x * 6.0 + uSeed) * cos(position.z * 6.0 - uSeed) * 0.14
                     + sin(position.y * 8.0 + uProgress * 5.0) * 0.08;
        vec3 displaced = position + normalize(normal + vec3(1e-5)) * billow * (0.4 + uProgress * 0.8);
        vec4 local = vfxInstanceLocal(displaced);
        vec4 world = modelMatrix * local;
        vGroundClearance = world.y - terrainY(world.xz);
        vec4 mvPos = modelViewMatrix * local;
        vNormalV = normalize(normalMatrix * vfxInstanceNormal(normal) + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${DEPTH_FADE_GLSL}
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vObjPos;
      varying float vGroundClearance;
      uniform vec3 uHotColor;
      uniform vec3 uMidColor;
      uniform vec3 uDarkColor;
      uniform float uProgress;
      uniform float uSeed;
      uniform float uHotBoost;

      ${FLOW_GLSL}

      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        vec3 n = normalize(vNormalV + vec3(1e-5));
        vec3 v = normalize(vViewDir + vec3(1e-5));
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);

        vec2 uv = vec2(vUv.x * 4.0, vObjPos.y * 1.2 - prog * 0.5) + fract(uSeed);
        vec4 ink = flowingInk(uv, prog * 1.3);
        float cell = ink.r + ink.a * 0.16;
        float contactRim = (1.0 - smoothstep(0.0, 0.60, getSceneDepthDiff())) * step(0.5, uHasDepth);
        float density = cell * 1.16 + ndotv * 0.17;

        float threshold = 0.30 + smoothstep(0.08, 0.98, prog) * 0.78;
        if (density + contactRim * 0.16 < threshold) discard;

        // Crisp 3-step thermal ramp: dark smoke rim -> fiery orange-crimson body -> white-hot HDR core
        // (the core is the camera-facing centre of the dome, so the silhouette stays fiery/dark)
        float edgeDist = density - threshold;
        float core = smoothstep(0.62, 0.87, ndotv + (cell - 0.5) * 0.5) * (1.0 - smoothstep(0.0, 0.5, prog));
        float hotMask = smoothstep(0.17, 0.35, edgeDist) * core;
        float midMask = step(0.06, edgeDist) * (1.0 - smoothstep(0.5, 0.95, prog));

        float boost = clamp(uHotBoost, 0.0, 3.8);
        vec3 col = uDarkColor;
        col = mix(col, uMidColor, midMask);
        col = mix(col, uMidColor * 1.25 + vec3(0.12, 0.04, 0.0), step(0.5, ndotv) * midMask * 0.6);
        col = mix(col, uHotColor * boost, hotMask);
        col = mix(col, uDarkColor, (1.0 - smoothstep(0.12, 0.38, ndotv)) * 0.75);

        float cutGlow = 1.0 - smoothstep(0.0, 0.09, edgeDist);
        col += uMidColor * cutGlow * (1.0 - prog * 0.8) * (0.5 + 0.3 * boost);

        float baseFade = smoothstep(0.005, 0.28, vGroundClearance);
        col = mix(col, uHotColor * 2.55, max(contactRim * cutGlow, ink.a * ink.a * hotMask * 0.55));
        gl_FragColor = vec4(min(vec3(3.8), col), max(baseFade, contactRim) * (0.28 + 0.46 * smoothstep(0.03, 0.24, edgeDist)) * (1.0 - prog * 0.50));
      }
    `,
  });
}

export function createCelSmokePuffMaterial(): THREE.ShaderMaterial {
  // Non-instanced variant kept for callers that need a single puff.
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uCoreColor: { value: new THREE.Color('#ffd466') },
      uMidColor: { value: new THREE.Color('#9c3587') },
      uDarkColor: { value: new THREE.Color('#3b1747') },
      uProgress: { value: 0 },
      uSeed: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vPos;
      uniform float uProgress;
      uniform float uSeed;
      void main() {
        vPos = position;
        float puff = sin(position.x * 5.0 + uSeed) * cos(position.y * 5.0 - uSeed) * 0.12;
        vec3 p = position + normalize(normal + vec3(1e-5)) * puff;
        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        vNormalV = normalize(normalMatrix * normal + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vPos;
      uniform vec3 uCoreColor;
      uniform vec3 uMidColor;
      uniform vec3 uDarkColor;
      uniform float uProgress;
      uniform float uSeed;

      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        vec3 n = normalize(vNormalV + vec3(1e-5));
        vec3 v = normalize(vViewDir + vec3(1e-5));
        float ndotv = clamp(dot(n, v), 0.0, 1.0);
        float ang = atan(vPos.y, vPos.x + 1e-5);
        float rad = length(vPos.xy);
        float spiral = sin(ang * 3.0 + rad * 7.5 - prog * 5.5 + uSeed) * 0.5 + 0.5;
        float density = ndotv * 0.65 + spiral * 0.45;
        float cut = smoothstep(0.12, 0.98, prog) * 1.06;
        if (density < cut) discard;
        float rim = (1.0 - smoothstep(0.18, 0.55, ndotv));
        float band = step(0.52, density);
        vec3 col = mix(uDarkColor, uMidColor, band);
        col = mix(col, uCoreColor, clamp(rim * (1.0 - prog * 0.6) + (1.0 - smoothstep(0.0, 0.18, prog)) * 0.65, 0.0, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Instanced cel smoke puff. Per-instance: iSmoke = (progress, seed, style, ground height),
 * iCore/iMid/iDark palette. style 0 = spirit defeat smoke (warm sun rim),
 * style 1 = dark-rimmed explosion smoke with an early HDR ember glow.
 */
export function createInstancedSmokeMaterial(textures: ProceduralVfxTextures, depthShared?: DepthSharedUniforms | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { ...makeDepthUniforms(depthShared), ...flowUniforms(textures), uPuff: { value: textures.smokePuffTex } },
    vertexShader: /* glsl */ `
      attribute vec4 iSmoke;
      attribute vec3 iCore;
      attribute vec3 iMid;
      attribute vec3 iDark;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vPos;
      varying float vHeight;
      varying vec4 vSmoke;
      varying vec3 vCore;
      varying vec3 vMid;
      varying vec3 vDark;
      ${INSTANCE_GLSL}
      void main() {
        vPos = position;
        vSmoke = iSmoke;
        vCore = iCore;
        vMid = iMid;
        vDark = iDark;
        float seed = iSmoke.y;
        float puff = sin(position.x * 5.0 + seed) * cos(position.y * 5.0 - seed) * 0.12;
        vec3 p = position + normalize(normal + vec3(1e-5)) * puff;
        if (iSmoke.z > 1.5) {
          float h = clamp(position.y + 0.52, 0.0, 1.0);
          float lobes = sin(11.0*position.x+seed)*cos(8.0*position.z-seed);
          p.xz *= 1.30 - 0.64*h;
          p.y += h*h*(0.62+0.38*lobes);
          p.x += h*h*0.31*sin(seed+iSmoke.x*4.0);
        }
        vec4 local = vfxInstanceLocal(p);
        vHeight = local.y - iSmoke.w;
        vec4 mvPos = modelViewMatrix * local;
        vNormalV = normalize(normalMatrix * vfxInstanceNormal(normal) + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${DEPTH_FADE_GLSL}
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vPos;
      varying float vHeight;
      varying vec4 vSmoke;
      varying vec3 vCore;
      varying vec3 vMid;
      varying vec3 vDark;

      ${FLOW_GLSL}
      uniform sampler2D uPuff;
      void main() {
        float prog = clamp(vSmoke.x, 0.0, 1.0);
        float seed = vSmoke.y;
        vec3 n = normalize(vNormalV + vec3(1e-5));
        vec3 v = normalize(vViewDir + vec3(1e-5));
        float ndotv = clamp(dot(n, v), 0.0, 1.0);

        vec2 uv = vPos.xy + 0.43 * vPos.z + fract(seed);
        vec4 puff = texture2D(uPuff, n.xy * 0.44 + 0.5);
        float spiral = flowingNoise(uv, prog * 0.95);
        float density = ndotv * 0.48 + spiral * 0.48 + puff.g * 0.14 + puff.b * 0.19;
        // Spirit smoke dissipates sooner (wispy), blast smoke lingers as solid billows
        float cut = vSmoke.z < 0.5 ? smoothstep(0.02, 0.85, prog) * 1.12 : smoothstep(0.15, 0.98, prog) * 1.06;
        if (density < cut) discard;

        float rim = (1.0 - smoothstep(0.18, 0.55, ndotv));
        // Top-lit cel bands (sun from above) broken up by the spiral curl -> billows, not spheres
        float up = n.y;
        float lit = step(0.0, (puff.r - 0.48) * 1.4 + up * 0.45 + (spiral - 0.5) * 0.7);
        float crest = step(0.5, up + (spiral - 0.5) * 0.3);
        float early = 1.0 - smoothstep(0.0, 0.2, prog);
        vec3 col = mix(vDark, vMid, lit);
        col = mix(col, vMid * 1.3 + vec3(0.04), crest * 0.65);
        if (vSmoke.z < 0.5) {
          col = mix(col, vCore, clamp(rim * lit * (1.0 - prog * 0.6) + early * 0.65, 0.0, 1.0));
        } else {
          col = mix(col, vCore * 1.7, early * lit * 0.9);
          col = mix(col, vDark * 0.5, rim * (1.0 - lit) * 0.85);
        }
        if (vSmoke.z > 1.5) {
          float tongue = clamp(0.55-vPos.y + 0.27*(spiral-0.5) + 0.20*ndotv,0.0,1.0);
          col = mix(vDark,vMid,smoothstep(0.12,0.30,tongue));
          col = mix(col,vCore,smoothstep(0.67,0.85,tongue)*(1.0-prog));
        }
        gl_FragColor = vec4(max(col, vec3(0.0)), clamp(smoothstep(0.0, 0.75, getSceneDepthDiff()) * smoothstep(0.0, 0.24, vHeight) * mix(0.27, 1.0, puff.a) * smoothstep(0.0, 0.085, density - cut), 0.0, 1.0));
      }
    `,
  });
}

/** Legacy single shock ring (kept for API compatibility). */
export function createShockwaveRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color('#4ef5d8') },
      uProgress: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform vec3 uColor;
      uniform float uProgress;
      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        float ring = smoothstep(0.35, 0.88, vUv.y) * (1.0 - smoothstep(0.90, 1.0, vUv.y));
        float streaks = 0.72 + 0.28 * sin(vUv.x * 50.265 + prog * 8.0);
        float fade = pow(max(0.0001, 1.0 - prog), 1.35);
        float alpha = ring * streaks * fade;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uColor, clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}

/**
 * Instanced additive ring (polar cupped ring geometry). Per-instance:
 * iRing = (progress, intensity, style, alpha), iRingColor.
 * style 0 = crisp shock lip, 1 = dashed chime sparkle ring, 2 = inward suction
 * (bright inner lip), 3 = soft spirit/dust halo.
 */
export function createInstancedShockRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    vertexShader: /* glsl */ `
      attribute vec4 iRing;
      attribute vec3 iRingColor;
      varying vec2 vUv;
      varying vec4 vRing;
      varying vec3 vColor;
      ${INSTANCE_GLSL}
      void main() {
        vUv = uv;
        vRing = iRing;
        vColor = iRingColor;
        gl_Position = projectionMatrix * modelViewMatrix * vfxInstanceLocal(position);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec4 vRing;
      varying vec3 vColor;
      void main() {
        float prog = clamp(vRing.x, 0.0, 1.0);
        float style = vRing.z;
        float y = vUv.y;
        float ring;
        if (style < 0.5) {
          // Crisp lip: thin bright leading edge with a short soft wake
          ring = smoothstep(0.84, 0.92, y) * (1.0 - smoothstep(0.94, 0.98, y)) + smoothstep(0.35, 0.85, y) * (1.0 - smoothstep(0.85, 0.95, y)) * 0.18;
          ring *= 0.72 + 0.28 * sin(vUv.x * 50.265 + prog * 8.0);
        } else if (style < 1.5) {
          float line = (1.0 - smoothstep(0.0, 0.1, abs(y - 0.86)));
          float dash = step(0.5, fract(vUv.x * 28.0 + prog * 3.0));
          float sparkle = (1.0 - smoothstep(0.0, 0.14, abs(y - 0.7))) * step(0.82, fract(vUv.x * 14.0 - prog * 2.0));
          ring = line * (0.45 + 0.55 * dash) + sparkle;
        } else if (style < 2.5) {
          ring = (1.0 - smoothstep(0.012, 0.055, abs(y - 0.22))) * smoothstep(-0.45, 0.25, sin(vUv.x * 37.699));
          ring *= 0.7 + 0.3 * sin(vUv.x * 37.7 - prog * 12.0);
        } else {
          ring = 1.0 - smoothstep(0.015, 0.076, abs(y - 0.75));
          ring *= 0.6 + 0.4 * sin(vUv.x * 25.13 + y * 6.0);
        }
        float fade = pow(max(0.0001, 1.0 - prog), 1.35);
        float alpha = ring * fade * vRing.w;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(min(vec3(1.48), vColor * max(0.0, vRing.y)), clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}

export function createGroundDecalMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color('#221814') },
      uGlowColor: { value: new THREE.Color('#ff7b29') },
      uIsRune: { value: 0.0 },
      uProgress: { value: 0.0 },
      uIntensity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      ${INSTANCE_GLSL}
      ${TERRAIN_GLSL}
      varying vec2 vXZ;
      void main() {
        vXZ = position.xz;
        vec4 world = modelMatrix * vfxInstanceLocal(position);
        vec4 anchor = modelMatrix * vfxInstanceLocal(vec3(0.0));
        world.y += terrainY(world.xz) - terrainY(anchor.xz);
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vXZ;
      uniform vec3 uColor;
      uniform vec3 uGlowColor;
      uniform float uIsRune;
      uniform float uProgress;
      uniform float uIntensity;

      void main() {
        float r = length(vXZ);
        if (r > 1.0) discard;
        float prog = clamp(uProgress, 0.0, 1.0);
        float ang = atan(vXZ.x, vXZ.y + 1e-5);

        if (uIsRune < -0.5) {
          float contact = 0.45 * (1.0 - smoothstep(0.35, 0.70, r));
          gl_FragColor = vec4(0.024, 0.030, 0.026, contact + 0.14 * (1.0 - r));
        } else if (uIsRune > 0.5) {
          // Glowing Sheikah impact rune circle (skyfall, shrine, level_up)
          float outer = (1.0 - smoothstep(0.012, 0.055, abs(r - 0.92)));
          float inner = (1.0 - smoothstep(0.012, 0.045, abs(r - 0.56)));
          float star = (1.0 - smoothstep(0.01, 0.05, abs(r - (0.56 + 0.34 * abs(cos(ang * 3.0))))));
          float fade = 1.0 - smoothstep(0.35, 1.0, prog);
          float alpha = (outer * 0.9 + inner * 0.75 + star * 0.65) * fade;
          if (uIsRune > 1.5) {
            // Residual weapon marks under a boss leave only broken perimeter strokes.
            alpha = outer * smoothstep(-0.2,0.65,sin(3.0*ang + 5.0*prog)) * fade * 0.38;
          }
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(uGlowColor * clamp(uIntensity, 0.0, 3.8), clamp(alpha, 0.0, 1.0));
        } else {
          // Painterly blast scorch mark + cooling ember cracks
          float jagged = 0.84 + 0.14 * sin(ang * 9.0) + 0.08 * cos(ang * 15.0);
          float mask = 1.0 - smoothstep(jagged * 0.55, jagged, r);
          float kink = abs(fract(r * 4.2 + sin(ang * 3.0)) - 0.5);
          float cleft = abs(sin(ang * 4.0 + kink * 1.6 + r * 1.4)) * r;
          float branch = abs(sin(ang * 4.0 - kink * 2.5)) * r;
          float cracks = (1.0 - smoothstep(0.006, 0.023, min(cleft, branch + 0.012)))
                       * smoothstep(0.06, 0.18, r) * (1.0 - smoothstep(0.55, jagged, r));
          float emberRim = (smoothstep(jagged * 0.5, jagged * 0.62, r) * (1.0 - smoothstep(jagged * 0.66, jagged * 0.8, r)) + cracks * 2.6) * mask
                         * (1.0 - smoothstep(0.0, 0.42, prog));
          float fade = 1.0 - smoothstep(0.55, 1.0, prog);
          vec3 col = mix(uColor, uGlowColor * clamp(uIntensity, 0.0, 3.8), clamp(emberRim * 0.85, 0.0, 1.0));
          float alpha = mask * 0.68 * fade;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(min(col, vec3(3.8)), clamp(alpha, 0.0, 1.0));
        }
      }
    `,
  });
}

export function createLightPillarMaterial(depthShared?: DepthSharedUniforms | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: { ...makeDepthUniforms(depthShared),
      uColor: { value: new THREE.Color('#ffe680') },
      uCoreColor: { value: new THREE.Color('#ffffff') },
      uProgress: { value: 0 },
      uTime: { value: 0 },
      uIntensity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      ${INSTANCE_GLSL}
      varying vec2 vUv;
      varying vec2 vFromAnchor;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vfxInstanceLocal(position);
        vFromAnchor = mvPos.xy - (modelViewMatrix * vfxInstanceLocal(vec3(0.0))).xy;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${DEPTH_FADE_GLSL}
      varying vec2 vUv;
      varying vec2 vFromAnchor;
      uniform vec3 uColor;
      uniform vec3 uCoreColor;
      uniform float uProgress;
      uniform float uTime;
      uniform float uIntensity;

      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        float winding = vUv.x - vUv.y * 1.12 + uTime * 0.21;
        float turquoise = abs(fract(winding + 0.5) - 0.5);
        float gold = abs(fract(winding) - 0.5);
        float d = min(turquoise, gold);
        float strip = 1.0 - smoothstep(0.031, 0.046, d);
        // Interrupted parallel incisions and lozenge-shaped inlays on each strand.
        float repeatU = abs(fract(vUv.y * 14.0 - uTime * 0.23) - 0.5);
        float inlay = 1.0 - smoothstep(0.25, 0.41, repeatU + d * 14.0);
        float trim = smoothstep(0.019, 0.026, d);
        vec3 pigment = mix(uColor, uCoreColor, step(gold, turquoise));
        vec3 col = pigment * (0.48 + inlay * 0.85 + trim * 0.38) * uIntensity;
        float reveal = smoothstep(-0.2, 0.025, prog * 3.0 - vUv.y);
        float env = reveal * (1.0 - smoothstep(0.46, 1.0, prog));
        // Leave the projected head and torso clear when the near strand crosses them.
        vec2 spine = viewMatrix[1].xy * 2.2;
        float along = clamp(dot(vFromAnchor, spine) / max(0.0001, dot(spine, spine)), 0.0, 1.0);
        float clearance = smoothstep(0.23, 0.59, length(vFromAnchor - spine * along));
        float contact = (1.0 - smoothstep(0.0, 0.52, getSceneDepthDiff())) * step(0.5, uHasDepth);
        col = mix(col, uCoreColor * 2.2, contact);
        float alpha = strip * (0.78 + 0.22 * contact) * env * mix(clearance, 1.0, contact) * max(contact, smoothstep(0.0, 0.08, vUv.y))
                    * (1.0 - smoothstep(0.73, 1.0, vUv.y)) * 0.70;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(min(col, vec3(3.8)), clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}

/**
 * Instanced flat-disc rune batch (one draw call for every rune wake, lantern
 * ring, braided aura and skyfall target sigil). Per-instance:
 * iRune = (mode, param, phase, alpha), iRuneColor (HDR).
 * mode 0 spin wake arc (param = arc span), 1 Sheikah rune ring,
 * 2 skyfall target sigil (param = charge 0..1, closing reticle),
 * 3 braided aura strands, 4 soft floor glow card.
 */
// Socket sigils share the existing rune draw. Modes 5..10 select six cut-metal glyphs.
export function createSdfSigilMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    vertexShader: /* glsl */ `
      attribute vec4 iRune;
      attribute vec3 iRuneColor;
      varying vec2 vLocal;
      varying vec4 vRune;
      varying vec3 vColor;
      ${INSTANCE_GLSL}
      void main() {
        vLocal = position.xz;
        vRune = iRune;
        vColor = iRuneColor;
        gl_Position = projectionMatrix * modelViewMatrix * vfxInstanceLocal(position);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vLocal;
      varying vec4 vRune;
      varying vec3 vColor;

      float sdTri(vec2 p, float r) {
        const float k = 1.7320508;
        p.x = abs(p.x) - r;
        p.y += r * 0.57735027;
        if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) * 0.5;
        p.x -= clamp(p.x, -2.0 * r, 0.0);
        return -length(p) * sign(p.y);
      }

      void main() {
        vec2 p = vLocal;
        float r = length(p);
        float fwR = fwidth(r);
        if (r > 1.0) discard;
        float ang = atan(p.y, p.x + 1e-5);
        float u = ang * 0.15915494 + 0.5;
        float mode = vRune.x;
        float param = vRune.y;
        float phase = vRune.z;
        float mask = 0.0;

        if (mode < 0.5) {
          // Spin wake: hot head with a curved rune-dashed tail trailing the spin
          float uu = fract(phase - u);
          float span = clamp(param, 0.05, 0.95);
          float tail = smoothstep(1.0 - span, 1.0, uu);
          float band = smoothstep(0.56, 0.68, r) * (1.0 - smoothstep(0.9, 1.0, r));
          float runes = 0.55 + 0.45 * step(0.4, fract(uu * 18.0));
          float lead = smoothstep(0.9, 0.995, uu);
          mask = band * pow(max(0.0001, tail), 1.6) * (runes + lead * 1.4);
        } else if (mode < 1.5) {
          float u2 = fract(u + phase);
          float outer = (1.0 - smoothstep(0.0, 0.023 + fwR * 0.35, abs(r - 0.92)));
          float inner = (1.0 - smoothstep(0.0, 0.021 + fwR * 0.35, abs(r - 0.68)));
          float tick = step(0.55, fract(u2 * 12.0)) * smoothstep(0.74, 0.76, r) * (1.0 - smoothstep(0.84, 0.86, r));
          float glyph = step(0.82, fract(u2 * 6.0 + 0.3)) * smoothstep(0.5, 0.52, r) * (1.0 - smoothstep(0.6, 0.62, r));
          mask = outer + inner * 0.7 + tick * 0.85 + glyph * 0.6;
        } else if (mode < 2.5) {
          float charge = clamp(param, 0.0, 1.0);
          float u2 = fract(u + phase);
          float outer = (1.0 - smoothstep(0.0, 0.045, abs(r - 0.94)));
          float ticks = step(0.68, fract(u2 * 8.0)) * smoothstep(0.76, 0.78, r) * (1.0 - smoothstep(0.87, 0.89, r));
          float closing = (1.0 - smoothstep(0.0, 0.05, abs(r - mix(0.92, 0.16, charge))));
          float c = cos(phase * 6.2831853);
          float s = sin(phase * 6.2831853);
          vec2 q = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
          float hex = max(abs(q.y), dot(abs(q), vec2(0.8660254, 0.5)));
          float hexSeal = 1.0 - smoothstep(0.01, 0.037, abs(hex - mix(0.78, 0.30, charge)));
          float tri = max(hexSeal, 1.0 - smoothstep(0.009, 0.032, abs(sdTri(q, 0.38))));
          float center = (1.0 - smoothstep(0.0, 0.12, r)) * charge;
          mask = outer + ticks * 0.8 + closing * (0.5 + charge) + tri * 0.7 + center * 1.5;
        } else if (mode < 3.5) {
          float wave = 0.07 * sin(ang * 5.0 + phase * 6.2831853);
          float s1 = (1.0 - smoothstep(0.0, 0.04, abs(r - (0.8 + wave))));
          float s2 = (1.0 - smoothstep(0.0, 0.04, abs(r - (0.8 - wave))));
          mask = s1 + s2 * 0.85;
        } else if (mode < 4.5) {
          mask = pow(max(0.0001, 1.0 - r), 2.0) * 0.6;
        } else if (mode > 10.5) {
          // Eight in-pointing arrowheads mark the pull radius. The center stays open.
          float sector = mod(ang + 0.39270, 0.78540) - 0.39270;
          vec2 point = r * vec2(cos(sector), sin(sector));
          float chevron = abs(point.x - 0.80 - abs(point.y) * 0.86);
          float stroke = max(0.012, fwR * 0.75);
          mask = (1.0 - smoothstep(stroke, stroke * 2.0, chevron))
               * (1.0 - smoothstep(0.105, 0.13, abs(point.y)));
        } else {
          float style = mode - 5.0;
          float a = ang + phase;
          float sectors = 2.0 + style;
          float tooth = abs(fract(a * 0.15915494 * sectors + 0.5) - 0.5);
          float engraving;
          vec2 q = vec2(cos(phase) * p.x - sin(phase) * p.y, sin(phase) * p.x + cos(phase) * p.y);
          // A saber's hooked edge, paired return crescents, three satellite gems,
          // a split ember, a lance head and three curled vanes share a broken seal.
          if (style < 0.5) engraving = max(abs(q.y - 0.55 * q.x * q.x) - 0.04, abs(q.x) - 0.67);
          else if (style < 1.5) engraving = abs(length(vec2(abs(q.x) - 0.24, q.y)) - 0.36);
          else if (style < 2.5) {
            float sector = mod(a + 1.0472, 2.0944) - 1.0472;
            vec2 gem = vec2(cos(sector) * r - 0.39, sin(sector) * r);
            engraving = abs(abs(gem.x) + abs(gem.y) - 0.17);
          } else if (style < 3.5) engraving = min(abs(length(q * vec2(1.35, 1.0)) - 0.46),
            max(abs(q.x - 0.1 * sin(q.y * 11.0)), abs(q.y) - 0.42));
          else if (style < 4.5) engraving = abs(sdTri(q, 0.31));
          else engraving = max(abs(sin(a * 1.5 + r * 2.15)) * r, max(0.14 - r, r - 0.66));
          float stroke = max(0.025, fwR * 0.8);
          float crest = 1.0 - smoothstep(stroke, stroke * 2.0, engraving);
          float brokenHalo = (1.0 - smoothstep(stroke, stroke * 2.0, abs(r - 0.82))) * step(0.10, tooth);
          mask = max(crest, brokenHalo);
        }

        float a = mask * vRune.w;
        if (a < 0.004) discard;
        gl_FragColor = vec4(clamp(vColor, vec3(0.0), vec3(1.60)), clamp(a, 0.0, 1.0));
      }
    `,
  });
}

export const createRuneBatchMaterial = createSdfSigilMaterial;

/**
 * Camera-facing additive billboard glints (single draw call). Per-instance:
 * iPos (world), iGlint = (size, rotation, shape, alpha), iColor (HDR).
 * shape 0 radial flash, 1 four-point star glint, 2 thin ring, 3 Sheikah rune
 * glyph, 4 ember dot, 5 wind leaf sliver.
 */
export function createGlintBatchMaterial(textures: ProceduralVfxTextures, depthShared?: DepthSharedUniforms | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { ...makeDepthUniforms(depthShared), uStar: { value: textures.starGlintTex } },
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 iPos;
      attribute vec4 iGlint;
      attribute vec3 iColor;
      varying vec2 vP;
      varying float vShape;
      varying float vAlpha;
      varying vec3 vColor;
      void main() {
        vP = position.xy * 2.0;
        vShape = iGlint.z;
        vAlpha = iGlint.w;
        vColor = iColor;
        vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
        float c = cos(iGlint.y);
        float s = sin(iGlint.y);
        vec2 corner = position.xy * iGlint.x;
        mv.xy += vec2(corner.x * c - corner.y * s, corner.x * s + corner.y * c);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      ${DEPTH_FADE_GLSL}
      varying vec2 vP;
      varying float vShape;
      varying float vAlpha;
      varying vec3 vColor;
      uniform sampler2D uStar;
      void main() {
        vec2 p = vP;
        float r = length(p);
        if (r > 1.0) discard;
        float mask;
        if (vShape < 0.5) {
          mask = pow(max(0.0001, 1.0 - r), 3.0) * 1.4 + pow(max(0.0001, 1.0 - r), 1.2) * 0.35;
        } else if (vShape < 1.5) {
          mask = texture2D(uStar, p * 0.5 + 0.5).r;
        } else if (vShape < 2.5) {
          mask = (1.0 - smoothstep(0.0, 0.1, abs(r - 0.8)));
        } else if (vShape < 3.5) {
          float circle = (1.0 - smoothstep(0.0, 0.1, abs(r - 0.82)));
          float diamond = (1.0 - smoothstep(0.0, 0.1, abs(abs(p.x) + abs(p.y) - 0.5)));
          float dot0 = (1.0 - smoothstep(0.06, 0.18, r));
          mask = circle * 0.8 + diamond + dot0;
        } else if (vShape < 4.5) {
          mask = pow(max(0.0001, 1.0 - r), 2.2);
        } else if (vShape < 5.5) {
          float leaf = 1.0 - smoothstep(0.7, 1.0, length(vec2(p.x * 2.6, p.y)));
          mask = leaf * (0.6 + 0.4 * (1.0 - abs(p.y)));
        } else if (vShape < 6.5) {
          float cut = min(abs(p.y - p.x * 0.49), abs(p.y + p.x * 1.7) + 0.02);
          float ray = 1.0 - smoothstep(0.008, 0.022 + 0.09 * (1.0-r), cut);
          mask = max(ray * (1.0-r*r), exp(-14.0*r));
        } else {
          mask = texture2D(uStar, vec2(p.x * 2.65, p.y) * 0.5 + 0.5).r * (1.0 - smoothstep(0.2, 0.38, abs(p.x)));
        }
        float a = mask * vAlpha;
        if (vShape < 0.5) a *= smoothstep(0.0, 0.45, getSceneDepthDiff());
        if (a < 0.004) discard;
        gl_FragColor = vec4(clamp(vColor, vec3(0.0), vec3(3.8)), clamp(a, 0.0, 1.0));
      }
    `,
  });
}

/** Multi-layer gust wave wall: swirling diagonal wind streaks + bright base lip + curling crest. */
export function createGustWallMaterial(colorHex: string, coreHex: string, textures: ProceduralVfxTextures, depthShared?: DepthSharedUniforms | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms: { ...flowUniforms(textures), ...makeDepthUniforms(depthShared),
      uColor: { value: new THREE.Color(colorHex) },
      uCoreColor: { value: new THREE.Color(coreHex) },
      uProgress: { value: 0 },
      uTime: { value: 0 },
      uIntensity: { value: 1.0 },
      uDensity: { value: 12.0 },
      uOpacity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      ${INSTANCE_GLSL}
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vfxInstanceLocal(position);
        vNormalV = normalize(normalMatrix * vfxInstanceNormal(normal) + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${DEPTH_FADE_GLSL}
      ${FLOW_GLSL}
      varying vec2 vUv;
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      uniform vec3 uColor;
      uniform vec3 uCoreColor;
      uniform float uProgress;
      uniform float uTime;
      uniform float uIntensity;
      uniform float uDensity;
      uniform float uOpacity;
      void main() {
        float prog = clamp(uProgress, 0.0, 1.0);
        float h = clamp(vUv.y, 0.0, 1.0);
        float graze = 1.0 - abs(dot(normalize(vNormalV + vec3(1e-5)), normalize(vViewDir + vec3(1e-5))));
        vec4 ink = flowingInk(vec2(vUv.x * 2.0, h * 1.4 - uTime * 0.12), uTime * 0.4);
        float angle = vUv.x * 6.2831853;
        float crest = 0.55 + 0.22 * sin(angle * 3.0 + uTime * 1.7);
        float aa = max(0.012, fwidth(h) * 0.55);
        float cut = 1.0 - smoothstep(0.014, 0.017 + aa, abs(h - crest));
        float taper = smoothstep(-0.56, 0.48, sin(angle * 3.0 - uTime * 1.9));
        float wake = abs(fract(h * 2.0 + 0.32 * sin(angle * 2.0 + uTime) + 0.12 * ink.r) - 0.5);
        float fibers = (1.0 - smoothstep(0.025, 0.035 + aa, wake)) * step(0.38, ink.g);
        float lip = (1.0 - smoothstep(0.025, 0.05 + aa, h)) * smoothstep(-0.2, 0.55, cos(angle * uDensity - uTime));
        float wash = (0.09 + 0.04 * step(0.54, ink.r)) * smoothstep(0.0, 0.24, crest - h);
        float rim = max(cut * taper, lip * (0.36 + 0.64 * graze));
        float env = smoothstep(0.0, 0.10, prog) * (1.0 - smoothstep(0.28, 0.76, prog));
        float soft = mix(0.45, 1.0, smoothstep(0.0, 0.18, getSceneDepthDiff()));
        float a = max(rim, max(wash * taper, fibers * 0.30)) * env * uOpacity * soft;
        if (a < 0.01) discard;
        vec3 col = mix(uColor * 0.72, mix(uColor, uCoreColor, 0.23), rim) * min(uIntensity, 1.38);
        gl_FragColor = vec4(min(col, vec3(1.5)), clamp(a, 0.0, 1.0));
      }
    `,
  });
}

/** Instanced translucent Chuchu jelly droplets: deep teal body, bright rim, glossy HDR spec glint. */
export function createJellyDropletMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uDeep: { value: new THREE.Color('#087b81') },
      uBody: { value: new THREE.Color('#29ded6') },
      uRim: { value: new THREE.Color('#b8fff4') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      ${INSTANCE_GLSL}
      void main() {
        vec4 mvPos = modelViewMatrix * vfxInstanceLocal(position);
        vNormalV = normalize(normalMatrix * vfxInstanceNormal(normal) + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      uniform vec3 uDeep;
      uniform vec3 uBody;
      uniform vec3 uRim;
      void main() {
        vec3 n = normalize(vNormalV + vec3(1e-5));
        vec3 v = normalize(vViewDir + vec3(1e-5));
        float ndv = clamp(dot(n, v), 0.0, 1.0);
        float fres = pow(max(0.0001, 1.0 - ndv), 2.0);
        vec3 l = normalize(vec3(-0.35, 0.8, 0.5) + vec3(1e-5));
        vec3 h = normalize(l + v + vec3(1e-5));
        float spec = pow(max(0.0001, dot(n, h)), 26.0);
        float lit = step(0.15, dot(n, l));
        vec3 col = mix(uDeep, uBody, 0.35 + 0.65 * lit);
        col += uRim * fres * 0.75 + vec3(1.0) * step(0.55, spec) * 1.6;
        gl_FragColor = vec4(min(col, vec3(3.8)), clamp(0.66 + fres * 0.3, 0.0, 1.0));
      }
    `,
  });
}

/**
 * Instanced wet Chuchu jelly splat decal (flat XZ plane, half-size 1).
 * Per-instance: iSplat = (progress, seed, alpha, _).
 */
export function createJellySplatMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uDeep: { value: new THREE.Color('#098184') },
      uBody: { value: new THREE.Color('#29d7d1') },
      uGloss: { value: new THREE.Color('#c8fff6') },
    },
    vertexShader: /* glsl */ `
      attribute vec4 iSplat;
      varying vec2 vLocal;
      varying vec4 vSplat;
      ${INSTANCE_GLSL}
      ${TERRAIN_GLSL}
      void main() {
        vLocal = position.xz;
        vSplat = iSplat;
        vec4 world = modelMatrix * vfxInstanceLocal(position);
        vec4 anchor = modelMatrix * vfxInstanceLocal(vec3(0.0));
        world.y += terrainY(world.xz) - terrainY(anchor.xz);
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vLocal;
      varying vec4 vSplat;
      uniform vec3 uDeep;
      uniform vec3 uBody;
      uniform vec3 uGloss;
      void main() {
        vec2 p = vLocal;
        float prog = clamp(vSplat.x, 0.0, 1.0);
        float seed = vSplat.y;
        float r = length(p);
        float ang = atan(p.y, p.x + 1e-5);
        float edge = 0.6 + 0.1 * sin(ang * 5.0 + seed) + 0.06 * sin(ang * 9.0 - seed * 1.7) + 0.035 * sin(ang * 17.0 + seed * 3.1);
        edge *= 1.0 - 0.28 * prog;
        float blob = 1.0 - smoothstep(edge - 0.05, edge, r);
        float sat = 0.0;
        for (int i = 0; i < 4; i++) {
          float fi = float(i);
          float a = seed * 1.3 + fi * 1.9;
          vec2 c = vec2(cos(a), sin(a)) * (0.78 + 0.08 * sin(seed + fi));
          float rad = (0.08 + 0.05 * fract(seed * 0.37 * (fi + 1.0))) * (1.0 - 0.4 * prog);
          sat = max(sat, 1.0 - smoothstep(rad - 0.03, rad, length(p - c)));
        }
        float mask = max(blob, sat);
        if (mask < 0.01) discard;
        float rimBand = smoothstep(edge - 0.16, edge - 0.04, r) * blob;
        vec3 col = mix(uDeep, uBody, smoothstep(-0.52, 0.25, -p.x - p.y));
        float foam = rimBand * (0.55 + 0.45 * sin(ang * 3.0 + seed));
        col = mix(col, uGloss * 1.18, clamp(foam + sat * 0.52, 0.0, 1.0));
        float gloss = 1.0 - smoothstep(0.0, 0.12, length(p - vec2(-0.2, -0.18)));
        float glossArc = (1.0 - smoothstep(0.0, 0.035, abs(length(p - vec2(0.05, 0.05)) - 0.34))) * step(p.x + p.y, -0.15) * blob;
        col += uGloss * (gloss * 1.1 + glossArc * 0.55) * (1.0 - prog);
        float fade = 1.0 - smoothstep(0.62, 1.0, prog);
        float alpha = mask * (0.54 + 0.36 * rimBand) * fade * vSplat.z;
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(min(col, vec3(3.8)), clamp(alpha, 0.0, 1.0));
      }
    `,
  });
}

/** A molten seed and pierced enamel shell rotate independently in the orb batches. */
export function createMaliceMaterial(shell: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: shell,
    depthWrite: !shell,
    vertexShader: `
      varying vec3 vPattern;
      varying vec3 vFacet;
      varying vec3 vEye;
      void main() {
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vPattern = position;
        vEye = -mv.xyz;
        vFacet = normalMatrix * mat3(instanceMatrix) * normal;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vPattern;
      varying vec3 vFacet;
      varying vec3 vEye;
      void main() {
        vec3 n = normalize(vFacet + vec3(1e-5));
        vec3 eye = normalize(vEye + vec3(1e-5));
        vec3 p = normalize(vPattern + vec3(1e-5));
        float facing = max(0.0, dot(n, eye));
        float turn = atan(p.z, p.x + 1e-5) + p.y * 3.6;
        ${shell ? `
        float thread = abs(sin(turn * 1.5));
        float braid = 1.0 - smoothstep(0.11, 0.25 + min(0.15, fwidth(thread)), thread);
        float glyph = step(0.72, cos(turn * 3.0)) * step(0.46, sin(p.y * 13.0));
        float rim = (1.0 - smoothstep(0.04, 0.24, facing)) * 0.42;
        float a = max(rim, max(braid, glyph) * (1.0 - smoothstep(0.72, 0.98, abs(p.y))));
        if (a < 0.03) discard;
        vec3 enamel = mix(vec3(0.48, 0.024, 0.15), vec3(0.14, 0.81, 0.92), glyph);
        gl_FragColor = vec4(enamel, a * 0.9);` : `
        float lit = dot(n, normalize(vec3(-0.44, 0.64, 0.62)));
        float core = smoothstep(0.74, 0.93, facing + lit * 0.16);
        vec3 lava = mix(vec3(0.086, 0.012, 0.095), vec3(0.80, 0.056, 0.075), step(0.03, lit));
        lava = mix(lava, vec3(1.38, 0.42, 0.075), core);
        float seed = smoothstep(0.95, 1.075, facing + lit * 0.16);
        gl_FragColor = vec4(mix(lava, vec3(1.85, 1.44, 0.71), seed), 1.0);`}
      }`,
  });
}

/**
 * Instanced additive Fresnel glow shell. Colour comes from `instanceColor`
 * (HDR values > 1 allowed), so one draw call covers every bomb fuse glow and
 * rune-lantern halo.
 */
export function createFresnelShellMaterial(power = 2.0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uPower: { value: power },
    },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vColor;
      ${INSTANCE_GLSL}
      void main() {
        vColor = vec3(1.0);
      #ifdef USE_INSTANCING_COLOR
        vColor = instanceColor;
      #endif
        float facets = sin(position.x * 23.0) * cos(position.y * 17.0);
        vec4 mvPos = modelViewMatrix * vfxInstanceLocal(position + normal * facets * 0.012);
        vNormalV = normalize(normalMatrix * vfxInstanceNormal(normal) + vec3(1e-5));
        vViewDir = normalize(-mvPos.xyz + vec3(1e-5));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vViewDir;
      varying vec3 vColor;
      uniform float uPower;
      void main() {
        float ndv = abs(dot(normalize(vNormalV + vec3(1e-5)), normalize(vViewDir + vec3(1e-5))));
        float f = pow(max(0.0001, 1.0 - ndv), max(0.5, uPower));
        float a = clamp(f * 1.1 + 0.025, 0.0, 1.0);
        gl_FragColor = vec4(clamp(vColor, vec3(0.0), vec3(3.8)), a);
      }
    `,
  });
}

/**
 * Compile a pooled shape material as an instanced variant. Numeric and color
 * uniforms become vertex attributes forwarded to the fragment shader. Samplers
 * stay shared. Source meshes remain off-scene as their animation controls.
 */
export class ShapeBatch {
  readonly mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly columns: { uniforms: THREE.IUniform[]; attr: THREE.InstancedBufferAttribute }[] = [];

  constructor(private readonly sources: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[]) {
    const source = sources[0];
    const template = source.material;
    const geometry = source.geometry.clone();
    let vertex = template.vertexShader;
    let fragment = template.fragmentShader;
    let declarations = '';
    let varyings = '';
    let assignments = '';
    for (const [name, uniform] of Object.entries(template.uniforms)) {
      if (name === 'tDepth' || name === 'uResolution' || name === 'uCameraNear' || name === 'uCameraFar' || name === 'uHasDepth') continue;
      const color = uniform.value instanceof THREE.Color;
      if (!color && typeof uniform.value !== 'number') continue;
      const type = color ? 'vec3' : 'float';
      const size = color ? 3 : 1;
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(sources.length * size), size);
      attr.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('i_' + name, attr);
      this.columns.push({ uniforms: sources.map(mesh => mesh.material.uniforms[name]), attr });
      const declaration = 'uniform ' + type + ' ' + name + ';';
      vertex = vertex.replace(declaration, '');
      fragment = fragment.replace(declaration, '');
      declarations += 'attribute ' + type + ' i_' + name + ';\n';
      varyings += 'varying ' + type + ' ' + name + ';\n';
      assignments += name + ' = i_' + name + ';\n';
    }
    const material = new THREE.ShaderMaterial({
      vertexShader: declarations + varyings + vertex.replace('void main() {', 'void main() {\n' + assignments),
      fragmentShader: varyings + fragment,
      uniforms: template.uniforms,
      side: template.side,
      blending: template.blending,
      transparent: true,
      depthWrite: false,
    });
    material.forceSinglePass = true;
    this.mesh = new THREE.InstancedMesh(geometry, material, sources.length);
    this.mesh.name = 'VfxBatch/' + source.geometry.type + '/' + source.renderOrder;
    this.mesh.renderOrder = source.renderOrder;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.visible = false;
    preparePoolBuffers(this.mesh);
  }

  update(): void {
    let count = 0;
    for (let i = 0; i < this.sources.length; i++) {
      const source = this.sources[i];
      if (!source.visible || !source.parent!.visible) continue;
      this.mesh.setMatrixAt(count, source.matrixWorld);
      for (let j = 0; j < this.columns.length; j++) {
        const column = this.columns[j];
        const value = column.uniforms[i].value;
        if (column.attr.itemSize === 3) column.attr.setXYZ(count, value.r, value.g, value.b);
        else column.attr.setX(count, value);
      }
      count++;
    }
    this.mesh.count = count;
    this.mesh.visible = count > 0;
    if (count === 0) return;
    uploadPrefix(this.mesh.instanceMatrix, count);
    for (let j = 0; j < this.columns.length; j++) uploadPrefix(this.columns[j].attr, count);
  }

  dispose(): void {
    this.mesh.material.dispose();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
