import * as THREE from 'three';

/**
 * Shared Breath of the Wild–inspired cel-shaded painterly material toolkit.
 * Uses a soft 4-band hand-tuned gradient map + warm sunlit Fresnel rim light
 * so hero, enemies, ruins, and props feel cohesive in one sunlit Hyrule world.
 */

let cachedGradientMap: THREE.DataTexture | null = null;
let cachedSoftGradientMap: THREE.DataTexture | null = null;

export function getBotwToonGradient(soft = false): THREE.DataTexture {
  if (soft && cachedSoftGradientMap) return cachedSoftGradientMap;
  if (!soft && cachedGradientMap) return cachedGradientMap;

  // 4-step BotW shading ramp: warm shadow floor -> mid-shadow -> lit -> sunlit highlight
  const values = soft
    ? new Uint8Array([92, 148, 212, 255])
    : new Uint8Array([78, 138, 208, 255]);

  const data = new Uint8Array(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    data[i * 4 + 0] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }

  const tex = new THREE.DataTexture(data, values.length, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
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

  mat.customProgramCacheKey = () =>
    `botw_toon_${rimColor.getHexString()}_${rimStrength.toFixed(2)}_${rimPower.toFixed(1)}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: rimColor };
    shader.uniforms.uRimStrength = { value: rimStrength };
    shader.uniforms.uRimPower = { value: rimPower };

    shader.fragmentShader =
      `
      uniform vec3 uRimColor;
      uniform float uRimStrength;
      uniform float uRimPower;
      ` + shader.fragmentShader;

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      `
      // BotW sunlit Fresnel rim + subtle warm-cool shadow bounce
      vec3 botwViewDir = normalize(vViewPosition);
      float botwNdotV = clamp(dot(normalize(normal), botwViewDir), 0.0, 1.0);
      float botwRim = pow(1.0 - botwNdotV, uRimPower) * uRimStrength;
      // Bias rim toward upward/sunlit hemisphere so underside stays grounded
      float botwUpBias = smoothstep(-0.35, 0.75, normal.y);
      gl_FragColor.rgb += uRimColor * botwRim * (0.35 + 0.65 * botwUpBias);
      #include <dithering_fragment>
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
      transformed += normalize(normal) * uOutlineThickness;
      `,
    );
  };
  const outline = new THREE.Mesh(geometry, mat);
  outline.castShadow = false;
  outline.receiveShadow = false;
  outline.renderOrder = -1;
  return outline;
}
