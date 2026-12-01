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
    : new Uint8Array([82, 82, 82, 82, 157, 157, 157, 157, 235, 235, 235, 235]);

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
  soft?: boolean;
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
  });

  const rimColor = new THREE.Color(opts.rimColor ?? '#fff1be');
  const rimStrength = opts.rimStrength ?? 0.32;
  const rimPower = opts.rimPower ?? 2.6;

  // The shader is identical across palettes. Three uploads uniforms per material.
  mat.customProgramCacheKey = () => 'botw_cel_rim_v2';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: rimColor };
    shader.uniforms.uRimStrength = { value: rimStrength };
    shader.uniforms.uRimPower = { value: rimPower };
    shader.uniforms.uClimax = climaxRim;
    shader.uniforms.uCoralRim = coralRim;
    shader.uniforms.uClimaxRimBoost = { value: opts.climaxRimBoost ?? 0 };

    shader.fragmentShader = `
      uniform vec3 uRimColor;
      uniform float uRimStrength;
      uniform float uRimPower;
      uniform float uClimax;
      uniform vec3 uCoralRim;
      uniform float uClimaxRimBoost;
    ` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 botwViewDir = normalize(vViewPosition + vec3(1e-5));
      float ndv = clamp(dot(normalize(normal + vec3(1e-5)), botwViewDir), 0.0, 1.0);
      float rim = pow(max(0.0001, 1.0 - ndv), uRimPower);
      float rimStrength = uRimStrength + uClimax * uClimaxRimBoost;
      vec3 rimLight = mix(uRimColor, uCoralRim, uClimax) * rim * rimStrength;
      vec3 diffuseLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
      diffuseLight += rimLight * mix(0.35, 1.0, smoothstep(-0.35, 0.75, normal.y));
      // Reserve HDR headroom for emissive radiance. Keep the surface hue at the ceiling.
      diffuseLight /= max(1.0, max(diffuseLight.r, max(diffuseLight.g, diffuseLight.b)));
      outgoingLight = diffuseLight + totalEmissiveRadiance;
      #include <opaque_fragment>
      `,
    );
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
