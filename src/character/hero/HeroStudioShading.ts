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
 * - `cloth`: matte painted BotW cloth and leather. The base material's soft Fresnel sheen (which
 *   reads as plastic on rounded shoulder caps and sleeves) is stripped; instead a crisp cool shade
 *   plane, a second lit-plane fold band (so sculpted folds read across the sunlit side too), a
 *   brushed, slightly broken terminator and a fine woven-fibre grain.
 * - `hair`: golden-blond hue correction and a broken golden "angel ring" across the crown.
 * - `metal`: brushed satin steel and brass: no broad sheen, one crisp directional cel glint.
 * - all: an intense golden back-sun rim on the sun-side silhouette (hair crown, ear tips, leading
 *   shoulder, mantle fold) hot enough to bloom, and a cool electric-cyan bounce from the blade.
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
    uStudioRimColor: { value: new THREE.Color('#FFBE52') },
  };
}

export type HeroStudioShadingKind = 'cloth' | 'skin' | 'hair' | 'metal' | 'steel';

interface StudioTuning {
  rim: number;
  bounce: number;
  /** Multiplier for the side turned away from the studio key (the cel shade plane). */
  shade: [number, number, number];
  /** Shifts the cel terminator toward (+) or away from (-) the shaded side. */
  bias: number;
  /** Fraction of the base material's soft Fresnel rim kept in the studio (sheen -> matte). */
  sheenKeep: number;
  /** Fraction of the base hair/brass latitude highlight kept in the studio. */
  specKeep: number;
  /** Lit-plane fold band: key threshold, tint and strength. */
  midCut: number;
  midTone: [number, number, number];
  midAmt: number;
  /** Painterly brush jitter of the terminator and woven-fibre grain contrast. */
  brush: number;
  grain: number;
  /** How far the toon ramp's smooth gradients are flattened into painted cel planes. */
  flat: number;
}

const TUNING: Record<HeroStudioShadingKind, StudioTuning> = {
  // Cool azure shade on cloth and leather (BotW shadows are sky-filled, never black).
  cloth: {
    rim: 1.7, bounce: 1.0, shade: [0.58, 0.64, 0.84], bias: 0.04, sheenKeep: 0.12, specKeep: 1,
    midCut: 0.4, midTone: [0.82, 0.87, 0.97], midAmt: 1, brush: 0.16, grain: 0.11, flat: 0.8,
  },
  skin: {
    rim: 1.25, bounce: 0.9, shade: [1, 1, 1], bias: 0.19, sheenKeep: 0.55, specKeep: 1,
    midCut: 0, midTone: [1, 1, 1], midAmt: 0, brush: 0, grain: 0, flat: 0,
  },
  // Golden-ochre hair shade (warm, never red-orange).
  hair: {
    rim: 2.1, bounce: 0.45, shade: [0.8, 0.68, 0.5], bias: 0.14, sheenKeep: 0.45, specKeep: 0.35,
    midCut: 0.5, midTone: [0.92, 0.88, 0.8], midAmt: 0.6, brush: 0.08, grain: 0.05, flat: 0.55,
  },
  metal: {
    rim: 1.0, bounce: 0.3, shade: [0.62, 0.68, 0.82], bias: 0.1, sheenKeep: 0.2, specKeep: 0.3,
    midCut: 0.45, midTone: [0.86, 0.9, 0.96], midAmt: 0.7, brush: 0.04, grain: 0.06, flat: 0.75,
  },
  // The Relic Blade: metal plus a grade from glassy pale cyan toward brushed ancient steel.
  steel: {
    rim: 0.8, bounce: 0.2, shade: [0.6, 0.66, 0.8], bias: 0.1, sheenKeep: 0.15, specKeep: 0.3,
    midCut: 0.45, midTone: [0.84, 0.88, 0.95], midAmt: 0.8, brush: 0.03, grain: 0.07, flat: 0.75,
  },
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
  uniform float uStudioSheenKeep;
  uniform float uStudioSpecKeep;
  uniform float uStudioMidCut;
  uniform vec3 uStudioMidTone;
  uniform float uStudioMidAmt;
  uniform float uStudioBrush;
  uniform float uStudioGrain;
  uniform float uStudioFlat;
  varying vec3 vStudioPos;
  float studioHash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float studioNoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(mix(studioHash(i), studioHash(i + vec3(1, 0, 0)), f.x),
                  mix(studioHash(i + vec3(0, 1, 0)), studioHash(i + vec3(1, 1, 0)), f.x), f.y);
    float b = mix(mix(studioHash(i + vec3(0, 0, 1)), studioHash(i + vec3(1, 0, 1)), f.x),
                  mix(studioHash(i + vec3(0, 1, 1)), studioHash(i + vec3(1, 1, 1)), f.x), f.y);
    return mix(a, b, f.z);
  }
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
        vec3 litCol = albedo * vec3(1.0, 0.965, 0.915);
        vec3 shadeCol = albedo * vec3(0.84, 0.6, 0.5);
        vec3 cel = mix(shadeCol, litCol, lit);
        // Warm peach subsurface glow pooled just inside the terminator on the shaded side, plus a
        // faint rosy half-tone on the lit side, so the cut reads warm instead of grey.
        float edge = exp(-pow((key + 0.035) / 0.075, 2.0)) * (1.0 - lit * 0.6);
        cel = mix(cel, albedo * vec3(1.04, 0.72, 0.6), edge * 0.55);
        float halfTone = exp(-pow((key - 0.06) / 0.06, 2.0)) * lit;
        cel *= mix(vec3(1.0), vec3(1.0, 0.93, 0.88), halfTone * 0.5);
        diffuseLight = mix(diffuseLight, cel, 0.94);
      }
  ` : '';
  const hair = kind === 'hair' ? /* glsl */ `
      {
        // Golden-blond grade: pull saturated orange toward honey-gold (shadows golden-ochre), and
        // turn the toon ramp's near-white glints golden so the locks never look wet or plastic.
        float hl = dot(diffuseLight, vec3(0.2126, 0.7152, 0.0722));
        vec3 honey = hl * vec3(1.16, 1.0, 0.56);
        diffuseLight = mix(diffuseLight, honey, 0.22);
        diffuseLight = mix(diffuseLight, hl * vec3(1.12, 0.96, 0.6), smoothstep(0.72, 1.05, hl) * 0.6);
        // Broken golden angel ring: a latitude band of the reflected view, shattered per strand
        // into tapered flecks that run along the locks.
        vec3 upV = viewMatrix[1].xyz;
        float lat = dot(reflect(-botwViewDir, sn), upV);
        float sA = hairNoise(vHairBind * vec3(150.0, 30.0, 150.0) + 3.1);
        float sB = hairNoise(vHairBind * vec3(420.0, 60.0, 420.0) + 9.7);
        float wav = (sA - 0.5) * 0.14 + (sB - 0.5) * 0.06;
        float ring = 1.0 - smoothstep(0.05, 0.13, abs(lat - 0.3 + wav));
        ring *= smoothstep(0.26, 0.46, sA * 0.6 + sB * 0.4);
        ring *= smoothstep(0.0, 0.42, dot(sn, upV));
        ring *= 0.5 + 0.5 * smoothstep(-0.2, 0.5, dot(sn, uStudioKeyDir));
        diffuseLight = mix(diffuseLight, vec3(1.0, 0.86, 0.5) * 1.25, ring * 0.75);
        // Cream-gold sunlit tips where the strands face the key.
        float tipLit = smoothstep(0.35, 0.75, dot(sn, uStudioKeyDir)) * smoothstep(0.45, 0.8, sB);
        diffuseLight += vec3(0.2, 0.16, 0.07) * tipLit;
      }
  ` : '';
  const steelGrade = kind === 'steel' ? /* glsl */ `
        float stL = dot(diffuseLight, vec3(0.2126, 0.7152, 0.0722));
        diffuseLight = mix(diffuseLight, stL * vec3(0.9, 0.97, 1.04), 0.55) * 0.86;
  ` : '';
  const metal = kind === 'metal' || kind === 'steel' ? /* glsl */ `
      {${steelGrade}
        // Brushed satin: one crisp directional cel glint (broken along the brushing) and a low,
        // flat satin lift. No broad wet-looking sheen.
        vec3 rv = reflect(-botwViewDir, sn);
        float rk = dot(rv, uStudioKeyDir);
        float streak = studioNoise(vStudioPos * vec3(520.0, 16.0, 520.0));
        float gEdge = 0.9 - 0.05 * streak;
        float glint = smoothstep(gEdge, gEdge + 0.02, rk);
        float satin = smoothstep(0.3, 0.8, rk) * (0.07 + 0.06 * streak);
        diffuseLight += vec3(1.0, 0.96, 0.86) * (glint * 1.15 + satin);
      }
  ` : '';
  const shadePlane = kind === 'skin' ? '' : /* glsl */ `
      {
        // Matte painted planes: flatten the toon ramp's soft linear-filtered gradients (they read
        // as rubbery sheen on rounded caps, sleeves and boots) into flat lit / shade levels, while
        // keeping cast shadows and light colour (only the illumination magnitude is posterised).
        const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
        float ill = dot(diffuseLight, LUMA) / max(1e-4, dot(diffuseColor.rgb, LUMA));
        float aaI = max(fwidth(ill), 0.02);
        float flatIll = mix(0.5, 0.86, smoothstep(0.5 - aaI, 0.5 + aaI, ill));
        flatIll = mix(flatIll, 1.04, smoothstep(0.98 - aaI, 0.98 + aaI, ill));
        diffuseLight *= mix(1.0, flatIll / max(ill, 1e-3), uStudioFlat);
      }
      {
        // Crisp studio cel plane: the side turned from the raking key drops into a tinted shade,
        // with a painterly broken (brushed) terminator.
        float brush = studioNoise(vStudioPos * 34.0) * 0.65 + studioNoise(vStudioPos * 95.0) * 0.35;
        float key = dot(sn, uStudioKeyDir) + uStudioBias + (brush - 0.5) * uStudioBrush;
        float aa = max(fwidth(key) * 1.2, 0.015);
        float lit = smoothstep(-aa, aa, key);
        diffuseLight *= mix(uStudioShade, vec3(1.0), lit);
        // Second (lit-plane) cel band: sculpted folds turning off the key read across the
        // sunlit side too, not only at the shadow terminator.
        float upper = smoothstep(uStudioMidCut - aa, uStudioMidCut + aa, key);
        diffuseLight *= mix(vec3(1.0), uStudioMidTone, lit * (1.0 - upper) * uStudioMidAmt);
        // Fine woven-fibre / worn-leather grain: matte, painted, never smooth plastic.
        float grain = studioNoise(vStudioPos * 210.0) * 0.55 + studioNoise(vStudioPos * vec3(520.0, 150.0, 520.0)) * 0.45;
        diffuseLight *= 1.0 + (grain - 0.5) * uStudioGrain;
      }
  `;
  return /* glsl */ `
    if (uHeroStudio > 0.5) {
      vec3 sn = normalize(normal + vec3(1e-5));
      ${shadePlane}${skin}${hair}${metal}
      // Golden back-sun rim on the sun side of the silhouette (crisp cel edge, never a halo).
      // HDR: it peaks well above 1.0 so the bloom pass gives it a hazy backlit glow.
      float sunSide = smoothstep(-0.05, 0.45, dot(sn, uStudioRimDir));
      float edgeRim = smoothstep(0.36, 0.52, 1.0 - ndv);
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
    shader.uniforms.uStudioSheenKeep = { value: tuning.sheenKeep };
    shader.uniforms.uStudioSpecKeep = { value: tuning.specKeep };
    shader.uniforms.uStudioMidCut = { value: tuning.midCut };
    shader.uniforms.uStudioMidTone = { value: new THREE.Vector3(...tuning.midTone) };
    shader.uniforms.uStudioMidAmt = { value: tuning.midAmt };
    shader.uniforms.uStudioBrush = { value: tuning.brush };
    shader.uniforms.uStudioGrain = { value: tuning.grain };
    shader.uniforms.uStudioFlat = { value: tuning.flat };
    if (!shader.fragmentShader.includes(OUTGOING)) return;
    // Bind-pose position: the grain and brush patterns ride with the skinned surface.
    shader.vertexShader = 'varying vec3 vStudioPos;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n  vStudioPos = position;',
    );
    let frag = shader.fragmentShader.replace(OUTGOING, `${studioBlock(kind)}\n      ${OUTGOING}`);
    // Studio-only matte: scale the base Fresnel sheen and latitude highlight without touching
    // their gameplay values (the scale is 1.0 whenever uHeroStudio is 0).
    if (frag.includes('uniform float uRimStrength;') && frag.includes('uniform float uHairSpecStrength;')) {
      shader.uniforms.uRimStrengthBase = shader.uniforms.uRimStrength;
      shader.uniforms.uHairSpecStrengthBase = shader.uniforms.uHairSpecStrength;
      frag = frag
        .replace('uniform float uRimStrength;', `uniform float uRimStrengthBase;
      #define uRimStrength (uRimStrengthBase * mix(1.0, uStudioSheenKeep, uHeroStudio))`)
        .replace('uniform float uHairSpecStrength;', `uniform float uHairSpecStrengthBase;
      #define uHairSpecStrength (uHairSpecStrengthBase * mix(1.0, uStudioSpecKeep, uHeroStudio))`);
    }
    shader.fragmentShader = HEADER + frag;
  };
  material.customProgramCacheKey = () => `${baseKey()}_studio2_${kind}`;
}

/**
 * Studio-only ink: thinner, warm chestnut linework (no heavy near-black seams in close-ups).
 * Patches a distance-scaled outline material; identical output while `uHeroStudio` is 0.
 */
export function applyHeroStudioInk(
  material: THREE.MeshBasicMaterial,
  uniforms: HeroStudioUniforms,
  ink: THREE.ColorRepresentation,
  widthScale: number,
): void {
  const baseCompile = material.onBeforeCompile;
  const inkColor = new THREE.Color(ink);
  material.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(material, shader, renderer);
    shader.uniforms.uHeroStudio = uniforms.uHeroStudio;
    shader.uniforms.uStudioInk = { value: inkColor };
    shader.uniforms.uStudioInkWidth = { value: widthScale };
    shader.vertexShader = 'uniform float uHeroStudio;\nuniform float uStudioInkWidth;\n' + shader.vertexShader
      .replace(
        'mvPosition.xyz += outward * (uOutlineWidth * distScale);',
        'mvPosition.xyz += outward * (uOutlineWidth * distScale * mix(1.0, uStudioInkWidth, uHeroStudio));',
      );
    shader.fragmentShader = 'uniform float uHeroStudio;\nuniform vec3 uStudioInk;\n' + shader.fragmentShader
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        'vec4 diffuseColor = vec4( mix( diffuse, uStudioInk, uHeroStudio ), opacity );',
      );
  };
  material.customProgramCacheKey = () => 'botw_dist_outline_v1_studio_ink';
}
