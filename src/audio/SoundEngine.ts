/**
 * WILDSONG: Echoes of the Ruins — zero-dependency procedural Web Audio engine.
 *
 *  - Adaptive ambient score: sparse pentatonic "hammered string" piano with a
 *    filtered delay + convolution reverb tail and occasional breathy ocarina
 *    phrases; a boss layer adds a taiko/marimba pulse, low drones and
 *    phrygian tension that cross-fades in while `activeBoss` is present.
 *  - Event-driven SFX for every `GameplayEvent`, with per-key throttles,
 *    per-frame caps and a global voice budget so dense swarms never clip.
 *  - Soft pink-noise wind bed that swells with world gusts (`setWind`), ducked
 *    together with the music during hit-stop so impacts read sharply.
 *  - Low-health heartbeat clock + smoothed pulse (`getHeartbeatPulse`) that the
 *    renderer reads so the red vignette beats in lockstep with the audio.
 *  - Every repeated sound (hits, kills, pickups, dash, casts, footsteps) varies a
 *    little in pitch and volume via the seeded RNG with anti-repeat sign memory.
 *  - Master chain: bus compressor → brick-wall-ish limiter → destination.
 */
import type { GamePhase, GameplayEvent, WeaponId, WorldSnapshot } from '../types/contracts';
import { createSeededRandom } from '../utils/random';

type MusicMode = 'silent' | 'title' | 'explore' | 'boss' | 'victory' | 'defeat';
type UiSoundKind = 'hover' | 'click' | 'confirm';

interface AudioGraph {
  ctx: AudioContext;
  master: GainNode;
  sfx: GainNode;
  music: GainNode;
  musicTone: BiquadFilterNode;
  ambient: GainNode;
  ambientIn: GainNode;
  boss: GainNode;
  hitstopDuck: GainNode;
  windSource: AudioBufferSourceNode;
  windBand: BiquadFilterNode;
  windLow: BiquadFilterNode;
  windGain: GainNode;
  reverbIn: GainNode;
  delayIn: GainNode;
  noise: AudioBuffer;
}

interface ToneOpts {
  type?: OscillatorType;
  freq: number;
  freqEnd?: number;
  glide?: number;
  t: number;
  attack: number;
  hold?: number;
  release: number;
  peak: number;
  out: AudioNode;
  detune?: number;
}

interface NoiseOpts {
  t: number;
  attack: number;
  hold?: number;
  release: number;
  peak: number;
  out: AudioNode;
  filter: BiquadFilterType;
  freq: number;
  freqEnd?: number;
  q?: number;
}

const STORAGE_KEY = 'wildsong:muted';
const MAX_SFX_VOICES = 34;
const MUSIC_VOLUME = 0.5;
const SFX_VOLUME = 0.85;
const MASTER_VOLUME = 0.9;
const LOOKAHEAD = 0.28;
const WIND_MAX = 0.095;
const HITSTOP_DUCK = 0.48;

const AMBIENT_STEP = 60 / 72 / 2; // eighth notes @ 72 BPM
const BOSS_STEP = 60 / 104 / 2; // eighth notes @ 104 BPM

/** D-major pentatonic world: every melody note sits sweetly over every chord. */
const PROGRESSION_MAJOR = [
  { bass: 38, tones: [57, 62, 66, 69, 76] }, // Dadd9
  { bass: 47, tones: [59, 62, 66, 69, 74] }, // Bm7
  { bass: 43, tones: [55, 59, 62, 66, 71] }, // Gmaj7
  { bass: 45, tones: [57, 62, 64, 69, 71] }, // Asus
];
const PROGRESSION_MINOR = [
  { bass: 47, tones: [59, 62, 66, 69, 74] }, // Bm
  { bass: 43, tones: [55, 59, 62, 67, 71] }, // G
  { bass: 40, tones: [55, 59, 64, 67, 71] }, // Em
  { bass: 42, tones: [54, 61, 64, 66, 73] }, // F#sus
];
const MELODY = [74, 76, 78, 81, 83, 86, 88];
const OCARINA_NOTES = [69, 71, 74, 76, 78, 81, 83];
const OCARINA_LOW = [62, 64, 66, 69, 71, 74];
const PICKUP_SCALE = [74, 76, 78, 81, 83, 86, 88, 90, 93, 95, 98];
const ORB_NOTES = [86, 88, 90, 93, 95];

const BOSS_OSTINATO = [62, 65, 69, 65, 63, 65, 69, 72];
const BOSS_TRANSPOSE = [0, 0, -4, -2];
const TAIKO_PATTERN = [1, 0, 0, 0.42, 0.78, 0, 0.38, 0.22];

const mtof = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type AudioCtor = typeof AudioContext;

export class SoundEngine {
  private graph: AudioGraph | null = null;
  private preparedGraph: AudioGraph | null = null;
  private muted = false;
  private unlocked = false;
  private disposed = false;
  private rng: () => number = createSeededRandom(0x57494c44);

  private rand(min: number, max: number): number {
    return min + this.rng() * (max - min);
  }

  private pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.rng() * list.length)];
  }

  setSeed(seed: number): void {
    this.rng = createSeededRandom((seed ^ 0x41554449) >>> 0);
  }

  private voiceEnds: number[] = [];
  private readonly lastPlayed = new Map<string, number>();
  private pickupCursor = 0;
  private lastFanfareAt = -10;

  // Music state
  private mode: MusicMode = 'silent';
  private nextStepTime = 0;
  private step = 0;
  private arpIndex = 2;
  private melodyIndex = 2;
  private phraseRemaining = 0;
  private nextMotifAt = 0;
  private lastPhase: GamePhase | null = null;
  private heartbeatTimer = 0;
  private heartbeatAge = 10;
  private heartbeatDubDelay = 0.21;
  private heartbeatPulse = 0;
  private hitstopDucked = false;
  private windStrength = 0.3;
  private windGust = 0;
  private windReduced = false;
  private lowQuality = false;
  private windPhaseScale = 0.35;
  private lastWindLevel = -1;
  private lastWindFreq = -1;
  private nextWindUpdate = 0;
  private nextCutoffUpdate = 0;
  private readonly jitterMemory = new Map<string, { p: number; v: number }>();
  private duckKey = '';
  private combatIntensity = 0;
  private lastCutoff = 0;

  private readonly gestureEvents = ['pointerdown', 'keydown', 'touchend', 'mousedown'] as const;

  private readonly handleVisibilityChange = (): void => {
    const ctx = this.graph?.ctx;
    if (!ctx || ctx.state === 'closed') return;
    if (document.hidden) void ctx.suspend().catch(() => {});
    else if (this.unlocked && !this.muted) void ctx.resume().catch(() => {});
  };

  constructor() {
    try {
      this.muted = window.localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      this.muted = false;
    }
    this.preparedGraph = this.prepareGraph();
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    for (const type of this.gestureEvents) {
      window.addEventListener(type, this.onGesture, { capture: true, passive: true });
    }
  }

  /* ================================================================ */
  /* Public API                                                        */
  /* ================================================================ */

  /** Create / resume the AudioContext. Safe to call repeatedly; must run inside a user gesture the first time. */
  unlock(): void {
    if (this.disposed || document.hidden) return;
    if (!this.graph) {
      this.graph = this.preparedGraph ?? this.prepareGraph();
      if (!this.graph) return;
      this.preparedGraph = null;
      this.graph.windSource.start();
      this.lastWindLevel = -1;
    }
    const { ctx } = this.graph;
    if (this.unlocked && ctx.state === 'running') return;
    // iOS: a silent buffer started inside the gesture fully unlocks output.
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start();
    } catch {
      /* ignore */
    }
    if (ctx.state === 'running') {
      this.markUnlocked();
      this.lastWindLevel = -1;
      this.applyWind();
    } else {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') {
            this.markUnlocked();
            this.lastWindLevel = -1;
            this.applyWind();
          }
        })
        .catch(() => undefined);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    try {
      window.localStorage.setItem(STORAGE_KEY, muted ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
    const g = this.graph;
    if (!g) return;
    const now = g.ctx.currentTime;
    g.master.gain.cancelScheduledValues(now);
    g.master.gain.setTargetAtTime(muted ? 0 : MASTER_VOLUME, now, 0.06);
    if (!muted) {
      this.nextStepTime = 0;
      this.handleVisibilityChange();
    }
  }

  /** Per-frame: drives adaptive music, ducking and low-health heartbeat. */
  update(dt: number, snapshot: WorldSnapshot): void {
    if (this.disposed) return;
    // The heartbeat clock runs even when muted or before Web Audio unlocks so the visual pulse never stalls.
    this.updateHeartbeat(dt, snapshot);
    const g = this.graph;
    if (!g) return;

    const phase = snapshot.phase;
    if (phase !== this.lastPhase) {
      this.onPhaseChange(this.lastPhase, phase);
      this.lastPhase = phase;
      this.windPhaseScale = this.windScaleFor(phase);
      this.lastWindLevel = -1;
      this.applyWind();
    }

    const mode = this.modeFor(snapshot);
    if (mode !== this.mode) this.setMode(mode);

    const wave = clamp((snapshot.waveNumber - 1) / 4, 0, 1);
    const swarm = clamp(snapshot.enemies.length / 64, 0, 1);
    const target = mode === 'boss' ? 1 : mode === 'explore' ? 0.65 * wave + 0.35 * swarm : 0;
    this.combatIntensity += (target - this.combatIntensity) * (1 - Math.exp(-1.6 * dt));
    this.applyDuck(phase);

    // Hit-stop ducking: music + wind dip fast so the impact reads, then release gently.
    // Gate on active playing phase so leaving play mid-hitstop (e.g. Warden victory) never latches the duck.
    const stopped = phase === 'playing' && snapshot.hitstopTimer > 0;
    if (stopped !== this.hitstopDucked) {
      this.hitstopDucked = stopped;
      const now = g.ctx.currentTime;
      g.hitstopDuck.gain.cancelScheduledValues(now);
      g.hitstopDuck.gain.setTargetAtTime(stopped ? HITSTOP_DUCK : 1, now, stopped ? 0.018 : 0.14);
    }

    this.scheduleMusic();
  }

  /**
   * World wind feed: `strength` 0..1 is the steady breeze, `gust` 0..1 the current gust envelope.
   * The meadow bed swells softly with each gust; reduced motion / low quality keep it calm and steady.
   */
  setWind(strength: number, gust: number, reducedMotion = false): void {
    this.windStrength = Number.isFinite(strength) ? clamp(strength, 0, 1) : 0;
    this.windGust = Number.isFinite(gust) ? clamp(gust, 0, 1) : 0;
    this.windReduced = reducedMotion;
    this.applyWind();
  }

  /** Quality hint: low quality keeps the wind bed steady (no gust modulation). */
  setLowQuality(low: boolean): void {
    if (this.lowQuality === low) return;
    this.lowQuality = low;
    this.lastWindLevel = -1;
    this.applyWind();
  }

  /** Smoothed 0..1 lub-dub pulse locked to the audio heartbeat; 0 when healthy or outside play. */
  getHeartbeatPulse(): number {
    return this.heartbeatPulse;
  }

  /** Soft grass/earth step: brush + muted thump, nudged by foot and varied every call. */
  playFootstep(foot: 'left' | 'right', running: boolean): void {
    const g = this.claim(foot === 'left' ? 'step_l' : 'step_r', 0.07, 0.2);
    if (!g) return;
    const j = this.vary('step', 0.09, 0.15);
    const side = foot === 'left' ? -1 : 1;
    const t = g.ctx.currentTime + 0.003;
    const vol = j.vol * (running ? 1.15 : 0.9);
    const bus = g.sfx;
    const f = j.pitch * (1 + 0.05 * side);
    this.noise(g, { t, attack: 0.004, release: running ? 0.075 : 0.105, peak: 0.034 * vol, out: bus, filter: 'bandpass', freq: (running ? 2300 : 1750) * f, q: 0.9 });
    this.noise(g, { t, attack: 0.003, release: 0.06, peak: 0.035 * vol, out: bus, filter: 'lowpass', freq: 460 * f, q: 0.7 });
    this.tone(g, { freq: (running ? 84 : 72) * j.pitch * (1 - 0.05 * side), freqEnd: 44, t, attack: 0.004, release: running ? 0.07 : 0.09, peak: 0.05 * vol, out: bus });
  }

  processEvents(events: readonly GameplayEvent[]): void {
    if (events.length === 0 || !this.activeGraph()) return;
    let hits = 0;
    let kills = 0;
    let casts = 0;
    for (const e of events) {
      switch (e.type) {
        case 'weapon_cast':
          if (casts++ < 3) this.sfxWeaponCast(e.weaponId, e.evolved, e.level ?? 1);
          break;
        case 'weapon_ability':
          this.sfxWeaponAbility(e.weaponId, e.ability, !!e.evolved);
          break;
        case 'enemy_hit':
          if (e.crit || hits++ < 2) this.sfxHit(e.crit);
          break;
        case 'enemy_killed':
          if (e.isBoss || e.isElite) this.sfxBigKill(e.isBoss);
          else if (kills++ < 3) this.sfxKill();
          break;
        case 'explosion':
          this.sfxExplosion(e.kind, e.evolved, e.radius);
          break;
        case 'skyfall_strike':
          this.sfxSkyfallStrike(e.evolved);
          break;
        case 'player_dash':
          this.sfxDash();
          break;
        case 'player_hurt':
          this.sfxHurt();
          break;
        case 'pickup_collected':
          this.sfxPickup(e.kind, e.comboIndex);
          break;
        case 'level_up':
          this.sfxLevelUp();
          break;
        case 'evolution_unlocked':
          this.sfxEvolution();
          break;
        case 'shrine_activated':
          this.sfxShrine();
          break;
        case 'pot_broken':
          this.sfxPot();
          break;
        case 'boss_spawned':
          this.sfxBossSpawn();
          break;
        case 'boss_defeated':
          this.sfxBossDefeated();
          break;
        default:
          break;
      }
    }
  }

  playUiHover(): void {
    const g = this.claim('ui_hover', 0.06, 0.08);
    if (!g) return;
    const t = g.ctx.currentTime + 0.005;
    this.tone(g, { freq: 1760, t, attack: 0.004, release: 0.06, peak: 0.022, out: g.sfx });
  }

  playUiClick(): void {
    const g = this.claim('ui_click', 0.04, 0.1, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.005;
    this.tone(g, { type: 'triangle', freq: 1320, freqEnd: 1040, t, attack: 0.003, release: 0.07, peak: 0.07, out: g.sfx });
    this.tone(g, { freq: 2640, t, attack: 0.002, release: 0.045, peak: 0.022, out: g.sfx });
  }

  playUiConfirm(): void {
    const g = this.claim('ui_confirm', 0.08, 0.6, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.005;
    this.chime(g, mtof(81), t, 0.08, g.sfx, 0.5);
    this.chime(g, mtof(86), t + 0.075, 0.085, g.sfx, 0.7);
    this.chime(g, mtof(93), t + 0.15, 0.03, g.reverbIn, 0.9);
  }

  /** Convenience router matching `GameUICallbacks.onUiSound`. */
  playUi(kind: UiSoundKind): void {
    if (kind === 'hover') this.playUiHover();
    else if (kind === 'confirm') this.playUiConfirm();
    else this.playUiClick();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.removeGestureListeners();
    const windStarted = this.graph !== null;
    const g = this.graph ?? this.preparedGraph;
    this.preparedGraph = this.graph = null;
    if (g) {
      try {
        if (windStarted) g.windSource.stop();
        g.windSource.disconnect();
        g.windBand.disconnect();
        g.windLow.disconnect();
        g.windGain.disconnect();
        g.hitstopDuck.disconnect();
      } catch {
        /* ignore */
      }
      try {
        g.master.disconnect();
      } catch {
        /* ignore */
      }
      void g.ctx.close().catch(() => undefined);
    }
  }

  /* ================================================================ */
  /* Graph                                                             */
  /* ================================================================ */

  // Prepare the native-rate convolution and noise buffers while the title loads.
  // Sources and scheduling start on a gesture. Browsers requiring activation for
  // context creation get another chance inside unlock().
  private prepareGraph(): AudioGraph | null {
    const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
    const Ctor = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) return null;
    let ctx: AudioContext;
    try {
      ctx = new Ctor({ latencyHint: 'interactive' });
    } catch {
      return null;
    }
    const scoreRng = this.rng;
    this.rng = createSeededRandom(0x494d5055);
    try {
      return this.buildGraph(ctx);
    } catch {
      void ctx.close().catch(() => undefined);
      return null;
    } finally {
      this.rng = scoreRng;
    }
  }

  private buildGraph(ctx: AudioContext): AudioGraph {
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : MASTER_VOLUME;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 12;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2.5;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.08;

    master.connect(comp);
    comp.connect(limiter);
    limiter.connect(ctx.destination);

    // Convolution reverb with a procedurally generated stone-hall impulse.
    const reverb = ctx.createConvolver();
    reverb.buffer = this.makeImpulse(ctx, 3.2, 2.6);
    const reverbIn = ctx.createGain();
    reverbIn.gain.value = 1;
    const reverbOut = ctx.createGain();
    reverbOut.gain.value = 0.34;
    const reverbTone = ctx.createBiquadFilter();
    reverbTone.type = 'lowpass';
    reverbTone.frequency.value = 5200;
    reverbIn.connect(reverb);
    reverb.connect(reverbTone);
    reverbTone.connect(reverbOut);
    reverbOut.connect(master);

    // SFX bus
    const sfx = ctx.createGain();
    sfx.gain.value = SFX_VOLUME;
    sfx.connect(master);
    const sfxSend = ctx.createGain();
    sfxSend.gain.value = 0.16;
    sfx.connect(sfxSend);
    sfxSend.connect(reverbIn);

    // Music bus (ducked on pause / level-up)
    const music = ctx.createGain();
    music.gain.value = MUSIC_VOLUME;
    const musicTone = ctx.createBiquadFilter();
    musicTone.type = 'lowpass';
    musicTone.frequency.value = 16000;
    musicTone.Q.value = 0.5;
    music.connect(musicTone);
    // Hit-stop duck: music, boss layer and wind share this node; combat SFX bypass it.
    const hitstopDuck = ctx.createGain();
    hitstopDuck.gain.value = 1;
    musicTone.connect(hitstopDuck);
    hitstopDuck.connect(master);
    const musicSend = ctx.createGain();
    musicSend.gain.value = 0.55;
    hitstopDuck.connect(musicSend);
    musicSend.connect(reverbIn);

    // Wind bed: looping pink noise → bandpass → soft lowpass → gain → hit-stop duck.
    const windSource = ctx.createBufferSource();
    windSource.buffer = this.makeWindBed(ctx, 6);
    windSource.loop = true;
    const windBand = ctx.createBiquadFilter();
    windBand.type = 'bandpass';
    windBand.frequency.value = 420;
    windBand.Q.value = 0.55;
    const windLow = ctx.createBiquadFilter();
    windLow.type = 'lowpass';
    windLow.frequency.value = 1500;
    windLow.Q.value = 0.4;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    windSource.connect(windBand);
    windBand.connect(windLow);
    windLow.connect(windGain);
    windGain.connect(hitstopDuck);

    // Ambient layer with a soft filtered echo
    const ambientIn = ctx.createGain();
    const ambient = ctx.createGain();
    ambient.gain.value = 0;
    ambientIn.connect(ambient);
    ambient.connect(music);

    const delayIn = ctx.createGain();
    delayIn.gain.value = 0.3;
    const delay = ctx.createDelay(2);
    delay.delayTime.value = AMBIENT_STEP * 3;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.33;
    const delayTone = ctx.createBiquadFilter();
    delayTone.type = 'lowpass';
    delayTone.frequency.value = 2200;
    ambientIn.connect(delayIn);
    delayIn.connect(delay);
    delay.connect(delayTone);
    delayTone.connect(feedback);
    feedback.connect(delay);
    delayTone.connect(ambient);

    // Boss layer
    const boss = ctx.createGain();
    boss.gain.value = 0;
    boss.connect(music);

    return {
      ctx,
      master,
      sfx,
      music,
      musicTone,
      ambient,
      ambientIn,
      boss,
      hitstopDuck,
      windSource,
      windBand,
      windLow,
      windGain,
      reverbIn,
      delayIn,
      noise: this.makeNoise(ctx, 2),
    };
  }

  /** Seamless-looping pink-ish noise (Kellet filter) with an equal-power-free linear seam crossfade. */
  private makeWindBed(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const seam = Math.floor(ctx.sampleRate * 0.25);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let peak = 0.0001;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < len + seam; i++) {
      const w = this.rng() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      const sample = Math.fround(b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362);
      if (i < len) {
        data[i] = sample;
        if (i >= seam) peak = Math.max(peak, Math.abs(sample));
      } else {
        const j = i - len;
        const blend = j / seam;
        const mixed = data[j] * blend + sample * (1 - blend);
        data[j] = mixed;
        peak = Math.max(peak, Math.abs(mixed));
      }
      b6 = w * 0.115926;
    }
    const norm = 0.85 / peak;
    for (let i = 0; i < len; i++) data[i] *= norm;
    return buffer;
  }

  private windScaleFor(phase: GamePhase): number {
    switch (phase) {
      case 'playing':
        return 1;
      case 'levelup':
        return 0.6;
      case 'paused':
        return 0.22;
      case 'title':
        return 0.35;
      default:
        return 0.3;
    }
  }

  private applyWind(): void {
    const g = this.graph;
    if (!g || this.disposed) return;
    const wallMs = performance.now();
    if (this.lastWindLevel >= 0 && wallMs < this.nextWindUpdate) return;
    this.nextWindUpdate = wallMs + 32;
    const calm = this.windReduced || this.lowQuality;
    const strength = this.windStrength;
    const gust = this.windGust;
    const bed = 0.22 + 0.2 * strength;
    const swell = calm ? 0.08 * gust : gust * (0.42 + 0.22 * strength);
    const level = (bed + swell) * this.windPhaseScale * WIND_MAX;
    const freq = calm ? 300 + 80 * strength : 260 + 110 * strength + 340 * gust;
    if (Math.abs(level - this.lastWindLevel) < 0.0005 && Math.abs(freq - this.lastWindFreq) < 5) return;
    if (g.ctx.state !== 'running') return;
    const now = g.ctx.currentTime;
    this.lastWindLevel = level;
    this.lastWindFreq = freq;
    const tc = calm ? 0.7 : 0.28;
    g.windGain.gain.cancelScheduledValues(now);
    g.windGain.gain.setTargetAtTime(level, now, tc);
    g.windBand.frequency.cancelScheduledValues(now);
    g.windBand.frequency.setTargetAtTime(freq, now, tc * 1.4);
  }

  /** Beat clock + smoothed lub-dub pulse; fires the audio doublet on the very same trigger. */
  private updateHeartbeat(dt: number, snapshot: WorldSnapshot): void {
    const p = snapshot.player;
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    const lowZone = p.maxHp * 0.25;
    const active = snapshot.phase === 'playing' && p.hp > 0 && p.hp <= lowZone;
    let raw = 0;
    if (active) {
      const urgency = 1 - p.hp / lowZone;
      this.heartbeatTimer -= step / (0.98 - 0.3 * urgency);
      this.heartbeatAge = Math.min(10, this.heartbeatAge + step);
      if (this.heartbeatTimer <= 0) {
        this.heartbeatTimer = 1;
        this.heartbeatAge = 0;
        this.heartbeatDubDelay = 0.21 - 0.045 * urgency;
        this.playHeartbeat(urgency);
      }
      const beat = (x: number): number => (x < 0 ? 0 : x < 0.035 ? x / 0.035 : Math.exp(-(x - 0.035) / 0.11));
      raw = Math.max(beat(this.heartbeatAge), 0.8 * beat(this.heartbeatAge - this.heartbeatDubDelay)) * (0.75 + 0.25 * urgency);
    } else {
      this.heartbeatTimer = 0;
      this.heartbeatAge = 10;
    }
    const rate = raw > this.heartbeatPulse ? 38 : 9;
    this.heartbeatPulse += (raw - this.heartbeatPulse) * (1 - Math.exp(-rate * step));
    if (this.heartbeatPulse < 0.001) this.heartbeatPulse = 0;
  }

  /**
   * Pitch / volume jitter with anti-repeat sign memory: consecutive calls with the same key tend
   * to land on opposite sides of center, so repeated sounds never feel machine-gunned.
   */
  private vary(key: string, pitchSpan: number, volSpan: number): { pitch: number; vol: number } {
    const mem = this.jitterMemory.get(key) ?? { p: 0, v: 0 };
    const draw = (last: number): number => {
      let sign = this.rng() < 0.5 ? -1 : 1;
      if (sign === last && this.rng() < 0.7) sign = -sign;
      return sign * (0.35 + 0.65 * this.rng());
    };
    const p = draw(Math.sign(mem.p));
    const v = draw(Math.sign(mem.v));
    this.jitterMemory.set(key, { p, v });
    return { pitch: 1 + p * pitchSpan, vol: 1 + v * volSpan };
  }

  private makeNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = this.rng() * 2 - 1;
    return buffer;
  }

  private makeImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let smooth = 0;
      const preDelay = Math.ceil(ctx.sampleRate * 0.012);
      // Interpolate the slow decay between 32-sample anchors; keep every seeded noise sample.
      for (let start = 0; start < len; start += 32) {
        const end = Math.min(len, start + 32);
        let gain = Math.pow(1 - start / len, decay);
        const delta = (Math.pow(1 - end / len, decay) - gain) / (end - start);
        for (let i = start; i < end; i++, gain += delta) {
          const n = this.rng() * 2 - 1;
          smooth = smooth * 0.35 + n * 0.65;
          data[i] = i < preDelay ? 0 : smooth * gain;
        }
      }
    }
    return buffer;
  }

  /* ================================================================ */
  /* Unlock & gating                                                   */
  /* ================================================================ */

  private readonly onGesture = (): void => {
    this.unlock();
  };

  private markUnlocked(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    this.removeGestureListeners();
    this.nextStepTime = 0;
  }

  private removeGestureListeners(): void {
    for (const type of this.gestureEvents) {
      window.removeEventListener(type, this.onGesture, { capture: true });
    }
  }

  private activeGraph(): AudioGraph | null {
    const g = this.graph;
    if (!g || this.muted || this.disposed || g.ctx.state !== 'running') return null;
    return g;
  }

  /**
   * Voice limiter: rejects a sound if the same key fired within `minGap`
   * seconds or if the global SFX voice budget is exhausted (unless priority).
   */
  private claim(key: string, minGap: number, duration: number, priority = false): AudioGraph | null {
    const g = this.activeGraph();
    if (!g) return null;
    const now = g.ctx.currentTime;
    const last = this.lastPlayed.get(key);
    if (last !== undefined && now - last < minGap) return null;
    let alive = 0;
    for (let i = 0; i < this.voiceEnds.length; i++) {
      if (this.voiceEnds[i] > now) this.voiceEnds[alive++] = this.voiceEnds[i];
    }
    this.voiceEnds.length = alive;
    if (!priority && alive >= MAX_SFX_VOICES) return null;
    this.lastPlayed.set(key, now);
    this.voiceEnds.push(now + duration);
    return g;
  }

  /* ================================================================ */
  /* Primitives                                                        */
  /* ================================================================ */

  // A layered voice passes its shared filter to its longest tone for cleanup on the audio clock.
  private tone(g: AudioGraph, o: ToneOpts, releaseFilter?: BiquadFilterNode): void {
    const { ctx } = g;
    const osc = ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(Math.max(1, o.freq), o.t);
    if (o.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.freqEnd), o.t + (o.glide ?? o.attack + o.release));
    }
    if (o.detune) osc.detune.setValueAtTime(o.detune, o.t);
    const env = ctx.createGain();
    const peak = Math.max(0.0002, o.peak);
    const holdEnd = o.t + o.attack + (o.hold ?? 0);
    env.gain.setValueAtTime(0.0001, o.t);
    env.gain.linearRampToValueAtTime(peak, o.t + o.attack);
    if (o.hold) env.gain.setValueAtTime(peak, holdEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, holdEnd + o.release);
    osc.connect(env);
    env.connect(o.out);
    osc.start(o.t);
    osc.stop(holdEnd + o.release + 0.03);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
      releaseFilter?.disconnect();
    };
  }

  private noise(g: AudioGraph, o: NoiseOpts): void {
    const { ctx } = g;
    const src = ctx.createBufferSource();
    src.buffer = g.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = o.filter;
    filter.frequency.setValueAtTime(Math.max(20, o.freq), o.t);
    if (o.freqEnd !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, o.freqEnd), o.t + o.attack + (o.hold ?? 0) + o.release);
    }
    filter.Q.value = o.q ?? 0.8;
    const env = ctx.createGain();
    const peak = Math.max(0.0002, o.peak);
    const holdEnd = o.t + o.attack + (o.hold ?? 0);
    env.gain.setValueAtTime(0.0001, o.t);
    env.gain.linearRampToValueAtTime(peak, o.t + o.attack);
    if (o.hold) env.gain.setValueAtTime(peak, holdEnd);
    env.gain.exponentialRampToValueAtTime(0.0001, holdEnd + o.release);
    src.connect(filter);
    filter.connect(env);
    env.connect(o.out);
    src.start(o.t, this.rng() * 1.5);
    src.stop(holdEnd + o.release + 0.03);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      env.disconnect();
    };
  }

  /** Soft hammered-string piano: detuned fundamentals, decaying partials, felt hammer thump. */
  private piano(g: AudioGraph, midi: number, t: number, vel: number, out: AudioNode, volume = 1): void {
    const { ctx } = g;
    const f = mtof(midi);
    const low = midi < 52;
    const length = (low ? 4.2 : 3.0) * (0.75 + vel * 0.5);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900 + vel * 3800, t);
    lp.frequency.exponentialRampToValueAtTime(500 + vel * 900, t + length * 0.6);
    lp.Q.value = 0.3;
    lp.connect(out);
    const peak = vel * 0.16 * volume;
    this.tone(g, { freq: f, t, attack: 0.005, release: length, peak: peak * 0.55, out: lp, detune: -2.5 }, lp);
    this.tone(g, { freq: f, t, attack: 0.005, release: length * 0.92, peak: peak * 0.5, out: lp, detune: 2.5 });
    this.tone(g, { type: 'triangle', freq: f * 2, t, attack: 0.004, release: length * 0.45, peak: peak * 0.22, out: lp });
    this.tone(g, { freq: f * 3.005, t, attack: 0.003, release: length * 0.25, peak: peak * 0.09, out: lp });
    this.noise(g, {
      t,
      attack: 0.001,
      release: 0.045,
      peak: vel * 0.035 * volume,
      out: lp,
      filter: 'bandpass',
      freq: Math.min(5200, f * 4),
      q: 1.4,
    });
  }

  /** Breathy ocarina / wooden flute with delayed vibrato and air noise. */
  private ocarina(g: AudioGraph, midi: number, t: number, dur: number, vel: number, out: AudioNode): void {
    const { ctx } = g;
    const f = mtof(midi);
    const env = ctx.createGain();
    const peak = vel * 0.13;
    const attack = 0.09;
    const release = 0.42;
    const end = t + Math.max(attack, dur) + release;
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(peak, t + attack);
    env.gain.setValueAtTime(peak * 0.92, t + Math.max(attack, dur));
    env.gain.exponentialRampToValueAtTime(0.0001, end);
    env.connect(out);

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.1;
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(0, t);
    lfoGain.gain.linearRampToValueAtTime(0, t + 0.22);
    lfoGain.gain.linearRampToValueAtTime(f * 0.011, t + 0.6);
    lfo.connect(lfoGain);

    const voices: Array<[OscillatorType, number, number]> = [
      ['sine', 1, 1],
      ['triangle', 1, 0.22],
      ['sine', 2, 0.07],
    ];
    const oscs: OscillatorNode[] = [];
    for (const [type, mult, amp] of voices) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(f * mult * 0.982, t);
      osc.frequency.exponentialRampToValueAtTime(f * mult, t + 0.08);
      lfoGain.connect(osc.frequency);
      const g2 = ctx.createGain();
      g2.gain.value = amp;
      osc.connect(g2);
      g2.connect(env);
      osc.start(t);
      osc.stop(end + 0.05);
      oscs.push(osc);
    }
    lfo.start(t);
    lfo.stop(end + 0.05);
    oscs[0].onended = () => {
      env.disconnect();
      lfoGain.disconnect();
    };
    this.noise(g, {
      t,
      attack: 0.05,
      hold: Math.max(0, dur - 0.1),
      release: 0.3,
      peak: vel * 0.018,
      out,
      filter: 'bandpass',
      freq: f * 2.2,
      q: 2.2,
    });
  }

  private marimba(g: AudioGraph, midi: number, t: number, vel: number, out: AudioNode): void {
    const f = mtof(midi);
    this.tone(g, { freq: f, t, attack: 0.003, release: 0.55, peak: vel * 0.2, out });
    this.tone(g, { freq: f * 3.99, t, attack: 0.002, release: 0.08, peak: vel * 0.07, out });
    this.tone(g, { type: 'triangle', freq: f * 0.5, t, attack: 0.004, release: 0.25, peak: vel * 0.06, out });
  }

  private taiko(g: AudioGraph, t: number, vel: number, out: AudioNode): void {
    this.tone(g, { freq: 96, freqEnd: 46, glide: 0.28, t, attack: 0.003, release: 0.6, peak: vel * 0.75, out });
    this.tone(g, { freq: 190, freqEnd: 120, glide: 0.1, t, attack: 0.002, release: 0.12, peak: vel * 0.16, out });
    this.noise(g, { t, attack: 0.002, release: 0.18, peak: vel * 0.22, out, filter: 'lowpass', freq: 520, q: 0.7 });
  }

  /** Inharmonic struck bell / ancient stone resonance. */
  private bell(g: AudioGraph, midi: number, t: number, vel: number, out: AudioNode, length = 2.4): void {
    const f = mtof(midi);
    const partials: Array<[number, number, number]> = [
      [1, 1, 1],
      [2.76, 0.42, 0.6],
      [5.4, 0.2, 0.35],
      [8.93, 0.09, 0.2],
    ];
    for (const [mult, amp, len] of partials) {
      this.tone(g, { freq: f * mult, t, attack: 0.003, release: length * len, peak: vel * 0.12 * amp, out });
    }
  }

  /** Bright harp / glass chime pluck for pickups & UI. */
  private chime(g: AudioGraph, freq: number, t: number, peak: number, out: AudioNode, length = 0.6): void {
    this.tone(g, { freq, t, attack: 0.002, release: length, peak, out });
    this.tone(g, { freq: freq * 2, t, attack: 0.002, release: length * 0.5, peak: peak * 0.3, out });
    this.tone(g, { type: 'triangle', freq: freq * 3.01, t, attack: 0.001, release: length * 0.22, peak: peak * 0.12, out });
  }

  /** Warm filtered brass / horn. */
  private brass(g: AudioGraph, midi: number, t: number, dur: number, vel: number, out: AudioNode, attack = 0.07): void {
    const { ctx } = g;
    const f = mtof(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.2;
    lp.frequency.setValueAtTime(260, t);
    lp.frequency.linearRampToValueAtTime(380 + vel * 2200, t + attack + 0.05);
    lp.frequency.setTargetAtTime(320 + vel * 1100, t + attack + 0.1, dur * 0.5);
    lp.connect(out);
    this.tone(g, { type: 'sawtooth', freq: f, t, attack, hold: dur, release: 0.35, peak: vel * 0.07, out: lp, detune: -6 });
    this.tone(g, { type: 'sawtooth', freq: f, t, attack, hold: dur, release: 0.35, peak: vel * 0.07, out: lp, detune: 6 });
    this.tone(g, { freq: f * 0.5, t, attack, hold: dur, release: 0.4, peak: vel * 0.05, out: lp }, lp);
  }

  private drone(g: AudioGraph, midi: number, t: number, dur: number, vel: number, out: AudioNode): void {
    const { ctx } = g;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 340;
    lp.Q.value = 2;
    lp.connect(out);
    const f = mtof(midi);
    this.tone(g, { type: 'sawtooth', freq: f, t, attack: dur * 0.4, hold: dur * 0.2, release: dur * 0.5, peak: vel * 0.11, out: lp, detune: -5 });
    this.tone(g, { type: 'sawtooth', freq: f, t, attack: dur * 0.4, hold: dur * 0.2, release: dur * 0.5, peak: vel * 0.11, out: lp, detune: 5 }, lp);
  }

  /* ================================================================ */
  /* Adaptive music                                                    */
  /* ================================================================ */

  private modeFor(s: WorldSnapshot): MusicMode {
    switch (s.phase) {
      case 'title':
        return 'title';
      case 'victory':
        return 'victory';
      case 'gameover':
        return 'defeat';
      default:
        return s.activeBoss && s.activeBoss.hp > 0 ? 'boss' : 'explore';
    }
  }

  private setMode(mode: MusicMode): void {
    const prev = this.mode;
    this.mode = mode;
    const g = this.graph;
    if (!g) return;
    const now = g.ctx.currentTime;
    const ambientTarget = mode === 'boss' || mode === 'silent' ? 0 : mode === 'defeat' ? 0.8 : 1;
    const bossTarget = mode === 'boss' ? 1 : 0;
    g.ambient.gain.cancelScheduledValues(now);
    g.ambient.gain.setTargetAtTime(ambientTarget, now, mode === 'boss' ? 0.5 : 1.1);
    g.boss.gain.cancelScheduledValues(now);
    g.boss.gain.setTargetAtTime(bossTarget, now, mode === 'boss' ? 0.6 : 1.4);
    // Re-phrase from the top of a bar, but let the outgoing layer ring out.
    this.step = 0;
    this.phraseRemaining = 0;
    if (prev !== mode) this.nextMotifAt = now + (mode === 'title' ? 3.5 : mode === 'defeat' ? 2.5 : 9);
  }

  private applyDuck(phase: GamePhase): void {
    const g = this.graph;
    if (!g) return;
    const key = phase === 'paused' ? 'paused' : phase === 'levelup' ? 'levelup' : 'open';
    const wallMs = performance.now();
    if (key !== this.duckKey) {
      this.nextCutoffUpdate = 0;
      this.duckKey = key;
      const vol = key === 'paused' ? MUSIC_VOLUME * 0.45 : key === 'levelup' ? MUSIC_VOLUME * 0.75 : MUSIC_VOLUME;
      g.music.gain.setTargetAtTime(vol, g.ctx.currentTime, 0.25);
    }
    if (wallMs < this.nextCutoffUpdate) return;
    const playCutoff = this.mode === 'explore' || this.mode === 'boss' ? 3600 + 10800 * this.combatIntensity : 16000;
    const cutoff = key === 'paused' ? 900 : key === 'levelup' ? 2600 : playCutoff;
    if (Math.abs(cutoff - this.lastCutoff) > 100) {
      g.musicTone.frequency.setTargetAtTime(cutoff, g.ctx.currentTime, 0.3);
      this.lastCutoff = cutoff;
      this.nextCutoffUpdate = wallMs + 32;
    }
  }

  private scheduleMusic(): void {
    const g = this.activeGraph();
    if (!g || this.mode === 'silent') {
      this.nextStepTime = 0;
      return;
    }
    const now = g.ctx.currentTime;
    if (this.nextStepTime < now - 0.05) this.nextStepTime = now + 0.08;
    const stepDur = this.mode === 'boss' ? BOSS_STEP : AMBIENT_STEP;
    let guard = 0;
    while (this.nextStepTime < now + LOOKAHEAD && guard++ < 16) {
      if (this.mode === 'boss') this.scheduleBossStep(g, this.nextStepTime, this.step);
      else this.scheduleAmbientStep(g, this.nextStepTime, this.step);
      this.nextStepTime += stepDur;
      this.step++;
    }
  }

  private scheduleAmbientStep(g: AudioGraph, t: number, step: number): void {
    const mode = this.mode;
    const out = g.ambientIn;
    const barStep = step % 8;
    const bar = Math.floor(step / 8);
    const prog = mode === 'defeat' ? PROGRESSION_MINOR : PROGRESSION_MAJOR;
    const chord = prog[Math.floor(bar / 2) % prog.length];
    const drive = mode === 'explore' ? this.combatIntensity : 0;
    const density = mode === 'title' ? 0.24 : mode === 'defeat' ? 0.13 : mode === 'victory' ? 0.4 : 0.25 + 0.53 * drive;
    const human = () => t + this.rand(0, 0.018);

    if (drive > 0.08 && (barStep === 0 || barStep === 4 || (barStep === 6 && this.rng() < drive))) {
      const accent = barStep === 0 ? 0.19 : 0.11;
      this.taiko(g, t, accent * drive, out);
    }

    // Left hand: bass on chord changes, soft octave answer on the off-bar.
    if (barStep === 0 && bar % 2 === 0) {
      this.piano(g, chord.bass, t, 0.46 + 0.15 * drive, out);
      if (this.rng() < 0.55) this.piano(g, chord.bass + (this.rng() < 0.5 ? 7 : 12), t + 0.03, 0.24, out);
    } else if (barStep === 0 && this.rng() < 0.45 + 0.5 * drive) {
      this.piano(g, chord.bass + 12, t, 0.26, out);
    } else if (barStep === 4 && this.rng() < 0.25 + 0.6 * drive) {
      this.piano(g, chord.bass + 7, human(), 0.18 + drive * 0.16, out);
    }

    // Right hand: wandering arpeggio fragments.
    if (barStep !== 0 && this.rng() < density) {
      this.arpIndex = clamp(this.arpIndex + (this.rng() < 0.62 ? 1 : -1), 0, chord.tones.length - 1);
      if (this.arpIndex === chord.tones.length - 1 && this.rng() < 0.5) this.arpIndex = 1;
      const lift = mode === 'victory' && this.rng() < 0.35 ? 12 : 0;
      this.piano(g, chord.tones[this.arpIndex] + lift, human(), 0.2 + this.rng() * 0.12, out);
    }

    // Occasional melodic phrase in the upper register.
    if (barStep === 0 && this.phraseRemaining <= 0 && this.rng() < (mode === 'defeat' ? 0.12 : 0.34)) {
      this.phraseRemaining = 2 + Math.floor(this.rng() * 3);
      this.melodyIndex = Math.floor(this.rand(1, MELODY.length - 2));
    }
    if (this.phraseRemaining > 0 && barStep % 2 === 0 && this.rng() < 0.75) {
      this.melodyIndex = clamp(this.melodyIndex + this.pick([-1, -1, 1, 1, 2, -2]), 0, MELODY.length - 1);
      const midi = MELODY[this.melodyIndex] - (mode === 'defeat' ? 12 : 0);
      this.piano(g, midi, human(), 0.26 + this.rng() * 0.08, out);
      this.phraseRemaining--;
    }

    // Breathy ocarina motif every ~18–32 s.
    if (barStep === 0 && t >= this.nextMotifAt) {
      this.playOcarinaMotif(g, t + AMBIENT_STEP * 2, mode === 'defeat');
      this.nextMotifAt = t + this.rand(18, 32);
    }
  }

  private playOcarinaMotif(g: AudioGraph, t: number, low: boolean): void {
    const scale = low ? OCARINA_LOW : OCARINA_NOTES;
    let idx = Math.floor(this.rand(1, scale.length - 2));
    const count = 3 + Math.floor(this.rng() * 3);
    let time = t;
    for (let i = 0; i < count; i++) {
      const last = i === count - 1;
      const beats = last ? 4 : this.pick([1, 2, 2, 3]);
      const dur = beats * AMBIENT_STEP * (low ? 1.3 : 1);
      this.ocarina(g, scale[idx], time, dur * 0.92, last ? 0.85 : 0.75, g.ambientIn);
      time += dur;
      idx = clamp(idx + this.pick([-2, -1, 1, 1, 2]), 0, scale.length - 1);
    }
  }

  private scheduleBossStep(g: AudioGraph, t: number, step: number): void {
    const out = g.boss;
    const barStep = step % 8;
    const bar = Math.floor(step / 8);
    const transpose = BOSS_TRANSPOSE[bar % BOSS_TRANSPOSE.length];

    const hit = TAIKO_PATTERN[barStep];
    if (hit > 0) this.taiko(g, t, hit * (bar % 4 === 3 && barStep >= 4 ? 1.15 : 1), out);
    else if (this.rng() < 0.1) this.taiko(g, t, 0.16, out);

    this.marimba(g, BOSS_OSTINATO[barStep] + transpose, t, barStep % 4 === 0 ? 0.34 : 0.24, out);

    if (barStep === 0 && bar % 2 === 0) {
      const dur = BOSS_STEP * 16;
      this.drone(g, 26 + transpose, t, dur, 0.9, out);
      this.drone(g, 33 + transpose, t, dur, 0.55, out);
      this.piano(g, 38 + transpose, t, 0.5, out);
      this.piano(g, 45 + transpose, t + 0.02, 0.32, out);
    }
    // Phrygian tension shimmer: D + E♭ high, barely there.
    if (barStep === 0 && bar % 4 === 2) {
      this.tone(g, { freq: mtof(74), t, attack: 1.2, hold: 0.6, release: 1.6, peak: 0.018, out });
      this.tone(g, { freq: mtof(75), t, attack: 1.2, hold: 0.6, release: 1.6, peak: 0.014, out });
    }
    if (barStep === 4 && bar % 4 === 3) this.brass(g, 50 + transpose, t, BOSS_STEP * 3, 0.55, out, 0.12);
  }

  private onPhaseChange(prev: GamePhase | null, next: GamePhase): void {
    if (prev === null) return;
    if (next === 'gameover') this.sfxDefeatSting();
    if (next === 'victory') {
      const g = this.graph;
      if (g && g.ctx.currentTime - this.lastFanfareAt > 3) this.sfxBossDefeated();
    }
  }

  /* ================================================================ */
  /* SFX                                                               */
  /* ================================================================ */

  private sfxWeaponCast(id: WeaponId, evolved: boolean, level = 1): void {
    const g = this.claim(`cast_${id}`, id === 'spirit_orbs' ? 0.12 : 0.07, 0.4);
    if (!g) return;
    const t = g.ctx.currentTime + 0.004;
    const j = this.vary(`cast_${id}`, 0.05, 0.12);
    const p = j.pitch;
    const st = 12 * Math.log2(p);
    const out = g.sfx;
    const boost = (evolved ? 1.25 : 1) * (1 + (level - 1) * 0.04);
    switch (id) {
      case 'gale_blade': {
        this.noise(g, { t, attack: 0.02, release: 0.17, peak: 0.2 * boost * j.vol, out, filter: 'bandpass', freq: this.rand(800, 1000) * p, freqEnd: 4200 * p, q: 1.3 });
        this.noise(g, { t: t + 0.01, attack: 0.01, release: 0.1, peak: 0.05 * j.vol, out, filter: 'highpass', freq: 5200 });
        this.tone(g, { freq: 540 * p, freqEnd: 260 * p, t, attack: 0.005, release: 0.1, peak: 0.04 * j.vol, out });
        // Airy second layer + bright steel transient so the swipe reads crisp, not just whooshy.
        this.noise(g, { t: t + 0.015, attack: 0.03, release: 0.14, peak: 0.06 * boost * j.vol, out, filter: 'bandpass', freq: 2600 * p, freqEnd: 7400 * p, q: 2.2 });
        this.tone(g, { type: 'triangle', freq: 3100 * p, freqEnd: 2300 * p, t, attack: 0.001, release: 0.05, peak: 0.028 * j.vol, out });
        if (evolved) {
          this.noise(g, { t: t + 0.06, attack: 0.02, release: 0.2, peak: 0.16 * j.vol, out, filter: 'bandpass', freq: 1200, freqEnd: 5200, q: 1.1 });
          this.chime(g, mtof(this.pick(ORB_NOTES)), t + 0.05, 0.03 * j.vol, out, 0.4);
        }
        break;
      }
      case 'rune_boomerang': {
        const ctx = g.ctx;
        const osc = ctx.createOscillator();
        osc.frequency.setValueAtTime(1350 * p, t);
        osc.frequency.linearRampToValueAtTime(2100 * p, t + 0.18);
        osc.frequency.linearRampToValueAtTime(1500 * p, t + 0.4);
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 17;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 140;
        lfo.connect(lfoGain);
        lfoGain.connect(osc.frequency);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, t);
        env.gain.linearRampToValueAtTime(0.045 * boost * j.vol, t + 0.05);
        env.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
        osc.connect(env);
        env.connect(out);
        osc.start(t);
        lfo.start(t);
        osc.stop(t + 0.45);
        lfo.stop(t + 0.45);
        osc.onended = () => {
          env.disconnect();
          lfoGain.disconnect();
        };
        this.noise(g, { t, attack: 0.04, release: 0.32, peak: 0.05 * j.vol, out, filter: 'bandpass', freq: 1900, freqEnd: 2600, q: 5 });
        break;
      }
      case 'spirit_orbs': {
        const n = this.pick(ORB_NOTES) + st;
        this.chime(g, mtof(n), t, 0.05 * boost * j.vol, out, 0.7);
        this.chime(g, mtof(n + 7), t + 0.04, 0.025 * j.vol, g.reverbIn, 0.9);
        break;
      }
      case 'ember_bombs': {
        this.tone(g, { freq: 320 * p, freqEnd: 170 * p, t, attack: 0.004, release: 0.09, peak: 0.12 * j.vol, out });
        this.noise(g, { t: t + 0.02, attack: 0.02, hold: 0.1, release: 0.18, peak: 0.05 * boost * j.vol, out, filter: 'highpass', freq: 3200, freqEnd: 5200 });
        for (let i = 0; i < 3; i++) {
          this.noise(g, { t: t + 0.05 + i * this.rand(0.04, 0.07), attack: 0.001, release: 0.02, peak: 0.05 * j.vol, out, filter: 'highpass', freq: 4000 });
        }
        break;
      }
      case 'skyfall_arrows': {
        this.tone(g, { type: 'triangle', freq: 230 * p, freqEnd: 205 * p, t, attack: 0.002, release: 0.26, peak: 0.14 * j.vol, out });
        this.tone(g, { freq: 460, t, attack: 0.002, release: 0.12, peak: 0.04 * j.vol, out });
        this.noise(g, { t, attack: 0.001, release: 0.03, peak: 0.08 * j.vol, out, filter: 'bandpass', freq: 2400, q: 2 });
        this.bell(g, this.pick([90, 93, 95]) + st, t + 0.05, 0.25 * boost * j.vol, g.reverbIn, 1.4);
        break;
      }
      case 'gale_pulse': {
        this.noise(g, { t, attack: 0.12, release: 0.45, peak: 0.2 * boost * j.vol, out, filter: 'lowpass', freq: 380 * p, freqEnd: 2600 * p, q: 1.1 });
        this.tone(g, { freq: 110 * p, freqEnd: 220 * p, t, attack: 0.08, release: 0.38, peak: 0.07 * j.vol, out });
        if (evolved) this.chime(g, mtof(81), t + 0.1, 0.03, g.reverbIn, 1);
        break;
      }
      default:
        break;
    }
  }

  private sfxWeaponAbility(weaponId: WeaponId, ability: string, evolved: boolean): void {
    void weaponId;
    const g = this.claim(`ability_${ability}`, 0.06, 0.45);
    if (!g) return;
    const t = g.ctx.currentTime + 0.004;
    const out = g.sfx;
    switch (ability) {
      case 'backcut':
        this.noise(g, { t: t + 0.035, attack: 0.012, release: 0.13, peak: 0.14, out, filter: 'bandpass', freq: 1450, freqEnd: 4800, q: 1.6 });
        break;
      case 'third_beat':
        this.noise(g, { t, attack: 0.015, release: 0.28, peak: 0.26, out, filter: 'bandpass', freq: 580, freqEnd: 3800, q: 1.0 });
        this.tone(g, { type: 'triangle', freq: 420, freqEnd: 170, t, attack: 0.005, release: 0.2, peak: 0.14, out });
        this.chime(g, mtof(81), t + 0.03, 0.045, out, 0.38);
        break;
      case 'wind_edge':
        this.noise(g, { t, attack: 0.008, release: 0.16, peak: 0.12, out, filter: 'highpass', freq: 3400, freqEnd: 6200 });
        this.tone(g, { freq: 1180, freqEnd: 740, t, attack: 0.004, release: 0.12, peak: 0.045, out });
        break;
      case 'dash_cut':
        this.noise(g, { t, attack: 0.008, release: 0.22, peak: 0.24, out, filter: 'bandpass', freq: 1100, freqEnd: 5600, q: 1.2 });
        this.chime(g, mtof(evolved ? 88 : 83), t + 0.015, 0.055, out, 0.35);
        break;
      case 'tempest_cross':
        this.noise(g, { t, attack: 0.015, release: 0.34, peak: 0.26, out, filter: 'bandpass', freq: 900, freqEnd: 5200, q: 1.1 });
        this.chime(g, mtof(86), t + 0.02, 0.05, out, 0.45);
        this.chime(g, mtof(90), t + 0.07, 0.045, g.reverbIn, 0.55);
        break;
      case 'cutting_gust':
        this.noise(g, { t, attack: 0.03, hold: 0.14, release: 0.32, peak: 0.14, out, filter: 'bandpass', freq: 1600, freqEnd: 3400, q: 2.4 });
        this.tone(g, { freq: 620, freqEnd: 920, t, attack: 0.02, release: 0.24, peak: 0.04, out });
        break;
      case 'boomerang_ricochet':
      case 'boomerang_bounce_hit':
        this.chime(g, mtof(ability === 'boomerang_ricochet' ? 88 : 93), t, 0.055, out, 0.35);
        this.noise(g, { t, attack: 0.002, release: 0.06, peak: 0.12, out, filter: 'bandpass', freq: 3200, freqEnd: 5200, q: 3.5 });
        break;
      case 'twin_arc':
        this.tone(g, { freq: 1480, freqEnd: 2150, t: t + 0.04, attack: 0.02, release: 0.24, peak: 0.035, out });
        break;
      case 'catch_and_throw':
        this.chime(g, mtof(90), t, 0.065, out, 0.32);
        this.noise(g, { t: t + 0.03, attack: 0.008, release: 0.18, peak: 0.15, out, filter: 'bandpass', freq: 2100, freqEnd: 4600, q: 2.4 });
        break;
      case 'chakram_pull':
        this.noise(g, { t, attack: 0.01, release: 0.26, peak: 0.22, out, filter: 'bandpass', freq: 1400, freqEnd: 5800, q: 1.5 });
        this.chime(g, mtof(86), t, 0.06, out, 0.55);
        this.chime(g, mtof(93), t + 0.04, 0.05, g.reverbIn, 0.65);
        break;
      case 'chakram_surge':
        this.chime(g, mtof(83), t, 0.04, g.reverbIn, 0.55);
        break;
      case 'breathing_orbit':
        // Lv2 Breathing Orbit: warm dual-voice inhaling harmonic swell
        this.tone(g, { type: 'sine', freq: 392, freqEnd: 523, t, attack: 0.14, release: 0.34, peak: 0.065, out });
        this.tone(g, { type: 'sine', freq: 587, freqEnd: 784, t: t + 0.04, attack: 0.12, release: 0.32, peak: 0.045, out: g.reverbIn });
        this.noise(g, { t, attack: 0.1, release: 0.28, peak: 0.035, out, filter: 'bandpass', freq: 950, freqEnd: 1700, q: 2.4 });
        break;
      case 'kindred_threads':
        // Lv3 Kindred Threads: 3-note ascending Sheikah crystalline harp triad
        [76, 81, 88].forEach((m, i) => this.chime(g, mtof(m), t + i * 0.055, 0.05, i === 2 ? g.reverbIn : out, 0.65));
        break;
      case 'kindred_thread_zap':
        // Subtle luminous string pluck when an enemy crosses a Kindred Thread
        this.tone(g, { type: 'triangle', freq: 1180, freqEnd: 760, t, attack: 0.002, release: 0.09, peak: 0.045, out });
        this.chime(g, mtof(91), t, 0.03, out, 0.2);
        break;
      case 'spirit_block':
        this.chime(g, mtof(93), t, 0.07, out, 0.4);
        this.noise(g, { t, attack: 0.002, release: 0.07, peak: 0.14, out, filter: 'bandpass', freq: 3600, freqEnd: 6200, q: 3 });
        break;
      case 'spirit_seeker_launch':
        this.tone(g, { freq: 920, freqEnd: 1980, t, attack: 0.015, release: 0.2, peak: 0.055, out });
        this.chime(g, mtof(86), t, 0.045, out, 0.35);
        break;
      case 'spirit_seeker_hit':
        this.bell(g, 81, t, 0.45, out, 0.9);
        this.tone(g, { freq: 240, freqEnd: 85, t, attack: 0.003, release: 0.16, peak: 0.2, out });
        break;
      case 'sanctuary_beam':
        this.chime(g, mtof(95), t, 0.07, out, 0.45);
        this.tone(g, { type: 'sawtooth', freq: 1180, freqEnd: 460, t, attack: 0.005, release: 0.22, peak: 0.075, out });
        this.noise(g, { t, attack: 0.004, release: 0.2, peak: 0.16, out, filter: 'bandpass', freq: 2800, freqEnd: 5400, q: 2.2 });
        break;
      case 'scatter_pop':
        this.tone(g, { freq: 260, freqEnd: 80, t, attack: 0.002, release: 0.12, peak: 0.18, out });
        this.noise(g, { t, attack: 0.002, release: 0.12, peak: 0.15, out, filter: 'bandpass', freq: 1900, freqEnd: 480, q: 1.5 });
        break;
      case 'fuse_chain':
        this.tone(g, { freq: 180, freqEnd: 52, t, attack: 0.003, release: 0.26, peak: 0.26, out });
        this.noise(g, { t, attack: 0.002, release: 0.22, peak: 0.2, out, filter: 'lowpass', freq: 1800, freqEnd: 240 });
        break;
      case 'scorched_earth':
      case 'ember_storm':
        this.noise(g, { t, attack: 0.04, hold: 0.22, release: 0.45, peak: ability === 'ember_storm' ? 0.16 : 0.11, out, filter: 'bandpass', freq: 900, freqEnd: 1800, q: 1.2 });
        break;
      case 'twin_lob':
        this.tone(g, { freq: 380, freqEnd: 190, t: t + 0.07, attack: 0.004, release: 0.09, peak: 0.11, out });
        break;
      case 'amber_freeze':
        this.bell(g, 86, t, 0.5, out, 1.1);
        this.chime(g, mtof(93), t + 0.04, 0.07, g.reverbIn, 0.8);
        this.tone(g, { freq: 640, freqEnd: 320, t, attack: 0.01, release: 0.35, peak: 0.08, out });
        break;
      case 'amber_shatter':
        for (let i = 0; i < 4; i++) {
          this.chime(g, mtof(86 + i * 3), t + i * 0.025, 0.055, out, 0.3);
        }
        this.noise(g, { t, attack: 0.002, release: 0.25, peak: 0.24, out, filter: 'highpass', freq: 3000, freqEnd: 1400 });
        break;
      case 'marked_prey':
        this.chime(g, mtof(88), t, 0.055, out, 0.4);
        this.chime(g, mtof(95), t + 0.06, 0.045, g.reverbIn, 0.6);
        break;
      case 'rain_line':
        [81, 83, 86, 88, 93].forEach((m, i) => this.chime(g, mtof(m), t + i * 0.055, 0.05, out, 0.38));
        break;
      case 'shatterfall':
        this.chime(g, mtof(93), t, 0.05, out, 0.32);
        this.noise(g, { t, attack: 0.002, release: 0.14, peak: 0.13, out, filter: 'highpass', freq: 3800, freqEnd: 6200 });
        break;
      case 'sky_pin':
      case 'sky_pin_cancel':
        this.tone(g, { freq: 320, freqEnd: 110, t, attack: 0.002, release: 0.14, peak: 0.16, out });
        if (ability === 'sky_pin_cancel') this.bell(g, 90, t, 0.45, out, 0.85);
        break;
      case 'divine_vortex':
        this.noise(g, { t, attack: 0.25, hold: 0.35, release: 0.35, peak: 0.16, out, filter: 'bandpass', freq: 420, freqEnd: 2400, q: 1.8 });
        this.bell(g, 81, t + 0.05, 0.45, g.reverbIn, 1.4);
        this.bell(g, 88, t + 0.15, 0.35, g.reverbIn, 1.3);
        break;
      case 'divine_barrage':
        [86, 88, 90, 93, 98].forEach((m, i) => this.bell(g, m, t + i * 0.05, 0.35, out, 0.9));
        break;
      case 'echo_ring':
        this.noise(g, { t, attack: 0.04, release: 0.32, peak: 0.14, out, filter: 'bandpass', freq: 920, freqEnd: 3400, q: 1.3 });
        this.tone(g, { freq: 240, freqEnd: 460, t, attack: 0.02, release: 0.24, peak: 0.05, out });
        break;
      case 'updraft':
        this.noise(g, { t, attack: 0.02, release: 0.28, peak: 0.16, out, filter: 'bandpass', freq: 700, freqEnd: 4200, q: 1.8 });
        this.tone(g, { freq: 380, freqEnd: 980, t, attack: 0.015, release: 0.22, peak: 0.055, out });
        break;
      case 'return_to_sender':
        this.chime(g, mtof(90), t, 0.065, out, 0.32);
        this.noise(g, { t, attack: 0.005, release: 0.16, peak: 0.16, out, filter: 'bandpass', freq: 1800, freqEnd: 5600, q: 1.9 });
        break;
      case 'second_wind':
        [74, 78, 81, 86].forEach((m, i) => this.chime(g, mtof(m), t + i * 0.045, 0.06, out, 0.55));
        this.ocarina(g, 81, t + 0.06, 0.35, 0.65, g.reverbIn);
        break;
      case 'wind_shield_gain':
        this.chime(g, mtof(83), t, 0.045, g.reverbIn, 0.55);
        break;
      case 'wind_shield_absorb':
        this.chime(g, mtof(93), t, 0.08, out, 0.45);
        this.noise(g, { t, attack: 0.005, release: 0.28, peak: 0.22, out, filter: 'bandpass', freq: 1200, freqEnd: 4800, q: 1.1 });
        break;
      default:
        break;
    }
  }

  private sfxHit(crit: boolean): void {
    const g = this.claim(crit ? 'hit_crit' : 'hit', crit ? 0.075 : 0.035, crit ? 0.21 : 0.10);
    if (!g) return;
    const t = g.ctx.currentTime + 0.003;
    const j = this.vary(crit ? 'hit_crit' : 'hit', 0.1, 0.12);
    const out = g.sfx;
    const v = j.pitch;
    this.noise(g, { t, attack: 0.001, release: 0.032, peak: 0.16 * j.vol, out, filter: 'bandpass', freq: 2100 * v, q: 1.4 });
    // Bright impact transient: a razor click over the body thump.
    this.noise(g, { t, attack: 0.0005, release: 0.014, peak: (crit ? 0.1 : 0.06) * j.vol, out, filter: 'highpass', freq: 6200 * v });
    this.tone(g, { freq: (crit ? 235 : 180) * v, freqEnd: (crit ? 55 : 90) * v, t, attack: 0.002, release: crit ? 0.12 : 0.065, peak: (crit ? 0.27 : 0.16) * j.vol, out });
    if (crit) {
      this.tone(g, { type: 'triangle', freq: 1580 * v, t, attack: 0.001, release: 0.20, peak: 0.07 * j.vol, out });
      this.tone(g, { freq: 3970 * v, t, attack: 0.001, release: 0.085, peak: 0.035 * j.vol, out });
    }
  }

  private sfxKill(): void {
    const g = this.claim('kill', 0.04, 0.2);
    if (!g) return;
    const t = g.ctx.currentTime + 0.003;
    const j = this.vary('kill', 0.1, 0.12);
    const out = g.sfx;
    const v = 1.02 * j.pitch;
    this.tone(g, { type: 'triangle', freq: 340 * v, freqEnd: 1000 * v, t, attack: 0.002, release: 0.065, peak: 0.14 * j.vol, out });
    this.noise(g, { t: t + 0.01, attack: 0.008, release: 0.16, peak: 0.06 * j.vol, out, filter: 'highpass', freq: 1800 * v, freqEnd: 4200 * v });
  }

  private sfxBigKill(isBoss: boolean): void {
    const g = this.claim(isBoss ? 'kill_boss' : 'kill_elite', 0.1, 1.2, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.004;
    const j = this.vary(isBoss ? 'kill_boss' : 'kill_elite', 0.04, 0.08);
    const out = g.sfx;
    const scale = isBoss ? 1.3 : 1;
    this.tone(g, { freq: 92 * j.pitch, freqEnd: 36 * j.pitch, glide: 0.6, t, attack: 0.004, release: 0.9 * scale, peak: 0.42 * scale * j.vol, out });
    this.noise(g, { t, attack: 0.004, release: 0.7 * scale, peak: 0.28 * j.vol, out, filter: 'lowpass', freq: 900, freqEnd: 120 });
    this.bell(g, 50, t + 0.02, 0.6, g.reverbIn, 2.4);
    this.noise(g, { t: t + 0.02, attack: 0.02, release: 0.3, peak: 0.06 * j.vol, out, filter: 'highpass', freq: 2400 });
  }

  private sfxExplosion(kind: 'ember' | 'gale' | 'shrine' | 'boss_slam', evolved: boolean, radius: number): void {
    const g = this.claim(`boom_${kind}`, kind === 'boss_slam' ? 0.15 : 0.06, 0.7, kind !== 'ember');
    if (!g) return;
    const t = g.ctx.currentTime + 0.004;
    const out = g.sfx;
    const size = clamp(radius / 3, 0.7, 1.6) * (evolved ? 1.2 : 1);
    if (kind === 'gale') {
      this.noise(g, { t, attack: 0.03, release: 0.5, peak: 0.22 * size, out, filter: 'bandpass', freq: 500, freqEnd: 3000, q: 0.8 });
      this.tone(g, { freq: 150, freqEnd: 60, t, attack: 0.01, release: 0.35, peak: 0.16, out });
      return;
    }
    const deep = kind === 'boss_slam';
    this.tone(g, {
      freq: deep ? 90 : 124,
      freqEnd: deep ? 28 : 38,
      glide: deep ? 0.7 : 0.4,
      t,
      attack: 0.003,
      release: deep ? 0.95 : 0.5,
      peak: (deep ? 0.55 : 0.36) * size,
      out,
    });
    this.noise(g, { t, attack: 0.003, release: deep ? 0.8 : 0.55, peak: 0.3 * size, out, filter: 'lowpass', freq: 1500, freqEnd: 180 });
    for (let i = 0; i < 4; i++) {
      this.noise(g, { t: t + this.rand(0.02, 0.28), attack: 0.001, release: this.rand(0.015, 0.04), peak: 0.05, out, filter: 'highpass', freq: this.rand(3000, 6000) });
    }
    if (kind === 'shrine') {
      for (const m of [74, 78, 81, 86]) this.chime(g, mtof(m), t + 0.03, 0.03, g.reverbIn, 1.6);
    }
  }

  private sfxSkyfallStrike(evolved: boolean): void {
    const g = this.claim('skyfall', 0.06, 0.6);
    if (!g) return;
    const t = g.ctx.currentTime + 0.004;
    const out = g.sfx;
    this.bell(g, this.pick([86, 88, 90]), t, evolved ? 0.5 : 0.35, out, 1.2);
    this.tone(g, { freq: 140, freqEnd: 50, t, attack: 0.003, release: 0.3, peak: 0.24, out });
    this.noise(g, { t, attack: 0.002, release: 0.25, peak: 0.08, out, filter: 'highpass', freq: 4500, freqEnd: 2200 });
  }

  private sfxDash(): void {
    const g = this.claim('dash', 0.08, 0.25, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.003;
    const j = this.vary('dash', 0.06, 0.1);
    const out = g.sfx;
    this.noise(g, { t, attack: 0.015, release: 0.17, peak: 0.24 * j.vol, out, filter: 'bandpass', freq: 520 * j.pitch, freqEnd: 3400 * j.pitch, q: 0.9 });
    this.tone(g, { freq: 300 * j.pitch, freqEnd: 620 * j.pitch, t, attack: 0.01, release: 0.08, peak: 0.04 * j.vol, out });
  }

  private sfxHurt(): void {
    const g = this.claim('hurt', 0.15, 0.45, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.003;
    const out = g.sfx;
    const { ctx } = g;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 760;
    lp.connect(out);
    this.tone(g, { type: 'sawtooth', freq: mtof(45), t, attack: 0.006, release: 0.38, peak: 0.1, out: lp });
    this.tone(g, { type: 'sawtooth', freq: mtof(46), t, attack: 0.006, release: 0.38, peak: 0.085, out: lp }, lp);
    this.tone(g, { freq: 240, freqEnd: 105, t, attack: 0.002, release: 0.1, peak: 0.34, out });
    this.noise(g, { t, attack: 0.001, release: 0.06, peak: 0.2, out, filter: 'bandpass', freq: 720, q: 2 });
  }

  private sfxPickup(kind: string, comboIndex: number): void {
    const g = this.activeGraph();
    if (!g) return;
    const now = g.ctx.currentTime;
    if (kind === 'xp_small' || kind === 'xp_medium' || kind === 'xp_large') {
      // Queue rapid pickups as a rising arpeggio instead of a smeared cluster.
      const t = Math.max(now + 0.004, this.pickupCursor + 0.045);
      if (t > now + 0.22) return;
      if (!this.claim('pickup', 0, 0.5)) return;
      this.pickupCursor = t;
      const j = this.vary('pickup_xp', 0.025, 0.12);
      const st = 12 * Math.log2(j.pitch);
      const bus = g.sfx;
      const idx = Math.max(0, comboIndex);
      // Long chains repeat the upper pentatonic phrase within the glass register.
      const tail = PICKUP_SCALE.length - 5;
      const note = PICKUP_SCALE[idx < PICKUP_SCALE.length ? idx : tail + (idx - tail) % 5];
      const peak = kind === 'xp_large' ? 0.085 : kind === 'xp_medium' ? 0.07 : 0.055;
      this.chime(g, mtof(note + st), t, peak * j.vol, bus, kind === 'xp_large' ? 0.44 : 0.28);
      // Glassy resonant partial: a slightly sharp high ring that blooms into the reverb send.
      this.tone(g, { freq: mtof(note + st) * 4.02, t: t + 0.004, attack: 0.002, release: 0.34, peak: peak * 0.1, out: g.reverbIn });
      if (kind === 'xp_large') this.chime(g, mtof(note + 12 + st), t + 0.02, 0.03 * j.vol, g.reverbIn, 1);
      if (idx >= PICKUP_SCALE.length && idx % 3 === 0) {
        this.chime(g, mtof(this.pick([98, 100, 102]) + st), t + 0.03, 0.025 * j.vol, g.reverbIn, 0.7);
      }
      return;
    }
    const sg = this.claim(`pickup_${kind}`, 0.12, 1.4, true);
    if (!sg) return;
    const t = now + 0.005;
    const j = this.vary(`pickup_${kind}`, 0.025, 0.12);
    const st = 12 * Math.log2(j.pitch);
    const bus = sg.sfx;
    if (kind === 'heart') {
      for (const [i, m] of [62, 66, 69, 74].entries()) this.piano(sg, m + st, t + i * 0.015, 0.5, bus, j.vol);
      this.chime(sg, mtof(78 + st), t + 0.08, 0.06 * j.vol, sg.reverbIn, 1.2);
    } else if (kind === 'magnet') {
      this.noise(sg, { t, attack: 0.25, release: 0.3, peak: 0.12 * j.vol, out: bus, filter: 'bandpass', freq: 300 * j.pitch, freqEnd: 2400 * j.pitch, q: 1.4 });
      this.bell(sg, 74 + st, t + 0.22, 0.5 * j.vol, bus, 1.6);
      this.bell(sg, 81 + st, t + 0.24, 0.35 * j.vol, sg.reverbIn, 1.6);
    } else if (kind === 'chest') {
      const arp = [74, 78, 81, 86, 90, 93];
      arp.forEach((m, i) => this.chime(sg, mtof(m + st), t + i * 0.06, 0.06 * j.vol, bus, 0.7));
      for (const m of [62, 66, 69]) this.piano(sg, m + st, t + 0.38, 0.55, bus, j.vol);
      this.bell(sg, 86 + st, t + 0.38, 0.4 * j.vol, sg.reverbIn, 2.2);
    }
  }

  private sfxLevelUp(): void {
    const g = this.claim('levelup', 0.3, 1.8, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.006;
    const arp = [74, 78, 81, 86, 90];
    arp.forEach((m, i) => {
      this.chime(g, mtof(m), t + i * 0.065, 0.075, g.sfx, 0.9);
      this.piano(g, m - 12, t + i * 0.065, 0.32, g.sfx);
    });
    const tail = t + arp.length * 0.065;
    for (const m of [86, 90, 93]) this.bell(g, m, tail, 0.28, g.reverbIn, 2.2);
    // Warm horn swell beneath the arpeggio (D major).
    for (const m of [50, 57, 66]) this.brass(g, m, t, 0.5, 0.3, g.sfx, 0.18);
    this.noise(g, { t: tail, attack: 0.05, release: 0.8, peak: 0.025, out: g.sfx, filter: 'highpass', freq: 7000 });
  }

  private sfxEvolution(): void {
    const g = this.claim('evolution', 0.5, 2.8, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.006;
    const arp = [62, 66, 69, 74, 78, 81, 86, 90];
    arp.forEach((m, i) => this.chime(g, mtof(m + 12), t + i * 0.05, 0.065, g.sfx, 0.8));
    const top = t + arp.length * 0.05;
    for (const m of [50, 57, 62]) this.brass(g, m, top, 0.9, 0.7, g.sfx, 0.12);
    for (const m of [86, 90, 93, 98]) this.bell(g, m, top, 0.3, g.reverbIn, 2.6);
    this.noise(g, { t: top, attack: 0.1, release: 1.2, peak: 0.035, out: g.sfx, filter: 'highpass', freq: 6000 });
  }

  private sfxShrine(): void {
    const g = this.claim('shrine', 0.6, 3.2, true);
    if (!g) return;
    const { ctx } = g;
    const t = ctx.currentTime + 0.01;
    const trem = ctx.createGain();
    trem.gain.value = 0.7;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 6.2;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.3;
    lfo.connect(lfoDepth);
    lfoDepth.connect(trem.gain);
    trem.connect(g.sfx);
    trem.connect(g.reverbIn);
    lfo.start(t);
    lfo.stop(t + 3.4);
    lfo.onended = () => {
      trem.disconnect();
      lfoDepth.disconnect();
    };
    for (const [i, m] of [62, 69, 74, 76, 81].entries()) {
      this.tone(g, { freq: mtof(m), t: t + i * 0.08, attack: 0.3, hold: 0.4, release: 2.3, peak: 0.05, out: trem, detune: this.rand(-4, 4) });
    }
    for (const [i, m] of [86, 88, 93, 98].entries()) this.chime(g, mtof(m), t + 0.2 + i * 0.09, 0.04, g.reverbIn, 1.4);
    this.bell(g, 50, t, 0.45, g.sfx, 3);
    // Deep ancient horn + synth chord underneath the purification shimmer (D–A–D).
    for (const m of [38, 45, 50]) this.brass(g, m, t + 0.05, 1.5, 0.42, g.sfx, 0.35);
  }

  private sfxPot(): void {
    const g = this.claim('pot', 0.05, 0.25);
    if (!g) return;
    const t = g.ctx.currentTime + 0.003;
    const out = g.sfx;
    this.noise(g, { t, attack: 0.001, release: 0.12, peak: 0.2, out, filter: 'bandpass', freq: 950, q: 3 });
    this.tone(g, { freq: 430, freqEnd: 290, t, attack: 0.002, release: 0.08, peak: 0.1, out });
    // Earthy ceramic shatter: low clay body crack + tumbling glazed shards that ring.
    this.noise(g, { t, attack: 0.002, release: 0.09, peak: 0.12, out, filter: 'lowpass', freq: 620, freqEnd: 240, q: 0.9 });
    for (let i = 0; i < 5; i++) {
      const at = t + 0.025 + i * this.rand(0.025, 0.05);
      this.noise(g, { t: at, attack: 0.001, release: 0.03, peak: 0.07, out, filter: 'bandpass', freq: this.rand(1400, 3200), q: 4 });
      if (i % 2 === 0) this.tone(g, { freq: this.rand(1900, 3400), t: at, attack: 0.001, release: 0.06, peak: 0.018, out });
    }
  }

  private sfxBossSpawn(): void {
    const g = this.claim('boss_spawn', 1, 3.5, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.01;
    this.brass(g, 38, t, 1.7, 0.85, g.sfx, 0.45);
    this.brass(g, 45, t + 0.05, 1.6, 0.7, g.sfx, 0.45);
    this.brass(g, 51, t + 0.9, 0.9, 0.45, g.sfx, 0.3); // E♭ — ominous flat-two
    this.bell(g, 38, t, 0.9, g.reverbIn, 4);
    // Ominous sub rumble + crystalline charge tone rising into the horn entry.
    this.noise(g, { t, attack: 0.5, hold: 1.2, release: 1.6, peak: 0.3, out: g.sfx, filter: 'lowpass', freq: 90, freqEnd: 150, q: 1.2 });
    this.tone(g, { freq: 1100, freqEnd: 3300, glide: 1.4, t, attack: 0.4, hold: 0.9, release: 0.5, peak: 0.03, out: g.reverbIn });
    this.chime(g, mtof(98), t + 1.4, 0.05, g.reverbIn, 1.8);
    this.taiko(g, t, 1, g.sfx);
    this.taiko(g, t + 0.42, 0.7, g.sfx);
    this.taiko(g, t + 1.6, 1, g.sfx);
  }

  private sfxBossDefeated(): void {
    const g = this.claim('boss_defeated', 2, 3.5, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.01;
    this.lastFanfareAt = g.ctx.currentTime;
    const line = [62, 66, 69, 74];
    line.forEach((m, i) => this.brass(g, m, t + i * 0.14, 0.11, 0.75, g.sfx, 0.03));
    const chordAt = t + line.length * 0.14 + 0.06;
    for (const m of [50, 62, 66, 69, 74]) this.brass(g, m, chordAt, 1.5, 0.7, g.sfx, 0.08);
    [86, 90, 93, 98].forEach((m, i) => this.chime(g, mtof(m), chordAt + i * 0.07, 0.06, g.reverbIn, 1.6));
    this.bell(g, 74, chordAt, 0.45, g.sfx, 3);
    this.taiko(g, chordAt, 0.9, g.sfx);
  }

  private sfxDefeatSting(): void {
    const g = this.claim('defeat', 1, 3, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.05;
    [71, 69, 66, 62].forEach((m, i) => this.piano(g, m, t + i * 0.42, 0.42, g.sfx));
    this.piano(g, 47, t, 0.5, g.sfx);
    this.piano(g, 43, t + 0.84, 0.45, g.sfx);
    this.ocarina(g, 59, t + 1.3, 1.6, 0.7, g.sfx);
  }

  private playHeartbeat(urgency: number): void {
    const g = this.claim('heartbeat', 0.5, 0.5, true);
    if (!g) return;
    const t = g.ctx.currentTime + 0.005;
    this.tone(g, { type: 'triangle', freq: 84, freqEnd: 48, t, attack: 0.008, release: 0.16, peak: 0.22 + 0.045 * urgency, out: g.sfx });
    this.tone(g, { freq: 71, freqEnd: 45, t: t + 0.21 - 0.045 * urgency, attack: 0.008, release: 0.14, peak: 0.16, out: g.sfx });
  }
}
