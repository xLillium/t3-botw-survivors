import * as THREE from 'three';

/**
 * Shared Breath of the Wild–inspired cel-shaded painterly material toolkit.
 * Uses a soft three-band hand-tuned gradient map + warm sunlit Fresnel rim light
 * so hero, enemies, ruins, and props feel cohesive in one sunlit Hyrule world.
 */

const climaxRim = new THREE.Uniform(0);
const coralRim = new THREE.Uniform(new THREE.Color('#ff5a42'));

export function setGlobalClimaxRim(climax: number): void {
  climaxRim.value = THREE.MathUtils.clamp(climax, 0, 1);
}

let cachedGradientMap: THREE.DataTexture | null = null;
let cachedSoftGradientMap: THREE.DataTexture | null = null;

export function getBotwToonGradient(soft = false): THREE.DataTexture {
  if (soft && cachedSoftGradientMap) return cachedSoftGradientMap;
  if (!soft && cachedGradientMap) return cachedGradientMap;

  // Repeated texels hold three broad bands; linear sampling feathers their boundaries.
  const values = soft
    ? new Uint8Array([98, 98, 98, 120, 171, 171, 171, 198, 240, 240, 240, 240])
    : new Uint8Array([60, 60, 60, 60, 152, 152, 152, 152, 244, 244, 244, 244]);

  const data = new Uint8Array(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    data[i * 4 + 0] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }

  const tex = new THREE.DataTexture(data, values.length, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;

  if (soft) cachedSoftGradientMap = tex;
  else cachedGradientMap = tex;
  return tex;
}

export interface BotwToonOptions {
  color: THREE.ColorRepresentation;
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  map?: THREE.Texture | null;
  climaxRimBoost?: number;
  rimColor?: THREE.ColorRepresentation;
  rimStrength?: number;
  rimPower?: number;
  shadowTint?: THREE.ColorRepresentation;
  shadowTintStrength?: number;
  hairSpecColor?: THREE.ColorRepresentation;
  hairSpecStrength?: number;
  vertexColors?: boolean;
  soft?: boolean;
  jellyGlaze?: boolean;
  ancientStone?: boolean;
  side?: THREE.Side;
  transparent?: boolean;
  opacity?: number;
}

/**
 * Creates a MeshToonMaterial enhanced with a sunlit BotW Fresnel rim-light
 * and subtle sky-bounce in shadows via onBeforeCompile.
 */
export function createBotwToonMaterial(opts: BotwToonOptions): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({
    color: opts.color,
    gradientMap: getBotwToonGradient(opts.soft ?? false),
    map: opts.map ?? null,
    emissive: opts.emissive !== undefined ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: opts.emissiveIntensity ?? 0,
    side: opts.side ?? THREE.FrontSide,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    vertexColors: opts.vertexColors ?? false,
  });

  const rimColor = new THREE.Color(opts.rimColor ?? '#fff1be');
  const rimStrength = opts.rimStrength ?? 0.32;
  const rimPower = opts.rimPower ?? 2.6;

  // The shader is identical across palettes. Three uploads uniforms per material.
  if (opts.jellyGlaze) mat.defines = { ...mat.defines, JELLY_GLAZE: 1 };
  mat.customProgramCacheKey = () => opts.ancientStone ? 'botw_weathered_stone_v1' : 'botw_cel_rim_v4';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: rimColor };
    shader.uniforms.uRimStrength = { value: rimStrength };
    shader.uniforms.uRimPower = { value: rimPower };
    shader.uniforms.uClimax = climaxRim;
    shader.uniforms.uCoralRim = coralRim;
    shader.uniforms.uClimaxRimBoost = { value: opts.climaxRimBoost ?? 0 };
    shader.uniforms.uShadowTint = { value: new THREE.Color(opts.shadowTint ?? '#d97e46') };
    shader.uniforms.uShadowTintStrength = { value: THREE.MathUtils.clamp(opts.shadowTintStrength ?? 0, 0, 1) };
    shader.uniforms.uHairSpecColor = { value: new THREE.Color(opts.hairSpecColor ?? '#ffe6ad') };
    shader.uniforms.uHairSpecStrength = { value: THREE.MathUtils.clamp(opts.hairSpecStrength ?? 0, 0, 1) };

    if (opts.ancientStone) {
      // The batched boss carries bind-pose coordinates. Mineral veins stay on each
      // plate through turret yaw, shell recoil and the independent shoulder motion.
      shader.vertexShader = 'varying vec3 vQuarry; varying float vLedge;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', `
          #include <begin_vertex>
          vQuarry = position;
          vLedge = normal.y;
        `);
      shader.fragmentShader = `
        varying vec3 vQuarry;
        varying float vLedge;
        float stoneHash(vec2 p) {
          vec3 q = fract(vec3(p.xyx)*vec3(0.1031,0.1030,0.0973));
          q += dot(q,q.yzx+33.33);
          return fract((q.x+q.y)*q.z);
        }
        float stoneWash(vec2 p) {
          vec2 cell=floor(p), t=fract(p);
          t=t*t*(3.0-2.0*t);
          return mix(mix(stoneHash(cell),stoneHash(cell+vec2(1,0)),t.x),
                     mix(stoneHash(cell+vec2(0,1)),stoneHash(cell+1.0),t.x),t.y);
        }
      ` + shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 face = vQuarry.xz + vQuarry.y*vec2(0.57,-0.83);
        float pools = stoneWash(face*4.6);
        float flecks = stoneWash(face*28.0+vec2(11.9,-4.3));
        float vein = abs(pools + 0.13*flecks - 0.52);
        float crack = (1.0-smoothstep(0.01,0.028+fwidth(pools),vein))*smoothstep(0.3,0.7,flecks);
        diffuseColor.rgb *= (0.76+0.35*pools+0.16*flecks)*(1.0-0.42*crack);
        float lichen = smoothstep(0.45,0.74,pools+0.18*flecks)*smoothstep(0.32,0.82,vLedge);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.065,0.11,0.045),
          vec3(0.24,0.28,0.105),flecks),0.72*lichen);
      `);
    }

    shader.fragmentShader = `
      uniform vec3 uRimColor;
      uniform float uRimStrength;
      uniform float uRimPower;
      uniform float uClimax;
      uniform vec3 uCoralRim;
      uniform float uClimaxRimBoost;
      uniform vec3 uShadowTint;
      uniform float uShadowTintStrength;
      uniform vec3 uHairSpecColor;
      uniform float uHairSpecStrength;
    ` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 botwViewDir = normalize(vViewPosition + vec3(1e-5));
      float ndv = clamp(dot(normalize(normal + vec3(1e-5)), botwViewDir), 0.0, 1.0);
      float rim = pow(max(0.0001, 1.0 - ndv), uRimPower + 1.4 * uClimax);
      float rimStrength = uRimStrength + uClimax * uClimaxRimBoost * 3.5;
      vec3 rimLight = mix(uRimColor, uCoralRim, uClimax) * rim * rimStrength;
      vec3 diffuseLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
      if (uShadowTintStrength > 0.0 || uHairSpecStrength > 0.0) {
        // Divide out albedo so a dark strand in sunlight still takes a highlight.
        const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
        float surfaceLuma = dot(diffuseLight, luma);
        float illumination = surfaceLuma / max(0.0001, dot(diffuseColor.rgb, luma));
        float shadow = 1.0 - smoothstep(0.22, 0.82, illumination);
        vec3 tinted = uShadowTint * (surfaceLuma / max(0.0001, dot(uShadowTint, luma)));
        diffuseLight = mix(diffuseLight, tinted, shadow * uShadowTintStrength);
        if (uHairSpecStrength > 0.0) {
          vec3 up = viewMatrix[1].xyz;
          vec3 n = normalize(normal + vec3(1e-5));
          // A narrow latitude across the locks, sliding with the reflected view.
          float latitude = dot(reflect(-botwViewDir, n), up);
          float band = 1.0 - smoothstep(0.055, 0.23, abs(latitude - 0.48));
          float crown = smoothstep(0.02, 0.48, dot(n, up));
          diffuseLight += uHairSpecColor * (band * crown * (1.0 - shadow) * uHairSpecStrength);
        }
      }
      // Warm the lit plane on monster materials, keeping ink and shaded recesses cool.
      float sunFace = smoothstep(0.14, 0.62, dot(normal, viewMatrix[1].xyz));
      diffuseLight *= mix(vec3(1.0), vec3(1.12,1.035,0.94), sunFace*uClimaxRimBoost);
      #ifdef JELLY_GLAZE
        // The soft shoulder and narrow specular crest follow both curvature and camera.
        vec3 sun = normalize(mat3(viewMatrix)*vec3(-0.45,0.80,0.39));
        float halfDot = max(0.0,dot(normal,normalize(sun+botwViewDir)));
        float shoulder = smoothstep(0.83,0.95,halfDot);
        float glint = smoothstep(0.965,0.994,halfDot);
        diffuseLight += shoulder*vec3(0.025,0.16,0.17) + glint*vec3(0.36,0.59,0.53);
        diffuseColor.a = clamp(diffuseColor.a-0.16*ndv + 0.20*rim + 0.14*glint,0.0,1.0);
      #endif
      diffuseLight += rimLight * mix(0.35, 1.0, smoothstep(-0.35, 0.75, normal.y));
      // Reserve HDR headroom for emissive radiance. Keep the surface hue at the ceiling.
      diffuseLight /= max(1.0, max(diffuseLight.r, max(diffuseLight.g, diffuseLight.b)));
      // Keep just the sunset silhouette above the diffuse ceiling on creature materials.
      vec3 hotEdge = uCoralRim * uClimax * uClimaxRimBoost * smoothstep(0.20,0.74,rim) * 2.4;
      outgoingLight = diffuseLight + totalEmissiveRadiance + hotEdge;
      #include <opaque_fragment>
      `,
    );
  };

  return mat;
}

/** Weld directions only. UV seam vertices retain their topology and skin weights. */
export function computeSmoothOutlineNormals(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const hull = source.clone();
  for (const name of Object.keys(hull.attributes)) {
    if (!['position', 'normal', 'skinIndex', 'skinWeight'].includes(name)) hull.deleteAttribute(name);
  }
  hull.morphAttributes = {};
  const positions = hull.getAttribute('position');
  if (!hull.hasAttribute('normal')) hull.computeVertexNormals();
  const normals = hull.getAttribute('normal');
  const smooth = new THREE.Float32BufferAttribute(new Float32Array(positions.count * 3), 3);
  const groups = new Map<string, { sum: THREE.Vector3; first: THREE.Vector3 }>();
  const directions: THREE.Vector3[] = [];
  const seen = new Set<string>();
  const n = new THREE.Vector3();
  const quantize = (v: number) => Math.round(v * 10000);
  for (let i = 0; i < positions.count; i++) {
    const key = [positions.getX(i), positions.getY(i), positions.getZ(i)].map(quantize).join(',');
    n.fromBufferAttribute(normals, i).normalize();
    let group = groups.get(key);
    if (!group) {
      group = { sum: new THREE.Vector3(), first: n.clone() };
      groups.set(key, group);
    }
    directions.push(group.sum);
    // Tessellating one face into more triangles must not pull the corner toward it.
    const directionKey = key + '/' + [n.x, n.y, n.z].map(quantize).join(',');
    if (!seen.has(directionKey)) {
      seen.add(directionKey);
      group.sum.add(n);
      if (group.first.lengthSq() === 0) group.first.copy(n);
    }
  }
  for (const { sum, first } of groups.values()) {
    // At a two-sided seam, opposite normals can cancel exactly.
    if (sum.lengthSq() < 1e-12) sum.copy(first);
    sum.normalize();
  }
  directions.forEach((v, i) => smooth.setXYZ(i, v.x, v.y, v.z));
  hull.setAttribute('normal', smooth);
  return hull;
}

export interface DistanceOutlineOptions {
  color?: THREE.ColorRepresentation;
  width?: number;
  refDistance?: number;
  minScale?: number;
  maxScale?: number;
  depthBias?: number;
}

export function createDistanceScaledOutlineMaterial(opts: DistanceOutlineOptions = {}): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: opts.color ?? '#312825', side: THREE.BackSide, fog: true });
  const minScale = Math.max(0, opts.minScale ?? 0.4);
  mat.userData.inkOutline = true;
  mat.customProgramCacheKey = () => 'botw_dist_outline_v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uOutlineWidth = { value: Math.max(0, opts.width ?? 0.006) };
    shader.uniforms.uOutlineRefDist = { value: Math.max(0.0001, opts.refDistance ?? 4) };
    shader.uniforms.uOutlineMinScale = { value: minScale };
    shader.uniforms.uOutlineMaxScale = { value: Math.max(minScale, opts.maxScale ?? 3) };
    shader.uniforms.uOutlineDepthBias = { value: Math.max(0, opts.depthBias ?? 0.0008) };
    // r184 meshbasic guards its *entire* normal pipeline. Enable it for plain
    // meshes too so both variants use the stock bone, instance and normal matrices.
    shader.vertexShader = `
      uniform float uOutlineWidth, uOutlineRefDist, uOutlineMinScale, uOutlineMaxScale, uOutlineDepthBias;
    ` + shader.vertexShader.replace('#if defined ( USE_ENVMAP ) || defined ( USE_SKINNING )', '#if 1')
      .replace('#include <project_vertex>', THREE.ShaderChunk.project_vertex.replace(
        'gl_Position = projectionMatrix * mvPosition;',
        `
        // defaultnormal_vertex flips the normal for BackSide lighting. Extrude outward.
        vec3 outward = normalize(-transformedNormal + vec3(1e-5));
        float camDist = max(0.35, -mvPosition.z);
        float distScale = clamp(pow(max(0.0001, camDist / uOutlineRefDist), 0.72), uOutlineMinScale, uOutlineMaxScale);
        mvPosition.xyz += outward * (uOutlineWidth * distScale);
        mvPosition.z -= uOutlineDepthBias * distScale;
        gl_Position = projectionMatrix * mvPosition;
        `,
      ));
  };
  return mat;
}

/**
 * Adds a crisp inverted-hull stylized dark-warm ink outline to a mesh
 * (used selectively on hero silhouette pieces so Aelion pops cleanly against grass/VFX).
 */
export function createOutlineMesh(
  geometry: THREE.BufferGeometry,
  thickness = 0.016,
  color: THREE.ColorRepresentation = '#2A1D16',
): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    color,
    side: THREE.BackSide,
  });
  mat.userData.inkOutline = true;
  mat.customProgramCacheKey = () => `botw_outline_${thickness.toFixed(4)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uOutlineThickness = { value: thickness };
    shader.vertexShader =
      `uniform float uOutlineThickness;\n` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      transformed += normalize(normal + vec3(1e-5)) * uOutlineThickness;
      `,
    );
  };
  const outline = new THREE.Mesh(geometry, mat);
  outline.castShadow = false;
  outline.receiveShadow = false;
  outline.renderOrder = -1;
  return outline;
}
