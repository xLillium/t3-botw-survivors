import * as THREE from 'three';
import {
  BlendFunction, BloomEffect, Effect, EffectComposer, EffectPass, RenderPass,
  SMAAEffect, SMAAPreset, ToneMappingEffect, ToneMappingMode,
} from 'postprocessing';
import { makeDepthUniforms, type DepthSharedUniforms } from '../vfx/DepthShared';

export type GraphicsQuality = 'high' | 'low';
export type ScreenFlashKind = 'levelup' | 'evolution' | 'boss_spawn' | 'near_death';

const SCREEN_FLASHES = {
  levelup:    { r: 1.00, g: 0.82, b: 0.34, peak: 0.09, duration: 0.15 },
  evolution:  { r: 0.22, g: 0.94, b: 1.00, peak: 0.10, duration: 0.16 },
  boss_spawn: { r: 0.98, g: 0.24, b: 0.14, peak: 0.10, duration: 0.17 },
  near_death: { r: 1.00, g: 0.98, b: 0.96, peak: 0.12, duration: 0.11 },
} as const;

class PhaseGradeEffect extends Effect {
  readonly warmth = new THREE.Uniform(0);
  readonly climax = new THREE.Uniform(0);
  readonly screenFlashColor = new THREE.Uniform(new THREE.Vector3());
  readonly screenFlashAlpha = new THREE.Uniform(0);
  readonly lowHealth = new THREE.Uniform(0);
  readonly heartbeatPulse = new THREE.Uniform(0);

  constructor() {
    super('PhaseGrade', /* glsl */ `
      uniform float uWarmth;
      uniform float uClimax;
      uniform vec3 uScreenFlashColor;
      uniform float uScreenFlashAlpha, uLowHealth, uHeartbeatPulse;

      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 color = max(inputColor.rgb, vec3(0.0));
        float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        float chroma = max(color.r, max(color.g, color.b)) - min(color.r, min(color.g, color.b));
        // Hot emissives (Sheikah cyan, fire cores, golden crits) keep their hue and value.
        float accent = smoothstep(0.24, 0.85, chroma);
        float cyan = smoothstep(0.18, 0.60, (min(color.g, color.b) - color.r) / max(luma, 0.03));
        float protectMask = max(accent, cyan * 0.85);
        float tintW = 1.0 - 0.85 * protectMask;
        float shadows = 1.0 - smoothstep(0.025, 0.34, luma);
        float highlights = smoothstep(0.18, 0.85, luma);
        float mids = smoothstep(0.03, 0.20, luma) * (1.0 - smoothstep(0.45, 1.10, luma));
        float dusk = smoothstep(0.0, 0.45, uWarmth);
        float day = 1.0 - dusk;
        float cl = clamp(uClimax, 0.0, 1.0);

        // Exposure + filmic S-curve around middle grey. Fades out above luma ~1 so HDR emissives never gain energy.
        float exposure = 1.0 + day * smoothstep(0.018, 0.22, luma) * 0.12;
        float contrast = 1.0 + 0.10 * day + 0.07 * dusk;
        float shaped = pow(max(luma * exposure, 0.0001) / 0.2, contrast) * 0.2;
        float curve = shaped / max(luma, 0.0001);
        curve = mix(curve, exposure, smoothstep(0.7, 1.6, luma));
        curve = mix(curve, 1.0, protectMask);
        color *= clamp(curve, 0.0, 3.0);

        // Noon: crisp golden highlights over cerulean-teal shadow fill.
        // Dusk: amber late-afternoon highlights, violet-blue shadows.
        // Climax: crimson-mahogany mids, fiery coral highlights, velvet plum-indigo shadows.
        vec3 midTint = mix(vec3(1.0, 1.015, 0.99), vec3(1.04, 0.99, 0.95), dusk);
        vec3 hiTint = mix(vec3(1.07, 1.01, 0.90), vec3(1.15, 1.0, 0.82), dusk);
        vec3 shTint = mix(vec3(0.88, 1.00, 1.13), vec3(0.96, 0.94, 1.15), dusk);
        color *= mix(vec3(1.0), midTint, mids * tintW);
        color *= mix(vec3(1.0), hiTint, highlights * tintW);
        color *= mix(vec3(1.0), shTint, shadows * 0.7 * tintW);

        // Painterly saturation richness: grass and ochre ruins sing, but highlights never go neon.
        float sat = 1.0 + 0.14 * day + 0.07 * dusk;
        sat = mix(sat, 1.0 + 0.04 * cl, smoothstep(0.8, 2.0, luma));
        luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        color = mix(vec3(luma), color, mix(sat, 1.0, protectMask * 0.6));

        vec3 shadowFloor = mix(vec3(0.006, 0.014, 0.024), vec3(0.020, 0.014, 0.034), dusk);
        shadowFloor = mix(shadowFloor, vec3(0.030, 0.0075, 0.022), cl);
        // A luminance ramp gives the red-lit terrain a plum toe and a muted mauve shoulder.
        // Leave chromatic HDR peaks and the cyan relics in linear light for bloom.
        vec3 scene = max(inputColor.rgb, vec3(0.0));
        float peak = max(scene.r, max(scene.g, scene.b));
        float value = dot(scene, vec3(0.30, 0.59, 0.11));
        vec3 plum = mix(vec3(0.010, 0.003, 0.014), vec3(0.052, 0.015, 0.044),
                        smoothstep(0.015, 0.25, value));
        plum += vec3(0.30, 0.088, 0.215) * value;
        float lit = smoothstep(0.35, 0.94, value);
        plum += lit * vec3(0.18, 0.047, 0.060);
        // Keep scarlet edges, blue cloth, moss and molten gold spectrally distinct.
        float cool = smoothstep(0.04, 0.42, (max(scene.g,scene.b)-scene.r)/max(peak,0.01));
        float ember = smoothstep(0.50, 0.82, (scene.r-scene.g)/max(peak,0.01))
                    * smoothstep(0.35, 0.98, peak);
        float gold = smoothstep(0.24, 0.52, scene.g/max(peak,0.01))
                   * smoothstep(0.65, 1.15, peak);
        float luminous = max(max(smoothstep(0.86, 1.65, peak), cyan), max(ember, gold));
        float warmBias = (scene.r - max(scene.g,scene.b)) / max(peak,0.01);
        float terrainWeight = smoothstep(0.05, 0.42, warmBias);
        vec3 duskSurface = mix(scene * vec3(0.82, 0.88, 1.0), plum,
                               (0.25 + 0.57 * terrainWeight) * (1.0 - 0.75 * cool));
        float groundToe = (1.0 - smoothstep(0.14, 0.60, value)) * (1.0 - cool);
        float duskLuma = dot(duskSurface, vec3(0.2126, 0.7152, 0.0722));
        duskSurface = mix(duskSurface, vec3(duskLuma), 0.20 * groundToe) * (1.0 - 0.13 * groundToe);
        color = mix(color, mix(duskSurface, scene, luminous), cl);
        vec2 edge = 2.0 * uv - 1.0;
        float vignette = smoothstep(0.23, 1.95, dot(edge, edge));
        color *= 1.0 - mix(0.18, 0.34, uClimax) * vignette;
        color += shadowFloor * shadows * (1.0 - cl);
        luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        float lh = clamp(uLowHealth, 0.0, 1.0);
        color = mix(color, vec3(luma), lh * 0.34);
        float redVig = vignette * lh * (0.24 + 0.22 * clamp(uHeartbeatPulse, 0.0, 1.0));
        color = mix(color, vec3(0.42, 0.035, 0.045), clamp(redVig, 0.0, 0.62));
        // Modulate scene exposure so stacked impacts cannot lift twilight blacks to gold.
        color += uScreenFlashColor * uScreenFlashAlpha * (0.012 + min(luma, 0.72));
        outputColor = vec4(color, inputColor.a);
      }
    `, { blendFunction: BlendFunction.SRC });
    this.uniforms.set('uWarmth', this.warmth);
    this.uniforms.set('uClimax', this.climax);
    this.uniforms.set('uScreenFlashColor', this.screenFlashColor);
    this.uniforms.set('uScreenFlashAlpha', this.screenFlashAlpha);
    this.uniforms.set('uLowHealth', this.lowHealth);
    this.uniforms.set('uHeartbeatPulse', this.heartbeatPulse);
  }
}

// mainImage lets optics share the final EffectPass with SMAA and grading.
// The postprocessing EffectMaterial supplies the drawing-buffer aspect ratio.
class ImpactOpticalEffect extends Effect {
  readonly first = new THREE.Uniform(new THREE.Vector4(0, 0, 0, 0));
  readonly second = new THREE.Uniform(new THREE.Vector4(0, 0, 0, 0));
  readonly flash = new THREE.Uniform(0);
  readonly heat = new THREE.Uniform(new THREE.Vector3());
  readonly time = new THREE.Uniform(0);
  readonly lens = new THREE.Uniform(new THREE.Vector4(0, 0, 0, 0));
  readonly frameShape = new THREE.Uniform(new THREE.Vector4(0, 0, 0, 0));
  readonly frame = new THREE.Uniform(0);

  constructor() {
    super('ImpactOptics', /* glsl */ `
      uniform vec4 uWaveA, uWaveB;
      uniform float uFlash, uTime, uImpactFrame;
      uniform vec3 uHeat;
      uniform vec4 uLens, uFrameShape;

      vec2 ringOffset(vec4 wave, vec2 uv, vec2 metric) {
        if (wave.w <= 0.001) return vec2(0.0);
        vec2 delta = (uv - wave.xy) * metric;
        float dist = length(delta);
        float age = clamp(wave.z, 0.0, 1.0);
        float radius = 0.018 + 0.45 * age * (2.0 - age);
        float t = (dist - radius) / max(0.012 + 0.011 * age, 0.0001);
        float band = exp(-t * t);
        return (delta / max(dist, 0.0001)) * band * wave.w * (1.0 - age) * 0.009;
      }

      vec2 thermalOffset(vec2 uv, vec2 metric) {
        if (uHeat.z <= 0.001) return vec2(0.0);
        vec2 p = (uv - uHeat.xy) * metric;
        p.y -= 0.055 * uTime;
        vec2 q = p * vec2(10.0, 6.0);
        float envelope = exp(-dot(q, q)) * uHeat.z;
        float strand = sin(p.y * 85.0 - uTime * 9.0 + sin(p.x * 47.0));
        return envelope * vec2(0.0038 * strand, 0.0014 * sin(p.x * 73.0 + p.y * 20.0 - uTime * 7.0));
      }

      vec2 lensOffset(vec2 uv, vec2 metric) {
        if (uLens.w <= 0.001) return vec2(0.0);
        vec2 p = (uv - uLens.xy) * metric;
        float r = length(p);
        float normR = clamp(r / max(uLens.z, 0.0001), 0.0, 1.0);
        float arc = sin(normR * 3.14159265);
        return p / max(r, 0.0001) * (arc * arc * uLens.z * 0.10 * uLens.w);
      }

      vec3 frameAccent(vec3 sceneColor, vec2 uv, vec2 metric) {
        vec2 p = (uv - uFrameShape.xy) * metric;
        float r = length(p);
        float theta = atan(p.y, abs(p.x) + 0.00001);
        float ink;
        vec3 tint;
        if (uFrameShape.z < 0.5) {
          float dial = 1.0 - smoothstep(0.001, 0.006, abs(r - 0.093));
          float ticks = smoothstep(0.85, 0.99, cos(theta * 24.0));
          ink = max(0.7 * dial, ticks * smoothstep(0.077, 0.084, r) * (1.0 - smoothstep(0.1, 0.118, r)));
          tint = mix(vec3(0.12, 0.88, 0.94), vec3(1.37, 0.87, 0.31), ticks);
        } else if (uFrameShape.z < 1.5) {
          vec2 axis = vec2(cos(uFrameShape.w), sin(uFrameShape.w));
          vec2 cut = vec2(dot(p, axis), dot(p, vec2(-axis.y, axis.x)));
          ink = (1.0 - smoothstep(0.001, 0.009, abs(cut.y + 0.22 * cut.x * cut.x)))
              * (1.0 - smoothstep(0.04, 0.29, abs(cut.x)));
          tint = vec3(0.70, 1.21, 1.04);
        } else {
          float spikes = smoothstep(0.0, 1.0, cos(theta * 18.0));
          float shell = abs(r - (0.105 + 0.024 * spikes));
          ink = 1.0 - smoothstep(0.003, 0.018, shell);
          tint = mix(vec3(0.058, 0.012, 0.045), vec3(1.24, 0.12, 0.20), 1.0 - smoothstep(0.0, 0.009, shell));
        }
        return mix(sceneColor, tint, ink * clamp(uImpactFrame, 0.0, 0.72));
      }

      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        outputColor = inputColor;
        float waves = max(uWaveA.w, uWaveB.w);
        if (max(max(waves, uFlash), max(uHeat.z, max(uLens.w, uImpactFrame))) <= 0.001) return;
        vec2 metric = vec2(max(aspect, 0.0001), 1.0);
        vec2 ring = (ringOffset(uWaveA, uv, metric) + ringOffset(uWaveB, uv, metric)) / max(metric, vec2(0.0001));
        vec2 bend = ring + (thermalOffset(uv, metric) + lensOffset(uv, metric)) / max(metric, vec2(0.0001));
        bend += (uv - vec2(0.5)) * (0.003 * uFlash);
        float weight = smoothstep(0.00001, 0.0012, length(bend));
        if (weight > 0.0) {
          vec2 sampleUv = uv + bend;
          vec3 split = texture2D(inputBuffer, clamp(sampleUv, 0.0, 1.0)).rgb;
          if (waves > 0.001) {
            split.r = texture2D(inputBuffer, clamp(sampleUv + ring * 0.13, 0.0, 1.0)).r;
            split.b = texture2D(inputBuffer, clamp(sampleUv - ring * 0.13, 0.0, 1.0)).b;
          }
          outputColor.rgb = mix(inputColor.rgb, split, weight);
        }
        outputColor.rgb += uFlash * vec3(0.044, 0.026, 0.010);
        if (uImpactFrame > 0.001) outputColor.rgb = frameAccent(outputColor.rgb, uv, metric);
      }
    `, { blendFunction: BlendFunction.SRC });
    this.uniforms.set('uWaveA', this.first);
    this.uniforms.set('uWaveB', this.second);
    this.uniforms.set('uFlash', this.flash);
    this.uniforms.set('uHeat', this.heat);
    this.uniforms.set('uTime', this.time);
    this.uniforms.set('uLens', this.lens);
    this.uniforms.set('uFrameShape', this.frameShape);
    this.uniforms.set('uImpactFrame', this.frame);
  }
}

class DecayEnvelope {
  remaining = 0;
  private duration = 0;
  private peak = 0;

  start(peak: number, duration: number): void {
    this.peak = peak;
    this.duration = this.remaining = duration;
  }

  advance(dt: number): number {
    if (this.remaining === 0) return 0;
    this.remaining = Math.max(0, this.remaining - dt);
    const t = this.remaining / this.duration;
    return this.peak * t * t * (3 - 2 * t);
  }

  clear(): void {
    this.peak = this.duration = this.remaining = 0;
  }
}

const BASE_BLOOM = 0.48;
const MAX_BLOOM = 0.68;

function validBurst(x: number, y: number, strength: number, duration: number): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(strength) && strength > 0
    && Number.isFinite(duration) && duration > 0;
}

const screenCoord = (value: number) => THREE.MathUtils.clamp(value, -2, 3);

export class PostPipeline {
  readonly bloomThreshold = 1.08;
  readonly depthUniforms: DepthSharedUniforms;
  private readonly depthTarget = new THREE.WebGLRenderTarget(1, 1, {
    // Three's render target needs a color attachment; R8 is sufficient for a depth blit.
    format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType),
  });
  private depthEnabled = true;
  private desktopViewport = false;
  private readonly exclusions = new Set<THREE.Object3D>();
  // A zero-instance mesh supplies a draw-order callback without issuing a GL draw.
  private readonly depthBoundary = new THREE.InstancedMesh(
    new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 0,
  );
  private readonly deferred: THREE.RenderItem[] = [];
  private readonly composer: EffectComposer;
  private readonly optics = new ImpactOpticalEffect();
  private reducedMotion = false;
  private readonly flashPulse = new DecayEnvelope();
  private readonly screenFlash = new DecayEnvelope();
  private lowHealthTarget = 0;
  private readonly heatPulse = new DecayEnvelope();
  private readonly lensPulse = new DecayEnvelope();
  private readonly framePulse = new DecayEnvelope();
  private readonly bloomPulse = new DecayEnvelope();
  private framesLeft = 0;
  private readonly grade = new PhaseGradeEffect();
  private readonly bloom: BloomEffect;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    private readonly quality: GraphicsQuality,
    depthUniforms?: DepthSharedUniforms,
  ) {
    this.depthUniforms = depthUniforms ?? makeDepthUniforms();
    this.depthTarget.depthTexture!.name = 'VFX opaque depth';
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
    this.depthBoundary.name = 'VFX depth snapshot';
    this.depthBoundary.frustumCulled = false;
    this.depthBoundary.layers.enableAll();
    this.depthBoundary.geometry.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    this.depthBoundary.onBeforeRender = this.copyOpaqueDepth;
    scene.add(this.depthBoundary);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new BloomEffect({
      blendFunction: BlendFunction.ADD,
      mipmapBlur: true,
      luminanceThreshold: this.bloomThreshold,
      luminanceSmoothing: 0.08,
      intensity: BASE_BLOOM,
      radius: 0.54,
      resolutionScale: quality === 'low' ? 0.5 : 1,
    });
    const effects: Effect[] = [];
    if (quality === 'high' && renderer.domElement.clientWidth > 540) {
      effects.push(new SMAAEffect({ preset: SMAAPreset.MEDIUM }));
    }
    effects.push(this.optics, this.bloom, this.grade, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }));
    const effectPass = new EffectPass(camera, ...effects);
    // SMAA declares DEPTH even in its default color-edge mode with predication
    // disabled. Supply the snapshot to avoid a second composer-managed blit.
    effectPass.setDepthTexture(this.depthTarget.depthTexture!);
    this.composer.addPass(effectPass);
    this.setSize(renderer.domElement.clientWidth, renderer.domElement.clientHeight);
  }

  setSize(width: number, height: number): void {
    this.desktopViewport = width > 540;
    // Four mip levels cover the portrait halo. Wider levels add fullscreen passes for subpixel energy.
    this.bloom.mipmapBlurPass.levels = this.desktopViewport ? 8 : 4;
    this.composer.setSize(Math.max(1, width), Math.max(1, height), false);
    this.syncDepth();
    // In 6.39 resolutionScale alone doesn't resize the luminance or mipmap passes.
    if (this.quality === 'low') {
      const w = Math.max(1, Math.ceil(this.renderer.domElement.width / 2));
      const h = Math.max(1, Math.ceil(this.renderer.domElement.height / 2));
      this.bloom.luminancePass.setSize(w, h);
      this.bloom.mipmapBlurPass.setSize(w, h);
    }
  }

  private syncDepth(): void {
    const uniforms = this.depthUniforms;
    const { width, height } = this.composer.inputBuffer;
    const size = uniforms.uResolution.value.set(width, height);
    const target = this.depthTarget;
    if (target.width !== size.x || target.height !== size.y) {
      target.setSize(size.x, size.y);
      target.depthTexture!.image.width = size.x;
      target.depthTexture!.image.height = size.y;
    }
    this.syncCameraPlanes();
    const active = this.isDepthPassActive();
    if (active && !this.composer.inputBuffer.depthTexture) {
      // Both sides of a depth blit must have identical internal formats.
      this.composer.inputBuffer.depthTexture = new THREE.DepthTexture(size.x, size.y, THREE.FloatType);
    }
    this.depthBoundary.visible = active;
    uniforms.uHasDepth.value = active ? 1 : 0;
    uniforms.tDepth.value = active ? target.depthTexture : null;
  }

  private syncCameraPlanes(): void {
    if (this.camera instanceof THREE.PerspectiveCamera) {
      this.depthUniforms.uCameraNear.value = this.camera.near;
      this.depthUniforms.uCameraFar.value = this.camera.far;
    }
  }

  setDepthExclusions(objects: THREE.Object3D[]): void {
    this.exclusions.clear();
    for (const object of objects) this.exclusions.add(object);
  }

  setDepthPassEnabled(enabled: boolean): void {
    this.depthEnabled = enabled;
    this.syncDepth();
  }

  isDepthPassActive(): boolean {
    return this.depthEnabled && this.quality === 'high' && this.desktopViewport && this.renderer.capabilities.isWebGL2;
  }

  setBloomEnabled(enabled: boolean): void {
    this.bloom.blendMode.opacity.value = enabled ? 1 : 0;
  }

  isBloomEnabled(): boolean {
    return this.bloom.blendMode.opacity.value > 0;
  }

  pulseBloom(boost: number, duration = 0.18): void {
    if (this.reducedMotion || !Number.isFinite(boost) || boost <= 0 || !Number.isFinite(duration) || duration <= 0) return;
    const peak = Math.min(MAX_BLOOM, Math.max(this.bloom.intensity, BASE_BLOOM + boost));
    this.bloomPulse.start(peak - BASE_BLOOM, duration);
    this.bloom.intensity = peak;
  }

  triggerShockwave(screenX: number, screenY: number, strength = 1): void {
    if (this.reducedMotion || !validBurst(screenX, screenY, strength, 0.42)) return;
    const a = this.optics.first.value;
    const b = this.optics.second.value;
    const slot = a.w === 0 || (b.w > 0 && a.z >= b.z) ? a : b;
    slot.set(screenCoord(screenX), screenCoord(screenY), 0, Math.min(1, strength));
  }

  triggerImpactFlash(strength: number): void {
    if (this.reducedMotion || !Number.isFinite(strength) || strength <= 0) return;
    const peak = Math.max(this.optics.flash.value, Math.min(1, strength));
    this.flashPulse.start(peak, 0.09);
    this.optics.flash.value = peak;
  }

  triggerHeatHaze(screenX: number, screenY: number, strength: number, duration = 0.9): void {
    if (this.reducedMotion || this.quality === 'low' || !validBurst(screenX, screenY, strength, duration)) return;
    const peak = Math.min(1, strength);
    this.heatPulse.start(peak, duration);
    this.optics.heat.value.set(screenCoord(screenX), screenCoord(screenY), peak);
    this.optics.time.value = 0;
  }

  triggerBubbleLens(screenX: number, screenY: number, radius: number, strength: number, duration = 0.45): void {
    if (this.reducedMotion || this.quality === 'low' || !validBurst(screenX, screenY, strength, duration)
      || !Number.isFinite(radius) || radius <= 0) return;
    const peak = Math.min(1, strength);
    this.lensPulse.start(peak, duration);
    this.optics.lens.value.set(screenCoord(screenX), screenCoord(screenY), Math.min(radius, 2), peak);
  }

  triggerImpactFrame(screenX: number, screenY: number, mode: 0 | 1 | 2, angle: number, strength: number, duration = 0.065): void {
    if (this.reducedMotion || this.quality === 'low' || !validBurst(screenX, screenY, strength, duration)
      || !Number.isFinite(angle)) return;
    const peak = Math.min(0.72, strength);
    this.framePulse.start(peak, duration);
    this.framesLeft = 3;
    this.optics.frameShape.value.set(screenCoord(screenX), screenCoord(screenY), mode, angle % (2 * Math.PI));
    this.optics.frame.value = peak;
  }

  triggerScreenFlash(kind: ScreenFlashKind): void {
    const flash = SCREEN_FLASHES[kind];
    this.grade.screenFlashColor.value.set(flash.r, flash.g, flash.b);
    this.screenFlash.start(flash.peak, flash.duration);
    this.grade.screenFlashAlpha.value = flash.peak * (this.reducedMotion ? 0.35 : 1);
  }

  setLowHealth(intensity: number, heartbeatPulse: number): void {
    this.lowHealthTarget = Number.isFinite(intensity) ? THREE.MathUtils.clamp(intensity, 0, 1) : 0;
    this.grade.heartbeatPulse.value = !this.reducedMotion && Number.isFinite(heartbeatPulse)
      ? THREE.MathUtils.clamp(heartbeatPulse, 0, 1) : 0;
  }

  isOpticalActive(): boolean {
    const o = this.optics;
    return Math.max(o.first.value.w, o.second.value.w, o.flash.value, o.heat.value.z, o.lens.value.w, o.frame.value) > 0.001;
  }

  reset(): void {
    this.lowHealthTarget = this.grade.lowHealth.value = this.grade.heartbeatPulse.value = 0;
    this.screenFlash.clear();
    this.grade.screenFlashAlpha.value = 0;
    this.grade.screenFlashColor.value.set(0, 0, 0);
    this.resetImpactOptics();
  }

  private resetImpactOptics(): void {
    const o = this.optics;
    o.first.value.set(0, 0, 0, 0);
    o.second.value.set(0, 0, 0, 0);
    o.heat.value.set(0, 0, 0);
    o.lens.value.set(0, 0, 0, 0);
    o.frameShape.value.set(0, 0, 0, 0);
    o.time.value = o.frame.value = o.flash.value = this.framesLeft = 0;
    this.flashPulse.clear();
    this.heatPulse.clear();
    this.lensPulse.clear();
    this.framePulse.clear();
    this.bloomPulse.clear();
    this.bloom.intensity = BASE_BLOOM;
  }

  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) {
      this.resetImpactOptics();
      this.grade.heartbeatPulse.value = 0;
    }
    this.grade.screenFlashAlpha.value = this.screenFlash.advance(0) * (enabled ? 0.35 : 1);
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.grade.screenFlashAlpha.value = this.screenFlash.advance(dt) * (this.reducedMotion ? 0.35 : 1);
    const remaining = this.grade.lowHealth.value - this.lowHealthTarget;
    this.grade.lowHealth.value = this.lowHealthTarget + (Math.abs(remaining) < 0.0001 ? 0 : remaining * Math.exp(-dt * 9));
    if (this.reducedMotion) return;
    for (let i = 0; i < 2; i++) {
      const wave = i === 0 ? this.optics.first.value : this.optics.second.value;
      if (wave.w === 0) continue;
      wave.z = Math.min(1, wave.z + dt / 0.42);
      if (wave.z >= 1) wave.w = 0;
    }
    this.optics.flash.value = this.flashPulse.advance(dt);
    this.optics.heat.value.z = this.heatPulse.advance(dt);
    this.optics.time.value = this.heatPulse.remaining > 0 ? (this.optics.time.value + dt) % 1024 : 0;
    this.optics.lens.value.w = this.lensPulse.advance(dt);
    this.optics.frame.value = this.framePulse.advance(dt);
    this.bloom.intensity = BASE_BLOOM + this.bloomPulse.advance(dt);
  }

  setPhase(warmth: number, climax: number): void {
    this.grade.warmth.value = warmth;
    this.grade.climax.value = climax;
  }

  private contributesDepth({ material, object }: THREE.RenderItem): boolean {
    if (!material.depthTest || !material.depthWrite || material.userData.inkOutline) return false;
    if (object instanceof THREE.SkinnedMesh && !object.castShadow && !object.receiveShadow && !object.children.length) return false;
    for (let parent: THREE.Object3D | null = object; parent; parent = parent.parent) {
      if (this.exclusions.has(parent)) return false;
    }
    return true;
  }

  // r184 builds one culled, grouped render list per scene. Stable-partition its
  // sorted opaque items at the copy boundary. Shadow casters and the separate
  // transparent/transmission queues retain their native visibility and order.
  private partitionDepthQueue(): void {
    const { opaque } = this.renderer.renderLists.get(this.scene, 0);
    let count = 0;
    let deferredCount = 0;
    let boundary: THREE.RenderItem | undefined;
    for (let i = 0; i < opaque.length; i++) {
      const item = opaque[i];
      if (item.object === this.depthBoundary) boundary = item;
      else if (this.contributesDepth(item)) opaque[count++] = item;
      else this.deferred[deferredCount++] = item;
    }
    if (boundary) opaque[count++] = boundary;
    for (let i = 0; i < deferredCount; i++) opaque[count++] = this.deferred[i];
  }

  private originalSort!: THREE.WebGLRenderList['sort'];
  private readonly sortDepthQueue: THREE.WebGLRenderList['sort'] = (opaqueSort, transparentSort) => {
    this.originalSort(opaqueSort, transparentSort);
    this.partitionDepthQueue();
  };

  private originalFinish!: THREE.WebGLRenderList['finish'];
  private readonly finishUnsortedQueue = (): void => {
    this.originalFinish();
    this.partitionDepthQueue();
  };

  private readonly copyOpaqueDepth = (): void => {
    const renderer = this.renderer;
    const source = this.composer.inputBuffer;
    // Transmission can render the opaque list into its own target first.
    if (renderer.getRenderTarget() !== source) return;
    // Three r184 implements depth-to-depth copies with a NEAREST depth-only
    // framebuffer blit. Rebind the composer before the next material draws.
    renderer.copyTextureToTexture(source.depthTexture!, this.depthTarget.depthTexture!);
    renderer.setRenderTarget(source);
  };

  render(): void {
    this.syncCameraPlanes();
    if (this.depthBoundary.visible) {
      this.renderer.initRenderTarget(this.depthTarget);
      const list = this.renderer.renderLists.get(this.scene, 0);
      this.originalFinish = list.finish;
      this.originalSort = list.sort;
      // Scope the hook to this scene and render call (including error exits).
      if (this.renderer.sortObjects) list.sort = this.sortDepthQueue;
      else list.finish = this.finishUnsortedQueue;
      try {
        this.composer.render(0);
      } finally {
        list.sort = this.originalSort;
        list.finish = this.originalFinish;
      }
    } else {
      this.composer.render(0);
    }
    if (this.framesLeft > 0 && --this.framesLeft === 0) {
      this.framePulse.clear();
      this.optics.frame.value = 0;
    }
  }

  dispose(): void {
    this.depthUniforms.tDepth.value = null;
    this.depthUniforms.uHasDepth.value = 0;
    this.depthTarget.dispose();
    this.deferred.length = 0;
    this.depthBoundary.removeFromParent();
    this.depthBoundary.dispose();
    this.depthBoundary.geometry.dispose();
    this.depthBoundary.material.dispose();
    this.composer.dispose();
  }
}
