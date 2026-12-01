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

declare global {
  interface Window {
    __HERO_SHOWCASE__?: {
      setClip: (clip: ShowcaseClipId, time?: number) => void;
      setCameraAngle: (angleRad: number, elevation?: number, distance?: number) => void;
      step: (dt: number) => void;
      getClips: () => typeof SHOWCASE_CLIPS;
    };
  }
}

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

  private rafId = 0;
  private lastTs = 0;
  private elapsed = 0;
  private clipTime = 0;
  private currentClip: ShowcaseClipId = 'idle';
  private autoCycle = true;
  private cameraYaw = 0.42;
  private cameraElevation = 1.42;
  private cameraDistance = 4.35;
  private manualStepMode = false;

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
    this.renderer.toneMappingExposure = 1.08;
    this.animator = new AelionAnimator(this.rig);

    this.buildStudioScene();
    this.overlayEl = this.buildOverlay();
    this.clipTitleEl = this.overlayEl.querySelector('#showcase-clip-title') as HTMLDivElement;

    resizeRenderer(this.renderer, this.camera, 2);
    this.updateCamera();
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
      this.cameraYaw = 0.45 + Math.sin(this.elapsed * 0.42) * 0.65;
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

    this.updateCamera();
    this.renderer.render(this.scene, this.camera);
  }

  private updateCamera(): void {
    const targetY = 1.02;
    this.camera.position.set(
      Math.sin(this.cameraYaw) * this.cameraDistance,
      this.cameraElevation,
      Math.cos(this.cameraYaw) * this.cameraDistance,
    );
    this.camera.lookAt(0, targetY, 0);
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
    // Sunlit BotW cerulean sky backdrop
    this.scene.background = new THREE.Color('#77B9E8');
    this.scene.fog = new THREE.Fog('#A8D8F0', 12, 34);

    // Warm golden sunlight + soft sky/grass hemisphere bounce
    const hemi = new THREE.HemisphereLight('#EBF8FF', '#6EA346', 1.55);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight('#FFF1C9', 2.25);
    sun.position.set(4.5, 8.5, 5.5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 22;
    sun.shadow.camera.left = -4;
    sun.shadow.camera.right = 4;
    sun.shadow.camera.top = 4;
    sun.shadow.camera.bottom = -4;
    sun.shadow.bias = -0.0005;
    this.studioSun = sun;
    this.scene.add(sun);

    const rimFill = new THREE.DirectionalLight('#9CEEFF', 0.65);
    rimFill.position.set(-5, 3.5, -5);
    this.scene.add(rimFill);

    // Sculpted ancient limestone pedestal ringed by emerald grass meadow
    const stoneMat = createBotwToonMaterial({ color: '#C8BFA8', rimColor: '#FFF6D6', rimStrength: 0.22 });
    const runeMat = createBotwToonMaterial({
      color: '#5DF7E8',
      emissive: '#38E8D8',
      emissiveIntensity: 0.75,
    });
    const grassMat = createBotwToonMaterial({ color: '#6AA742', rimColor: '#E8F7A6', rimStrength: 0.18 });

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
      'position:fixed;inset:0;pointer-events:none;font-family:Georgia,serif;color:#F5EEDB;z-index:40;display:flex;flex-direction:column;justify-content:space-between;padding:18px 22px;';

    const topBar = document.createElement('div');
    topBar.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:12px;';

    const title = document.createElement('div');
    title.id = 'showcase-clip-title';
    title.textContent = 'Aelion · Idle & Living Fidget';
    title.style.cssText =
      'background:rgba(16,24,30,0.78);border:1px solid rgba(232,190,82,0.55);padding:8px 18px;border-radius:8px;font-size:18px;letter-spacing:0.06em;box-shadow:0 4px 18px rgba(0,0,0,0.28);';
    topBar.appendChild(title);

    if (this.onExit) {
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.textContent = 'Return to Game';
      backBtn.style.cssText =
        'pointer-events:auto;cursor:pointer;background:rgba(20,30,36,0.86);color:#F5EEDB;border:1px solid #E5BC5E;padding:8px 16px;border-radius:8px;font-size:14px;font-family:inherit;';
      backBtn.onclick = () => this.onExit?.();
      topBar.appendChild(backBtn);
    }

    const bar = document.createElement('div');
    bar.style.cssText =
      'display:flex;flex-wrap:wrap;gap:6px;justify-content:center;pointer-events:auto;max-width:960px;margin:0 auto;';
    for (const c of SHOWCASE_CLIPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = c.label;
      btn.style.cssText =
        'cursor:pointer;background:rgba(18,26,32,0.78);color:#F5EEDB;border:1px solid rgba(232,190,82,0.35);padding:5px 10px;border-radius:6px;font-size:12px;font-family:system-ui,sans-serif;';
      btn.onclick = () => this.selectClip(c.id, true);
      this.buttonMap.set(c.id, btn);
      bar.appendChild(btn);
    }

    wrap.appendChild(topBar);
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
        this.clipTime = time;
        this.stepInternal(1 / 60);
      },
      setCameraAngle: (angleRad: number, elevation = 1.42, distance = 4.35) => {
        this.cameraYaw = angleRad;
        this.cameraElevation = elevation;
        this.cameraDistance = distance;
        this.updateCamera();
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
    this.overlayEl.remove();
    for (const m of this.studioMeshes) {
      m.geometry.dispose();
      if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
      else m.material.dispose();
    }
    this.studioMeshes.length = 0;
    this.studioSun?.shadow.map?.dispose();
    this.animator.dispose();
    this.rig.dispose();
    if (this.ownsRenderer) this.renderer.dispose();
    window.__HERO_SHOWCASE__ = undefined;
  }
}
