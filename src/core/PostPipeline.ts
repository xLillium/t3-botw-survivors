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
        float accent = smoothstep(0.24, 0.85, max(color.r, max(color.g, color.b)) - min(color.r, min(color.g, color.b)));
        color *= mix(vec3(1.0), lightTint, (0.35 + 0.65 * highlights) * (1.0 - 0.8 * accent));
        // Plum atmospheric fill is strongest on matte midtones; hot cyan cores retain their hue.
        float atmosphere = uClimax * (1.0 - smoothstep(0.32, 0.95, luma));
        color = mix(color, vec3(luma * 1.18, luma * 0.39, luma * 0.64), atmosphere * 0.28 * (1.0 - accent));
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

// Sample the scene only inside an active ring. mainImage composes with SMAA in
// one EffectPass (postprocessing forbids combining mainUv with convolution).
class ImpactOpticalEffect extends Effect {
  readonly first = new THREE.Uniform(new THREE.Vector4());
  readonly second = new THREE.Uniform(new THREE.Vector4());
  readonly flash = new THREE.Uniform(0);
  readonly aspect = new THREE.Uniform(1);

  constructor() {
    super('ImpactOptics', /* glsl */ `
      uniform vec4 uWaveA;
      uniform vec4 uWaveB;
      uniform float uFlash;
      uniform float uAspect;

      vec2 ringOffset(vec4 wave, vec2 uv) {
        vec2 delta = (uv - wave.xy) * vec2(uAspect, 1.0);
        float dist = length(delta);
        float age = clamp(wave.z, 0.0, 1.0);
        float radius = 0.018 + 0.45 * age * (2.0 - age);
        float band = 1.0 - smoothstep(0.0, 0.035 + 0.018 * age, abs(dist - radius));
        vec2 normal = delta / max(0.0001, dist);
        return (normal / vec2(uAspect, 1.0)) * band * wave.w * (1.0 - age) * 0.008;
      }

      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        outputColor = inputColor;
        if (uWaveA.w + uWaveB.w + uFlash <= 0.0) return;
        vec2 bend = ringOffset(uWaveA, uv) + ringOffset(uWaveB, uv);
        bend += (uv - vec2(0.5)) * (0.003 * uFlash);
        float weight = smoothstep(0.00001, 0.0012, length(bend));
        if (weight > 0.0) {
          vec3 split;
          split.r = texture2D(inputBuffer, clamp(uv + bend * 1.14, 0.0, 1.0)).r;
          split.g = texture2D(inputBuffer, clamp(uv + bend, 0.0, 1.0)).g;
          split.b = texture2D(inputBuffer, clamp(uv + bend * 0.86, 0.0, 1.0)).b;
          outputColor.rgb = mix(inputColor.rgb, split, weight);
        }
        outputColor.rgb += uFlash * vec3(0.044, 0.026, 0.010);
      }
    `, { blendFunction: BlendFunction.SRC });
    this.uniforms.set('uWaveA', this.first);
    this.uniforms.set('uWaveB', this.second);
    this.uniforms.set('uFlash', this.flash);
    this.uniforms.set('uAspect', this.aspect);
  }
}

export class PostPipeline {
  private readonly composer: EffectComposer;
  private readonly optics = new ImpactOpticalEffect();
  private reducedMotion = false;
  private flashPeak = 0;
  private flashTime = 0;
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
      luminanceThreshold: 1.12,
      luminanceSmoothing: 0.12,
      intensity: 0.44,
      radius: 0.38,
      resolutionScale: quality === 'low' ? 0.5 : 1,
    });
    const effects: Effect[] = [];
    const isMobileViewport = (renderer.domElement.clientWidth || window.innerWidth) <= 540;
    if (quality === 'high' && !isMobileViewport) effects.push(new SMAAEffect({ preset: SMAAPreset.MEDIUM }));
    effects.push(this.optics, this.bloom, this.grade, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    this.composer.addPass(new EffectPass(camera, ...effects));
    this.setSize(renderer.domElement.clientWidth, renderer.domElement.clientHeight);
  }

  setSize(width: number, height: number): void {
    this.optics.aspect.value = Math.max(1, width) / Math.max(1, height);
    this.composer.setSize(Math.max(1, width), Math.max(1, height), false);
    // In 6.39 resolutionScale alone doesn't resize the luminance or mipmap passes.
    if (this.quality === 'low') {
      const w = Math.max(1, Math.ceil(this.renderer.domElement.width / 2));
      const h = Math.max(1, Math.ceil(this.renderer.domElement.height / 2));
      this.bloom.luminancePass.setSize(w, h);
      this.bloom.mipmapBlurPass.setSize(w, h);
    }
  }

  triggerShockwave(screenX: number, screenY: number, strength = 1): void {
    if (this.reducedMotion || !Number.isFinite(screenX) || !Number.isFinite(screenY) || !(strength > 0)) return;
    const a = this.optics.first.value;
    const b = this.optics.second.value;
    const slot = a.w === 0 || (b.w > 0 && a.z >= b.z) ? a : b;
    slot.set(screenX, screenY, 0, Math.min(1, strength));
  }

  triggerImpactFlash(strength: number): void {
    if (this.reducedMotion || !(strength > 0)) return;
    this.flashPeak = Math.max(this.optics.flash.value, Math.min(1, strength));
    this.flashTime = 0.09;
    this.optics.flash.value = this.flashPeak;
  }

  reset(): void {
    this.optics.first.value.set(0, 0, 0, 0);
    this.optics.second.value.set(0, 0, 0, 0);
    this.flashTime = this.flashPeak = this.optics.flash.value = 0;
  }

  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) this.reset();
  }

  update(dt: number): void {
    if (this.reducedMotion || !Number.isFinite(dt) || dt <= 0) return;
    for (let i = 0; i < 2; i++) {
      const wave = i === 0 ? this.optics.first.value : this.optics.second.value;
      if (wave.w === 0) continue;
      wave.z += dt / 0.42;
      if (wave.z >= 1) wave.w = 0;
    }
    this.flashTime = Math.max(0, this.flashTime - dt);
    const envelope = this.flashTime / 0.09;
    this.optics.flash.value = this.flashPeak * envelope * envelope;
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
