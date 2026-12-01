import * as THREE from 'three';
import {
  BlendFunction, BloomEffect, Effect, EffectComposer, EffectPass, RenderPass,
  SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode,
} from 'postprocessing';

export type GraphicsQuality = 'high' | 'low';

class PhaseGradeEffect extends Effect {
  readonly warmth = new THREE.Uniform(0);
  readonly climax = new THREE.Uniform(0);

  constructor() {
    super('PhaseGrade', /* glsl */ `
      uniform float uWarmth;
      uniform float uClimax;

      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 color = max(inputColor.rgb, vec3(0.0));
        float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        float shadows = 1.0 - smoothstep(0.025, 0.34, luma);
        float highlights = smoothstep(0.18, 0.85, luma);
        float dusk = smoothstep(0.0, 0.45, uWarmth);
        vec3 shadowFloor = mix(vec3(0.007, 0.013, 0.022), vec3(0.020, 0.014, 0.032), dusk);
        shadowFloor = mix(shadowFloor, vec3(0.041, 0.008, 0.032), uClimax);
        vec3 lightTint = mix(vec3(1.05, 1.02, 0.98), vec3(1.15, 1.00, 0.87), dusk);
        lightTint = mix(lightTint, vec3(1.26, 0.77, 0.82), uClimax);
        color *= mix(vec3(1.0), lightTint, 0.35 + 0.65 * highlights);
        // Plum atmospheric fill is strongest on matte midtones; hot cyan cores retain their hue.
        float atmosphere = uClimax * (1.0 - smoothstep(0.32, 0.95, luma));
        color = mix(color, vec3(luma * 1.18, luma * 0.39, luma * 0.64), atmosphere * 0.33);
        vec2 edge = 2.0 * uv - 1.0;
        float vignette = smoothstep(0.23, 1.95, dot(edge, edge));
        color *= 1.0 - mix(0.18, 0.34, uClimax) * vignette;
        outputColor = vec4(color + shadowFloor * shadows, inputColor.a);
      }
    `, { blendFunction: BlendFunction.SRC });
    this.uniforms.set('uWarmth', this.warmth);
    this.uniforms.set('uClimax', this.climax);
  }
}

export class PostPipeline {
  private readonly composer: EffectComposer;
  private readonly grade = new PhaseGradeEffect();
  private readonly bloom: BloomEffect;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    private readonly quality: GraphicsQuality,
  ) {
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new BloomEffect({
      blendFunction: BlendFunction.ADD,
      mipmapBlur: true,
      luminanceThreshold: 1.08,
      luminanceSmoothing: 0.14,
      intensity: 0.58,
      radius: 0.54,
      resolutionScale: quality === 'low' ? 0.5 : 1,
    });
    const effects: Effect[] = [];
    if (quality === 'high') effects.push(new SMAAEffect({ preset: SMAAPreset.MEDIUM }));
    effects.push(this.bloom, this.grade, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    this.composer.addPass(new EffectPass(camera, ...effects));
    this.setSize(renderer.domElement.clientWidth, renderer.domElement.clientHeight);
  }

  setSize(width: number, height: number): void {
    this.composer.setSize(Math.max(1, width), Math.max(1, height), false);
    // In 6.39 resolutionScale alone doesn't resize the luminance or mipmap passes.
    if (this.quality === 'low') {
      const w = Math.max(1, Math.ceil(this.renderer.domElement.width / 2));
      const h = Math.max(1, Math.ceil(this.renderer.domElement.height / 2));
      this.bloom.luminancePass.setSize(w, h);
      this.bloom.mipmapBlurPass.setSize(w, h);
    }
  }

  setPhase(warmth: number, climax: number): void {
    this.grade.warmth.value = warmth;
    this.grade.climax.value = climax;
  }

  render(): void {
    this.composer.render(0);
  }

  dispose(): void {
    this.composer.dispose();
  }
}
