import * as THREE from 'three';
import { SoundEngine } from '../audio/SoundEngine';
import { AelionAnimator, type HeroMotionInput } from '../character/AelionAnimator';
import { AelionRig } from '../character/AelionRig';
import { HeroCameraRig } from '../core/CameraRig';
import { InputController } from '../core/InputController';
import { PostPipeline, type GraphicsQuality } from '../core/PostPipeline';
import { setGlobalClimaxRim } from '../utils/toonMaterial';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { GameplayEngine } from '../gameplay/GameplayEngine';
import { MetaStore } from '../meta/MetaStore';
import { ZERO_META_BONUSES, type MetaSnapshot, type MetaUpgradeId } from '../meta/types';
import { getTerrainHeight, type InputIntent, type WeaponId, type WorldSnapshot } from '../types/contracts';
import { GameUI } from '../ui/GameUI';
import { makeDepthUniforms } from '../vfx/DepthShared';
import { VfxSystem } from '../vfx/VfxSystem';
import { BotwWorld } from '../world/BotwWorld';
import { EnemyVisualPool } from '../world/EnemyVisualPool';
import { PickupVisualPool } from '../world/PickupVisualPool';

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
  private readonly tmpHeroFeet = new THREE.Vector3();
  private readonly tmpHeroHead = new THREE.Vector3();
  private readonly tmpOpticalPos = new THREE.Vector3();

  private readonly engine = new GameplayEngine(0x57494c44);
  private readonly meta = new MetaStore();
  private runActive = false;
  private readonly world: BotwWorld;
  private readonly enemyPool: EnemyVisualPool;
  private readonly pickupPool: PickupVisualPool;
  private readonly vfx: VfxSystem;
  private readonly heroRig = new AelionRig();
  private readonly heroAnimator: AelionAnimator;
  private readonly cameraRig: HeroCameraRig;
  private readonly sound = new SoundEngine();
  private readonly ui: GameUI;
  private readonly input: InputController;

  private readonly loop = new Loop(
    (delta, elapsed) => this.update(delta, elapsed),
    () => this.render(),
  );

  private readonly moveVec = new THREE.Vector2();
  private readonly inputIntent: InputIntent = { moveX: 0, moveZ: 0, dashPressed: false };

  private frame = 0;
  private wallElapsed = 0;
  private smoothFacing = 0;
  private snapshot: WorldSnapshot;
  private pausedForScreenshot = false;
  private reducedMotion = false;
  private manualMode = false;
  private maxDpr = 2;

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
    this.maxDpr = this.computeMaxDpr();
    resizeRenderer(this.renderer, this.camera, this.maxDpr);
    this.postPipeline = new PostPipeline(this.renderer, this.scene, this.camera, this.qualityLevel, this.depthUniforms);

    const stick = this.getElement('#touch-stick');
    const knob = this.getElement('#touch-knob');
    const dashButton = this.getElement('#dash-button');
    this.input = new InputController(stick, knob, dashButton);

    // Build sunlit BotW plateau world, pooled enemies, pickups, VFX, and Hero Aelion
    this.world = new BotwWorld(this.scene);
    this.world.setQuality(this.effectiveWorldQuality());
    this.enemyPool = new EnemyVisualPool(this.scene);
    this.pickupPool = new PickupVisualPool(this.scene);
    this.vfx = new VfxSystem(this.scene, this.depthUniforms);
    this.vfx.setSeed(this.activeSeed);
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
    this.postPipeline.setDepthExclusions([this.vfx.root, this.heroAnimator.bladeTrail.mesh]);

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
        this.snapshot = this.engine.getSnapshot();
        this.processMetaProgress(this.snapshot);
        this.ui.update(this.snapshot);
      },
      onTogglePause: () => {
        this.sound.unlock();
        const isPaused = this.snapshot.phase === 'paused';
        this.engine.setPaused(!isPaused);
        this.snapshot = this.engine.getSnapshot();
        this.ui.update(this.snapshot);
      },
      onContinueEndless: () => {
        this.sound.unlock();
        this.ui.setRunReward(null);
        this.runActive = this.explicitSeed === null;
        this.engine.continueEndless();
        this.snapshot = this.engine.getSnapshot();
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
    });
    this.syncMetaBonuses();
    this.ui.setMetaSnapshot(this.meta.getSnapshot());
    this.ui.setQuality(this.qualityLevel);
    this.ui.setMuted(this.sound.isMuted());

    // Initial title-screen snapshot with Aelion standing heroically on the sunlit Sun Dial plaza!
    this.snapshot = this.engine.getSnapshot();
    this.world.syncObstacles(this.snapshot.obstacles);
    this.syncVisuals(1 / 60, this.snapshot);
    this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z, this.snapshot.phase === 'title');

    this.installTestHooks();
    this.publishDiagnostics();
  }

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.loop.stop();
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

  private startNewRun(): void {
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
    this.sound.setSeed(this.activeSeed);
    this.vfx.setSeed(this.activeSeed);
    this.engine.startRun();
    this.vfx.reset();
    this.postPipeline.reset();
    this.heroAnimator.reset();
    this.snapshot = this.engine.getSnapshot();
    this.processMetaProgress(this.snapshot);
    this.world.syncObstacles(this.snapshot.obstacles);
    this.smoothFacing = this.snapshot.player.facingAngle;
    this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z);
    this.ui.update(this.snapshot);
  }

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

    this.snapshot = this.engine.step(delta, this.inputIntent);
    this.processMetaProgress(this.snapshot);
    this.syncVisuals(delta, this.snapshot);
    this.sound.processEvents(this.snapshot.events);
    this.sound.update(delta, this.snapshot);
    this.ui.update(this.snapshot);
  }

  private syncVisuals(dt: number, snap: WorldSnapshot): void {
    const animDt = this.reducedMotion ? 0 : dt;
    const animElapsed = this.reducedMotion ? 0 : this.wallElapsed;

    // Trigger hero level-up flourish on level_up / evolution events!
    for (const ev of snap.events) {
      if (ev.type === 'level_up' || ev.type === 'evolution_unlocked') {
        this.heroAnimator.triggerLevelUp();
      }
    }

    // Position & orient Aelion cleanly on the rolling terrain
    const p = snap.player;
    const groundY = getTerrainHeight(p.x, p.z);
    this.heroRig.root.position.set(p.x, groundY, p.z);
    const turnAlpha = 1 - Math.exp(-16 * Math.max(0.001, dt));
    this.smoothFacing = shortestAngleLerp(this.smoothFacing, p.facingAngle, turnAlpha);
    this.heroRig.root.rotation.y = this.smoothFacing;

    // Update Aelion's articulated skeleton, secondary cloth/ponytail/compass springs & blade trail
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
    this.heroAnimator.update(animDt || 1 / 60, animElapsed, motion);
    this.heroRig.root.updateMatrixWorld(true);

    const warmth = snap.sunWarmth;
    this.climax = snap.activeBoss?.kind === 'warden' ? 1 : THREE.MathUtils.smoothstep(warmth, 0.6, 1);
    setGlobalClimaxRim(this.climax);
    this.postPipeline.setPhase(warmth, this.climax);
    this.postPipeline.update(dt);
    this.world.update(animDt, animElapsed, snap, this.reducedMotion);
    this.enemyPool.update(animElapsed, snap.enemies, snap.events, this.climax);
    this.pickupPool.update(animDt, animElapsed, snap.pickups);
    // Advance VFX lifetimes with real dt even during reducedMotion so transient effects expire cleanly
    this.vfx.update(dt, animElapsed, snap, this.reducedMotion, this.camera);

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

  private effectiveWorldQuality(): GraphicsQuality {
    if (this.qualityLevel === 'low') return 'low';
    const width = this.canvas.clientWidth || window.innerWidth;
    return width <= 540 ? 'low' : 'high';
  }

  private computeMaxDpr(): number {
    if (this.qualityLevel === 'low') return 1.25;
    const width = this.canvas.clientWidth || window.innerWidth;
    return width <= 540 ? 1.5 : 2;
  }

  private render(): void {
    this.maxDpr = this.computeMaxDpr();
    if (resizeRenderer(this.renderer, this.camera, this.maxDpr)) {
      this.postPipeline.setSize(this.canvas.clientWidth, this.canvas.clientHeight);
      this.world.setQuality(this.effectiveWorldQuality());
      this.engine.setViewAspect(this.camera.aspect);
    }
    this.renderer.info.reset();
    this.postPipeline.render();
    this.publishDiagnostics();
  }

  private setQuality(quality: GraphicsQuality): void {
    if ((quality !== 'high' && quality !== 'low') || this.qualityLevel === quality) return;
    this.qualityLevel = quality;
    this.maxDpr = this.computeMaxDpr();
    this.world.setQuality(this.effectiveWorldQuality());
    this.postPipeline.dispose();
    resizeRenderer(this.renderer, this.camera, this.maxDpr);
    this.postPipeline = new PostPipeline(this.renderer, this.scene, this.camera, quality, this.depthUniforms);
    this.postPipeline.setDepthExclusions([this.vfx.root, this.heroAnimator.bladeTrail.mesh]);
    this.postPipeline.setBloomEnabled(this.bloomEnabled);
    this.postPipeline.setDepthPassEnabled(this.depthPassEnabled);
    this.postPipeline.setPhase(this.snapshot.sunWarmth, this.climax);
    this.postPipeline.setReducedMotion(this.reducedMotion);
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
      this.runActive = false;
      this.ui.openModal(null);
      this.ui.setRunReward(null);
      this.vfx.reset();
      this.postPipeline.reset();
      this.heroAnimator.reset();
      this.snapshot = this.engine.forceTestState(state);
      this.world.syncObstacles(this.snapshot.obstacles);
      this.smoothFacing = this.snapshot.player.facingAngle;
      this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z, state === 'title');
      // Warm visual sync so camera, hero rig, and world settle cleanly
      for (let i = 0; i < 4; i++) {
        this.wallElapsed += 1 / 60;
        this.syncVisuals(1 / 60, this.snapshot);
      }
      this.ui.update(this.snapshot);
      this.render();
      return this.snapshot;
    };

    const applyVfxShowcase = (evolved = false): WorldSnapshot => {
      this.runActive = false;
      this.ui.openModal(null);
      this.ui.setRunReward(null);
      this.vfx.reset();
      this.postPipeline.reset();
      this.heroAnimator.reset();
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
      this.vfx.reset();
      this.postPipeline.reset();
      this.heroAnimator.reset();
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
      getSnapshot: () => this.snapshot,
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
      chooseUpgradeIndex: (index: number) => {
        const choice = this.snapshot.upgradeChoices[index];
        if (!choice) return false;
        const ok = this.engine.chooseUpgrade(choice.id);
        this.snapshot = this.engine.getSnapshot();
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
        this.sound.setSeed(this.activeSeed);
        this.vfx.setSeed(this.activeSeed);
        this.snapshot = this.engine.getSnapshot();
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

  private measureHeroScreenHeightPx(): number {
    const p = this.snapshot.player;
    const groundY = getTerrainHeight(p.x, p.z);
    this.camera.updateMatrixWorld();
    this.tmpHeroFeet.set(p.x, groundY, p.z).project(this.camera);
    // Aelion rig total standing height from boots (0) to hair crest (~1.84m)
    this.tmpHeroHead.set(p.x, groundY + 1.84, p.z).project(this.camera);
    const heightCss = Math.max(1, this.canvas.clientHeight);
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
    d.player.screenHeightPx = this.measureHeroScreenHeightPx();
    d.renderer.calls = info.render.calls;
    d.renderer.triangles = info.render.triangles;
    d.renderer.geometries = info.memory.geometries;
    d.renderer.textures = info.memory.textures;
    d.canvas.clientWidth = this.canvas.clientWidth;
    d.canvas.clientHeight = this.canvas.clientHeight;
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
