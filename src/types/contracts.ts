/**
 * Shared immutable contracts between Gameplay Simulation (`src/gameplay`),
 * Hero Rig (`src/character`), World & VFX (`src/world`, `src/vfx`),
 * UI (`src/ui`), and Audio (`src/audio`).
 *
 * All simulation positions use plain Vec2/Vec3 structs so `src/gameplay` has zero
 * Three.js / DOM coupling and runs deterministically in Node unit tests and browser.
 */

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type GamePhase =
  | 'title'
  | 'playing'
  | 'levelup'
  | 'paused'
  | 'victory'
  | 'gameover';

export type HeroAnimState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'dash'
  | 'slash_left'
  | 'slash_right'
  | 'spin_attack'
  | 'cast'
  | 'hurt'
  | 'levelup'
  | 'victory'
  | 'defeat';

export type WeaponId =
  | 'gale_blade'
  | 'rune_boomerang'
  | 'spirit_orbs'
  | 'ember_bombs'
  | 'skyfall_arrows'
  | 'gale_pulse';

export type BlessingId =
  | 'swiftleaf_feather'
  | 'hearty_truffle'
  | 'magnet_stone'
  | 'hylian_whetstone'
  | 'chrono_amber'
  | 'echo_prism';

export type EnemyKind =
  | 'chuchu'
  | 'boko'
  | 'keese'
  | 'lizal'
  | 'stalker'
  | 'warden';

export type PickupKind =
  | 'xp_small'
  | 'xp_medium'
  | 'xp_large'
  | 'heart'
  | 'magnet'
  | 'chest';

export type ProjectileKind =
  | 'gale_slash'
  | 'gale_spin'
  | 'wind_edge'
  | 'gale_dash_cut'
  | 'cutting_gust'
  | 'tempest_wave'
  | 'boomerang'
  | 'rune_trail'
  | 'chakram'
  | 'spirit_orb'
  | 'ember_bomb'
  | 'scatter_ember'
  | 'fuse_chain'
  | 'scorched_crater'
  | 'meteor_bomb'
  | 'skyfall_arrow'
  | 'skyfall_shard'
  | 'sky_vortex'
  | 'gale_pulse'
  | 'wind_shard'
  | 'zephyr_cyclone'
  | 'enemy_orb';

export interface InputIntent {
  /** Normalized movement vector in XZ plane (x: right, z: down/south). */
  moveX: number;
  moveZ: number;
  /** True on press/hold of dash button (Space / Shift / Touch Dash). */
  dashPressed: boolean;
}

export interface ObstacleDef {
  id: string;
  x: number;
  z: number;
  radius: number;
  kind: 'pillar' | 'ruin_arch' | 'boulder' | 'shrine';
}

export interface ShrineState {
  id: string;
  x: number;
  z: number;
  radius: number;
  /** 'dormant' | 'active' | 'charging' | 'completed' */
  status: 'dormant' | 'active' | 'charging' | 'completed';
  /** 0..1 charge progress */
  progress: number;
  cooldown: number;
}

export interface BreakablePotState {
  id: number;
  x: number;
  z: number;
  hp: number;
  broken: boolean;
}

export interface WeaponSlotState {
  id: WeaponId;
  name: string;
  level: number;
  maxLevel: number;
  evolved: boolean;
  evolvedName: string;
  evolutionBlessing: BlessingId;
  cooldownRatio: number; // 0..1 remaining
  totalDamage: number;
}

export interface BlessingSlotState {
  id: BlessingId;
  name: string;
  level: number;
  maxLevel: number;
}

export interface UpgradeChoice {
  id: string;
  kind: 'weapon' | 'blessing' | 'evolution' | 'heal';
  weaponId?: WeaponId;
  blessingId?: BlessingId;
  title: string;
  subtitle: string;
  description: string;
  currentLevel: number;
  nextLevel: number;
  isNew: boolean;
  isEvolution: boolean;
  synergyHint?: string;
}

export interface PlayerSnapshot {
  x: number;
  z: number;
  vx: number;
  vz: number;
  facingAngle: number; // radians, 0 = +Z, atan2(dx, dz)
  speed: number;
  hp: number;
  maxHp: number;
  stamina: number; // 0..100
  maxStamina: number;
  isDashing: boolean;
  dashProgress: number; // 0..1
  invulnTimer: number;
  hurtTimer: number;
  level: number;
  xp: number;
  xpToNext: number;
  pickupRadius: number;
  kills: number;
  streak: number;
  /** Primary weapon action hint for the hero rig */
  animState: HeroAnimState;
  attackSequence: number; // increments each time hero attacks
  attackKind: 'slash_left' | 'slash_right' | 'spin_attack' | 'cast';
  /** True when Zephyr Dominion's protective wind shield is ready to absorb one hit. */
  windShield?: boolean;
}

export interface EnemySnapshot {
  id: number;
  kind: EnemyKind;
  x: number;
  z: number;
  vx: number;
  vz: number;
  facingAngle: number;
  radius: number;
  hp: number;
  maxHp: number;
  isElite: boolean;
  isBoss: boolean;
  hitFlash: number; // 0..1
  walkPhase: number;
  /** Telegraphed attack indicator (0 = none, 0..1 = charging up!) */
  telegraphProgress: number;
  telegraphKind: 'none' | 'lunge' | 'laser' | 'slam' | 'volley';
  telegraphTargetX: number;
  telegraphTargetZ: number;
  telegraphRadius: number;
  /** Optional status effect timers driven by upgraded weapon abilities. */
  amberTimer?: number;
  pinTimer?: number;
  markedPrey?: boolean;
  airborneTimer?: number;
  airborneDuration?: number;
}

export interface ProjectileSnapshot {
  id: number;
  kind: ProjectileKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  angle: number;
  radius: number;
  age: number;
  duration: number;
  evolved: boolean;
  fromEnemy: boolean;
}

export interface PickupSnapshot {
  id: number;
  kind: PickupKind;
  x: number;
  z: number;
  value: number;
  magnetized: boolean;
  age: number;
}

export type GameplayEvent =
  | {
      type: 'weapon_cast';
      weaponId: WeaponId;
      evolved: boolean;
      level?: number;
      x: number;
      z: number;
      angle: number;
      radius: number;
    }
  | {
      type: 'weapon_ability';
      weaponId: WeaponId;
      ability: string;
      x: number;
      z: number;
      angle?: number;
      radius?: number;
      targetX?: number;
      targetZ?: number;
      evolved?: boolean;
    }
  | {
      type: 'enemy_hit';
      enemyId: number;
      enemyKind: EnemyKind;
      x: number;
      z: number;
      damage: number;
      crit: boolean;
      weaponId: WeaponId;
      /** Normalized XZ push direction away from hit source (observational only). */
      dirX?: number;
      dirZ?: number;
      /** True for heavy/high-impact hits (staggers regular enemies, flinches bosses). */
      heavy?: boolean;
    }
  | {
      type: 'enemy_killed';
      enemyId: number;
      enemyKind: EnemyKind;
      x: number;
      z: number;
      isElite: boolean;
      isBoss: boolean;
    }
  | {
      type: 'explosion';
      x: number;
      z: number;
      radius: number;
      evolved: boolean;
      kind: 'ember' | 'gale' | 'shrine' | 'boss_slam';
    }
  | {
      type: 'skyfall_strike';
      x: number;
      z: number;
      radius: number;
      evolved: boolean;
    }
  | {
      type: 'player_dash';
      x: number;
      z: number;
      angle: number;
    }
  | {
      type: 'player_hurt';
      x: number;
      z: number;
      damage: number;
      hpRemaining: number;
    }
  | {
      type: 'pickup_collected';
      kind: PickupKind;
      x: number;
      z: number;
      value: number;
      comboIndex: number;
    }
  | {
      type: 'level_up';
      level: number;
      x: number;
      z: number;
    }
  | {
      type: 'evolution_unlocked';
      weaponId: WeaponId;
      evolvedName: string;
      x: number;
      z: number;
    }
  | {
      type: 'shrine_activated';
      shrineId: string;
      x: number;
      z: number;
    }
  | {
      type: 'pot_broken';
      x: number;
      z: number;
    }
  | {
      type: 'boss_spawned';
      kind: EnemyKind;
      name: string;
      x: number;
      z: number;
    }
  | {
      type: 'boss_defeated';
      kind: EnemyKind;
      x: number;
      z: number;
    };

export interface BossHudInfo {
  id: number;
  kind: EnemyKind;
  name: string;
  hp: number;
  maxHp: number;
}

export interface WorldSnapshot {
  phase: GamePhase;
  elapsed: number; // active play seconds
  waveNumber: number;
  waveLabel: string;
  endlessMode: boolean;
  /** 0 = bright golden noon, 1 = dramatic sunset during Warden boss */
  sunWarmth: number;
  hitstopTimer: number;
  cameraTrauma: number;
  arenaRadius: number;
  player: PlayerSnapshot;
  weapons: WeaponSlotState[];
  blessings: BlessingSlotState[];
  upgradeChoices: UpgradeChoice[];
  enemies: EnemySnapshot[];
  projectiles: ProjectileSnapshot[];
  pickups: PickupSnapshot[];
  shrines: ShrineState[];
  pots: BreakablePotState[];
  obstacles: ObstacleDef[];
  activeBoss: BossHudInfo | null;
  events: GameplayEvent[];
  /** Toast/banner message (e.g. "Ancient Stalker Awakens!", "Shrine Purified!") */
  bannerText: string | null;
  bannerTimer: number;
}

/**
 * Deterministic plateau terrain height shared by world rendering, hero grounding,
 * enemies, pickups, and VFX so nothing floats or clips underground.
 */
export function getTerrainHeight(x: number, z: number): number {
  const distSq = x * x + z * z;
  // Flat central Ancient Sun Dial plaza (radius ~11m) for ultra-clean readability
  const plazaBlend = Math.min(1, Math.max(0, (Math.sqrt(distSq) - 9.5) / 8.0));
  const smoothBlend = plazaBlend * plazaBlend * (3 - 2 * plazaBlend);
  const gentleHills =
    Math.sin(x * 0.085) * Math.cos(z * 0.075) * 0.65 +
    Math.sin((x + z) * 0.045) * 0.35;
  // Subtle rise right near the outer cliff rim (radius > 43)
  const dist = Math.sqrt(distSq);
  const rimLift = dist > 42 ? Math.pow((dist - 42) / 10, 2) * 1.4 : 0;
  return gentleHills * smoothBlend + rimLift;
}

export const ARENA_RADIUS = 46;
export const VICTORY_TIME_SECONDS = 270; // 4:30 Warden Boss spawn; defeat Warden to win
