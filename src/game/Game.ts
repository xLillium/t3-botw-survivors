import * as THREE from 'three';
import { SoundEngine } from '../audio/SoundEngine';
import { AelionAnimator, type HeroMotionInput } from '../character/AelionAnimator';
import { AelionRig } from '../character/AelionRig';
import { HeroCameraRig } from '../core/CameraRig';
import { InputController } from '../core/InputController';
import { MobilePwa, type MobileEnvState } from '../core/MobilePwa';
import { PostPipeline, type GraphicsQuality } from '../core/PostPipeline';
import { setGlobalClimaxRim } from '../utils/toonMaterial';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { GameplayEngine } from '../gameplay/GameplayEngine';
import { MetaStore } from '../meta/MetaStore';
import { ZERO_META_BONUSES, type MetaSnapshot, type MetaUpgradeId } from '../meta/types';
import { getTerrainHeight, type EnemySnapshot, type InputIntent, type WeaponId, type WorldSnapshot } from '../types/contracts';
import { GameUI } from '../ui/GameUI';
import { makeDepthUniforms } from '../vfx/DepthShared';
import { VfxSystem } from '../vfx/VfxSystem';
import { BotwWorld } from '../world/BotwWorld';
import { EnemyVisualPool } from '../world/EnemyVisualPool';
import { PickupVisualPool } from '../world/PickupVisualPool';
import { WorldWind, type WorldWindState } from '../world/WorldWind';

export interface GameOptions {
  renderer?: THREE.WebGLRenderer;
  onOpenHeroShowcase?: () => void;
}

declare global {
  interface Window {
    __WILDSONG_DEBUG__?: {
      getSnapshot: () => WorldSnapshot;
      setQuality: (quality: GraphicsQuality) => void;
      setBloomEnabled: (enabled: boolean) => void;
      setDepthPassEnabled: (enabled: boolean) => void;
      forceState: (state: 'title' | 'playing' | 'levelup' | 'boss' | 'victory' | 'gameover') => WorldSnapshot;
      forceVfxShowcase: (evolved?: boolean) => WorldSnapshot;
      forceWeaponTest: (
        weaponId: WeaponId,
        level: number,
        evolved?: boolean,
        options?: {
          enemyCount?: number;
          withStalker?: boolean;
          withElite?: boolean;
          withPots?: boolean;
          bannerText?: string;
        },
      ) => WorldSnapshot;
      forceWeaponLevelUp: (weaponId: WeaponId, currentLevel: number, readyForEvolution?: boolean) => WorldSnapshot;
      spawnTestEnemyOrbs: (count?: number) => void;
      stepManual: (dt: number, input?: Partial<InputIntent>) => WorldSnapshot;
      chooseUpgradeIndex: (index: number) => boolean;
      setManualMode: (enabled: boolean) => void;
      getMeta?: () => MetaSnapshot;
      openModal?: (modal: 'shrine' | 'codex' | null) => void;
      triggerWindGust?: () => void;
      getWindState?: () => WorldWindState;
      getHeartbeatPulse?: () => number;
    };
  }
}

function shortestAngleLerp(current: number, target: number, alpha: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly ownsRenderer: boolean;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.2, 260);
  private explicitSeed: number | null = null;
  private activeSeed = 0x57494c44;
  private qualityLevel: GraphicsQuality = 'high';
  private readonly depthUniforms = makeDepthUniforms();
  private bloomEnabled = true;
  private depthPassEnabled = true;
  private postPipeline: PostPipeline;
  private readonly previousAutoClear: boolean;
  private readonly previousAutoReset: boolean;
  private climax = 0;
  private readonly motion: HeroMotionInput = {
    speed: 0, maxSpeed: 6.2, facingAngle: 0, isDashing: false, dashProgress: 0,
    hurtTimer: 0, animState: 'idle', attackSequence: 0, attackKind: 'slash_left',
  };
  private smoothedFps = 60;
  private lastPerfTime = 0;
  private readonly perfTiming = {
    simMs: 0,
    heroMs: 0,
    worldMs: 0,
    enemyMs: 0,
    pickupMs: 0,
    vfxMs: 0,
    soundMs: 0,
    uiMs: 0,
    resizeMs: 0,
    renderCpuMs: 0,
    diagMs: 0,
    totalCpuMs: 0,
  };
  private readonly tmpHeroFeet = new THREE.Vector3();
  private readonly tmpHeroHead = new THREE.Vector3();
  private readonly tmpOpticalPos = new THREE.Vector3();
  private readonly tmpFootPos = new THREE.Vector3();

  private readonly engine = new GameplayEngine(0x57494c44);
  private readonly meta = new MetaStore();
  private runActive = false;
  private readonly wind = new WorldWind(0x57494c44);
  private readonly world: BotwWorld;
  private readonly enemyPool: EnemyVisualPool;
  private readonly pooledBossRoots: THREE.Object3D[];
  private readonly pickupPool: PickupVisualPool;
  private readonly vfx: VfxSystem;
  private readonly heroRig = new AelionRig();
  private readonly heroAnimator: AelionAnimator;
  private readonly cameraRig: HeroCameraRig;
  private readonly sound = new SoundEngine();
  private readonly mobilePwa = new MobilePwa();
  private readonly ui: GameUI;
  private readonly input: InputController;
  private unsubscribeMobilePwa: (() => void) | null = null;
  private pausedByRotateGate = false;

  private readonly loop = new Loop(
    (delta, elapsed) => this.update(delta, elapsed),
    () => this.render(),
  );

  private static readonly EMPTY_EVENTS: WorldSnapshot['events'] = [];
  private readonly moveVec = new THREE.Vector2();
  private readonly inputIntent: InputIntent = { moveX: 0, moveZ: 0, dashPressed: false };
  private readonly seenEliteIds = new Set<number>();
  private focusEliteId = -1;
  private focusEliteTimer = 0;
  private wasDashing = false;
  private lowHealthIntensity = 0;
  private nearDeathArmed = true;
  private lastVisualEventsRef: WorldSnapshot['events'] | null = null;

  private frame = 0;
  private wallElapsed = 0;
  private smoothFacing = 0;
  private snapshot: WorldSnapshot;
  private pausedForScreenshot = false;
  private reducedMotion = false;
  private manualMode = false;
  private cssWidth = 1;
  private cssHeight = 1;
  private sizeDirty = false;
  private sizeObserver?: ResizeObserver;
  private dprQuery?: MediaQueryList;
  private compactMobile = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    options: GameOptions = {},
  ) {
    this.ownsRenderer = !options.renderer;
    this.renderer = options.renderer ?? createRenderer(canvas);
    this.previousAutoClear = this.renderer.autoClear;
    this.previousAutoReset = this.renderer.info.autoReset;
    this.renderer.info.autoReset = false;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    try {
      if (localStorage.getItem('wildsong:quality') === 'low') this.qualityLevel = 'low';
    } catch { /* Storage can be unavailable in private browsing. */ }
    this.readCanvasSize();
    this.compactMobile = this.mobilePwa.getState().isMobile;
    resizeRenderer(this.renderer, this.camera, this.computeMaxDpr());
    if (typeof ResizeObserver !== 'undefined') {
      this.sizeObserver = new ResizeObserver(([entry]) => {
        this.cacheCanvasSize(entry.contentRect.width, entry.contentRect.height);
      });
      this.sizeObserver.observe(canvas);
    } else {
      window.addEventListener('resize', this.readCanvasSize);
    }
    this.watchDpr();
    this.sizeDirty = false;
    this.postPipeline = new PostPipeline(this.renderer, this.scene, this.camera, this.qualityLevel, this.depthUniforms);

    const stick = this.getElement('#touch-stick');
    const knob = this.getElement('#touch-knob');
    const dashButton = this.getElement('#dash-button');
    const moveZone = document.querySelector<HTMLElement>('#touch-move-zone');
    this.input = new InputController(stick, knob, dashButton, moveZone);
    this.mobilePwa.registerServiceWorker();

    // Build sunlit BotW plateau world, pooled enemies, pickups, VFX, and Hero Aelion
    this.world = new BotwWorld(this.scene);
    this.world.setSeed(this.activeSeed);
    this.world.setQuality(this.effectiveWorldQuality());
    this.enemyPool = new EnemyVisualPool(this.scene);
    this.enemyPool.setLowQuality(this.qualityLevel === 'low');
    this.pickupPool = new PickupVisualPool(this.scene);
    this.pickupPool.setQuality(this.qualityLevel);
    this.vfx = new VfxSystem(this.scene, this.depthUniforms);
    this.vfx.setSeed(this.activeSeed);
    this.vfx.setQuality(this.qualityLevel);
    this.sound.setSeed(this.activeSeed);
    this.sound.setLowQuality(this.qualityLevel === 'low');
    this.vfx.setOpticalCallback((kind, worldX, worldZ, strength, angle) => {
      if (this.reducedMotion) return;
      if (kind === 'crit') {
        this.postPipeline.triggerImpactFlash(strength * 0.55);
        this.postPipeline.pulseBloom(strength * 0.09, 0.14);
        return;
      }
      this.camera.updateMatrixWorld();
      const y = getTerrainHeight(worldX, worldZ) + 0.85;
      this.tmpOpticalPos.set(worldX, y, worldZ).project(this.camera);
      const inFront = this.tmpOpticalPos.z >= -1 && this.tmpOpticalPos.z <= 1;
      const sx = this.tmpOpticalPos.x * 0.5 + 0.5;
      const sy = this.tmpOpticalPos.y * 0.5 + 0.5;

      switch (kind) {
        case 'heat_haze':
          if (inFront) this.postPipeline.triggerHeatHaze(sx, sy, strength, 0.95);
          break;
        case 'bubble_lens':
          if (inFront) this.postPipeline.triggerBubbleLens(sx, sy, 0.28, strength, 0.46);
          break;
        case 'tempest_slash':
          if (inFront) this.postPipeline.triggerImpactFrame(sx, sy, 1, angle ?? -0.45, Math.min(0.65, strength * 0.72), 0.055);
          this.postPipeline.pulseBloom(strength * 0.14, 0.16);
          break;
        case 'boss_slam':
          if (inFront) {
            this.postPipeline.triggerShockwave(sx, sy, strength);
            this.postPipeline.triggerHeatHaze(sx, sy, strength * 0.92, 1.05);
            this.postPipeline.triggerImpactFrame(sx, sy, 2, 0, Math.min(0.68, strength * 0.72), 0.065);
          }
          this.postPipeline.triggerImpactFlash(strength * 0.65);
          this.postPipeline.pulseBloom(0.18, 0.24);
          break;
        case 'shrine':
          if (inFront) {
            this.postPipeline.triggerShockwave(sx, sy, strength);
            this.postPipeline.triggerBubbleLens(sx, sy, 0.34, strength * 0.85, 0.52);
            this.postPipeline.triggerImpactFrame(sx, sy, 0, 0, Math.min(0.62, strength * 0.68), 0.065);
          }
          this.postPipeline.triggerImpactFlash(strength * 0.55);
          this.postPipeline.pulseBloom(0.16, 0.24);
          break;
        case 'evolution':
          if (inFront) {
            this.postPipeline.triggerShockwave(sx, sy, strength);
            this.postPipeline.triggerImpactFrame(sx, sy, 0, 0, Math.min(0.68, strength * 0.72), 0.07);
          }
          this.postPipeline.triggerImpactFlash(strength * 0.6);
          this.postPipeline.pulseBloom(0.18, 0.28);
          break;
        default:
          if (inFront) this.postPipeline.triggerShockwave(sx, sy, strength);
          this.postPipeline.triggerImpactFlash(strength * 0.6);
          this.postPipeline.pulseBloom(strength * 0.12, 0.18);
          break;
      }
    });

    this.heroAnimator = new AelionAnimator(this.heroRig);
    this.heroAnimator.setSeed(this.activeSeed);
    this.vfx.setHeroSockets(
      {
        handL: this.heroRig.bones.handL,
        handR: this.heroRig.bones.handR,
        swordTip: this.heroRig.bones.swordTipMarker,
        compass: this.heroRig.bones.compassPivot,
      },
      {
        onWindImpulse: (strength, inward) => this.heroAnimator.triggerWindImpulse(strength, inward),
        onCastRim: (hexColor, intensity, duration) => this.heroAnimator.triggerCastRimFlash(hexColor, intensity, duration),
      },
    );
    this.scene.add(this.heroRig.root);
    this.scene.add(this.heroAnimator.bladeTrail.mesh);
    this.postPipeline.setDepthExclusions([
      this.vfx.root, this.heroAnimator.bladeTrail.mesh, ...this.world.getDepthPrepassExclusions(),
    ]);

    this.cameraRig = new HeroCameraRig(this.camera);
    this.engine.setViewAspect(this.camera.aspect);

    const uiRoot = this.getElement('#ui-root');
    this.ui = new GameUI(uiRoot, {
      onStartRun: () => {
        this.sound.unlock();
        this.startNewRun();
      },
      onRestartRun: () => {
        this.sound.unlock();
        this.startNewRun();
      },
      onChooseUpgrade: (choiceId) => {
        this.sound.unlock();
        this.engine.chooseUpgrade(choiceId);
        this.snapshot = this.engine.getLiveSnapshot();
        this.processMetaProgress(this.snapshot);
        this.ui.update(this.snapshot);
      },
      onTogglePause: () => {
        this.sound.unlock();
        this.pausedByRotateGate = false;
        const isPaused = this.snapshot.phase === 'paused';
        this.engine.setPaused(!isPaused);
        this.snapshot = this.engine.getLiveSnapshot();
        this.mobilePwa.setActiveGameplay(this.snapshot.phase === 'playing');
        this.ui.update(this.snapshot);
      },
      onContinueEndless: () => {
        this.sound.unlock();
        this.ui.setRunReward(null);
        this.runActive = this.explicitSeed === null;
        this.engine.continueEndless();
        this.snapshot = this.engine.getLiveSnapshot();
        this.ui.update(this.snapshot);
      },
      onToggleQuality: () => this.setQuality(this.qualityLevel === 'high' ? 'low' : 'high'),
      onToggleMute: () => {
        this.sound.unlock();
        const nextMuted = !this.sound.isMuted();
        this.sound.setMuted(nextMuted);
        return nextMuted;
      },
      onBuyMetaUpgrade: (id: MetaUpgradeId) => {
        this.sound.unlock();
        const ok = this.meta.buyUpgrade(id);
        if (ok) {
          this.syncMetaBonuses();
          this.ui.setMetaSnapshot(this.meta.getSnapshot());
        }
        return ok;
      },
      onResetMetaUpgrades: () => {
        this.sound.unlock();
        const refunded = this.meta.resetUpgrades();
        if (refunded > 0) {
          this.syncMetaBonuses();
          this.ui.setMetaSnapshot(this.meta.getSnapshot());
        }
      },
      onOpenHeroShowcase: options.onOpenHeroShowcase,
      onUiSound: (kind) => this.sound.playUi(kind),
      onRequestInstall: () => {
        this.sound.unlock();
        void this.mobilePwa.requestInstall().then((outcome) => {
          if (outcome === 'ios-guide') this.ui.openInstallGuide();
        });
      },
      onToggleFullscreen: () => {
        this.sound.unlock();
        void this.mobilePwa.toggleFullscreen();
      },
      onDismissInstall: () => {
        this.mobilePwa.dismissInstall();
      },
      onDismissRotatePrompt: () => {
        this.mobilePwa.dismissRotatePrompt();
        this.resumeIfPausedByRotateGate();
      },
    });
    this.syncMetaBonuses();
    this.ui.setMetaSnapshot(this.meta.getSnapshot());
    this.ui.setQuality(this.qualityLevel);
    this.ui.setMuted(this.sound.isMuted());
    this.ui.setMobileState(this.mobilePwa.getState());
    this.unsubscribeMobilePwa = this.mobilePwa.onStateChange((state) => this.handleMobileStateChange(state));
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    // Initial title-screen snapshot with Aelion standing heroically on the sunlit Sun Dial plaza!
    this.snapshot = this.engine.getLiveSnapshot();
    this.world.syncObstacles(this.snapshot.obstacles);
    this.syncVisuals(1 / 60, this.snapshot);
    this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z, this.snapshot.phase === 'title');

    // The enemy pool attaches its preallocated boss rigs only on first use.
    const boss: EnemySnapshot = {
      id: -1, kind: 'warden', x: 0, z: 0, vx: 0, vz: 0, facingAngle: 0,
      radius: 1, hp: 1, maxHp: 1, isElite: false, isBoss: true, hitFlash: 0, walkPhase: 0,
      telegraphKind: 'none', telegraphProgress: 0, telegraphTargetX: 0, telegraphTargetZ: 0, telegraphRadius: 0,
    };
    const childCount = this.enemyPool.root.children.length;
    this.enemyPool.update(0, [boss, { ...boss, id: -2, kind: 'stalker' }], []);
    this.enemyPool.reset();
    this.pooledBossRoots = this.enemyPool.root.children.slice(childCount);
    this.enemyPool.root.remove(...this.pooledBossRoots);
    this.warmShaders();
    this.renderer.info.reset();
    this.postPipeline.render();
    this.installTestHooks();
    this.publishDiagnostics();
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.loop.stop();
    this.sizeObserver?.disconnect();
    this.dprQuery?.removeEventListener('change', this.watchDpr);
    window.removeEventListener('resize', this.readCanvasSize);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.unsubscribeMobilePwa?.();
    this.unsubscribeMobilePwa = null;
    this.mobilePwa.dispose();
    this.input.dispose();
    this.ui.dispose();
    this.sound.dispose();
    this.heroAnimator.dispose();
    this.heroRig.dispose();
    this.vfx.dispose();
    this.pickupPool.dispose();
    this.enemyPool.dispose();
    this.world.dispose();
    this.postPipeline.dispose();
    this.renderer.setRenderTarget(null);
    this.renderer.autoClear = this.previousAutoClear;
    this.renderer.info.autoReset = this.previousAutoReset;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    setGlobalClimaxRim(0);
    delete document.documentElement.dataset.wsReducedMotion;
    if (this.ownsRenderer) this.renderer.dispose();
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__THREE_GAME_TEST_HOOKS__ = undefined;
    window.__WILDSONG_DEBUG__ = undefined;
  }

  private syncMetaBonuses(): void {
    this.engine.setMetaBonuses(this.explicitSeed === null ? this.meta.getBonuses() : ZERO_META_BONUSES);
  }

  private processMetaProgress(snap: WorldSnapshot): void {
    if (!this.runActive) return;
    if (snap.phase === 'playing' || snap.phase === 'levelup') {
      const unlocks = this.meta.recordRunTick(snap);
      if (unlocks.length > 0) this.ui.setMetaSnapshot(this.meta.getSnapshot());
    } else if (snap.phase === 'victory' || snap.phase === 'gameover') {
      const reward = this.meta.finalizeRun(snap);
      this.runActive = false;
      this.ui.setRunReward(reward);
      this.ui.setMetaSnapshot(this.meta.getSnapshot());
    }
  }

  private resetPresentationState(reseed = false): void {
    if (reseed) {
      this.wallElapsed = 0;
      this.wind.setSeed(this.activeSeed);
      this.world.setSeed(this.activeSeed);
      this.sound.setSeed(this.activeSeed);
      this.vfx.setSeed(this.activeSeed);
      this.heroAnimator.setSeed(this.activeSeed);
    } else {
      this.wind.reset();
      this.world.reset();
    }
    this.wind.setReducedMotion(this.reducedMotion);
    this.enemyPool.reset();
    this.pickupPool.reset();
    this.vfx.reset();
    this.postPipeline.reset();
    this.heroAnimator.reset();
    this.seenEliteIds.clear();
    this.focusEliteId = -1;
    this.focusEliteTimer = 0;
    this.wasDashing = false;
    this.lowHealthIntensity = 0;
    this.nearDeathArmed = true;
    this.lastVisualEventsRef = null;
  }

  private startNewRun(): void {
    this.pausedByRotateGate = false;
    this.input.clearInputs();
    this.ui.openModal(null);
    this.ui.setRunReward(null);
    if (this.explicitSeed === null) {
      this.activeSeed = (Date.now() ^ Math.floor(performance.now() * 1000)) >>> 0;
    } else {
      this.activeSeed = this.explicitSeed >>> 0;
    }
    this.syncMetaBonuses();
    this.runActive = this.explicitSeed === null;
    if (this.runActive) this.meta.beginRun();
    this.engine.reset(this.activeSeed);
    this.engine.startRun();
    this.resetPresentationState(true);
    this.snapshot = this.engine.getLiveSnapshot();
    this.mobilePwa.setActiveGameplay(this.snapshot.phase === 'playing');
    this.processMetaProgress(this.snapshot);
    this.world.syncObstacles(this.snapshot.obstacles);
    this.smoothFacing = this.snapshot.player.facingAngle;
    this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z);
    this.ui.update(this.snapshot);
  }

  private handleMobileStateChange(state: MobileEnvState): void {
    if (this.compactMobile !== state.isMobile) this.sizeDirty = true;
    this.compactMobile = state.isMobile;
    this.ui.setMobileState(state);
    if (state.isMobile && state.rotatedMidRun && state.isPortrait) {
      if (this.snapshot.phase === 'playing' && !this.manualMode && !this.pausedForScreenshot) {
        this.pausedByRotateGate = true;
        this.input.clearInputs();
        this.engine.setPaused(true);
        this.snapshot = this.engine.getLiveSnapshot();
        this.mobilePwa.setActiveGameplay(false);
        this.ui.update(this.snapshot);
      }
    } else if ((!state.isMobile || !state.rotatedMidRun) && this.pausedByRotateGate) {
      this.resumeIfPausedByRotateGate();
    }
  }

  private resumeIfPausedByRotateGate(): void {
    if (!this.pausedByRotateGate) return;
    this.pausedByRotateGate = false;
    if (this.snapshot.phase === 'paused') {
      this.engine.setPaused(false);
      this.snapshot = this.engine.getLiveSnapshot();
      this.mobilePwa.setActiveGameplay(this.snapshot.phase === 'playing');
      this.ui.update(this.snapshot);
    }
  }

  private readonly onVisibilityChange = (): void => {
    if (!document.hidden) return;
    this.input.clearInputs();
    if (this.snapshot.phase === 'playing' && !this.manualMode && !this.pausedForScreenshot) {
      this.pausedByRotateGate = false;
      this.engine.setPaused(true);
      this.snapshot = this.engine.getLiveSnapshot();
      this.mobilePwa.setActiveGameplay(false);
      this.ui.update(this.snapshot);
    }
  };

  private update(delta: number, _elapsed: number): void {
    this.frame += 1;
    const now = performance.now();
    if (this.lastPerfTime > 0) {
      const wallDt = (now - this.lastPerfTime) / 1000;
      if (wallDt > 0.001 && wallDt < 0.5) {
        const instFps = 1 / wallDt;
        this.smoothedFps = this.smoothedFps * 0.88 + instFps * 0.12;
      }
    }
    this.lastPerfTime = now;
    if (this.pausedForScreenshot || this.manualMode) {
      return;
    }

    this.wallElapsed += delta;

    if (this.ui.isModalOpen()) {
      this.inputIntent.moveX = 0;
      this.inputIntent.moveZ = 0;
      this.inputIntent.dashPressed = false;
    } else {
      this.input.readMovement(this.moveVec);
      this.inputIntent.moveX = this.moveVec.x;
      this.inputIntent.moveZ = this.moveVec.y;
      this.inputIntent.dashPressed = this.input.isDashHeld();
    }

    const prevPhase = this.snapshot.phase;
    const t0 = performance.now();
    this.snapshot = this.engine.stepLive(delta, this.inputIntent);
    const t1 = performance.now();
    if (prevPhase === 'playing' && this.snapshot.phase !== 'playing') {
      this.input.clearInputs();
    }
    this.mobilePwa.setActiveGameplay(this.snapshot.phase === 'playing');
    this.processMetaProgress(this.snapshot);
    this.syncVisuals(delta, this.snapshot);
    const t2 = performance.now();
    this.sound.processEvents(this.snapshot.events);
    this.sound.setWind(
      THREE.MathUtils.clamp(this.wind.baseStrength, 0, 1),
      this.wind.heroGust,
      this.reducedMotion,
    );
    this.sound.update(delta, this.snapshot);
    this.postPipeline.setLowHealth(this.lowHealthIntensity, this.sound.getHeartbeatPulse());
    const t3 = performance.now();
    this.ui.update(this.snapshot);
    const t4 = performance.now();
    const pt = this.perfTiming;
    pt.simMs = pt.simMs * 0.85 + (t1 - t0) * 0.15;
    pt.soundMs = pt.soundMs * 0.85 + (t3 - t2) * 0.15;
    pt.uiMs = pt.uiMs * 0.85 + (t4 - t3) * 0.15;
  }

  private updateThreatGlance(dt: number, snap: WorldSnapshot): void {
    const p = snap.player;
    if (snap.phase !== 'playing') {
      this.motion.threatBearing = null;
      this.motion.threatUrgency = 0;
      this.focusEliteTimer = 0;
      return;
    }

    const enemies = snap.enemies;
    let nearestDistSq = 15 * 15;
    let nearestX = 0;
    let nearestZ = 0;
    let foundNearest = false;
    let focusedX = 0;
    let focusedZ = 0;
    let foundFocused = false;

    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (e.hp <= 0) continue;
      const dx = e.x - p.x;
      const dz = e.z - p.z;
      const distSq = dx * dx + dz * dz;
      if (e.isElite && !this.seenEliteIds.has(e.id)) {
        this.seenEliteIds.add(e.id);
        if (distSq <= 24 * 24) {
          this.focusEliteId = e.id;
          this.focusEliteTimer = 1.85;
        }
      }
      if (this.focusEliteTimer > 0 && e.id === this.focusEliteId && distSq <= 24 * 24) {
        focusedX = dx;
        focusedZ = dz;
        foundFocused = true;
      }
      if (distSq < nearestDistSq) {
        nearestDistSq = distSq;
        nearestX = dx;
        nearestZ = dz;
        foundNearest = true;
      }
    }

    if (this.focusEliteTimer > 0) {
      this.focusEliteTimer = Math.max(0, this.focusEliteTimer - dt);
      if (!foundFocused) this.focusEliteTimer = 0;
    }

    if (foundFocused && this.focusEliteTimer > 0) {
      this.motion.threatBearing = Math.atan2(focusedX, focusedZ);
      this.motion.threatUrgency = 1;
    } else if (foundNearest) {
      this.motion.threatBearing = Math.atan2(nearestX, nearestZ);
      this.motion.threatUrgency = THREE.MathUtils.clamp(1 - Math.sqrt(nearestDistSq) / 15, 0.25, 0.85);
    } else {
      this.motion.threatBearing = null;
      this.motion.threatUrgency = 0;
    }
  }

  private syncVisuals(dt: number, snap: WorldSnapshot): void {
    const animDt = this.reducedMotion ? 0 : dt;
    const animElapsed = this.reducedMotion ? 0 : this.wallElapsed;
    const p = snap.player;

    // Single world wind updated once per frame and shared by world, hero, VFX, and audio
    this.wind.update(dt, animElapsed, p.x, p.z);
    this.vfx.setWind(this.wind.dirX, this.wind.dirZ, this.wind.strength);

    // Re-arm near-death white flash once healed safely above the low-health zone
    const maxHp = Math.max(1, p.maxHp);
    if (p.hp / maxHp > 0.34) this.nearDeathArmed = true;

    // Deduplicate snapshot events so warmup/static re-renders never double-fire transient flashes or flinches
    const isFreshEvents = snap.events.length > 0 && snap.events !== this.lastVisualEventsRef;
    if (isFreshEvents) {
      this.lastVisualEventsRef = snap.events;
      for (let i = 0; i < snap.events.length; i++) {
        const ev = snap.events[i];
        if (ev.type === 'level_up') {
          this.heroAnimator.triggerLevelUp();
          this.postPipeline.triggerScreenFlash('levelup');
        } else if (ev.type === 'evolution_unlocked') {
          this.heroAnimator.triggerLevelUp();
          this.postPipeline.triggerScreenFlash('evolution');
        } else if (ev.type === 'boss_spawned') {
          this.postPipeline.triggerScreenFlash('boss_spawn');
        } else if (ev.type === 'player_hurt' && this.nearDeathArmed && ev.hpRemaining > 0 && ev.hpRemaining / maxHp <= 0.28) {
          this.nearDeathArmed = false;
          this.postPipeline.triggerScreenFlash('near_death');
        }
      }
    }

    // Position & orient Aelion cleanly on the rolling terrain
    const groundY = getTerrainHeight(p.x, p.z);
    this.heroRig.root.position.set(p.x, groundY, p.z);
    const turnAlpha = 1 - Math.exp(-16 * Math.max(0.001, dt));
    this.smoothFacing = shortestAngleLerp(this.smoothFacing, p.facingAngle, turnAlpha);
    this.heroRig.root.rotation.y = this.smoothFacing;

    // Dash start/end dust burst + ground skid streak
    const isPlayingDash = snap.phase === 'playing' && p.isDashing;
    if (isPlayingDash && !this.wasDashing) {
      this.vfx.spawnDashBurst(p.x, p.z, this.smoothFacing, 'start');
    } else if (!isPlayingDash && this.wasDashing && snap.phase === 'playing') {
      this.vfx.spawnDashBurst(p.x, p.z, this.smoothFacing, 'end');
    }
    this.wasDashing = isPlayingDash;

    // Update Aelion's articulated skeleton, secondary cloth/ponytail/compass springs & blade trail
    this.updateThreatGlance(dt, snap);
    const motion = this.motion;
    motion.speed = snap.phase === 'title' ? 0 : p.speed;
    motion.facingAngle = this.smoothFacing;
    motion.isDashing = p.isDashing;
    motion.dashProgress = p.dashProgress;
    motion.hurtTimer = p.hurtTimer;
    motion.animState = snap.phase === 'gameover' ? 'defeat' : snap.phase === 'victory' ? 'victory' : p.animState;
    motion.attackSequence = p.attackSequence;
    motion.attackKind = p.attackKind;
    motion.reducedMotion = this.reducedMotion;
    motion.windDirX = this.wind.dirX;
    motion.windDirZ = this.wind.dirZ;
    motion.windStrength = this.wind.strength;
    motion.windGust = this.wind.heroGust;
    motion.lowQuality = this.qualityLevel === 'low';
    const th0 = performance.now();
    this.heroAnimator.update(animDt || 1 / 60, animElapsed, motion);
    this.heroRig.root.updateMatrixWorld(true);
    const th1 = performance.now();

    // Emit footstep dust & subtle step audio right at the grounded foot bone position
    const foot = this.heroAnimator.consumeFootstep();
    if (foot && snap.phase === 'playing') {
      const footBone = foot === 'left' ? this.heroRig.bones.footL : this.heroRig.bones.footR;
      footBone.getWorldPosition(this.tmpFootPos);
      const running = p.speed > 3.2;
      this.vfx.spawnFootstepDust(this.tmpFootPos.x, this.tmpFootPos.z, foot, running);
      if (!this.manualMode) {
        this.sound.playFootstep(foot, running);
      }
    }

    // Smooth low-health vignette + world desaturation synced to heartbeat
    const hpRatio = p.hp / Math.max(1, p.maxHp);
    const lowTarget =
      snap.phase === 'playing' && p.hp > 0 && hpRatio <= 0.25
        ? THREE.MathUtils.clamp(0.48 + ((0.25 - hpRatio) / 0.16) * 0.52, 0.48, 1)
        : 0;
    const lhRate = lowTarget > this.lowHealthIntensity ? 6.0 : 3.2;
    this.lowHealthIntensity += (lowTarget - this.lowHealthIntensity) * (1 - Math.exp(-lhRate * Math.max(0.001, dt)));
    if (this.lowHealthIntensity < 0.002 && lowTarget === 0) this.lowHealthIntensity = 0;

    const warmth = snap.sunWarmth;
    this.climax = snap.activeBoss?.kind === 'warden' ? 1 : THREE.MathUtils.smoothstep(warmth, 0.6, 1);
    setGlobalClimaxRim(this.climax);
    this.postPipeline.setPhase(warmth, this.climax);
    this.postPipeline.setLowHealth(this.lowHealthIntensity, this.sound.getHeartbeatPulse());
    this.postPipeline.update(dt);
    // Pass real dt to world, enemies, pickups, and VFX so spring-back, wildlife, flinch, and pickup pops resolve cleanly
    const freshEvents = isFreshEvents ? snap.events : Game.EMPTY_EVENTS;
    const tw0 = performance.now();
    this.world.update(dt, animElapsed, snap, this.reducedMotion, this.wind);
    const tw1 = performance.now();
    this.enemyPool.update(animElapsed, snap.enemies, freshEvents, this.climax, dt, this.reducedMotion);
    const tw2 = performance.now();
    this.pickupPool.update(dt, animElapsed, snap.pickups, freshEvents, p.x, p.z, this.reducedMotion);
    const tw3 = performance.now();
    this.vfx.update(dt, animElapsed, snap, this.reducedMotion, this.camera);
    const tw4 = performance.now();
    const pt = this.perfTiming;
    pt.heroMs = pt.heroMs * 0.85 + (th1 - th0) * 0.15;
    pt.worldMs = pt.worldMs * 0.85 + (tw1 - tw0) * 0.15;
    pt.enemyMs = pt.enemyMs * 0.85 + (tw2 - tw1) * 0.15;
    pt.pickupMs = pt.pickupMs * 0.85 + (tw3 - tw2) * 0.15;
    pt.vfxMs = pt.vfxMs * 0.85 + (tw4 - tw3) * 0.15;

    this.cameraRig.update(
      dt,
      animElapsed,
      p.x,
      p.z,
      p.vx,
      p.vz,
      p.isDashing,
      snap.phase === 'title',
      snap.activeBoss !== null,
      snap.phase === 'playing' ? snap.cameraTrauma : 0,
      this.reducedMotion,
      snap.enemies.length,
    );
  }

  private cacheCanvasSize(width: number, height: number): void {
    width = Math.max(1, Math.round(width));
    height = Math.max(1, Math.round(height));
    if (this.cssWidth === width && this.cssHeight === height) return;
    this.cssWidth = width;
    this.cssHeight = height;
    this.sizeDirty = true;
  }

  private readonly readCanvasSize = (): void => {
    this.cacheCanvasSize(this.canvas.clientWidth, this.canvas.clientHeight);
  };

  private readonly watchDpr = (): void => {
    this.dprQuery?.removeEventListener('change', this.watchDpr);
    this.dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.dprQuery.addEventListener('change', this.watchDpr);
    this.sizeDirty = true;
  };

  private warmShaders(): void {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    const previousTarget = this.renderer.getRenderTarget();
    const prepareScene = this.scene.onBeforeRender;
    const sortObjects = this.renderer.sortObjects;
    const saved: { object: THREE.Object3D; visible: boolean; culled: boolean; count: number }[] = [];
    const detachedBosses = this.pooledBossRoots.filter(root => !root.parent);
    try {
      for (const root of detachedBosses) this.enemyPool.root.add(root);
      // The gameplay culling hook compacts instance buffers. Keep those live buffers intact.
      this.scene.onBeforeRender = () => {};
      // Sorting would cache bounding spheres for the temporary instance counts and poses.
      this.renderer.sortObjects = false;
      this.scene.traverse(object => {
        const instanced = object instanceof THREE.InstancedMesh;
        saved.push({ object, visible: object.visible, culled: object.frustumCulled, count: instanced ? object.count : 0 });
        object.visible = true;
        object.frustumCulled = false;
        if (instanced && object.instanceMatrix.count > 0) object.count = 1;
      });
      this.renderer.setRenderTarget(target);
      this.renderer.compile(this.scene, this.camera);
      // A real offscreen draw also initializes shadow variants, vertex bindings and textures.
      this.renderer.render(this.scene, this.camera);
    } finally {
      for (const { object, visible, culled, count } of saved) {
        object.visible = visible;
        object.frustumCulled = culled;
        if (object instanceof THREE.InstancedMesh) object.count = count;
      }
      for (const root of detachedBosses) root.removeFromParent();
      this.scene.onBeforeRender = prepareScene;
      this.renderer.sortObjects = sortObjects;
      this.renderer.setRenderTarget(previousTarget);
      target.dispose();
    }
  }

  private effectiveWorldQuality(): GraphicsQuality {
    if (this.qualityLevel === 'low') return 'low';
    const width = this.cssWidth;
    const height = this.cssHeight;
    const isMobile = this.compactMobile;
    return width <= 540 || (isMobile && Math.min(width, height) <= 540) ? 'low' : 'high';
  }

  private computeMaxDpr(): number {
    if (this.qualityLevel === 'low') return 1.25;
    const width = this.cssWidth;
    const height = this.cssHeight;
    const isMobile = this.compactMobile;
    return width <= 540 || (isMobile && Math.min(width, height) <= 540) ? 1.5 : 2;
  }

  private render(): void {
    const tr0 = performance.now();
    if (this.sizeDirty) {
      this.sizeDirty = false;
      if (resizeRenderer(this.renderer, this.camera, this.computeMaxDpr())) {
        this.postPipeline.setSize(this.cssWidth, this.cssHeight);
      }
      this.world.setQuality(this.effectiveWorldQuality());
      this.engine.setViewAspect(this.camera.aspect);
    }
    const tr1 = performance.now();
    this.renderer.info.reset();
    this.postPipeline.render();
    const tr2 = performance.now();
    this.publishDiagnostics();
    const tr3 = performance.now();
    const pt = this.perfTiming;
    pt.resizeMs = pt.resizeMs * 0.85 + (tr1 - tr0) * 0.15;
    pt.renderCpuMs = pt.renderCpuMs * 0.85 + (tr2 - tr1) * 0.15;
    pt.diagMs = pt.diagMs * 0.85 + (tr3 - tr2) * 0.15;
    pt.totalCpuMs =
      pt.simMs + pt.heroMs + pt.worldMs + pt.enemyMs + pt.pickupMs + pt.vfxMs + pt.soundMs + pt.uiMs + pt.resizeMs + pt.renderCpuMs + pt.diagMs;
  }

  private setQuality(quality: GraphicsQuality): void {
    if ((quality !== 'high' && quality !== 'low') || this.qualityLevel === quality) return;
    this.qualityLevel = quality;
    this.readCanvasSize();
    this.sizeDirty = false;
    this.world.setQuality(this.effectiveWorldQuality());
    this.enemyPool.setLowQuality(quality === 'low');
    this.pickupPool.setQuality(quality);
    this.vfx.setQuality(quality);
    this.sound.setLowQuality(quality === 'low');
    this.postPipeline.dispose();
    resizeRenderer(this.renderer, this.camera, this.computeMaxDpr());
    this.engine.setViewAspect(this.camera.aspect);
    this.postPipeline = new PostPipeline(this.renderer, this.scene, this.camera, quality, this.depthUniforms);
    this.postPipeline.setDepthExclusions([
      this.vfx.root, this.heroAnimator.bladeTrail.mesh, ...this.world.getDepthPrepassExclusions(),
    ]);
    this.postPipeline.setBloomEnabled(this.bloomEnabled);
    this.postPipeline.setDepthPassEnabled(this.depthPassEnabled);
    this.postPipeline.setPhase(this.snapshot.sunWarmth, this.climax);
    this.postPipeline.setLowHealth(this.lowHealthIntensity, this.sound.getHeartbeatPulse());
    this.postPipeline.setReducedMotion(this.reducedMotion);
    this.warmShaders();
    this.ui.setQuality(quality);
    try {
      localStorage.setItem('wildsong:quality', quality);
    } catch { /* The in-memory setting still applies. */ }
    this.render();
  }

  private installTestHooks(): void {
    const applyState = (
      state: 'title' | 'playing' | 'levelup' | 'boss' | 'victory' | 'gameover',
    ): WorldSnapshot => {
      this.pausedByRotateGate = false;
      this.runActive = false;
      this.ui.openModal(null);
      this.ui.setRunReward(null);
      this.resetPresentationState(false);
      this.snapshot = this.engine.forceTestState(state);
      this.mobilePwa.setActiveGameplay(this.snapshot.phase === 'playing');
      this.world.syncObstacles(this.snapshot.obstacles);
      this.smoothFacing = this.snapshot.player.facingAngle;
      this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z, state === 'title');
      // Warm visual sync so camera, hero rig, and world settle cleanly
      for (let i = 0; i < 4; i++) {
        this.wallElapsed += 1 / 60;
        this.syncVisuals(1 / 60, this.snapshot);
      }
      // Clear any transient screen flash fired by forced-state spawn events so baseline screenshots stay untinted
      this.postPipeline.reset();
      this.postPipeline.setPhase(this.snapshot.sunWarmth, this.climax);
      this.postPipeline.setLowHealth(this.lowHealthIntensity, this.sound.getHeartbeatPulse());
      this.ui.update(this.snapshot);
      this.render();
      return this.snapshot;
    };

    const applyVfxShowcase = (evolved = false): WorldSnapshot => {
      this.runActive = false;
      this.ui.openModal(null);
      this.ui.setRunReward(null);
      this.resetPresentationState(false);
      this.snapshot = this.engine.forceVfxShowcase(evolved);
      this.world.syncObstacles(this.snapshot.obstacles);
      this.smoothFacing = this.snapshot.player.facingAngle;
      this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z, false);
      for (let i = 0; i < 4; i++) {
        this.wallElapsed += 1 / 60;
        this.syncVisuals(1 / 60, this.snapshot);
      }
      this.ui.update(this.snapshot);
      this.render();
      return this.snapshot;
    };

    const applyWeaponTest = (
      weaponId: WeaponId,
      level: number,
      evolved = false,
      options?: {
        enemyCount?: number;
        withStalker?: boolean;
        withElite?: boolean;
        withPots?: boolean;
        bannerText?: string;
      },
    ): WorldSnapshot => {
      this.runActive = false;
      this.ui.openModal(null);
      this.ui.setRunReward(null);
      this.resetPresentationState(false);
      this.snapshot = this.engine.forceWeaponTest(weaponId, level, evolved, options);
      this.world.syncObstacles(this.snapshot.obstacles);
      this.smoothFacing = this.snapshot.player.facingAngle;
      this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z, false);
      for (let i = 0; i < 4; i++) {
        this.wallElapsed += 1 / 60;
        this.syncVisuals(1 / 60, this.snapshot);
      }
      this.ui.update(this.snapshot);
      this.render();
      return this.snapshot;
    };

    const applyWeaponLevelUp = (weaponId: WeaponId, currentLevel: number, readyForEvolution = false): WorldSnapshot => {
      this.runActive = false;
      this.ui.openModal(null);
      this.ui.setRunReward(null);
      this.snapshot = this.engine.forceWeaponLevelUp(weaponId, currentLevel, readyForEvolution);
      this.world.syncObstacles(this.snapshot.obstacles);
      this.smoothFacing = this.snapshot.player.facingAngle;
      this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z, false);
      this.syncVisuals(1 / 60, this.snapshot);
      this.ui.update(this.snapshot);
      this.render();
      return this.snapshot;
    };

    window.__WILDSONG_DEBUG__ = {
      getSnapshot: () => this.engine.getSnapshot(),
      setQuality: (quality) => this.setQuality(quality),
      setBloomEnabled: (enabled) => {
        this.bloomEnabled = enabled;
        this.postPipeline.setBloomEnabled(enabled);
        this.render();
      },
      setDepthPassEnabled: (enabled) => {
        this.depthPassEnabled = enabled;
        this.postPipeline.setDepthPassEnabled(enabled);
        this.render();
      },
      forceState: applyState,
      forceVfxShowcase: applyVfxShowcase,
      forceWeaponTest: applyWeaponTest,
      forceWeaponLevelUp: applyWeaponLevelUp,
      spawnTestEnemyOrbs: (count = 8) => this.engine.spawnTestEnemyOrbs(count),
      setManualMode: (enabled: boolean) => {
        this.manualMode = enabled;
      },
      getMeta: () => this.meta.getSnapshot(),
      openModal: (modal) => this.ui.openModal(modal),
      triggerWindGust: () => this.wind.triggerGust(this.snapshot.player.x, this.snapshot.player.z),
      getWindState: () => ({
        dirX: this.wind.dirX,
        dirZ: this.wind.dirZ,
        angle: this.wind.angle,
        baseStrength: this.wind.baseStrength,
        heroGust: this.wind.heroGust,
        strength: this.wind.strength,
        gustWaveFront: this.wind.gustWaveFront,
        gustWaveInvWidth: this.wind.gustWaveInvWidth,
        gustWaveIntensity: this.wind.gustWaveIntensity,
        scrollX: this.wind.scrollX,
        scrollZ: this.wind.scrollZ,
        reducedMotion: this.wind.reducedMotion,
      }),
      getHeartbeatPulse: () => this.sound.getHeartbeatPulse(),
      chooseUpgradeIndex: (index: number) => {
        const choice = this.snapshot.upgradeChoices[index];
        if (!choice) return false;
        const ok = this.engine.chooseUpgrade(choice.id);
        this.snapshot = this.engine.getLiveSnapshot();
        this.ui.update(this.snapshot);
        return ok;
      },
      stepManual: (dt: number, input?: Partial<InputIntent>) => {
        this.manualMode = true;
        this.wallElapsed += dt;
        this.inputIntent.moveX = input?.moveX ?? 0;
        this.inputIntent.moveZ = input?.moveZ ?? 0;
        this.inputIntent.dashPressed = input?.dashPressed ?? false;
        this.snapshot = this.engine.step(dt, this.inputIntent);
        this.syncVisuals(dt, this.snapshot);
        this.sound.update(dt, this.snapshot);
        this.postPipeline.setLowHealth(this.lowHealthIntensity, this.sound.getHeartbeatPulse());
        this.ui.update(this.snapshot);
        this.render();
        return this.snapshot;
      },
    };

    window.__THREE_GAME_TEST_HOOKS__ = {
      seed: (value: number) => {
        this.explicitSeed = value >>> 0;
        this.activeSeed = this.explicitSeed;
        this.runActive = false;
        this.syncMetaBonuses();
        this.engine.reset(this.activeSeed);
        this.resetPresentationState(true);
        this.snapshot = this.engine.getLiveSnapshot();
        this.world.syncObstacles(this.snapshot.obstacles);
        this.publishDiagnostics();
      },
      setState: (name: string) => {
        if (name === 'active-play' || name === 'playing') {
          applyState('playing');
          return { state: name };
        }
        if (name === 'complete' || name === 'victory') {
          applyState('victory');
          return { state: name };
        }
        if (name === 'vfx-arsenal') {
          applyVfxShowcase(false);
          return { state: name };
        }
        if (name === 'vfx-evolved') {
          applyVfxShowcase(true);
          return { state: name };
        }
        if (name === 'title' || name === 'levelup' || name === 'boss' || name === 'gameover') {
          applyState(name);
          return { state: name };
        }
        throw new Error(`Unknown test state: ${name}`);
      },
      setPausedForScreenshot: (paused: boolean) => {
        this.pausedForScreenshot = paused;
      },
      setReducedMotion: (enabled: boolean) => {
        this.reducedMotion = enabled;
        document.documentElement.dataset.wsReducedMotion = enabled ? 'true' : 'false';
        this.wind.setReducedMotion(enabled);
        this.postPipeline.setReducedMotion(enabled);
        this.syncVisuals(1 / 60, this.snapshot);
        this.render();
      },
      hideDebugUi: (hidden: boolean) => {
        // Hide only debug overlays (e.g. lil-gui), never the game's player HUD (#ui-root),
        // so visual-scorecard active-play captures evaluate real HUD + world together.
        document.querySelectorAll<HTMLElement>('.lil-gui').forEach((el) => {
          el.style.display = hidden ? 'none' : '';
        });
      },
    };
  }

  private measureHeroScreenHeightPx(groundY: number): number {
    const p = this.snapshot.player;
    this.tmpHeroFeet.set(p.x, groundY, p.z).project(this.camera);
    // Aelion rig total standing height from boots (0) to hair crest (~1.84m)
    this.tmpHeroHead.set(p.x, groundY + 1.84, p.z).project(this.camera);
    const heightCss = this.cssHeight;
    return Math.round(Math.abs(this.tmpHeroHead.y - this.tmpHeroFeet.y) * 0.5 * heightCss * 10) / 10;
  }

  private publishDiagnostics(): void {
    const info = this.renderer.info;
    const p = this.snapshot.player;
    const d = window.__THREE_GAME_DIAGNOSTICS__ ??= {
      frame: 0, elapsed: 0, fps: 0, seed: 0, quality: this.qualityLevel,
      score: 0, targetScore: 100, complete: false,
      player: { position: { x: 0, y: 0, z: 0 }, speed: 0, screenHeightPx: 0 },
      renderer: { calls: 0, triangles: 0, geometries: 0, textures: 0 },
      canvas: { clientWidth: 0, clientHeight: 0, width: 0, height: 0, dpr: 1 },
    };
    d.frame = this.frame;
    d.elapsed = this.snapshot.elapsed;
    d.fps = Math.round(this.smoothedFps * 10) / 10;
    d.seed = this.activeSeed;
    d.quality = this.qualityLevel;
    d.score = p.kills;
    d.complete = this.snapshot.phase === 'victory';
    d.player.position.x = p.x;
    d.player.position.y = getTerrainHeight(p.x, p.z);
    d.player.position.z = p.z;
    d.player.speed = p.speed;
    d.player.screenHeightPx = this.measureHeroScreenHeightPx(d.player.position.y);
    d.renderer.calls = info.render.calls;
    d.renderer.triangles = info.render.triangles;
    d.renderer.geometries = info.memory.geometries;
    d.renderer.textures = info.memory.textures;
    d.renderer.programs = info.programs ? info.programs.length : 0;
    const pf = d.perf ??= {
      simMs: 0, heroMs: 0, worldMs: 0, enemyMs: 0, pickupMs: 0, vfxMs: 0,
      soundMs: 0, uiMs: 0, resizeMs: 0, renderCpuMs: 0, diagMs: 0, totalCpuMs: 0,
    };
    const pt = this.perfTiming;
    pf.simMs = Math.round(pt.simMs * 1000) / 1000;
    pf.heroMs = Math.round(pt.heroMs * 1000) / 1000;
    pf.worldMs = Math.round(pt.worldMs * 1000) / 1000;
    pf.enemyMs = Math.round(pt.enemyMs * 1000) / 1000;
    pf.pickupMs = Math.round(pt.pickupMs * 1000) / 1000;
    pf.vfxMs = Math.round(pt.vfxMs * 1000) / 1000;
    pf.soundMs = Math.round(pt.soundMs * 1000) / 1000;
    pf.uiMs = Math.round(pt.uiMs * 1000) / 1000;
    pf.resizeMs = Math.round(pt.resizeMs * 1000) / 1000;
    pf.renderCpuMs = Math.round(pt.renderCpuMs * 1000) / 1000;
    pf.diagMs = Math.round(pt.diagMs * 1000) / 1000;
    pf.totalCpuMs = Math.round(pt.totalCpuMs * 1000) / 1000;
    d.canvas.clientWidth = this.cssWidth;
    d.canvas.clientHeight = this.cssHeight;
    d.canvas.width = this.canvas.width;
    d.canvas.height = this.canvas.height;
    d.canvas.dpr = this.renderer.getPixelRatio();
    const vfxDiag = this.vfx.getDiagnostics();
    const v = d.vfx ??= {
      depthPassActive: false, bloomEnabled: true, bloomThreshold: 1.08, opticalActive: false,
      activeParticles: 0, activeEffects: 0, activeTrails: 0, activeArcs: 0, activeLights: 0,
    };
    v.depthPassActive = this.postPipeline.isDepthPassActive();
    v.bloomEnabled = this.postPipeline.isBloomEnabled();
    v.bloomThreshold = this.postPipeline.bloomThreshold;
    v.opticalActive = this.postPipeline.isOpticalActive();
    v.activeParticles = vfxDiag.activeParticles;
    v.activeEffects = vfxDiag.activeEffects;
    v.activeTrails = vfxDiag.activeTrails;
    v.activeArcs = vfxDiag.activeArcs;
    v.activeLights = vfxDiag.activeLights;
  }

  private getElement(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}
