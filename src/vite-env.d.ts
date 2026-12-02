/// <reference types="vite/client" />

interface ThreeGameDiagnostics {
  frame: number;
  elapsed: number;
  fps: number;
  seed: number;
  quality: 'high' | 'low';
  score: number;
  targetScore: number;
  complete: boolean;
  player: {
    position: { x: number; y: number; z: number };
    speed: number;
    screenHeightPx: number;
  };
  renderer: {
    calls: number;
    triangles: number;
    geometries: number;
    textures: number;
    programs?: number;
  };
  perf?: {
    simMs: number;
    heroMs: number;
    worldMs: number;
    enemyMs: number;
    pickupMs: number;
    vfxMs: number;
    soundMs: number;
    uiMs: number;
    resizeMs: number;
    renderCpuMs: number;
    diagMs: number;
    totalCpuMs: number;
  };
  canvas: {
    clientWidth: number;
    clientHeight: number;
    width: number;
    height: number;
    dpr: number;
  };
  vfx?: {
    depthPassActive: boolean;
    bloomEnabled: boolean;
    bloomThreshold: number;
    opticalActive: boolean;
    activeParticles: number;
    activeEffects: number;
    activeTrails: number;
    activeArcs: number;
    activeLights: number;
  };
}

interface ThreeGameTestHooks {
  /** Re-seed the game RNG; all gameplay randomness must flow through it. */
  seed(value: number): void | Promise<void>;
  /** Acknowledge after setup/assets are ready; throw for unknown states. */
  setState(name: string): { state: string } | Promise<{ state: string }>;
  /** Stop simulation/state transitions immediately; keep rendering. Await optional synchronization. */
  setPausedForScreenshot(paused: boolean): void | Promise<void>;
  /** Stabilize ambient/idle visuals without requiring an unpaused simulation tick. */
  setReducedMotion(enabled: boolean): void | Promise<void>;
  /** Hide debug UI (lil-gui) before capturing. */
  hideDebugUi(hidden: boolean): void | Promise<void>;
}

interface Window {
  __THREE_GAME_DIAGNOSTICS__?: ThreeGameDiagnostics;
  __THREE_GAME_TEST_HOOKS__?: ThreeGameTestHooks;
}
