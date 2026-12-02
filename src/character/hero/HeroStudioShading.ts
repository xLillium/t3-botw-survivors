import * as THREE from 'three';

/**
 * Hero Studio (`?showcase=hero`) portrait shading layered onto Aelion's existing toon materials.
 *
 * Every patched material keeps its draw calls and its gameplay look: all extra terms sit behind a
 * per-rig `uHeroStudio` uniform that stays 0 in gameplay and is switched on only by the showcase.
 *
 * - `skin`: an authored two-band anime-cel face. One crisp terminator from the studio key (on the
 *   smoothed anime face normals it cuts a clean shadow shape over the far cheek and jaw, with a
 *   small nose wedge), warm terracotta shade, and a peach subsurface blush hugging the terminator.
 * - `hair`: a broken golden "angel ring" sheen across the crown and forehead locks.
 * - `metal`: a crisp honed specular glint on the Relic Blade's bevels.
 * - all: an intense golden back-sun rim on the sun-side silhouette (hair crown, ear tips, leading
 *   shoulder, mantle fold) and a cool electric-cyan bounce from the glowing blade.
 */
export interface HeroStudioUniforms {
  uHeroStudio: { value: number };
  /** View-space direction toward the studio key (sun) light. */
  uStudioKeyDir: { value: THREE.Vector3 };
  /** View-space direction the golden back rim arrives from. */
  uStudioRimDir: { value: THREE.Vector3 };
  /** View-space position of the glowing blade's bounce source. */
  uStudioBouncePos: { value: THREE.Vector3 };
  uStudioBounceColor: { value: THREE.Color };
  uStudioRimColor: { value: THREE.Color };
}

export function createHeroStudioUniforms(): HeroStudioUniforms {
  return {
    uHeroStudio: { value: 0 },
    uStudioKeyDir: { value: new THREE.Vector3(-0.6, 0.6, 0.5).normalize() },
    uStudioRimDir: { value: new THREE.Vector3(-0.7, 0.6, -0.4).normalize() },
    uStudioBouncePos: { value: new THREE.Vector3(0, 0, -2) },
    uStudioBounceColor: { value: new THREE.Color('#38F0FF') },
    uStudioRimColor: { value: new THREE.Color('#FFB443') },
  };
}

export type HeroStudioShadingKind = 'cloth' | 'skin' | 'hair' | 'metal';

interface StudioTuning {
  rim: number;
  bounce: number;
  /** Multiplier for the side turned away from the studio key (the cel shade plane). */
  shade: [number, number, number];
  /** Shifts the cel terminator toward (+) or away from (-) the shaded side. */
  bias: number;
}

const TUNING: Record<HeroStudioShadingKind, StudioTuning> = {
  // Cool azure shade on cloth and leather (BotW shadows are sky-filled, never black).
  cloth: { rim: 1.35, bounce: 1.0, shade: [0.58, 0.64, 0.84], bias: 0.04 },
  skin: { rim: 1.1, bounce: 0.9, shade: [1, 1, 1], bias: 0.19 },
  // Honey-umber hair shade.
  hair: { rim: 1.5, bounce: 0.45, shade: [0.72, 0.56, 0.44], bias: 0.14 },
  metal: { rim: 0.9, bounce: 0.3, shade: [0.62, 0.68, 0.82], bias: 0.1 },
};

const HEADER = /* glsl */ `
  uniform float uHeroStudio;
  uniform vec3 uStudioKeyDir;
  uniform vec3 uStudioRimDir;
  uniform vec3 uStudioBouncePos;
  uniform vec3 uStudioBounceColor;
  uniform vec3 uStudioRimColor;
  uniform float uStudioRimGain;
  uniform float uStudioBounceGain;
  uniform vec3 uStudioShade;
  uniform float uStudioBias;
`;

const OUTGOING = 'outgoingLight = diffuseLight + totalEmissiveRadiance + hotEdge;';

function studioBlock(kind: HeroStudioShadingKind): string {
  const skin = kind === 'skin' ? /* glsl */ `
      {
        // Authored two-band anime-cel skin: one crisp terminator, warm shade, peach blush edge.
        float key = dot(sn, uStudioKeyDir) + uStudioBias;
        float aa = max(fwidth(key) * 1.2, 0.012);
        float lit = smoothstep(-aa, aa, key);
        vec3 albedo = diffuseColor.rgb;
        vec3 litCol = albedo * vec3(1.0, 0.975, 0.93);
        vec3 shadeCol = albedo * vec3(0.80, 0.56, 0.47);
        vec3 cel = mix(shadeCol, litCol, lit);
        // Peach subsurface glow pooled just inside the terminator on the shaded side.
        float edge = exp(-pow((key + 0.03) / 0.07, 2.0)) * (1.0 - lit * 0.6);
        cel = mix(cel, albedo * vec3(1.03, 0.7, 0.58), edge * 0.5);
        diffuseLight = mix(diffuseLight, cel, 0.94);
      }
  ` : '';
  const hair = kind === 'hair' ? /* glsl */ `
      {
        // Broken golden angel ring: a latitude band of the reflected view, shattered per strand.
        vec3 upV = viewMatrix[1].xyz;
        float lat = dot(reflect(-botwViewDir, sn), upV);
        float sA = hairNoise(vHairBind * vec3(150.0, 30.0, 150.0) + 3.1);
        float sB = hairNoise(vHairBind * vec3(420.0, 60.0, 420.0) + 9.7);
        float wav = (sA - 0.5) * 0.16 + (sB - 0.5) * 0.07;
        float ring = 1.0 - smoothstep(0.04, 0.12, abs(lat - 0.34 + wav));
        ring *= smoothstep(0.3, 0.52, sA * 0.6 + sB * 0.4);
        ring *= smoothstep(0.05, 0.5, dot(sn, upV));
        ring *= 0.55 + 0.45 * smoothstep(-0.2, 0.5, dot(sn, uStudioKeyDir));
        diffuseLight += vec3(1.0, 0.84, 0.46) * ring * 0.75;
      }
  ` : '';
  const metal = kind === 'metal' ? /* glsl */ `
      {
        // Honed bevel glint: tight specular lobe from the sun key plus a softer cyan sheen.
        vec3 rv = reflect(-botwViewDir, sn);
        float spec = pow(max(dot(rv, uStudioKeyDir), 0.0), 48.0);
        float sheen = pow(max(dot(rv, normalize(uStudioKeyDir + vec3(0.0, 0.6, 0.0))), 0.0), 8.0);
        diffuseLight += vec3(1.0, 0.97, 0.88) * spec * 1.6 + vec3(0.55, 0.95, 1.0) * sheen * 0.25;
      }
  ` : '';
  const shadePlane = kind === 'skin' ? '' : /* glsl */ `
      {
        // Crisp studio cel plane: the side turned from the raking key drops into a tinted shade.
        float key = dot(sn, uStudioKeyDir) + uStudioBias;
        float aa = max(fwidth(key) * 1.2, 0.015);
        diffuseLight *= mix(uStudioShade, vec3(1.0), smoothstep(-aa, aa, key));
      }
  `;
  return /* glsl */ `
    if (uHeroStudio > 0.5) {
      vec3 sn = normalize(normal + vec3(1e-5));
      ${shadePlane}${skin}${hair}${metal}
      // Golden back-sun rim on the sun side of the silhouette (crisp cel edge, never a halo).
      float sunSide = smoothstep(-0.05, 0.45, dot(sn, uStudioRimDir));
      float edgeRim = smoothstep(0.34, 0.56, 1.0 - ndv);
      diffuseLight += uStudioRimColor * sunSide * edgeRim * uStudioRimGain;
      // Cool electric-cyan bounce from the glowing Relic Blade.
      vec3 toB = uStudioBouncePos + vViewPosition;
      float bd = length(toB);
      float bnl = clamp(dot(sn, toB / max(bd, 1e-4)), 0.0, 1.0);
      float fall = 0.34 / (1.0 + bd * bd * 80.0);
      diffuseLight += uStudioBounceColor * bnl * fall * uStudioBounceGain;
    }
  `;
}

/**
 * Wraps a material's existing onBeforeCompile with the studio shading for `kind`. The program
 * cache key gains a suffix so patched shaders never collide with other toon materials.
 */
export function applyHeroStudioShading(
  material: THREE.MeshToonMaterial,
  uniforms: HeroStudioUniforms,
  kind: HeroStudioShadingKind,
): void {
  const baseCompile = material.onBeforeCompile;
  const baseKey = material.customProgramCacheKey.bind(material);
  const tuning = TUNING[kind];
  material.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.uniforms.uStudioRimGain = { value: tuning.rim };
    shader.uniforms.uStudioBounceGain = { value: tuning.bounce };
    shader.uniforms.uStudioShade = { value: new THREE.Vector3(...tuning.shade) };
    shader.uniforms.uStudioBias = { value: tuning.bias };
    if (!shader.fragmentShader.includes(OUTGOING)) return;
    shader.fragmentShader = HEADER + shader.fragmentShader.replace(OUTGOING, `${studioBlock(kind)}\n      ${OUTGOING}`);
  };
  material.customProgramCacheKey = () => `${baseKey()}_studio_${kind}`;
}
