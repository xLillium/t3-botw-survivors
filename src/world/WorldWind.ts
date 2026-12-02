import { createSeededRandom } from '../utils/random';

export interface WorldWindState {
  /** Normalized XZ wind direction vector. */
  dirX: number;
  dirZ: number;
  /** Wind direction angle in radians (atan2(dirZ, dirX)). */
  angle: number;
  /** Ambient baseline wind strength (0..1). */
  baseStrength: number;
  /** Local traveling gust wave intensity sampled at the hero's position (0..1). */
  heroGust: number;
  /** Combined current wind strength at the hero (ambient + local gust). */
  strength: number;
  /** Traveling gust wave front coordinate projected onto (dirX, dirZ) in world meters. */
  gustWaveFront: number;
  /** 1 / waveHalfWidth in 1/meters for smooth Gaussian gust wave band. */
  gustWaveInvWidth: number;
  /** Peak amplitude of the currently traveling gust wave (0 when dormant, 0..1 when rolling). */
  gustWaveIntensity: number;
  /** Smoothly integrated wind drift displacement in world meters (never jumps when angle shifts). */
  scrollX: number;
  scrollZ: number;
  /** Calmer wind flag when reduced motion is enabled. */
  reducedMotion: boolean;
}

/**
 * Single world-wide wind field shared by grass, flowers, leaves/motes, clouds,
 * cloud shadows, hero secondary springs, ambient wildlife, and wind ambience audio.
 *
 * Strictly deterministic via seeded RNG; zero per-frame allocations.
 */
export class WorldWind implements WorldWindState {
  dirX = 0.84;
  dirZ = 0.54;
  angle = Math.atan2(0.54, 0.84);
  baseStrength = 0.55;
  heroGust = 0;
  strength = 0.55;
  gustWaveFront = -120;
  gustWaveInvWidth = 1 / 8.5;
  gustWaveIntensity = 0;
  scrollX = 0;
  scrollZ = 0;
  reducedMotion = false;

  private rng: () => number;
  private seedValue: number;
  private baseAngle = 0.58;
  private driftPhaseA = 0;
  private driftPhaseB = 0;
  private nextGustTimer = 0;
  private gustActive = false;
  private gustAge = 0;
  private gustSpeed = 20;
  private gustPeak = 0.9;
  private gustEndDot = 40;

  constructor(seed = 0x57494c44) {
    this.seedValue = seed >>> 0;
    this.rng = createSeededRandom(this.seedValue ^ 0x2a71f3b5);
    this.reset();
  }

  setSeed(seed: number): void {
    this.seedValue = seed >>> 0;
    this.reset();
  }

  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) {
      this.gustActive = false;
      this.gustWaveIntensity = 0;
      this.heroGust = 0;
      this.baseStrength = 0.2;
      this.strength = 0.2;
    }
  }

  reset(): void {
    this.rng = createSeededRandom(this.seedValue ^ 0x2a71f3b5);
    this.baseAngle = 0.35 + this.rng() * 1.1;
    this.driftPhaseA = this.rng() * Math.PI * 2;
    this.driftPhaseB = this.rng() * Math.PI * 2;
    this.angle = this.baseAngle;
    this.dirX = Math.cos(this.angle);
    this.dirZ = Math.sin(this.angle);
    this.baseStrength = this.reducedMotion ? 0.2 : 0.52;
    this.heroGust = 0;
    this.strength = this.baseStrength;
    this.gustActive = false;
    this.gustAge = 0;
    this.gustWaveFront = -120;
    this.gustWaveInvWidth = 1 / 8.5;
    this.gustWaveIntensity = 0;
    this.nextGustTimer = 3.0 + this.rng() * 2.2;
    this.scrollX = 0;
    this.scrollZ = 0;
  }

  /** Trigger a gust wave immediately starting upwind of (heroX, heroZ). */
  triggerGust(heroX: number, heroZ: number): void {
    if (this.reducedMotion) return;
    const heroDot = heroX * this.dirX + heroZ * this.dirZ;
    this.gustActive = true;
    this.gustAge = 0;
    // Start 32m upwind so the wave visibly rolls across the grass before reaching the hero
    this.gustWaveFront = heroDot - 32;
    this.gustEndDot = heroDot + 44;
    this.gustSpeed = 18.5 + this.rng() * 4.5;
    const width = 7.2 + this.rng() * 2.6;
    this.gustWaveInvWidth = 1 / width;
    this.gustPeak = 0.78 + this.rng() * 0.22;
    this.gustWaveIntensity = 0.01;
    this.nextGustTimer = 5.5 + this.rng() * 4.5;
  }

  /** Sample the local gust wave intensity (0..1) at any XZ world coordinate. */
  sampleGustAt(x: number, z: number): number {
    if (this.gustWaveIntensity <= 0.001) return 0;
    const d = (x * this.dirX + z * this.dirZ - this.gustWaveFront) * this.gustWaveInvWidth;
    return this.gustWaveIntensity * Math.exp(-d * d);
  }

  update(dt: number, elapsed: number, heroX: number, heroZ: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0;

    if (this.reducedMotion) {
      this.baseStrength = 0.2;
      this.gustActive = false;
      this.gustWaveIntensity = 0;
      this.heroGust = 0;
      this.strength = 0.2;
      return;
    }

    // Slowly shifting global wind direction
    const meander =
      Math.sin(elapsed * 0.075 + this.driftPhaseA) * 0.42 +
      Math.sin(elapsed * 0.031 + this.driftPhaseB) * 0.28;
    this.angle = this.baseAngle + meander;
    this.dirX = Math.cos(this.angle);
    this.dirZ = Math.sin(this.angle);

    // Gentle breathing ambient breeze
    this.baseStrength =
      0.52 +
      Math.sin(elapsed * 0.34 + this.driftPhaseA) * 0.14 +
      Math.sin(elapsed * 0.71 + this.driftPhaseB) * 0.06;

    // The timer measures the interval between wave starts, including travel time.
    this.nextGustTimer -= safeDt;
    if (this.gustActive) {
      this.gustAge += safeDt;
      this.gustWaveFront += this.gustSpeed * safeDt;
      // Ease into the travelling pressure front so petals, canopy and ash
      // catch the breeze together without a kink at peak strength.
      const attack = Math.min(1, this.gustAge / 0.55);
      const fadeIn = attack * attack * (3 - 2 * attack);
      const distPastEnd = this.gustWaveFront - this.gustEndDot;
      const fadeOut = distPastEnd <= 0 ? 1 : Math.max(0, 1 - distPastEnd / 18);
      this.gustWaveIntensity = this.gustPeak * fadeIn * fadeOut * fadeOut * (3 - 2 * fadeOut);
      if (fadeOut <= 0.001) {
        this.gustActive = false;
        this.gustWaveIntensity = 0;
      }
    } else {
      this.gustWaveIntensity = Math.max(0, this.gustWaveIntensity - safeDt * 1.8);
    }
    if (this.nextGustTimer <= 0 && !this.gustActive) {
      this.triggerGust(heroX, heroZ);
    }

    this.heroGust = this.sampleGustAt(heroX, heroZ);
    this.strength = this.baseStrength + this.heroGust * 0.95;

    // Continuous world-space scroll along shifting wind vector
    const scrollSpeed = 1.35 + this.baseStrength * 0.85 + this.gustWaveIntensity * 0.55;
    this.scrollX += this.dirX * scrollSpeed * safeDt;
    this.scrollZ += this.dirZ * scrollSpeed * safeDt;
  }
}
