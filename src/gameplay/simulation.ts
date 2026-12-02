import { ARENA_RADIUS } from '../types/contracts.js';
import { ZERO_META_BONUSES, type MetaBonuses } from '../meta/types.js';
import type {
  EnemySnapshot,
  ObstacleDef,
  PickupKind,
  Vec2,
  WeaponSlotState,
  WorldSnapshot,
} from '../types/contracts.js';
import { SpatialHash } from './spatialHash.js';
import { rank, weaponSlot } from './upgrades.js';

export const TAU = Math.PI * 2;
export const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
export const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);
export const bearing = (a: Vec2, b: Vec2) => Math.atan2(b.x - a.x, b.z - a.z);

export function slideActor(actor: Vec2, radius: number, obstacles: ObstacleDef[]) {
  for (const obstacle of obstacles) {
    const gap = radius + obstacle.radius;
    const dx = actor.x - obstacle.x,
      dz = actor.z - obstacle.z;
    if (dx * dx + dz * dz >= gap * gap) continue;
    const d = Math.hypot(dx, dz);
    actor.x = obstacle.x + (d ? dx / d : 1) * gap;
    actor.z = obstacle.z + (d ? dz / d : 0) * gap;
  }
  const r = Math.hypot(actor.x, actor.z),
    limit = ARENA_RADIUS - radius;
  if (r > limit) {
    actor.x *= limit / r;
    actor.z *= limit / r;
  }
}

export function initialWorld(bonuses: Readonly<MetaBonuses> = ZERO_META_BONUSES): WorldSnapshot {
  return {
    phase: 'title',
    elapsed: 0,
    waveNumber: 1,
    waveLabel: 'Meadow Awakening',
    endlessMode: false,
    sunWarmth: 0,
    hitstopTimer: 0,
    cameraTrauma: 0,
    arenaRadius: ARENA_RADIUS,
    player: {
      x: 0,
      z: 0,
      vx: 0,
      vz: 0,
      facingAngle: 0,
      speed: 0,
      hp: 100 + bonuses.bonusMaxHp,
      maxHp: 100 + bonuses.bonusMaxHp,
      stamina: 100 + bonuses.bonusMaxStamina,
      maxStamina: 100 + bonuses.bonusMaxStamina,
      isDashing: false,
      dashProgress: 0,
      invulnTimer: 0,
      hurtTimer: 0,
      level: 1,
      xp: 0,
      xpToNext: 6,
      pickupRadius: 3.3 * bonuses.pickupRadiusMultiplier,
      kills: 0,
      streak: 0,
      animState: 'idle',
      attackSequence: 0,
      attackKind: 'slash_left',
    },
    weapons: [weaponSlot('gale_blade')],
    blessings: [],
    upgradeChoices: [],
    enemies: [],
    projectiles: [],
    pickups: [],
    shrines: [],
    pots: [],
    obstacles: [],
    activeBoss: null,
    events: [],
    bannerText: null,
    bannerTimer: 0,
  };
}

export interface HitResult {
  dealt: number;
  crit: boolean;
  killed: boolean;
}

export interface AreaResult {
  hits: EnemySnapshot[];
  crits: EnemySnapshot[];
  kills: EnemySnapshot[];
}

export class Simulation {
  world: WorldSnapshot;
  readonly metaBonuses: Readonly<MetaBonuses>;
  random: () => number;
  nextId = 1;
  grid = new SpatialHash<EnemySnapshot>();
  readonly knockback = new WeakMap<EnemySnapshot, Vec2>();
  attackTimer = 0;
  killTimer = 0;
  hitstopCooldown = 0;
  chestDrafts = 0;
  /** Deterministic viewport aspect ratio used for on-screen targeting checks (defaults to 16:9). */
  viewAspect = 16 / 9;
  private readonly areaNeighbors = new Array<EnemySnapshot>(256);
  private readonly hitRes: HitResult = { dealt: 0, crit: false, killed: false };
  private readonly areaRes: AreaResult = { hits: [], crits: [], kills: [] };
  constructor(random: () => number, bonuses: Readonly<MetaBonuses> = ZERO_META_BONUSES) {
    this.random = random;
    this.metaBonuses = bonuses;
    this.world = initialWorld(bonuses);
  }

  drop(kind: PickupKind, position: Vec2, value: number) {
    this.world.pickups.push({
      id: this.nextId++,
      kind,
      x: position.x,
      z: position.z,
      value,
      magnetized: false,
      age: 0,
    });
  }

  hurt(amount: number, source: Vec2) {
    const w = this.world,
      p = w.player;
    if (p.invulnTimer > 0 || w.phase !== 'playing') return;
    // Zephyr Dominion wind shield absorbs one hit completely
    if (p.windShield) {
      p.windShield = false;
      p.invulnTimer = 0.55;
      w.cameraTrauma = Math.max(0.28, w.cameraTrauma);
      w.events.push({
        type: 'weapon_ability',
        weaponId: 'gale_pulse',
        ability: 'wind_shield_absorb',
        x: p.x,
        z: p.z,
        radius: 2.8,
        evolved: true,
      });
      return;
    }
    p.hp = Math.max(0, p.hp - amount);
    p.hurtTimer = 0.25;
    p.invulnTimer = 0.85;
    const angle = bearing(source, p);
    p.vx = 6 * Math.sin(angle);
    p.vz = 6 * Math.cos(angle);
    p.animState = 'hurt';
    w.cameraTrauma = Math.max(0.58, w.cameraTrauma);
    w.events.push({ type: 'player_hurt', x: p.x, z: p.z, damage: amount, hpRemaining: p.hp });
    if (p.hp === 0) {
      w.phase = 'gameover';
      p.animState = 'defeat';
      p.speed = p.vx = p.vz = 0;
    }
  }

  hit(
    enemy: EnemySnapshot,
    base: number,
    slot?: WeaponSlotState,
    impulse = 0,
    origin = this.world.player as Vec2,
    critChanceOverride?: number,
  ): HitResult {
    const out = this.hitRes;
    const w = this.world;
    if (enemy.hp <= 0 || w.phase !== 'playing') {
      out.dealt = 0;
      out.crit = false;
      out.killed = false;
      return out;
    }
    const critChance = critChanceOverride ?? 0.09;
    const crit = !!slot && this.random() < critChance;
    const power = slot ? (1 + 0.14 * rank(w, 'hylian_whetstone')) * this.metaBonuses.damageMultiplier : 1;
    // Gale Pulse Lv3 Updraft: airborne enemies take +30% damage from every weapon
    const airborneMult = (enemy.airborneTimer ?? 0) > 0 ? 1.3 : 1;
    const damage = Math.round(base * power * airborneMult * (crit ? 1.8 : 1));
    const source = origin.x === enemy.x && origin.z === enemy.z ? w.player : origin;
    const hitAngle = bearing(source, enemy);
    const dirX = Math.sin(hitAngle);
    const dirZ = Math.cos(hitAngle);
    const heavy = crit || impulse >= 6.5 || damage >= 45 || (!!slot?.evolved && damage >= 30);
    if (slot) {
      slot.totalDamage += Math.min(damage, enemy.hp);
      w.events.push({
        type: 'enemy_hit',
        enemyId: enemy.id,
        enemyKind: enemy.kind,
        x: enemy.x,
        z: enemy.z,
        damage,
        crit,
        weaponId: slot.id,
        dirX,
        dirZ,
        heavy,
      });
    }
    const dealt = Math.min(damage, enemy.hp);
    enemy.hp = Math.max(0, enemy.hp - damage);
    enemy.hitFlash = 1;
    const recoil = this.knockback.get(enemy);
    if (recoil && impulse && enemy.hp > 0) {
      // A centered explosion still pushes the target away from the hero.
      const strength = impulse * (enemy.isBoss ? 0.18 : 1);
      const dx = dirX * strength;
      const dz = dirZ * strength;
      recoil.x += dx;
      recoil.z += dz;
      enemy.vx += dx;
      enemy.vz += dz;
    }
    if (w.activeBoss?.id === enemy.id) w.activeBoss.hp = enemy.hp;
    const killed = enemy.hp === 0;
    w.cameraTrauma = Math.max(w.cameraTrauma, killed ? 0.56 : crit ? 0.48 : 0.09);
    if ((crit || killed) && this.hitstopCooldown <= 0) {
      w.hitstopTimer = killed ? 4 / 60 : 3 / 60;
      this.hitstopCooldown = 0.25;
    }
    if (enemy.hp > 0) {
      out.dealt = dealt;
      out.crit = crit;
      out.killed = false;
      return out;
    }
    w.player.kills++;
    w.player.streak = this.killTimer > 0 ? w.player.streak + 1 : 1;
    this.killTimer = 2;
    w.events.push({
      type: 'enemy_killed',
      enemyId: enemy.id,
      enemyKind: enemy.kind,
      x: enemy.x,
      z: enemy.z,
      isElite: enemy.isElite,
      isBoss: enemy.isBoss,
    });
    this.drop(
      enemy.isBoss ? 'xp_large' : enemy.isElite || enemy.kind === 'lizal' ? 'xp_medium' : 'xp_small',
      enemy,
      enemy.isBoss ? 16 : enemy.isElite || enemy.kind === 'lizal' ? 4 : 2,
    );
    if (enemy.isBoss) {
      this.drop('chest', enemy, 1);
      w.events.push({ type: 'boss_defeated', kind: enemy.kind, x: enemy.x, z: enemy.z });
      w.hitstopTimer = 0.11;
      w.cameraTrauma = 0.9;
      if (w.activeBoss?.id === enemy.id) w.activeBoss = null;
      if (enemy.kind === 'warden' && !w.endlessMode) {
        w.phase = 'victory';
        w.player.animState = 'victory';
      }
    }
    out.dealt = dealt;
    out.crit = crit;
    out.killed = true;
    return out;
  }

  /** Zero-allocation area damage query for callers that do not inspect hits/crits/kills. */
  areaDamage(
    center: Vec2,
    radius: number,
    damage: number,
    slot?: WeaponSlotState,
    impulse = 0,
    accept?: (point: Vec2, id: number, radius: number) => boolean,
    critChanceOverride?: number,
  ): void {
    const neighborCount = this.grid.queryInto(center.x, center.z, radius + 2.5, this.areaNeighbors);
    for (let n = 0; n < neighborCount; n++) {
      const enemy = this.areaNeighbors[n];
      if (
        enemy.hp > 0 &&
        distance(center, enemy) <= radius + enemy.radius &&
        (!accept || accept(enemy, enemy.id, enemy.radius))
      ) {
        this.hit(enemy, damage, slot, impulse, center, critChanceOverride);
      }
    }
    for (const pot of this.world.pots) {
      if (pot.broken || distance(center, pot) > radius + 0.45 || (accept && !accept(pot, pot.id, 0.45))) continue;
      pot.hp = Math.max(0, pot.hp - damage);
      if (pot.hp) continue;
      pot.broken = true;
      this.world.events.push({ type: 'pot_broken', x: pot.x, z: pot.z });
      const roll = this.random();
      const kind = roll < 0.35 ? 'heart' : roll < 0.58 ? 'magnet' : 'xp_large';
      this.drop(kind, pot, kind === 'heart' ? 28 : kind === 'magnet' ? 1 : 10);
    }
  }

  area(
    center: Vec2,
    radius: number,
    damage: number,
    slot?: WeaponSlotState,
    impulse = 0,
    accept?: (point: Vec2, id: number, radius: number) => boolean,
    critChanceOverride?: number,
    out: AreaResult = this.areaRes,
  ): AreaResult {
    out.hits.length = 0;
    out.crits.length = 0;
    out.kills.length = 0;
    const neighborCount = this.grid.queryInto(center.x, center.z, radius + 2.5, this.areaNeighbors);
    for (let n = 0; n < neighborCount; n++) {
      const enemy = this.areaNeighbors[n];
      if (
        enemy.hp > 0 &&
        distance(center, enemy) <= radius + enemy.radius &&
        (!accept || accept(enemy, enemy.id, enemy.radius))
      ) {
        const res = this.hit(enemy, damage, slot, impulse, center, critChanceOverride);
        if (res.dealt > 0) {
          out.hits.push(enemy);
          if (res.crit) out.crits.push(enemy);
          if (res.killed) out.kills.push(enemy);
        }
      }
    }
    for (const pot of this.world.pots) {
      if (pot.broken || distance(center, pot) > radius + 0.45 || (accept && !accept(pot, pot.id, 0.45))) continue;
      pot.hp = Math.max(0, pot.hp - damage);
      if (pot.hp) continue;
      pot.broken = true;
      this.world.events.push({ type: 'pot_broken', x: pot.x, z: pot.z });
      const roll = this.random();
      const kind = roll < 0.35 ? 'heart' : roll < 0.58 ? 'magnet' : 'xp_large';
      this.drop(kind, pot, kind === 'heart' ? 28 : kind === 'magnet' ? 1 : 10);
    }
    return out;
  }
}
