import * as THREE from 'three';
import { SoundEngine } from '../audio/SoundEngine';
import { AelionAnimator } from '../character/AelionAnimator';
import { AelionRig } from '../character/AelionRig';
import { HeroCameraRig } from '../core/CameraRig';
import { InputController } from '../core/InputController';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { GameplayEngine } from '../gameplay/GameplayEngine';
import { getTerrainHeight, type InputIntent, type WorldSnapshot } from '../types/contracts';
import { GameUI } from '../ui/GameUI';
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
      forceState: (state: 'title' | 'playing' | 'levelup' | 'boss' | 'victory' | 'gameover') => WorldSnapshot;
      stepManual: (dt: number, input?: Partial<InputIntent>) => WorldSnapshot;
      chooseUpgradeIndex: (index: number) => boolean;
      setManualMode: (enabled: boolean) => void;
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
  private qualityLevel: 'high' | 'low' = 'high';
  private smoothedFps = 60;
  private lastPerfTime = 0;
  private readonly tmpHeroFeet = new THREE.Vector3();
  private readonly tmpHeroHead = new THREE.Vector3();

  private readonly engine = new GameplayEngine(0x57494c44);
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
    this.renderer.toneMappingExposure = 1.06;

    const stick = this.getElement('#touch-stick');
    const knob = this.getElement('#touch-knob');
    const dashButton = this.getElement('#dash-button');
    this.input = new InputController(stick, knob, dashButton);

    // Build sunlit BotW plateau world, pooled enemies, pickups, VFX, and Hero Aelion
    this.world = new BotwWorld(this.scene);
    this.enemyPool = new EnemyVisualPool(this.scene);
    this.pickupPool = new PickupVisualPool(this.scene);
    this.vfx = new VfxSystem(this.scene);

    this.heroAnimator = new AelionAnimator(this.heroRig);
    this.scene.add(this.heroRig.root);
    this.scene.add(this.heroAnimator.bladeTrail.mesh);

    this.cameraRig = new HeroCameraRig(this.camera);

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
        this.engine.continueEndless();
        this.snapshot = this.engine.getSnapshot();
        this.ui.update(this.snapshot);
      },
      onToggleMute: () => {
        this.sound.unlock();
        const nextMuted = !this.sound.isMuted();
        this.sound.setMuted(nextMuted);
        return nextMuted;
      },
      onOpenHeroShowcase: options.onOpenHeroShowcase,
      onUiSound: (kind) => this.sound.playUi(kind),
    });
    this.ui.setMuted(this.sound.isMuted());

    // Initial title-screen snapshot with Aelion standing heroically on the sunlit Sun Dial plaza!
    this.snapshot = this.engine.getSnapshot();
    this.world.syncObstacles(this.snapshot.obstacles);
    this.syncVisuals(1 / 60, this.snapshot);
    this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z);

    resizeRenderer(this.renderer, this.camera, this.maxDpr);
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
    if (this.ownsRenderer) this.renderer.dispose();
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__THREE_GAME_TEST_HOOKS__ = undefined;
    window.__WILDSONG_DEBUG__ = undefined;
  }

  private startNewRun(): void {
    this.input.clearInputs();
    if (this.explicitSeed === null) {
      this.activeSeed = (Date.now() ^ Math.floor(performance.now() * 1000)) >>> 0;
    } else {
      this.activeSeed = this.explicitSeed >>> 0;
    }
    this.engine.reset(this.activeSeed);
    this.sound.setSeed(this.activeSeed);
    this.engine.startRun();
    this.vfx.reset();
    this.heroAnimator.reset();
    this.snapshot = this.engine.getSnapshot();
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
      this.publishDiagnostics();
      return;
    }

    resizeRenderer(this.renderer, this.camera, this.maxDpr);
    this.wallElapsed += delta;

    this.input.readMovement(this.moveVec);
    this.inputIntent.moveX = this.moveVec.x;
    this.inputIntent.moveZ = this.moveVec.y;
    this.inputIntent.dashPressed = this.input.isDashHeld();

    this.snapshot = this.engine.step(delta, this.inputIntent);
    this.syncVisuals(delta, this.snapshot);
    this.sound.processEvents(this.snapshot.events);
    this.sound.update(delta, this.snapshot);
    this.ui.update(this.snapshot);
    this.publishDiagnostics();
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
    this.heroAnimator.update(animDt || 1 / 60, animElapsed, {
      speed: snap.phase === 'title' ? 0 : p.speed,
      maxSpeed: 6.2,
      facingAngle: this.smoothFacing,
      isDashing: p.isDashing,
      dashProgress: p.dashProgress,
      hurtTimer: p.hurtTimer,
      animState: snap.phase === 'gameover' ? 'defeat' : snap.phase === 'victory' ? 'victory' : p.animState,
      attackSequence: p.attackSequence,
      attackKind: p.attackKind,
      reducedMotion: this.reducedMotion,
    });

    // Update sunlit BotW plateau, grass, shrines, enemies, pickups, VFX, and camera
    this.world.update(animDt, animElapsed, snap, this.reducedMotion);
    this.enemyPool.update(animDt, animElapsed, snap.enemies);
    this.pickupPool.update(animDt, animElapsed, snap.pickups);
    // Advance VFX lifetimes with real dt even during reducedMotion so transient effects expire cleanly
    this.vfx.update(dt, animElapsed, snap, this.reducedMotion);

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

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private installTestHooks(): void {
    const applyState = (
      state: 'title' | 'playing' | 'levelup' | 'boss' | 'victory' | 'gameover',
    ): WorldSnapshot => {
      this.vfx.reset();
      this.heroAnimator.reset();
      this.snapshot = this.engine.forceTestState(state);
      this.world.syncObstacles(this.snapshot.obstacles);
      this.smoothFacing = this.snapshot.player.facingAngle;
      this.cameraRig.snapTo(this.snapshot.player.x, this.snapshot.player.z);
      // Warm visual sync so camera, hero rig, and world settle cleanly
      for (let i = 0; i < 4; i++) {
        this.wallElapsed += 1 / 60;
        this.syncVisuals(1 / 60, this.snapshot);
      }
      this.ui.update(this.snapshot);
      this.render();
      this.publishDiagnostics();
      return this.snapshot;
    };

    window.__WILDSONG_DEBUG__ = {
      getSnapshot: () => this.snapshot,
      forceState: applyState,
      setManualMode: (enabled: boolean) => {
        this.manualMode = enabled;
      },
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
        resizeRenderer(this.renderer, this.camera, this.maxDpr);
        this.wallElapsed += dt;
        const merged: InputIntent = {
          moveX: input?.moveX ?? 0,
          moveZ: input?.moveZ ?? 0,
          dashPressed: input?.dashPressed ?? false,
        };
        this.snapshot = this.engine.step(dt, merged);
        this.syncVisuals(dt, this.snapshot);
        this.ui.update(this.snapshot);
        this.render();
        this.publishDiagnostics();
        return this.snapshot;
      },
    };

    window.__THREE_GAME_TEST_HOOKS__ = {
      seed: (value: number) => {
        this.explicitSeed = value >>> 0;
        this.activeSeed = this.explicitSeed;
        this.engine.reset(this.activeSeed);
        this.sound.setSeed(this.activeSeed);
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
        this.syncVisuals(1 / 60, this.snapshot);
        this.render();
        this.publishDiagnostics();
      },
      hideDebugUi: (hidden: boolean) => {
        this.ui.setHidden(hidden);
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
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      elapsed: this.snapshot.elapsed,
      fps: Math.round(this.smoothedFps * 10) / 10,
      seed: this.activeSeed,
      quality: this.qualityLevel,
      score: p.kills,
      targetScore: 100,
      complete: this.snapshot.phase === 'victory',
      player: {
        position: {
          x: p.x,
          y: getTerrainHeight(p.x, p.z),
          z: p.z,
        },
        speed: p.speed,
        screenHeightPx: this.measureHeroScreenHeightPx(),
      },
      renderer: {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      },
      canvas: {
        clientWidth: this.canvas.clientWidth,
        clientHeight: this.canvas.clientHeight,
        width: this.canvas.width,
        height: this.canvas.height,
        dpr: Math.min(window.devicePixelRatio || 1, this.maxDpr),
      },
    };
  }

  private getElement(selector: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}
