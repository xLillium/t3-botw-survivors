import type * as THREE from 'three';

/**
 * Breaks the shared toon material's single wide hair highlight band into fine, tapered,
 * overlapping clump highlights (BotW close-up hair):
 * - the latitude band narrows and wavers per strand, so it shatters into broken gold-cream flecks
 *   running along the locks instead of one flat white stripe across the crown;
 * - darker warm honey-ochre grooves sit between the clumps.
 * Noise is keyed to the bind-pose position, so the pattern rides with the skinned hair and never
 * swims. Same draw calls: this only patches the existing hair materials' shaders.
 */
export function applyHairClumpHighlights(material: THREE.MeshToonMaterial, key: string): void {
  const baseCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(material, shader, renderer);
    shader.vertexShader = 'varying vec3 vHairBind;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n  vHairBind = position;',
    );
    shader.fragmentShader = `
      varying vec3 vHairBind;
      float hairHash(vec3 p) {
        p = fract(p * vec3(0.1031, 0.1030, 0.0973));
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }
      float hairNoise(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = mix(mix(hairHash(i), hairHash(i + vec3(1, 0, 0)), f.x),
                      mix(hairHash(i + vec3(0, 1, 0)), hairHash(i + vec3(1, 1, 0)), f.x), f.y);
        float b = mix(mix(hairHash(i + vec3(0, 0, 1)), hairHash(i + vec3(1, 0, 1)), f.x),
                      mix(hairHash(i + vec3(0, 1, 1)), hairHash(i + vec3(1, 1, 1)), f.x), f.y);
        return mix(a, b, f.z);
      }
    ` + shader.fragmentShader
      .replace(
        'float band = 1.0 - smoothstep(0.055, 0.23, abs(latitude - 0.48));',
        `// Strand-scale noise, stretched along the fall of the locks (bind-pose metres).
        float strandA = hairNoise(vHairBind * vec3(165.0, 34.0, 165.0));
        float strandB = hairNoise(vHairBind * vec3(380.0, 70.0, 380.0) + 7.3);
        float waver = (strandA - 0.5) * 0.2 + (strandB - 0.5) * 0.08;
        float band = 1.0 - smoothstep(0.03, 0.11, abs(latitude - 0.46 + waver));
        band *= smoothstep(0.36, 0.6, strandA * 0.55 + strandB * 0.45);
        // Warm honey-ochre grooves between the clumps.
        float groove = 1.0 - smoothstep(0.18, 0.5, strandA);
        diffuseLight *= mix(vec3(1.0), vec3(0.8, 0.68, 0.5), groove * 0.55);`,
      );
  };
  material.customProgramCacheKey = () => `botw_cel_rim_v4_${key}`;
}
