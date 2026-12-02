import * as THREE from 'three';
import {
  BloomEffect, EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode,
} from 'postprocessing';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { AelionAnimator, type ShowcaseClipId } from './AelionAnimator';
import { AelionRig } from './AelionRig';
import { HeroStudioStage, STUDIO_MIST } from './HeroStudioStage';

export const SHOWCASE_CLIPS: Array<{ id: ShowcaseClipId; label: string; duration: number }> = [
  { id: 'idle', label: 'Idle & Living Fidget', duration: 2.6 },
  { id: 'walk', label: 'Brisk Meadow Walk', duration: 2.0 },
  { id: 'run', label: 'Athletic Hero Sprint', duration: 2.0 },
  { id: 'sprint_turn', label: 'Banking Sprint Turn', duration: 2.4 },
  { id: 'dash', label: 'Wind-Step Aero Dash', duration: 2.0 },
  { id: 'slash_left', label: 'Gale Blade Forehand', duration: 1.8 },
  { id: 'slash_right', label: 'Gale Blade Backhand', duration: 1.8 },
  { id: 'spin_attack', label: 'Tempest 360° Spin Slash', duration: 2.2 },
  { id: 'cast', label: 'Ancient Relic Cast', duration: 1.8 },
  { id: 'hurt', label: 'Impact Recoil', duration: 1.4 },
  { id: 'levelup', label: 'Blessing Level-Up Flourish', duration: 1.8 },
  { id: 'victory', label: 'Victory Celebration', duration: 2.2 },
  { id: 'defeat', label: 'Heroic Kneel', duration: 1.8 },
];

export type HeroCameraPreset = 'face' | 'face_front' | 'face_side' | 'bust' | 'full' | 'back' | 'orbit';

interface CameraLook {
  yaw: number;
  elev: number;
  dist: number;
  targetX: number;
  targetY: number;
  fov: number;
}

/**
 * Portrait presets tuned to Aelion's 6.6-head heroic proportions (~1.74m tall):
 * eyes sit at ~1.59m, skull/hair crown at ~1.75m, bust centre at ~1.34m, full-body centre at ~0.90m.
 * Narrow FOV on close-ups keeps the face free of wide-angle distortion.
 */
export const HERO_CAMERA_PRESETS: Record<HeroCameraPreset, CameraLook & { label: string }> = {
  face: { label: 'Face Close-Up', yaw: -0.32, elev: 1.59, dist: 0.88, targetX: 0, targetY: 1.58, fov: 28 },
  face_front: { label: 'Front', yaw: 0.0, elev: 1.59, dist: 0.88, targetX: 0, targetY: 1.58, fov: 28 },
  // The hero stance turns the head ~0.3 rad toward the sword side: the side camera follows it.
  face_side: { label: 'Side', yaw: Math.PI * 0.5 - 0.3, elev: 1.59, dist: 0.94, targetX: 0, targetY: 1.58, fov: 28 },
  // Low heroic angle (ref 10-combat-bow): the lens sits below the chest looking up past the guard,
  // so the backlit sky vista and ember field fill the frame behind the head and leading shoulder.
  // Pulled back ~10% and aimed a little lower so the gloved fist on the Relic Blade hilt sits
  // inside the frame: hero-to-weapon tension instead of a cropped grip.
  bust: { label: '3/4 Bust', yaw: -0.34, elev: 1.17, dist: 1.79, targetX: 0, targetY: 1.355, fov: 32 },
  full: { label: 'Full Body', yaw: 0.28, elev: 1.08, dist: 3.35, targetX: 0, targetY: 0.90, fov: 34 },
  back: { label: 'Back', yaw: Math.PI - 0.22, elev: 1.12, dist: 3.35, targetX: 0, targetY: 0.92, fov: 34 },
  orbit: { label: 'Auto Orbit', yaw: 0.45, elev: 1.24, dist: 3.65, targetX: 0, targetY: 0.94, fov: 36 },
};

const PRESET_ORDER: HeroCameraPreset[] = ['face', 'face_front', 'face_side', 'bust', 'full', 'back', 'orbit'];
const DEFAULT_LOOK: CameraLook = { yaw: 0.42, elev: 1.42, dist: 4.35, targetX: 0, targetY: 1.02, fov: 36 };

declare global {
  interface Window {
    __HERO_SHOWCASE__?: {
      setClip: (clip: ShowcaseClipId, time?: number) => void;
      setCameraAngle: (angleRad: number, elevation?: number, distance?: number) => void;
      setCameraPreset: (preset: HeroCameraPreset) => void;
      setCameraLook: (angleRad: number, elevation: number, distance: number, targetY?: number, fov?: number) => void;
      setUiVisible: (visible: boolean) => void;
      getRendererInfo: () => { calls: number; triangles: number; geometries: number; textures: number };
      step: (dt: number) => void;
      getClips: () => typeof SHOWCASE_CLIPS;
    };
  }
}

/**
 * Backlit Hyrule portrait light (world space, toward the light): the golden key rakes in from the
 * camera-left side and slightly behind, so the near cheek, crown and leading shoulder catch the sun
 * while one crisp cel terminator crosses the face; the back rim arrives from high behind-left.
 */
const STUDIO_KEY_DIR = new THREE.Vector3(-0.8, 0.56, -0.12).normalize();
const STUDIO_RIM_DIR = new THREE.Vector3(-0.62, 0.72, -0.52).normalize();

const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const clampNum = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Interactive Hero Character & Animation Studio (`?showcase=hero`).
 * Renders Aelion on a mossy Sheikah plinth in a backlit atmospheric Hyrule vista,
 * orbit camera controls, clip switcher, AND deterministic stepping API for 60fps MP4 capture!
 */
export class HeroShowcase {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly ownsRenderer: boolean;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
  private readonly rig = new AelionRig({ detail: 'showcase' });
  private readonly animator: AelionAnimator;
  private studioSun: THREE.DirectionalLight | null = null;
  private stage: HeroStudioStage | null = null;
  private readonly drawSize = new THREE.Vector2();
  /** Studio-only selective HDR bloom: hot sun rim, cyan rune groove and ember cores glow. */
  private readonly composer: EffectComposer;
  private readonly prevToneMapping: THREE.ToneMapping;
  private readonly prevExposure: number;
  private readonly prevAutoReset: boolean;

  private rafId = 0;
  private lastTs = 0;
  private elapsed = 0;
  private clipTime = 0;
  private currentClip: ShowcaseClipId = 'idle';
  private autoCycle = true;
  /** Live (rendered) camera look and the goal it eases toward (UI presets, drag, wheel). */
  private readonly look: CameraLook = { ...HERO_CAMERA_PRESETS.orbit };
  private readonly goal: CameraLook = { ...HERO_CAMERA_PRESETS.orbit };
  private autoOrbit = true;
  private activePreset: HeroCameraPreset | null = 'orbit';
  private manualStepMode = false;
  private dragPointerId: number | null = null;
  private dragLastX = 0;
  private dragLastY = 0;
  private readonly presetButtons = new Map<HeroCameraPreset, HTMLButtonElement>();
  private readonly canvasEl: HTMLCanvasElement;
  private readonly disposers: Array<() => void> = [];

  private readonly overlayEl: HTMLDivElement;
  private readonly clipTitleEl: HTMLDivElement;
  private readonly buttonMap = new Map<ShowcaseClipId, HTMLButtonElement>();
  private readonly onExit?: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    sharedRenderer?: THREE.WebGLRenderer,
    onExit?: () => void,
  ) {
    this.onExit = onExit;
    this.ownsRenderer = !sharedRenderer;
    this.renderer = sharedRenderer ?? createRenderer(canvas);
    this.canvasEl = this.renderer.domElement;
    this.renderer.state.reset();
    this.prevToneMapping = this.renderer.toneMapping;
    this.prevExposure = this.renderer.toneMappingExposure;
    this.prevAutoReset = this.renderer.info.autoReset;
    // The composer's ACES pass tone-maps the HDR buffer (it reads toneMappingExposure); the scene
    // itself renders linear HDR so the hot highlights survive to the bloom threshold.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    // Count every pass of a frame (scene + bloom chain) in getRendererInfo().
    this.renderer.info.autoReset = false;
    this.animator = new AelionAnimator(this.rig);
    this.rig.setStudioShading(true);

    this.buildStudioScene();
    this.overlayEl = this.buildOverlay();
    this.clipTitleEl = this.overlayEl.querySelector('#showcase-clip-title') as HTMLDivElement;

    const multisampling = this.renderer.capabilities.isWebGL2 ? 4 : 0;
    this.composer = new EffectComposer(this.renderer, { frameBufferType: THREE.HalfFloatType, multisampling });
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    const bloom = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.05,
      luminanceSmoothing: 0.12,
      intensity: 0.46,
      radius: 0.56,
    });
    this.composer.addPass(new EffectPass(this.camera, bloom, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC })));

    resizeRenderer(this.renderer, this.camera, 2);
    this.syncComposerSize();
    this.updateCamera();
    this.installPointerControls();
    this.refreshPresetButtons();
    this.installHooks();
  }

  start(): void {
    this.lastTs = performance.now();
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      if (this.manualStepMode) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
      this.lastTs = now;
      this.stepInternal(dt);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private syncComposerSize(): void {
    const canvas = this.canvasEl;
    this.composer.setSize(Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight), false);
  }

  private stepInternal(dt: number): void {
    if (resizeRenderer(this.renderer, this.camera, 2)) this.syncComposerSize();
    this.elapsed += dt;
    this.clipTime += dt;

    if (this.autoCycle) {
      const def = SHOWCASE_CLIPS.find((c) => c.id === this.currentClip) ?? SHOWCASE_CLIPS[0];
      if (this.clipTime >= def.duration) {
        const idx = (SHOWCASE_CLIPS.findIndex((c) => c.id === this.currentClip) + 1) % SHOWCASE_CLIPS.length;
        this.selectClip(SHOWCASE_CLIPS[idx].id, false);
      }
    }
    if (this.autoOrbit) {
      this.goal.yaw = 0.45 + Math.sin(this.elapsed * 0.42) * 0.65;
    }

    this.animator.update(dt, this.elapsed, {
      speed: 0,
      maxSpeed: 8,
      facingAngle: 0,
      isDashing: false,
      dashProgress: 0,
      hurtTimer: this.currentClip === 'hurt' ? 0.35 : 0,
      animState: 'idle',
      attackSequence: 0,
      attackKind: 'slash_left',
      forcedClip: this.currentClip,
      forcedClipTime: this.clipTime,
      portraitPose: this.activePreset === 'bust' ? 1 : 0,
      portraitFocus: this.activePreset?.startsWith('face') ? 1 : 0,
    });

    // Selective HDR: the etched rune grooves burn hot cyan (~2-3 linear) over dim honed steel, so
    // only the groove crosses the bloom threshold and radiates a hazy Sheikah glow.
    const blade = this.rig.bladeMat;
    blade.emissiveIntensity = Math.max(3.2, blade.emissiveIntensity * 3.4) + Math.sin(this.elapsed * 2.3) * 0.16;
    // The bloom pass now supplies the hazy halo; the additive glow sheath stays a faint film.
    this.rig.bladeGlowMat.opacity = Math.max(this.rig.bladeGlowMat.opacity * 0.2, 0.03);

    this.easeCamera(dt);
    this.updateCamera();
    this.camera.updateMatrixWorld();
    this.rig.updateStudioShading(this.camera, STUDIO_KEY_DIR, STUDIO_RIM_DIR);
    if (this.stage) {
      // Deterministic: the stage animates from the stepped clock.
      this.renderer.getDrawingBufferSize(this.drawSize);
      this.stage.update(this.elapsed, this.camera, this.drawSize.y);
    }
    this.renderer.info.reset();
    this.composer.render(dt);
  }

  /** Exponential easing of the live look toward the goal (no-op when they already match). */
  private easeCamera(dt: number): void {
    const k = 1 - Math.exp(-dt * 12);
    const l = this.look;
    const g = this.goal;
    l.yaw += (g.yaw - l.yaw) * k;
    l.elev += (g.elev - l.elev) * k;
    l.dist += (g.dist - l.dist) * k;
    l.targetX += (g.targetX - l.targetX) * k;
    l.targetY += (g.targetY - l.targetY) * k;
    l.fov += (g.fov - l.fov) * k;
  }

  private updateCamera(): void {
    const l = this.look;
    this.camera.position.set(
      l.targetX + Math.sin(l.yaw) * l.dist,
      l.elev,
      Math.cos(l.yaw) * l.dist,
    );
    this.camera.lookAt(l.targetX, l.targetY, 0);
    if (Math.abs(this.camera.fov - l.fov) > 1e-4) {
      this.camera.fov = l.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Jump the camera (live + goal) to a look immediately; used by the deterministic hooks. */
  private snapLook(next: Partial<CameraLook>): void {
    Object.assign(this.goal, next);
    Object.assign(this.look, next);
    this.updateCamera();
  }

  private applyPreset(preset: HeroCameraPreset, instant: boolean): void {
    const p = HERO_CAMERA_PRESETS[preset];
    this.activePreset = preset;
    this.autoOrbit = preset === 'orbit';
    const target: CameraLook = {
      yaw: p.yaw,
      elev: p.elev,
      dist: p.dist,
      targetX: p.targetX,
      targetY: p.targetY,
      fov: p.fov,
    };
    if (instant) {
      this.snapLook(target);
      // Deterministic captures: the per-preset stance lands fully on the next step.
      this.animator.snapPose();
    } else {
      // Take the shortest way round so the camera never spins a full turn between presets.
      target.yaw = this.look.yaw + wrapPi(target.yaw - this.look.yaw);
      Object.assign(this.goal, target);
    }
    this.refreshPresetButtons();
  }

  private stopCameraPreset(): void {
    this.autoOrbit = false;
    this.activePreset = null;
    this.refreshPresetButtons();
  }

  private refreshPresetButtons(): void {
    for (const [id, btn] of this.presetButtons) {
      const on = id === this.activePreset;
      btn.style.borderColor = on ? '#4CE8D6' : 'rgba(232,190,82,0.55)';
      btn.style.background = on ? 'rgba(76,232,214,0.24)' : 'rgba(14,22,28,0.72)';
      btn.style.color = on ? '#E9FFFB' : '#F5EEDB';
    }
  }

  private installPointerControls(): void {
    const canvas = this.canvasEl;
    const prevTouchAction = canvas.style.touchAction;
    canvas.style.touchAction = 'none';

    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.dragPointerId = e.pointerId;
      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // pointer already gone
      }
      this.stopCameraPreset();
    };
    const onMove = (e: PointerEvent) => {
      if (this.dragPointerId !== e.pointerId) return;
      const dx = e.clientX - this.dragLastX;
      const dy = e.clientY - this.dragLastY;
      this.dragLastX = e.clientX;
      this.dragLastY = e.clientY;
      const g = this.goal;
      g.yaw -= dx * 0.008;
      // Vertical drag raises/lowers the camera relative to the look target, scaled by distance
      // so close-ups stay controllable.
      const offset = g.elev - g.targetY + dy * 0.0065 * g.dist;
      g.elev = g.targetY + clampNum(offset, -g.dist * 0.7, g.dist * 0.95);
    };
    const onUp = (e: PointerEvent) => {
      if (this.dragPointerId !== e.pointerId) return;
      this.dragPointerId = null;
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {
        // already released
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      this.stopCameraPreset();
      const g = this.goal;
      const nextDist = clampNum(g.dist * Math.exp(e.deltaY * 0.0012), 0.55, 7.5);
      const scale = nextDist / g.dist;
      g.elev = g.targetY + (g.elev - g.targetY) * scale;
      g.dist = nextDist;
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    this.disposers.push(() => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.style.touchAction = prevTouchAction;
    });
  }

  private selectClip(clip: ShowcaseClipId, stopAuto = true): void {
    this.currentClip = clip;
    this.clipTime = 0;
    if (stopAuto) this.autoCycle = false;
    const def = SHOWCASE_CLIPS.find((c) => c.id === clip);
    if (this.clipTitleEl && def) {
      this.clipTitleEl.textContent = `Aelion · ${def.label}`;
    }
    for (const [id, btn] of this.buttonMap) {
      btn.style.borderColor = id === clip ? '#4CE8D6' : 'rgba(232,190,82,0.35)';
      btn.style.background = id === clip ? 'rgba(76,232,214,0.22)' : 'rgba(18,26,32,0.78)';
    }
  }

  private buildStudioScene(): void {
    // Backlit atmospheric Hyrule studio (ref 10-combat-bow): blue-gold sky dome with layered hazy
    // peaks, god rays, bokeh embers, a mossy Sheikah plinth and a grassy meadow. Showcase only.
    this.scene.background = new THREE.Color('#C9D6CF');
    // Fully fogged before the meadow's far edge so it melts into the hazy horizon hills.
    this.scene.fog = new THREE.Fog(STUDIO_MIST, 11, 29);
    this.stage = new HeroStudioStage();
    this.scene.add(this.stage.group);

    // Backlit portrait rig for BotW cel shading (ref 10-combat-bow):
    // - low cool azure sky / warm grass hemisphere so shadow planes keep their shape;
    // - golden raking KEY from the camera-left side, slightly behind: crown, ear tips, leading
    //   shoulder and near cheek catch the sun, the rest falls into warm-tinted cel shade;
    // - hot golden BACK RIM from the visible sun (plus the shader's sun-side silhouette rim);
    // - soft cool azure fill from camera-right; the blade's cyan bounce lives in the hero shader.
    const hemi = new THREE.HemisphereLight('#C4DCF0', '#8A9050', 0.5);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight('#FFD59A', 2.7);
    sun.position.copy(STUDIO_KEY_DIR).multiplyScalar(8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 22;
    sun.shadow.camera.left = -4;
    sun.shadow.camera.right = 4;
    sun.shadow.camera.top = 4;
    sun.shadow.camera.bottom = -4;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 3;
    this.studioSun = sun;
    this.scene.add(sun);

    const backRim = new THREE.DirectionalLight('#FFB04E', 2.6);
    backRim.position.copy(STUDIO_RIM_DIR).multiplyScalar(8);
    this.scene.add(backRim);
    const skyFill = new THREE.DirectionalLight('#92C2EE', 0.42);
    skyFill.position.set(5.5, 1.6, 3.8);
    this.scene.add(skyFill);

    this.scene.add(this.rig.root);
    this.scene.add(this.animator.bladeTrail.mesh);
  }

  private buildOverlay(): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.id = 'hero-showcase-ui';
    wrap.style.cssText =
      'position:fixed;inset:0;pointer-events:none;font-family:Georgia,serif;color:#F5EEDB;z-index:40;display:flex;flex-direction:column;justify-content:space-between;padding:max(12px,env(safe-area-inset-top)) max(14px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(14px,env(safe-area-inset-left));';

    const topBar = document.createElement('div');
    topBar.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;';

    const title = document.createElement('div');
    title.id = 'showcase-clip-title';
    title.textContent = 'Aelion · Idle & Living Fidget';
    title.style.cssText =
      'background:rgba(16,24,30,0.82);border:1px solid rgba(232,190,82,0.55);padding:8px 14px;border-radius:8px;font-size:clamp(14px,2.4vw,18px);letter-spacing:0.06em;box-shadow:0 4px 18px rgba(0,0,0,0.28);';
    topBar.appendChild(title);

    if (this.onExit) {
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.textContent = 'Return to Game';
      backBtn.style.cssText =
        'pointer-events:auto;cursor:pointer;min-height:44px;background:rgba(20,30,36,0.9);color:#F5EEDB;border:1px solid #E5BC5E;padding:8px 16px;border-radius:8px;font-size:14px;font-family:inherit;';
      backBtn.onclick = () => this.onExit?.();
      topBar.appendChild(backBtn);
    }

    const bar = document.createElement('div');
    bar.style.cssText =
      'display:flex;flex-wrap:wrap;gap:6px;justify-content:center;pointer-events:auto;max-width:min(960px,100%);margin:0 auto;max-height:32dvh;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:2px;';
    for (const c of SHOWCASE_CLIPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = c.label;
      btn.style.cssText =
        'cursor:pointer;min-height:34px;background:rgba(18,26,32,0.82);color:#F5EEDB;border:1px solid rgba(232,190,82,0.35);padding:5px 10px;border-radius:6px;font-size:12px;font-family:system-ui,sans-serif;';
      btn.onclick = () => this.selectClip(c.id, true);
      this.buttonMap.set(c.id, btn);
      bar.appendChild(btn);
    }

    // Camera preset pills: compact dark translucent, gold borders, cyan when active.
    const presetBar = document.createElement('div');
    presetBar.id = 'showcase-camera-presets';
    presetBar.style.cssText =
      'display:flex;flex-wrap:nowrap;overflow-x:auto;max-width:100%;gap:6px;justify-content:safe center;pointer-events:auto;align-self:center;padding:5px 8px;border-radius:999px;background:rgba(10,16,22,0.72);border:1px solid rgba(232,190,82,0.28);-webkit-overflow-scrolling:touch;';
    for (const id of PRESET_ORDER) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = HERO_CAMERA_PRESETS[id].label;
      btn.dataset.preset = id;
      btn.style.cssText =
        'pointer-events:auto;cursor:pointer;white-space:nowrap;min-height:32px;color:#F5EEDB;background:rgba(14,22,28,0.84);border:1px solid rgba(232,190,82,0.55);padding:4px 12px;border-radius:999px;font-size:12px;letter-spacing:0.04em;font-family:system-ui,sans-serif;transition:background 0.15s,border-color 0.15s;';
      btn.onclick = () => this.applyPreset(id, false);
      this.presetButtons.set(id, btn);
      presetBar.appendChild(btn);
    }

    const topWrap = document.createElement('div');
    topWrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;';
    topWrap.appendChild(topBar);
    topWrap.appendChild(presetBar);

    wrap.appendChild(topWrap);
    wrap.appendChild(bar);
    document.body.appendChild(wrap);
    return wrap;
  }

  private installHooks(): void {
    window.__HERO_SHOWCASE__ = {
      setClip: (clip: ShowcaseClipId, time = 0) => {
        this.manualStepMode = true;
        this.autoCycle = false;
        this.selectClip(clip, true);
        this.stopCameraPreset();
        this.clipTime = time;
        this.stepInternal(1 / 60);
      },
      // Backwards compatible: resets targetY to 1.02 and fov to 36.
      setCameraAngle: (angleRad: number, elevation = 1.42, distance = 4.35) => {
        this.stopCameraPreset();
        this.snapLook({
          yaw: angleRad,
          elev: elevation,
          dist: distance,
          targetX: 0,
          targetY: DEFAULT_LOOK.targetY,
          fov: DEFAULT_LOOK.fov,
        });
      },
      setCameraPreset: (preset: HeroCameraPreset) => {
        if (!HERO_CAMERA_PRESETS[preset]) throw new Error(`Unknown hero camera preset: ${preset}`);
        this.applyPreset(preset, true);
      },
      setCameraLook: (
        angleRad: number,
        elevation: number,
        distance: number,
        targetY = DEFAULT_LOOK.targetY,
        fov = DEFAULT_LOOK.fov,
      ) => {
        this.stopCameraPreset();
        this.snapLook({ yaw: angleRad, elev: elevation, dist: distance, targetX: 0, targetY, fov });
      },
      setUiVisible: (visible: boolean) => {
        this.overlayEl.style.display = visible ? 'flex' : 'none';
      },
      getRendererInfo: () => {
        const info = this.renderer.info;
        return {
          calls: info.render.calls,
          triangles: info.render.triangles,
          geometries: info.memory.geometries,
          textures: info.memory.textures,
        };
      },
      step: (dt: number) => {
        this.manualStepMode = true;
        this.stepInternal(dt);
      },
      getClips: () => SHOWCASE_CLIPS,
    };
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    for (const off of this.disposers) off();
    this.disposers.length = 0;
    this.dragPointerId = null;
    this.presetButtons.clear();
    this.overlayEl.remove();
    this.stage?.dispose();
    this.stage = null;
    this.studioSun?.shadow.map?.dispose();
    this.animator.dispose();
    this.rig.dispose();
    // Disposes every pass, its render targets and the bloom mip chain.
    this.composer.dispose();
    this.renderer.setRenderTarget(null);
    this.renderer.toneMapping = this.prevToneMapping;
    this.renderer.toneMappingExposure = this.prevExposure;
    this.renderer.info.autoReset = this.prevAutoReset;
    this.renderer.info.reset();
    this.renderer.state.reset();
    if (this.ownsRenderer) this.renderer.dispose();
    window.__HERO_SHOWCASE__ = undefined;
  }
}
