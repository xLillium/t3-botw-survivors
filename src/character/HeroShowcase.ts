import * as THREE from 'three';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { createBotwToonMaterial } from '../utils/toonMaterial';
import { AelionAnimator, type ShowcaseClipId } from './AelionAnimator';
import { AelionRig } from './AelionRig';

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
  face_side: { label: 'Side', yaw: Math.PI * 0.5, elev: 1.59, dist: 0.94, targetX: 0, targetY: 1.58, fov: 28 },
  bust: { label: '3/4 Bust', yaw: -0.34, elev: 1.40, dist: 1.62, targetX: 0, targetY: 1.36, fov: 32 },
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

const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const clampNum = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * Interactive Hero Character & Animation Studio (`?showcase=hero`).
 * Renders Aelion on a sunlit BotW ancient stone dais with studio-meadow lighting,
 * orbit camera controls, clip switcher, AND deterministic stepping API for 60fps MP4 capture!
 */
export class HeroShowcase {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly ownsRenderer: boolean;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.1, 80);
  private readonly rig = new AelionRig();
  private readonly animator: AelionAnimator;
  private studioSun: THREE.DirectionalLight | null = null;
  private readonly studioMeshes: THREE.Mesh[] = [];
  private motes: THREE.Points | null = null;
  private moteTexture: THREE.Texture | null = null;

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
    this.renderer.toneMappingExposure = 1.08;
    this.animator = new AelionAnimator(this.rig);

    this.buildStudioScene();
    this.overlayEl = this.buildOverlay();
    this.clipTitleEl = this.overlayEl.querySelector('#showcase-clip-title') as HTMLDivElement;

    resizeRenderer(this.renderer, this.camera, 2);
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

  private stepInternal(dt: number): void {
    resizeRenderer(this.renderer, this.camera, 2);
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
    });

    if (this.motes) {
      // Slow drifting golden motes (deterministic: driven by the stepped clock).
      this.motes.rotation.y = this.elapsed * 0.045;
      this.motes.position.y = Math.sin(this.elapsed * 0.35) * 0.06;
    }

    this.easeCamera(dt);
    this.updateCamera();
    this.renderer.render(this.scene, this.camera);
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
    // Warm sunlit atmosphere: hazy cerulean zenith, golden mist at the horizon, a soft sun glow
    // behind the hero and a band of painterly cumulus (refs 10-combat-bow / 01-vista).
    this.scene.background = new THREE.Color('#BFD3D6');
    this.scene.fog = new THREE.Fog('#D9CFAE', 14, 44);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color('#3F86C2') },
        uMid: { value: new THREE.Color('#7FB3D3') },
        uHorizon: { value: new THREE.Color('#E2C98E') },
        uSun: { value: new THREE.Color('#FFD488') },
        uSunDir: { value: new THREE.Vector3(0.35, 0.16, -1).normalize() },
        uCloud: { value: new THREE.Color('#FFF6E4') },
        uCloudShade: { value: new THREE.Color('#B9B6B0') },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith, uMid, uHorizon, uSun, uSunDir, uCloud, uCloudShade;
        varying vec3 vDir;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
        }
        float fbm(vec2 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
          return v;
        }
        void main() {
          vec3 d = normalize(vDir);
          float h = clamp(d.y, -1.0, 1.0);
          vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.22, h));
          col = mix(col, uZenith, smoothstep(0.18, 0.75, h));
          // Ground-side haze below the horizon.
          col = mix(col, uHorizon * 0.92, smoothstep(0.0, -0.25, h));
          // Soft painterly cumulus banks just above the horizon.
          vec2 cp = vec2(atan(d.x, d.z) * 3.2, h * 9.0);
          float c = fbm(cp + vec2(0.0, 1.7)) * smoothstep(0.42, 0.06, h) * smoothstep(-0.02, 0.07, h);
          float cloud = smoothstep(0.42, 0.62, c);
          float shade = smoothstep(0.62, 0.42, fbm(cp * 1.7 + 4.0));
          col = mix(col, mix(uCloud, uCloudShade, shade * 0.55), cloud * 0.85);
          // Warm sun glow and wide golden bloom behind the hero.
          float s = max(0.0, dot(d, uSunDir));
          col += uSun * (pow(s, 48.0) * 0.9 + pow(s, 6.0) * 0.28);
          gl_FragColor = vec4(col * 0.86, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(60, 32, 16), skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;
    this.scene.add(sky);
    this.studioMeshes.push(sky);

    // Studio portrait rig for BotW cel shading: balanced cool sky/grass hemisphere fill, a crisp
    // warm side-key sun from viewer's upper-left (-x) so the warm orange-ochre cel terminator cuts
    // across the nose & cheek in 3/4 portraits, plus a golden back-rim that haloes hair and cloth.
    const hemi = new THREE.HemisphereLight('#D8E8F2', '#7E9450', 0.82);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight('#FFE9B8', 2.55);
    sun.position.set(-6.2, 4.4, 2.2);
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

    const rimFill = new THREE.DirectionalLight('#C8EEFF', 0.42);
    rimFill.position.set(5.2, 3.8, -4.6);
    this.scene.add(rimFill);
    const goldenRim = new THREE.DirectionalLight('#FFC978', 1.05);
    goldenRim.position.set(2.4, 3.2, -6.0);
    this.scene.add(goldenRim);

    // Floating golden motes drifting in the warm air around the dais.
    const moteCount = 90;
    const motePos = new Float32Array(moteCount * 3);
    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < moteCount; i++) {
      const r = 0.55 + Math.sqrt(rand()) * 2.6;
      const a = rand() * Math.PI * 2;
      motePos[i * 3] = Math.cos(a) * r;
      motePos[i * 3 + 1] = 0.2 + rand() * 2.1;
      motePos[i * 3 + 2] = Math.sin(a) * r;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    const moteCanvas = document.createElement('canvas');
    moteCanvas.width = moteCanvas.height = 64;
    const mctx = moteCanvas.getContext('2d')!;
    const glow = mctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    glow.addColorStop(0, 'rgba(255,248,220,1)');
    glow.addColorStop(0.25, 'rgba(255,214,130,0.85)');
    glow.addColorStop(1, 'rgba(255,190,90,0)');
    mctx.fillStyle = glow;
    mctx.fillRect(0, 0, 64, 64);
    this.moteTexture = new THREE.CanvasTexture(moteCanvas);
    this.moteTexture.colorSpace = THREE.SRGBColorSpace;
    this.motes = new THREE.Points(moteGeo, new THREE.PointsMaterial({
      size: 0.045,
      map: this.moteTexture,
      color: '#FFB24E',
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
      fog: false,
    }));
    this.motes.frustumCulled = false;
    this.scene.add(this.motes);

    // Sculpted ancient limestone pedestal ringed by emerald grass meadow
    const stoneMat = createBotwToonMaterial({
      color: '#CBBF9F',
      rimColor: '#FFF6D6',
      rimStrength: 0.22,
      shadowTint: '#7A6A8A',
      shadowTintStrength: 0.35,
    });
    const runeMat = createBotwToonMaterial({
      color: '#5DF7E8',
      emissive: '#38E8D8',
      emissiveIntensity: 0.75,
    });
    const grassMat = createBotwToonMaterial({
      color: '#86A84A',
      rimColor: '#E8F7A6',
      rimStrength: 0.18,
      shadowTint: '#4E6A5A',
      shadowTintStrength: 0.4,
    });

    const dais = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 2.05, 0.28, 32), stoneMat);
    dais.position.y = -0.14;
    dais.receiveShadow = true;
    this.scene.add(dais);

    const runeRing = new THREE.Mesh(new THREE.RingGeometry(1.42, 1.54, 48), runeMat);
    runeRing.rotation.x = -Math.PI * 0.5;
    runeRing.position.y = 0.008;
    this.scene.add(runeRing);

    const meadow = new THREE.Mesh(new THREE.CircleGeometry(28, 48), grassMat);
    meadow.rotation.x = -Math.PI * 0.5;
    meadow.position.y = -0.28;
    meadow.receiveShadow = true;
    this.scene.add(meadow);

    this.studioMeshes.push(dais, runeRing, meadow);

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
    for (const m of this.studioMeshes) {
      m.geometry.dispose();
      if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
      else m.material.dispose();
    }
    this.studioMeshes.length = 0;
    if (this.motes) {
      this.motes.geometry.dispose();
      (this.motes.material as THREE.Material).dispose();
      this.motes = null;
    }
    this.moteTexture?.dispose();
    this.moteTexture = null;
    this.studioSun?.shadow.map?.dispose();
    this.animator.dispose();
    this.rig.dispose();
    if (this.ownsRenderer) this.renderer.dispose();
    window.__HERO_SHOWCASE__ = undefined;
  }
}
