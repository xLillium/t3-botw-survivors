import type {
  BreakablePotState,
  EnemySnapshot,
  ProjectileSnapshot,
  ProjectileKind,
  Vec2,
  WeaponId,
  WeaponSlotState,
} from '../types/contracts.js';
import { bearing, clamp, distance, Simulation, TAU, type AreaResult } from './simulation.js';
import { rank } from './upgrades.js';

// Matches HeroCameraRig baseOffset (0, 8.9, 10.9), fov 42 deg, focus y = 1.0
const CAM_OFFSET_Y = 8.9;
const CAM_OFFSET_Z = 10.9;
const CAM_DIST = Math.hypot(CAM_OFFSET_Y, CAM_OFFSET_Z);
const CAM_FY = -CAM_OFFSET_Y / CAM_DIST;
const CAM_FZ = -CAM_OFFSET_Z / CAM_DIST;
const CAM_UY = -CAM_FZ;
const CAM_UZ = CAM_FY;
const CAM_TAN_HALF_FOV = Math.tan((42 * Math.PI) / 360);

/** Deterministic projection check matching HeroCameraRig so on-screen targeting never marks off-screen foes. */
function isInGameplayView(
  px: number,
  pz: number,
  ex: number,
  ez: number,
  eRadius: number,
  aspect: number,
  enemyCount: number,
  hasBoss: boolean,
): boolean {
  const safeAspect = Math.max(0.35, aspect);
  const swarmZoom = clamp((enemyCount - 12) / 85, 0, 1) * 0.14;
  const bossZoom = hasBoss ? 0.13 : 0;
  const portraitPad = safeAspect < 0.78 ? 0.15 : 0;
  const zoom = 1 + swarmZoom + bossZoom + portraitPad;
  const vx = ex - px;
  const vy = 0.5 - (1.0 + CAM_OFFSET_Y * zoom);
  const vz = ez - (pz + CAM_OFFSET_Z * zoom);
  const depth = vy * CAM_FY + vz * CAM_FZ;
  if (depth <= 0.6 || depth > 28 * zoom) return false;
  const invH = 1 / (depth * CAM_TAN_HALF_FOV);
  const ndcY = (vy * CAM_UY + vz * CAM_UZ) * invH;
  const ndcX = (vx * invH) / safeAspect;
  const padY = eRadius * 0.45 * invH;
  const padX = padY / safeAspect;
  return Math.abs(ndcX) <= 0.96 + padX && Math.abs(ndcY) <= 0.94 + padY;
}

function pointSegmentDistSq(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-6) return (px - ax) * (px - ax) + (pz - az) * (pz - az);
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1);
  const cx = ax + vx * t;
  const cz = az + vz * t;
  return (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
}

const isLiving = (enemy: EnemySnapshot) => enemy.hp > 0;

const timings: Record<WeaponId, number> = {
  gale_blade: 0.92,
  rune_boomerang: 2.45,
  spirit_orbs: 3,
  ember_bombs: 3.4,
  skyfall_arrows: 2.8,
  gale_pulse: 4.2,
};
interface Flight {
  slot: WeaponSlotState;
  origin: Vec2;
  target: Vec2;
  direction: number;
  phase: number;
  reach: number;
  damage: number;
  contacts: Map<number, number>;
  /** Optional per-flight flags for upgraded weapon behaviors. */
  returning?: boolean;
  didHitstop?: boolean;
  level?: number;
  ricochetState?: 'none' | 'to_target' | 'return';
  ricochetTimer?: number;
  ricochetDuration?: number;
  ricochetFrom?: Vec2;
  ricochetTargetId?: number;
  isReThrow?: boolean;
  trailAccum?: number;
  chakramIdx?: number;
  orbIndex?: number;
  seekerPhase?: 'idle' | 'out' | 'back';
  seekerTimer?: number;
  seekerDuration?: number;
  seekerTargetId?: number;
  seekerStart?: Vec2;
  seekerEnd?: Vec2;
  chainDepth?: number;
  pulseHitCount?: number;
  didSecondWind?: boolean;
  isEcho?: boolean;
}

export class Arsenal {
  private remaining = new Map<WeaponId, number>();
  private flights = new Map<number, Flight>();
  private left = true;
  private galeSwingCount = 0;
  private wasDashing = false;
  private dashCutHits = new Set<number>();
  private readonly dashCutPrev: Vec2 = { x: 0, z: 0 };
  private hasDashCutPrev = false;
  private readonly acceptDash = (_point: Vec2, id: number) => {
    if (this.dashCutHits.has(id)) return false;
    this.dashCutHits.add(id);
    return true;
  };
  private chakramAngle = 0;
  private chakramRadius = 3.1;
  private chakramPullTimer = 0;
  private chakramPullDuration = 0.28;
  private chakramPullStarts: Vec2[] = [];
  private chakramPullCrossed: boolean[] = [];
  private chakramPullHits = new Set<number>();
  private spiritThreadContacts = new Map<number, number>();
  private seekerCooldown = 1.4;
  private skyfallCastCount = 0;
  private lastMarkedPreyId = -1;
  private readonly areaScratchA: AreaResult = { hits: [], crits: [], kills: [] };
  private readonly areaScratchB: AreaResult = { hits: [], crits: [], kills: [] };
  private readonly killScratch: EnemySnapshot[] = [];
  private pendingEchoRings: Array<{
    delay: number;
    slot: WeaponSlotState;
    reach: number;
    damage: number;
    evolved: boolean;
  }> = [];

  private readonly neighbors = new Array<EnemySnapshot>(256);
  private readonly projectileGroup: ProjectileSnapshot[] = [];
  private readonly clusterScores: number[] = [];

  private projectilesOfKind(projectiles: ProjectileSnapshot[], kind: ProjectileKind) {
    let count = 0;
    for (const shot of projectiles) {
      if (shot.kind === kind) this.projectileGroup[count++] = shot;
    }
    this.projectileGroup.length = count;
    return this.projectileGroup;
  }

  private clusterTarget(sim: Simulation, reach: number, minScore: number, exclude?: Vec2) {
    let best: EnemySnapshot | undefined;
    let bestDistance = Infinity;
    let bestScore = minScore;
    const enemies = sim.world.enemies;
    const countWithin = exclude ? undefined : sim.grid.prepareCounts(isLiving);
    for (let i = 0; i < enemies.length; i++) {
      const enemy = enemies[i];
      if (enemy.hp <= 0) continue;
      const d = distance(sim.world.player, enemy);
      if (d >= 19) continue;

      // Twin Lob's second selection sees exactly the same population as the first.
      let score = this.clusterScores[i];
      if (countWithin) {
        score = countWithin(enemy.x, enemy.z, reach);
        this.clusterScores[i] = score;
      } else if (exclude && distance(enemy, exclude) < reach * 1.05) {
        continue;
      }
      // The former stable distance sort broke equal scores by distance, then world order.
      if (score > bestScore || (best && score === bestScore && d < bestDistance)) {
        best = enemy;
        bestDistance = d;
        bestScore = score;
      }
    }
    return best;
  }

  private spawnCuttingGust(sim: Simulation, slot: WeaponSlotState, at: Vec2, baseDamage: number) {
    const w = sim.world;
    let activeGusts = 0;
    for (const s of w.projectiles) if (s.kind === 'cutting_gust') activeGusts++;
    if (activeGusts >= 6) return;
    const scale = 1 + 0.09 * rank(w, 'echo_prism');
    const radius = 2.15 * scale;
    const id = sim.nextId++;
    w.projectiles.push({
      id,
      kind: 'cutting_gust',
      x: at.x,
      y: 0.6,
      z: at.z,
      vx: 0,
      vy: 0,
      vz: 0,
      angle: sim.random() * TAU,
      radius,
      age: 0,
      duration: 1.0,
      evolved: true,
      fromEnemy: false,
    });
    this.flights.set(id, {
      slot,
      origin: { x: at.x, z: at.z },
      target: { x: at.x, z: at.z },
      direction: 0,
      phase: 0,
      reach: radius,
      damage: baseDamage,
      contacts: new Map(),
    });
    w.events.push({
      type: 'weapon_ability',
      weaponId: 'gale_blade',
      ability: 'cutting_gust',
      x: at.x,
      z: at.z,
      radius,
      evolved: true,
    });
  }

  private spawnWindShard(
    sim: Simulation,
    slot: WeaponSlotState,
    orb: ProjectileSnapshot,
    damage: number,
    scale: number,
    evolved: boolean,
  ) {
    const w = sim.world;
    let target: EnemySnapshot | undefined;
    let bestDistance = 20;
    for (const enemy of w.enemies) {
      if (enemy.hp <= 0) continue;
      const d = distance(orb, enemy);
      if (d < bestDistance) {
        target = enemy;
        bestDistance = d;
      }
    }
    const angle = target ? bearing(orb, target) : Math.atan2(-orb.vx, -orb.vz);
    const speed = 18.5;
    const id = sim.nextId++;
    w.projectiles.push({
      id,
      kind: 'wind_shard',
      x: orb.x,
      y: 0.9,
      z: orb.z,
      vx: Math.sin(angle) * speed,
      vy: 0,
      vz: Math.cos(angle) * speed,
      angle,
      radius: 0.72 * scale,
      age: 0,
      duration: 0.85,
      evolved,
      fromEnemy: false,
    });
    this.flights.set(id, {
      slot,
      origin: { x: orb.x, z: orb.z },
      target: { x: orb.x + Math.sin(angle) * speed * 0.85, z: orb.z + Math.cos(angle) * speed * 0.85 },
      direction: angle,
      phase: 0,
      reach: speed * 0.85,
      damage,
      contacts: new Map(),
      level: slot.level,
    });
    w.events.push({
      type: 'weapon_ability',
      weaponId: 'gale_pulse',
      ability: 'return_to_sender',
      x: orb.x,
      z: orb.z,
      angle,
      radius: 1.4,
      evolved,
    });
  }

  private spawnSkyfallShards(
    sim: Simulation,
    slot: WeaponSlotState,
    at: Vec2,
    shardDamage: number,
    scale: number,
    evolved: boolean,
  ) {
    const w = sim.world;
    let active = 0;
    for (const s of w.projectiles) if (s.kind === 'skyfall_shard') active++;
    if (active >= 18) return;
    const baseAngle = sim.random() * TAU;
    const dist = 5.2 * scale;
    for (let i = 0; i < 3; i++) {
      const a = baseAngle + (i * TAU) / 3;
      const id = sim.nextId++;
      w.projectiles.push({
        id,
        kind: 'skyfall_shard',
        x: at.x,
        y: 0.55,
        z: at.z,
        vx: 0,
        vy: 0,
        vz: 0,
        angle: a,
        radius: 0.65 * scale,
        age: 0,
        duration: 0.42,
        evolved,
        fromEnemy: false,
      });
      this.flights.set(id, {
        slot,
        origin: { x: at.x, z: at.z },
        target: { x: at.x + Math.sin(a) * dist, z: at.z + Math.cos(a) * dist },
        direction: a,
        phase: 0,
        reach: dist,
        damage: shardDamage,
        contacts: new Map(),
        level: slot.level,
      });
    }
    w.events.push({
      type: 'weapon_ability',
      weaponId: 'skyfall_arrows',
      ability: 'shatterfall',
      x: at.x,
      z: at.z,
      radius: dist,
      evolved,
    });
  }

  private spawnScorchedCrater(
    sim: Simulation,
    slot: WeaponSlotState,
    at: Vec2,
    radius: number,
    tickDamage: number,
    evolved: boolean,
  ) {
    const w = sim.world;
    const id = sim.nextId++;
    w.projectiles.push({
      id,
      kind: 'scorched_crater',
      x: at.x,
      y: 0.1,
      z: at.z,
      vx: 0,
      vy: 0,
      vz: 0,
      angle: sim.random() * TAU,
      radius,
      age: 0,
      duration: evolved ? 2.6 : 2.0,
      evolved,
      fromEnemy: false,
    });
    this.flights.set(id, {
      slot,
      origin: { x: at.x, z: at.z },
      target: { x: at.x, z: at.z },
      direction: 0,
      phase: 0,
      reach: radius,
      damage: tickDamage,
      contacts: new Map(),
      level: slot.level,
    });
    w.events.push({
      type: 'weapon_ability',
      weaponId: 'ember_bombs',
      ability: evolved ? 'ember_storm' : 'scorched_earth',
      x: at.x,
      z: at.z,
      radius,
      evolved,
    });
  }

  private spawnScatterEmbers(
    sim: Simulation,
    slot: WeaponSlotState,
    at: Vec2,
    popDamage: number,
    scale: number,
    evolved: boolean,
  ) {
    const w = sim.world;
    const baseAngle = sim.random() * TAU;
    for (let i = 0; i < 3; i++) {
      const a = baseAngle + (i * TAU) / 3 + (sim.random() - 0.5) * 0.3;
      const dist = (2.6 + sim.random() * 1.1) * scale;
      const to = { x: at.x + Math.sin(a) * dist, z: at.z + Math.cos(a) * dist };
      const id = sim.nextId++;
      w.projectiles.push({
        id,
        kind: 'scatter_ember',
        x: at.x,
        y: 0.7,
        z: at.z,
        vx: 0,
        vy: 0,
        vz: 0,
        angle: a,
        radius: 0.36,
        age: 0,
        duration: 0.58 + i * 0.04,
        evolved,
        fromEnemy: false,
      });
      this.flights.set(id, {
        slot,
        origin: { x: at.x, z: at.z },
        target: to,
        direction: a,
        phase: 0,
        reach: 1.7 * scale,
        damage: popDamage,
        contacts: new Map(),
        level: slot.level,
        chainDepth: 1,
      });
    }
  }

  private queueFuseChains(
    sim: Simulation,
    slot: WeaponSlotState,
    kills: Array<{ x: number; z: number }>,
    blastDamage: number,
    scale: number,
    depth: number,
    evolved: boolean,
  ) {
    if (depth > 3 || kills.length === 0) return;
    const w = sim.world;
    const limit = Math.min(4, kills.length);
    for (let i = 0; i < limit; i++) {
      const k = kills[i];
      const id = sim.nextId++;
      w.projectiles.push({
        id,
        kind: 'fuse_chain',
        x: k.x,
        y: 0.65,
        z: k.z,
        vx: 0,
        vy: 0,
        vz: 0,
        angle: 0,
        radius: 0.45,
        age: 0,
        duration: 0.14 + i * 0.035,
        evolved,
        fromEnemy: false,
      });
      this.flights.set(id, {
        slot,
        origin: { x: k.x, z: k.z },
        target: { x: k.x, z: k.z },
        direction: 0,
        phase: 0,
        reach: 2.35 * scale,
        damage: blastDamage,
        contacts: new Map(),
        level: slot.level,
        chainDepth: depth,
      });
    }
  }

  private spawnRuneTrail(sim: Simulation, slot: WeaponSlotState, at: Vec2, baseDamage: number, evolved: boolean) {
    const w = sim.world;
    let active = 0;
    for (const s of w.projectiles) if (s.kind === 'rune_trail') active++;
    if (active >= 28) return;
    const scale = 1 + 0.09 * rank(w, 'echo_prism');
    const radius = (evolved ? 1.15 : 1.0) * scale;
    const id = sim.nextId++;
    w.projectiles.push({
      id,
      kind: 'rune_trail',
      x: at.x,
      y: 0.15,
      z: at.z,
      vx: 0,
      vy: 0,
      vz: 0,
      angle: sim.random() * TAU,
      radius,
      age: 0,
      duration: 1.0,
      evolved,
      fromEnemy: false,
    });
    this.flights.set(id, {
      slot,
      origin: { x: at.x, z: at.z },
      target: { x: at.x, z: at.z },
      direction: 0,
      phase: 0,
      reach: radius,
      damage: baseDamage,
      contacts: new Map(),
    });
  }

  private spawnBoomerangFlight(
    sim: Simulation,
    slot: WeaponSlotState,
    angle: number,
    reach: number,
    duration: number,
    radius: number,
    damage: number,
    mirrorSign: number,
    isReThrow: boolean,
  ) {
    const w = sim.world;
    const p = w.player;
    const id = sim.nextId++;
    w.projectiles.push({
      id,
      kind: 'boomerang',
      x: p.x,
      y: 1,
      z: p.z,
      vx: 0,
      vy: 0,
      vz: 0,
      angle,
      radius,
      age: 0,
      duration,
      evolved: false,
      fromEnemy: false,
    });
    this.flights.set(id, {
      slot,
      origin: { x: p.x, z: p.z },
      target: { x: p.x + Math.sin(angle) * reach, z: p.z + Math.cos(angle) * reach },
      direction: angle,
      phase: mirrorSign,
      reach,
      damage,
      contacts: new Map(),
      level: slot.level,
      ricochetState: 'none',
      ricochetTimer: 0,
      ricochetDuration: 0.22,
      isReThrow,
      trailAccum: 0,
    });
  }

  tick(sim: Simulation, dt: number) {
    const w = sim.world,
      p = w.player;
    const galeSlot = w.weapons.find((s) => s.id === 'gale_blade');
    const boomSlot = w.weapons.find((s) => s.id === 'rune_boomerang');
    const skySlot = w.weapons.find((s) => s.id === 'skyfall_arrows');
    const pulseSlot = w.weapons.find((s) => s.id === 'gale_pulse');
    const scale = 1 + 0.09 * rank(w, 'echo_prism');
    const dashJustStarted = p.isDashing && !this.wasDashing;

    // Gale Pulse Lv2+ Echo Ring delayed spawns (0.4 s after primary pulse)
    for (let i = this.pendingEchoRings.length - 1; i >= 0; i--) {
      const echo = this.pendingEchoRings[i];
      echo.delay -= dt;
      if (echo.delay <= 0) {
        this.pendingEchoRings.splice(i, 1);
        const id = sim.nextId++;
        w.projectiles.push({
          id,
          kind: 'gale_pulse',
          x: p.x,
          y: 1,
          z: p.z,
          vx: 0,
          vy: 0,
          vz: 0,
          angle: 0,
          radius: 0,
          age: 0,
          duration: 0.42,
          evolved: echo.evolved,
          fromEnemy: false,
        });
        this.flights.set(id, {
          slot: echo.slot,
          origin: { x: p.x, z: p.z },
          target: { x: p.x, z: p.z },
          direction: 0,
          phase: 0,
          reach: echo.reach,
          damage: echo.damage,
          contacts: new Map(),
          level: echo.slot.level,
          pulseHitCount: 0,
          didSecondWind: false,
          isEcho: true,
        });
        w.events.push({
          type: 'weapon_ability',
          weaponId: 'gale_pulse',
          ability: 'echo_ring',
          x: p.x,
          z: p.z,
          radius: echo.reach,
          evolved: echo.evolved,
        });
      }
    }

    // Evolution Zephyr Dominion: maintain a permanent push-back cyclone around Aelion
    if (pulseSlot?.evolved) {
      const hpBonus = Math.max(0, (p.maxHp - 100) / 100) * 0.35;
      const cycR = 3.15 * (1 + hpBonus * 0.42) * scale;
      let cyc = w.projectiles.find((s) => s.kind === 'zephyr_cyclone');
      if (!cyc) {
        const id = sim.nextId++;
        const baseDmg = 17 * (1 + 0.16 * (pulseSlot.level - 1)) * 1.42;
        cyc = {
          id,
          kind: 'zephyr_cyclone',
          x: p.x,
          y: 0.5,
          z: p.z,
          vx: 0,
          vy: 0,
          vz: 0,
          angle: 0,
          radius: cycR,
          age: 0,
          duration: 999999,
          evolved: true,
          fromEnemy: false,
        };
        w.projectiles.push(cyc);
        this.flights.set(id, {
          slot: pulseSlot,
          origin: { x: p.x, z: p.z },
          target: { x: p.x, z: p.z },
          direction: 0,
          phase: 0,
          reach: cycR,
          damage: baseDmg * 0.28,
          contacts: new Map(),
          level: pulseSlot.level,
        });
      } else {
        cyc.radius = cycR;
        const fl = this.flights.get(cyc.id);
        if (fl) fl.reach = cycR;
      }
    }

    // Skyfall Arrows Lv2+ Marked Prey: keep the strongest on-screen enemy marked with a glowing sky mark
    if (skySlot && skySlot.level >= 2) {
      let bestPrey: (typeof w.enemies)[number] | null = null;
      let bestScore = -1;
      const enemyCount = w.enemies.length;
      const hasBoss = w.activeBoss !== null;
      for (const e of w.enemies) {
        e.markedPrey = false;
        if (e.hp <= 0) continue;
        if (!isInGameplayView(p.x, p.z, e.x, e.z, e.radius, sim.viewAspect, enemyCount, hasBoss)) continue;
        const d = distance(p, e);
        const tier = e.isBoss ? 100000 : e.isElite ? 10000 : 0;
        const score = tier + e.hp - d * 0.5;
        if (score > bestScore) {
          bestScore = score;
          bestPrey = e;
        }
      }
      if (bestPrey) {
        bestPrey.markedPrey = true;
        if (bestPrey.id !== this.lastMarkedPreyId) {
          this.lastMarkedPreyId = bestPrey.id;
          w.events.push({
            type: 'weapon_ability',
            weaponId: 'skyfall_arrows',
            ability: 'marked_prey',
            x: bestPrey.x,
            z: bestPrey.z,
            radius: bestPrey.radius,
            evolved: skySlot.evolved,
          });
        }
      }
    } else if (this.lastMarkedPreyId !== -1) {
      this.lastMarkedPreyId = -1;
      for (const e of w.enemies) e.markedPrey = false;
    }

    // Astral Chakram (Evolved Rune Boomerang): persistent twin chakrams spiraling out with movement;
    // dashing pulls both chakrams straight back through Aelion in a slicing line.
    if (boomSlot?.evolved) {
      let chakrams = this.projectilesOfKind(w.projectiles, 'chakram');
      if (chakrams.length < 2) {
        for (const s of chakrams) {
          s.age = s.duration;
          this.flights.delete(s.id);
        }
        const baseDmg = 18 * (1 + 0.16 * (boomSlot.level - 1)) * 1.42;
        for (let k = 0; k < 2; k++) {
          const id = sim.nextId++;
          const a = this.chakramAngle + k * Math.PI;
          const x = p.x + Math.sin(a) * this.chakramRadius;
          const z = p.z + Math.cos(a) * this.chakramRadius;
          w.projectiles.push({
            id,
            kind: 'chakram',
            x,
            y: 1.0,
            z,
            vx: 0,
            vy: 0,
            vz: 0,
            angle: a,
            radius: 1.35 * scale,
            age: 0,
            duration: 999999,
            evolved: true,
            fromEnemy: false,
          });
          this.flights.set(id, {
            slot: boomSlot,
            origin: { x: p.x, z: p.z },
            target: { x, z },
            direction: a,
            phase: k * Math.PI,
            reach: this.chakramRadius,
            damage: baseDmg,
            contacts: new Map(),
            chakramIdx: k,
            trailAccum: 0,
          });
        }
        chakrams = this.projectilesOfKind(w.projectiles, 'chakram');
      }
      if (dashJustStarted && chakrams.length >= 2) {
        this.chakramPullTimer = this.chakramPullDuration;
        this.chakramPullHits.clear();
        for (let i = 0; i < chakrams.length; i++) {
          const start = this.chakramPullStarts[i] ??= { x: 0, z: 0 };
          start.x = chakrams[i].x;
          start.z = chakrams[i].z;
          this.chakramPullCrossed[i] = false;
        }
      }
      if (this.chakramPullTimer > 0) {
        this.chakramPullTimer = Math.max(0, this.chakramPullTimer - dt);
      } else {
        const moveRatio = clamp(p.speed / 5.8, 0, 1.4);
        const targetR = (3.15 + moveRatio * 3.85) * scale;
        this.chakramRadius += (targetR - this.chakramRadius) * (1 - Math.exp(-3.4 * dt));
        this.chakramAngle += dt * (4.1 + p.speed * 0.48);
      }
    }

    // Gale Blade Lv5 Dash Cut: dashing through enemies slashes everything along the dash path.
    if (galeSlot && galeSlot.level >= 5) {
      if (p.isDashing) {
        const dashRadius = 2.15 * scale;
        const dashDmg =
          20 * (1 + 0.16 * (galeSlot.level - 1)) * (galeSlot.evolved ? 1.4 : 1);
        if (!this.wasDashing) {
          this.dashCutHits.clear();
          this.dashCutPrev.x = p.x;
          this.dashCutPrev.z = p.z;
          this.hasDashCutPrev = true;
          const id = sim.nextId++;
          w.projectiles.push({
            id,
            kind: 'gale_dash_cut',
            x: p.x,
            y: 0.85,
            z: p.z,
            vx: p.vx,
            vy: 0,
            vz: p.vz,
            angle: p.facingAngle,
            radius: dashRadius,
            age: 0,
            duration: 0.25,
            evolved: galeSlot.evolved,
            fromEnemy: false,
          });
          this.flights.set(id, {
            slot: galeSlot,
            origin: { x: p.x, z: p.z },
            target: { x: p.x, z: p.z },
            direction: p.facingAngle,
            phase: 1,
            reach: dashRadius,
            damage: dashDmg,
            contacts: new Map(),
          });
          w.events.push({
            type: 'weapon_ability',
            weaponId: 'gale_blade',
            ability: 'dash_cut',
            x: p.x,
            z: p.z,
            angle: p.facingAngle,
            radius: dashRadius,
            evolved: galeSlot.evolved,
          });
        }
        this.dashCutPrev.x = (this.dashCutPrev.x + p.x) * 0.5;
        this.dashCutPrev.z = (this.dashCutPrev.z + p.z) * 0.5;
        const critChance = galeSlot.evolved ? 0.15 : undefined;
        for (let sample = this.hasDashCutPrev ? 0 : 1; sample < 2; sample++) {
          const pt = sample === 0 ? this.dashCutPrev : p;
          const res = sim.area(pt, dashRadius, dashDmg, galeSlot, 12, this.acceptDash, critChance);
          if (galeSlot.evolved) {
            for (const c of res.crits) this.spawnCuttingGust(sim, galeSlot, c, dashDmg * 0.36);
          }
        }
        this.dashCutPrev.x = p.x;
        this.dashCutPrev.z = p.z;
        this.hasDashCutPrev = true;
      } else {
        this.hasDashCutPrev = false;
      }
    }
    this.wasDashing = p.isDashing;

    for (const slot of w.weapons) {
      const interval =
        timings[slot.id] * (1 - 0.07 * rank(w, 'chrono_amber')) * (1 - 0.055 * (slot.level - 1));
      let remaining = (this.remaining.get(slot.id) ?? 0) - dt;
      if (remaining <= 0) {
        this.cast(sim, slot, interval);
        remaining += interval;
      }
      this.remaining.set(slot.id, remaining);
      slot.cooldownRatio = clamp(remaining / interval);
    }
    for (const shot of w.projectiles) {
      const f = this.flights.get(shot.id);
      if (!f) continue;
      const prevX = shot.x, prevY = shot.y, prevZ = shot.z;
      shot.age = Math.min(shot.duration, shot.age + dt);
      const t = clamp(shot.age / shot.duration);
      const oneHit = (point: Vec2, id: number) => {
        void point;
        const next = f.contacts.get(id) ?? 0;
        if (shot.age < next) return false;
        f.contacts.set(
          id,
          shot.age +
            (shot.kind === 'spirit_orb'
              ? 0.48
              : shot.kind === 'cutting_gust'
                ? 0.22
                : shot.kind === 'wind_edge' && f.returning
                  ? 0.36
                  : shot.kind === 'boomerang' || shot.kind === 'chakram'
                    ? 0.38
                    : Infinity),
        );
        return true;
      };
      switch (shot.kind) {
        case 'gale_slash':
        case 'gale_spin':
        case 'tempest_wave': {
          const fullCircle = shot.evolved || shot.kind === 'gale_spin';
          const knockback = shot.kind === 'gale_spin' ? 19 : shot.evolved ? 13 : 9;
          shot.x = p.x;
          shot.z = p.z;
          shot.angle = f.direction + (t - 0.5) * (fullCircle ? TAU : 2.45) * f.phase;
          const critChance = shot.evolved ? 0.15 : undefined;
          const res = sim.area(
            p,
            f.reach,
            f.damage,
            f.slot,
            knockback,
            (point, id, radius) => {
              const a = bearing(p, point) - f.direction;
              return (
                (fullCircle || Math.cos(a) > 0.28 || distance(p, point) < radius + 0.8) &&
                oneHit(point, id)
              );
            },
            critChance,
          );
          if (shot.kind === 'gale_spin' && res.hits.length > 0 && !f.didHitstop) {
            f.didHitstop = true;
            w.hitstopTimer = Math.max(w.hitstopTimer, 3 / 60);
            w.cameraTrauma = Math.max(w.cameraTrauma, 0.42);
          }
          if (shot.evolved) {
            for (const c of res.crits) this.spawnCuttingGust(sim, f.slot, c, f.damage * 0.38);
          }
          break;
        }
        case 'wind_edge': {
          if (f.returning) {
            // Tempest Sever 3rd-beat cross crescent: flies out ~6.4m and curves back to Aelion.
            const forward = Math.sin(t * Math.PI) * f.reach;
            const side = Math.sin(t * TAU) * 1.15 * scale;
            shot.x =
              f.origin.x * (1 - t) +
              p.x * t +
              Math.sin(f.direction) * forward +
              Math.cos(f.direction) * side;
            shot.z =
              f.origin.z * (1 - t) +
              p.z * t +
              Math.cos(f.direction) * forward -
              Math.sin(f.direction) * side;
            const dx = shot.x - prevX;
            const dz = shot.z - prevZ;
            if (dx * dx + dz * dz > 1e-6) shot.angle = Math.atan2(dx, dz);
          } else {
            // Gale Blade Lv4 Wind Edge: short ~4.4m piercing flying wind crescent.
            const ease = 1 - Math.pow(1 - t, 1.85);
            const dist = f.reach * ease;
            shot.x = f.origin.x + Math.sin(f.direction) * dist;
            shot.z = f.origin.z + Math.cos(f.direction) * dist;
            shot.angle = f.direction;
          }
          const critChance = shot.evolved ? 0.15 : undefined;
          const res = sim.area(shot, shot.radius, f.damage, f.slot, 6, oneHit, critChance);
          if (shot.evolved) {
            for (const c of res.crits) this.spawnCuttingGust(sim, f.slot, c, f.damage * 0.42);
          }
          break;
        }
        case 'gale_dash_cut': {
          shot.x = p.x;
          shot.z = p.z;
          shot.angle = f.direction;
          break;
        }
        case 'cutting_gust': {
          shot.angle += dt * 11;
          sim.areaDamage(shot, shot.radius, f.damage, f.slot, 3.5, oneHit, 0);
          break;
        }
        case 'boomerang': {
          const level = f.level ?? f.slot.level;
          const mirrorSign = f.phase === 0 ? 1 : f.phase;
          const sideAmp = level >= 3 ? 2.35 : 1.8;
          let isReturnLeg = t >= 0.5;

          // Lv2 Ricochet: on its way back (after apex), bounce once to a nearby enemy before returning
          if (level >= 2 && f.ricochetState === 'none' && t >= 0.52) {
            let best: { id: number; x: number; z: number } | null = null;
            let bestDist = 7.5;
            for (const e of w.enemies) {
              if (e.hp <= 0) continue;
              const d = distance(shot, e);
              if (d > 0.9 && d < bestDist) {
                bestDist = d;
                best = e;
              }
            }
            if (best) {
              f.ricochetState = 'to_target';
              f.ricochetTimer = 0;
              f.ricochetDuration = 0.2;
              f.ricochetFrom = { x: shot.x, z: shot.z };
              f.target = { x: best.x, z: best.z };
              f.ricochetTargetId = best.id;
              shot.duration = Math.max(shot.duration, shot.age + 0.56);
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'rune_boomerang',
                ability: 'boomerang_ricochet',
                x: shot.x,
                z: shot.z,
                targetX: best.x,
                targetZ: best.z,
                radius: shot.radius,
              });
            } else {
              f.ricochetState = 'return';
              f.ricochetFrom = { x: shot.x, z: shot.z };
              f.ricochetTimer = 0;
              f.ricochetDuration = Math.max(0.18, shot.duration - shot.age);
            }
          }

          if (f.ricochetState === 'to_target' && f.ricochetFrom) {
            isReturnLeg = true;
            f.ricochetTimer = (f.ricochetTimer ?? 0) + dt;
            const liveTarget = w.enemies.find((e) => e.id === f.ricochetTargetId && e.hp > 0);
            if (liveTarget) {
              f.target.x = liveTarget.x;
              f.target.z = liveTarget.z;
            }
            const rt = clamp(f.ricochetTimer / Math.max(0.05, f.ricochetDuration ?? 0.2));
            const ease = 1 - Math.pow(1 - rt, 1.7);
            shot.x = f.ricochetFrom.x + (f.target.x - f.ricochetFrom.x) * ease;
            shot.z = f.ricochetFrom.z + (f.target.z - f.ricochetFrom.z) * ease;
            if (rt >= 1) {
              f.ricochetState = 'return';
              f.ricochetFrom = { x: shot.x, z: shot.z };
              f.ricochetTimer = 0;
              f.ricochetDuration = Math.max(0.24, shot.duration - shot.age);
              // Clear contact lock on bounced enemy so the ricochet strike always registers!
              if (f.ricochetTargetId !== undefined) f.contacts.delete(f.ricochetTargetId);
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'rune_boomerang',
                ability: 'boomerang_bounce_hit',
                x: shot.x,
                z: shot.z,
                radius: shot.radius,
              });
            }
          } else if (f.ricochetState === 'return' && f.ricochetFrom) {
            isReturnLeg = true;
            f.ricochetTimer = (f.ricochetTimer ?? 0) + dt;
            const rt = clamp(f.ricochetTimer / Math.max(0.08, f.ricochetDuration ?? 0.34));
            const bend = Math.sin(rt * Math.PI) * 1.15 * mirrorSign;
            const toPlayerAngle = bearing(f.ricochetFrom, p);
            shot.x = f.ricochetFrom.x * (1 - rt) + p.x * rt + Math.cos(toPlayerAngle) * bend;
            shot.z = f.ricochetFrom.z * (1 - rt) + p.z * rt - Math.sin(toPlayerAngle) * bend;
            if (rt >= 1) shot.age = shot.duration;
          } else {
            const forward = Math.sin(t * Math.PI) * f.reach;
            const side = Math.sin(t * TAU) * sideAmp * mirrorSign;
            shot.x =
              f.origin.x * (1 - t) +
              p.x * t +
              Math.sin(f.direction) * forward +
              Math.cos(f.direction) * side;
            shot.z =
              f.origin.z * (1 - t) +
              p.z * t +
              Math.cos(f.direction) * forward -
              Math.sin(f.direction) * side;
          }

          shot.angle += dt * (f.isReThrow ? 19 : 13);
          // Lv4 Catch and Throw: return flight deals double damage
          const hitDmg = level >= 4 && isReturnLeg ? f.damage * 2 : f.damage;
          sim.areaDamage(shot, shot.radius, hitDmg, f.slot, 3.5, oneHit);

          // Lv5 Rune Trail: drop glowing damaging trail segments lasting 1 s
          if (level >= 5) {
            f.trailAccum = (f.trailAccum ?? 0) + dt;
            if (f.trailAccum >= 0.1) {
              f.trailAccum = 0;
              this.spawnRuneTrail(sim, f.slot, shot, f.damage * 0.42, false);
            }
          }

          // Lv4 Catch and Throw: when a boomerang reaches Aelion, immediately re-throw the SAME
          // boomerang faster (bounded pair, zero flight leaks) unless evolved into Astral Chakram.
          if (shot.age >= shot.duration && level >= 4 && !f.slot.evolved) {
            let near: EnemySnapshot | null = null;
            let nearDist = 19;
            for (const e of w.enemies) {
              if (e.hp <= 0) continue;
              const d = distance(p, e);
              if (d < nearDist) {
                nearDist = d;
                near = e;
              }
            }
            const reAngle = near ? bearing(p, near) : f.direction;
            const baseReach = (8 + 0.65 * f.slot.level) * scale * 1.12;
            const baseDmg = 15 * (1 + 0.16 * (f.slot.level - 1)) * 1.1;
            shot.age = 0;
            shot.duration = 0.68;
            shot.x = p.x;
            shot.z = p.z;
            shot.angle = reAngle;
            shot.radius = 0.9 * scale * 1.08;
            f.origin.x = p.x;
            f.origin.z = p.z;
            f.target.x = p.x + Math.sin(reAngle) * baseReach;
            f.target.z = p.z + Math.cos(reAngle) * baseReach;
            f.direction = reAngle;
            f.phase = -mirrorSign;
            f.reach = baseReach;
            f.damage = baseDmg;
            f.level = f.slot.level;
            f.isReThrow = true;
            f.ricochetState = 'none';
            f.ricochetTimer = 0;
            f.ricochetTargetId = undefined;
            f.ricochetFrom = undefined;
            f.contacts.clear();
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'rune_boomerang',
              ability: 'catch_and_throw',
              x: p.x,
              z: p.z,
              angle: reAngle,
              radius: shot.radius,
            });
          }
          break;
        }
        case 'rune_trail': {
          const trailOneHit = (_pt: Vec2, id: number) => {
            const next = f.contacts.get(id) ?? 0;
            if (shot.age < next) return false;
            f.contacts.set(id, shot.age + 0.34);
            return true;
          };
          sim.areaDamage(shot, shot.radius, f.damage, f.slot, 0, trailOneHit);
          break;
        }
        case 'chakram': {
          const k = f.chakramIdx ?? 0;
          // Keep persistent chakrams alive monotonically so trails never reset
          if (shot.age > shot.duration - 10) shot.duration += 999999;
          const speedMult = 1 + clamp(p.speed / 5.8, 0, 2.6) * 0.72;
          if (this.chakramPullTimer > 0 && this.chakramPullStarts[k]) {
            const pullT = clamp(1 - this.chakramPullTimer / this.chakramPullDuration);
            const ease = pullT < 0.5 ? 2 * pullT * pullT : 1 - Math.pow(-2 * pullT + 2, 2) / 2;
            const st = this.chakramPullStarts[k];
            const dx = p.x - st.x;
            const dz = p.z - st.z;
            const len = Math.max(0.5, Math.hypot(dx, dz));
            const overshoot = 2.4;
            const endX = p.x + (dx / len) * overshoot;
            const endZ = p.z + (dz / len) * overshoot;
            shot.x = st.x + (endX - st.x) * ease;
            shot.z = st.z + (endZ - st.z) * ease;
            shot.angle += dt * 28;
            // Emit slicing beam VFX aligned to the actual live path through the moving hero
            const passFrac = len / (len + overshoot);
            if (!this.chakramPullCrossed[k] && ease >= passFrac) {
              this.chakramPullCrossed[k] = true;
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'rune_boomerang',
                ability: 'chakram_pull',
                x: st.x,
                z: st.z,
                targetX: endX,
                targetZ: endZ,
                radius: 1.45 * scale,
                evolved: true,
              });
            }
            // Swept segment damage along the exact path (prev -> shot) so fast recalls never skip foes
            const sliceRadius = shot.radius * 1.35;
            const midX = (prevX + shot.x) * 0.5;
            const midZ = (prevZ + shot.z) * 0.5;
            const segHalf = Math.hypot(shot.x - prevX, shot.z - prevZ) * 0.5;
            const neighborCount = sim.grid.queryInto(midX, midZ, segHalf + sliceRadius + 2.0, this.neighbors);
            for (let n = 0; n < neighborCount; n++) {
              const enemy = this.neighbors[n];
              if (enemy.hp <= 0) continue;
              const key = enemy.id * 4 + k;
              if (this.chakramPullHits.has(key)) continue;
              const hitR = sliceRadius + enemy.radius;
              if (pointSegmentDistSq(enemy.x, enemy.z, prevX, prevZ, shot.x, shot.z) <= hitR * hitR) {
                this.chakramPullHits.add(key);
                sim.hit(enemy, f.damage * 2.35, f.slot, 11, shot);
              }
            }
          } else {
            const a = this.chakramAngle + f.phase;
            const spiralPulse = 1 + 0.14 * Math.sin(w.elapsed * 3.6 + f.phase);
            const r = this.chakramRadius * spiralPulse;
            shot.x = p.x + Math.sin(a) * r;
            shot.z = p.z + Math.cos(a) * r;
            shot.angle += dt * (18 + p.speed * 1.8);
            const chakraHit = (_pt: Vec2, id: number) => {
              const next = f.contacts.get(id) ?? 0;
              if (w.elapsed < next) return false;
              f.contacts.set(id, w.elapsed + 0.3);
              return true;
            };
            sim.areaDamage(shot, shot.radius, f.damage * speedMult, f.slot, 5, chakraHit);
            // Leave glowing astral rune trail when moving briskly
            if (p.speed > 1.8) {
              f.trailAccum = (f.trailAccum ?? 0) + dt;
              if (f.trailAccum >= 0.15) {
                f.trailAccum = 0;
                this.spawnRuneTrail(sim, f.slot, shot, f.damage * 0.45 * speedMult, true);
              }
            }
          }
          break;
        }
        case 'spirit_orb': {
          const level = f.level ?? f.slot.level;
          const evo = shot.evolved;
          const a = w.elapsed * (evo ? 2.55 : 2.15) + f.phase;
          // Lv2+ Breathing Orbit: expands and contracts between near and mid range
          const orbitR = evo
            ? f.reach * (0.94 + 0.14 * Math.sin(w.elapsed * 2.0))
            : level >= 2
              ? (1.95 + 2.45 * (0.5 + 0.5 * Math.sin(w.elapsed * 2.35))) * scale
              : f.reach;
          const homeX = p.x + Math.sin(a) * orbitR;
          const homeZ = p.z + Math.cos(a) * orbitR;

          if (f.seekerPhase === 'out' && f.seekerStart && f.seekerEnd) {
            f.seekerTimer = (f.seekerTimer ?? 0) + dt;
            const liveTarget = w.enemies.find((e) => e.id === f.seekerTargetId && e.hp > 0);
            if (liveTarget) {
              f.seekerEnd.x = liveTarget.x;
              f.seekerEnd.z = liveTarget.z;
            }
            const st = clamp(f.seekerTimer / Math.max(0.22, f.seekerDuration ?? 0.26));
            const ease = st * st * (3 - 2 * st);
            shot.x = f.seekerStart.x + (f.seekerEnd.x - f.seekerStart.x) * ease;
            shot.z = f.seekerStart.z + (f.seekerEnd.z - f.seekerStart.z) * ease;
            shot.y = 1.15 + Math.sin(st * Math.PI) * 0.7;
            if (st >= 1) {
              if (liveTarget) {
                sim.hit(liveTarget, f.damage * 2.6, f.slot, 11, p);
              } else {
                sim.areaDamage(shot, shot.radius * 1.4, f.damage * 2.2, f.slot, 9);
              }
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'spirit_orbs',
                ability: 'spirit_seeker_hit',
                x: shot.x,
                z: shot.z,
                radius: shot.radius * 1.6,
              });
              f.seekerPhase = 'back';
              f.seekerTimer = 0;
              f.seekerStart = { x: shot.x, z: shot.z };
            }
          } else if (f.seekerPhase === 'back' && f.seekerStart) {
            f.seekerTimer = (f.seekerTimer ?? 0) + dt;
            const st = clamp(f.seekerTimer / Math.max(0.24, f.seekerDuration ?? 0.28));
            const ease = 1 - Math.pow(1 - st, 2);
            shot.x = f.seekerStart.x + (homeX - f.seekerStart.x) * ease;
            shot.z = f.seekerStart.z + (homeZ - f.seekerStart.z) * ease;
            shot.y = 1.0 + Math.sin(st * Math.PI) * 0.45;
            sim.areaDamage(shot, shot.radius, f.damage, f.slot, 3, oneHit);
            if (st >= 1) {
              f.seekerPhase = 'idle';
              f.seekerTimer = 0;
            }
          } else {
            shot.x = homeX;
            shot.z = homeZ;
            shot.y = 1 + 0.22 * Math.sin(2 * a);
            sim.areaDamage(shot, shot.radius, f.damage, f.slot, 3, oneHit);
          }

          // Lv4 Warding Lights: spirits block enemy projectiles
          if (level >= 4 && !evo) {
            for (const orb of w.projectiles) {
              if (!orb.fromEnemy || orb.age >= orb.duration) continue;
              if (distance(shot, orb) <= shot.radius + orb.radius + 0.65) {
                orb.age = orb.duration;
                w.events.push({
                  type: 'weapon_ability',
                  weaponId: 'spirit_orbs',
                  ability: 'spirit_block',
                  x: orb.x,
                  z: orb.z,
                  radius: 1.2,
                });
              }
            }
          }
          break;
        }
        case 'ember_bomb':
        case 'meteor_bomb': {
          const isMeteor = shot.kind === 'meteor_bomb' || shot.evolved;
          const level = f.level ?? f.slot.level;
          if (isMeteor) {
            // Dramatic high sky descent onto the amber-frozen impact zone over 0.6s
            shot.x = f.origin.x * (1 - t) + f.target.x * t;
            shot.z = f.origin.z * (1 - t) + f.target.z * t;
            shot.y = Math.max(0.2, 13.5 * (1 - t * t));
          } else {
            shot.x = f.origin.x * (1 - t) + f.target.x * t;
            shot.z = f.origin.z * (1 - t) + f.target.z * t;
            shot.y = (1 - t) * 1.3 + 4 * t * (1 - t) * 5;
          }
          if (t >= 1) {
            w.events.push({
              type: 'explosion',
              kind: 'ember',
              x: shot.x,
              z: shot.z,
              radius: f.reach,
              evolved: shot.evolved,
            });
            // Calamity Meteor shatters amber-frozen enemies for heavy bonus damage!
            if (isMeteor) {
              let shatteredAny = false;
              const shatterRes = sim.area(
                shot,
                f.reach,
                f.damage * 1.45,
                f.slot,
                18,
                (pt) => {
                  const enemy = pt as { amberTimer?: number };
                  if ((enemy.amberTimer ?? 0) > 0) {
                    enemy.amberTimer = 0;
                    shatteredAny = true;
                    return true;
                  }
                  return false;
                },
                undefined,
                this.areaScratchA,
              );
              const normalRes = sim.area(
                shot,
                f.reach,
                f.damage,
                f.slot,
                15,
                (pt) => {
                  const id = (pt as { id?: number }).id;
                  for (let j = 0; j < shatterRes.hits.length; j++) {
                    if (shatterRes.hits[j].id === id) return false;
                  }
                  return true;
                },
                undefined,
                this.areaScratchB,
              );
              if (shatteredAny) {
                w.events.push({
                  type: 'weapon_ability',
                  weaponId: 'ember_bombs',
                  ability: 'amber_shatter',
                  x: shot.x,
                  z: shot.z,
                  radius: f.reach,
                  evolved: true,
                });
              }
              this.killScratch.length = 0;
              for (const k of shatterRes.kills) this.killScratch.push(k);
              for (const k of normalRes.kills) this.killScratch.push(k);
              this.spawnScatterEmbers(sim, f.slot, shot, f.damage * 0.48, scale, true);
              this.queueFuseChains(sim, f.slot, this.killScratch, f.damage * 0.72, scale, 1, true);
              this.spawnScorchedCrater(sim, f.slot, shot, f.reach * 1.05, f.damage * 0.36, true);
            } else {
              const res = sim.area(shot, f.reach, f.damage, f.slot, 14);
              // Lv2 Scatter Sparks: 3 bouncing embers that pop
              if (level >= 2) {
                this.spawnScatterEmbers(sim, f.slot, shot, f.damage * 0.48, scale, false);
              }
              // Lv3 Fuse Chain: enemies killed by a blast explode themselves
              if (level >= 3 && res.kills.length > 0) {
                this.queueFuseChains(sim, f.slot, res.kills, f.damage * 0.75, scale, 1, false);
              }
              // Lv4 Scorched Earth: crater burns for 2 s, damaging enemies and breaking pots
              if (level >= 4) {
                this.spawnScorchedCrater(sim, f.slot, shot, f.reach * 0.96, f.damage * 0.32, false);
              }
            }
            w.cameraTrauma = Math.max(w.cameraTrauma, isMeteor ? 0.72 : 0.4);
          }
          break;
        }
        case 'scatter_ember': {
          // Bounces once at t = 0.6 then pops at t = 1.0
          shot.x = f.origin.x + (f.target.x - f.origin.x) * t;
          shot.z = f.origin.z + (f.target.z - f.origin.z) * t;
          if (t < 0.6) {
            shot.y = Math.sin((t / 0.6) * Math.PI) * 2.1 + 0.15;
          } else {
            shot.y = Math.sin(((t - 0.6) / 0.4) * Math.PI) * 0.95 + 0.12;
          }
          if (t >= 1) {
            const res = sim.area(shot, f.reach, f.damage, f.slot, 8);
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'ember_bombs',
              ability: 'scatter_pop',
              x: shot.x,
              z: shot.z,
              radius: f.reach,
              evolved: shot.evolved,
            });
            if ((f.level ?? f.slot.level) >= 3 && res.kills.length > 0) {
              this.queueFuseChains(sim, f.slot, res.kills, f.damage * 0.85, scale, (f.chainDepth ?? 1) + 1, shot.evolved);
            }
          }
          break;
        }
        case 'fuse_chain': {
          if (t >= 1) {
            w.events.push({
              type: 'explosion',
              kind: 'ember',
              x: shot.x,
              z: shot.z,
              radius: f.reach,
              evolved: shot.evolved,
            });
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'ember_bombs',
              ability: 'fuse_chain',
              x: shot.x,
              z: shot.z,
              radius: f.reach,
              evolved: shot.evolved,
            });
            const res = sim.area(shot, f.reach, f.damage, f.slot, 12);
            if (res.kills.length > 0) {
              this.queueFuseChains(sim, f.slot, res.kills, f.damage * 0.85, scale, (f.chainDepth ?? 1) + 1, shot.evolved);
            }
            w.cameraTrauma = Math.max(w.cameraTrauma, 0.32);
          }
          break;
        }
        case 'scorched_crater': {
          const burnHit = (_pt: Vec2, id: number) => {
            const next = f.contacts.get(id) ?? 0;
            if (shot.age < next) return false;
            f.contacts.set(id, shot.age + (shot.evolved ? 0.24 : 0.3));
            return true;
          };
          sim.areaDamage(shot, shot.radius, f.damage, f.slot, shot.evolved ? 3 : 1.5, burnHit);
          break;
        }
        case 'skyfall_arrow': {
          const level = f.level ?? f.slot.level;
          shot.y = 10 * (1 - t * t);
          if (t >= 1) {
            w.events.push({
              type: 'skyfall_strike',
              x: shot.x,
              z: shot.z,
              radius: f.reach,
              evolved: shot.evolved,
            });
            // Lv2 Marked Prey: +50% damage to marked prey
            this.areaScratchA.hits.length = 0;
            this.areaScratchA.crits.length = 0;
            this.areaScratchA.kills.length = 0;
            const markedRes =
              level >= 2
                ? sim.area(
                    shot,
                    f.reach,
                    f.damage * 1.5,
                    f.slot,
                    5,
                    (pt) => Boolean((pt as { markedPrey?: boolean }).markedPrey),
                    undefined,
                    this.areaScratchA,
                  )
                : this.areaScratchA;
            const normalRes = sim.area(
              shot,
              f.reach,
              f.damage,
              f.slot,
              5,
              (pt) => {
                const id = (pt as { id?: number }).id;
                for (let j = 0; j < markedRes.hits.length; j++) {
                  if (markedRes.hits[j].id === id) return false;
                }
                return true;
              },
              undefined,
              this.areaScratchB,
            );
            const totalHits = markedRes.hits.length + normalRes.hits.length;
            const totalKills = markedRes.kills.length + normalRes.kills.length;

            // Lv5 Sky Pin: pin hit targets in place for 0.5 s and cancel attack wind-ups
            if (level >= 5 && totalHits > 0) {
              let cancelledAny = false;
              const applyPin = (list: EnemySnapshot[]) => {
                for (const enemy of list) {
                  if (enemy.hp <= 0) continue;
                  enemy.pinTimer = Math.max(enemy.pinTimer ?? 0, 0.5);
                  if (enemy.telegraphKind !== 'none') {
                    enemy.telegraphKind = 'none';
                    enemy.telegraphProgress = 0;
                    enemy.telegraphRadius = 0;
                    cancelledAny = true;
                  }
                }
              };
              applyPin(markedRes.hits);
              applyPin(normalRes.hits);
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'skyfall_arrows',
                ability: cancelledAny ? 'sky_pin_cancel' : 'sky_pin',
                x: shot.x,
                z: shot.z,
                radius: f.reach,
                evolved: shot.evolved,
              });
            }

            // Lv4 Shatterfall: arrows that kill split into 3 ground shards
            if (level >= 4 && totalKills > 0) {
              this.spawnSkyfallShards(sim, f.slot, shot, f.damage * 0.65, scale, shot.evolved);
            }
          }
          break;
        }
        case 'skyfall_shard': {
          shot.x = f.origin.x + (f.target.x - f.origin.x) * t;
          shot.z = f.origin.z + (f.target.z - f.origin.z) * t;
          shot.y = 0.55;
          sim.areaDamage(
            shot,
            shot.radius,
            f.damage * 1.5,
            f.slot,
            4,
            (pt, id) => Boolean((pt as { markedPrey?: boolean }).markedPrey) && oneHit(pt, id),
          );
          sim.areaDamage(
            shot,
            shot.radius,
            f.damage,
            f.slot,
            4,
            (pt, id) => !Boolean((pt as { markedPrey?: boolean }).markedPrey) && oneHit(pt, id),
          );
          break;
        }
        case 'sky_vortex': {
          // Evolution Divine Barrage: pull nearby enemies into a tight group for 1 s, then rain 12 arrows!
          const pullR = f.reach;
          const neighborCount = sim.grid.queryInto(shot.x, shot.z, pullR + 1.5, this.neighbors);
          for (let n = 0; n < neighborCount; n++) {
            const e = this.neighbors[n];
            if (e.hp <= 0 || (e.amberTimer ?? 0) > 0 || (e.pinTimer ?? 0) > 0) continue;
            const dx = shot.x - e.x;
            const dz = shot.z - e.z;
            const d = Math.hypot(dx, dz);
            if (d <= pullR && d > 0.75) {
              const pullStrength = (e.isBoss ? 2.4 : 9.6) * dt;
              const step = Math.min(d - 0.65, pullStrength);
              e.x += (dx / d) * step;
              e.z += (dz / d) * step;
            }
          }
          if (t >= 1) {
            const arrowReach = (1.65 + 0.14 * f.slot.level + 0.9) * scale;
            for (let i = 0; i < 12; i++) {
              const ang = (i / 12) * TAU + (i % 2) * 0.25;
              const dist = i === 0 ? 0 : (0.65 + ((i % 3) + 0.5) * 0.62) * scale;
              const ax = shot.x + Math.sin(ang) * dist;
              const az = shot.z + Math.cos(ang) * dist;
              const id = sim.nextId++;
              w.projectiles.push({
                id,
                kind: 'skyfall_arrow',
                x: ax,
                y: 10,
                z: az,
                vx: 0,
                vy: 0,
                vz: 0,
                angle: 0,
                radius: 0.4,
                age: 0,
                duration: 0.24 + i * 0.04,
                evolved: true,
                fromEnemy: false,
              });
              this.flights.set(id, {
                slot: f.slot,
                origin: { x: ax, z: az },
                target: { x: ax, z: az },
                direction: 0,
                phase: 0,
                reach: arrowReach,
                damage: f.damage,
                contacts: new Map(),
                level: f.slot.level,
              });
            }
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'skyfall_arrows',
              ability: 'divine_barrage',
              x: shot.x,
              z: shot.z,
              radius: pullR,
              evolved: true,
            });
          }
          break;
        }
        case 'gale_pulse': {
          const level = f.level ?? f.slot.level;
          shot.radius = t * f.reach;
          const res = sim.area(shot, shot.radius, f.damage, f.slot, f.isEcho ? 15 : 22, oneHit);
          f.pulseHitCount = (f.pulseHitCount ?? 0) + res.hits.length;

          // Lv3 Updraft: enemies caught near the ring's outer edge launch airborne for 0.6 s (+30% damage taken)
          if (level >= 3 && res.hits.length > 0) {
            let launched = false;
            for (const enemy of res.hits) {
              if (enemy.hp <= 0) continue;
              const d = distance(shot, enemy);
              if (d >= f.reach * 0.48 || t >= 0.48) {
                enemy.airborneTimer = Math.max(enemy.airborneTimer ?? 0, 0.6);
                enemy.airborneDuration = 0.6;
                launched = true;
              }
            }
            if (launched) {
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'gale_pulse',
                ability: 'updraft',
                x: shot.x,
                z: shot.z,
                radius: shot.radius,
                evolved: shot.evolved,
              });
            }
          }

          // Lv5 Second Wind: a pulse that hits 8 or more enemies restores a small amount of health
          if (level >= 5 && !f.didSecondWind && (f.pulseHitCount ?? 0) >= 8) {
            f.didSecondWind = true;
            const heal = Math.round(Math.max(8, p.maxHp * 0.08));
            p.hp = Math.min(p.maxHp, p.hp + heal);
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'gale_pulse',
              ability: 'second_wind',
              x: p.x,
              z: p.z,
              radius: 2.2,
              evolved: shot.evolved,
            });
          }

          // Lv1 clears enemy orbs; Lv4+ Return to Sender reflects them back at enemies as wind shards!
          for (const orb of w.projectiles) {
            if (orb.fromEnemy && orb.age < orb.duration && distance(shot, orb) <= shot.radius + orb.radius) {
              orb.age = orb.duration;
              if (level >= 4) {
                this.spawnWindShard(sim, f.slot, orb, f.damage * 1.8, scale, shot.evolved);
              }
            }
          }
          break;
        }
        case 'wind_shard': {
          shot.x = f.origin.x + (f.target.x - f.origin.x) * t;
          shot.z = f.origin.z + (f.target.z - f.origin.z) * t;
          shot.y = 0.9;
          sim.areaDamage(shot, shot.radius, f.damage, f.slot, 10, oneHit);
          break;
        }
        case 'zephyr_cyclone': {
          if (shot.age > shot.duration - 10) shot.duration += 999999;
          shot.x = p.x;
          shot.z = p.z;
          shot.angle += dt * 7.5;
          const cycR = shot.radius;
          // Continuously push enemies away from Aelion (respecting Chrono Amber & Sky Pin stasis)
          const neighborCount = sim.grid.queryInto(p.x, p.z, cycR + 1.4, this.neighbors);
          for (let n = 0; n < neighborCount; n++) {
            const e = this.neighbors[n];
            if (e.hp <= 0 || (e.amberTimer ?? 0) > 0 || (e.pinTimer ?? 0) > 0) continue;
            const dx = e.x - p.x;
            const dz = e.z - p.z;
            const d = Math.hypot(dx, dz);
            if (d < cycR + e.radius && d > 0.01) {
              const push = (e.isBoss ? 1.15 : 6.4) * dt;
              e.x += (dx / d) * push;
              e.z += (dz / d) * push;
            }
          }
          // Periodic gentle wind shear damage inside the permanent cyclone
          const cycHit = (_pt: Vec2, id: number) => {
            const next = f.contacts.get(id) ?? 0;
            if (w.elapsed < next) return false;
            f.contacts.set(id, w.elapsed + 0.44);
            return true;
          };
          sim.areaDamage(p, cycR, f.damage, f.slot, 4, cycHit);
          // Also reflect enemy orbs touching the permanent cyclone
          for (const orb of w.projectiles) {
            if (orb.fromEnemy && orb.age < orb.duration && distance(p, orb) <= cycR + orb.radius) {
              orb.age = orb.duration;
              this.spawnWindShard(sim, f.slot, orb, f.damage * 4.2, scale, true);
            }
          }
          break;
        }
      }
      shot.vx = (shot.x - prevX) / dt;
      shot.vy = (shot.y - prevY) / dt;
      shot.vz = (shot.z - prevZ) / dt;
      if (shot.age >= shot.duration) this.flights.delete(shot.id);
    }
    // Compact live projectiles in-place and guarantee every expired flight record is freed
    {
      let write = 0;
      for (let i = 0; i < w.projectiles.length; i++) {
        const s = w.projectiles[i];
        if (s.age < s.duration) {
          w.projectiles[write++] = s;
        } else {
          this.flights.delete(s.id);
        }
      }
      w.projectiles.length = write;
    }

    // Spirit Orbs collective behaviors: Lv3 Kindred Threads, Lv5 Seeker, and Evolution Sanctuary Ring
    const orbSlot = w.weapons.find((s) => s.id === 'spirit_orbs');
    if (orbSlot) {
      const orbs = this.projectilesOfKind(w.projectiles, 'spirit_orb');
      const level = orbSlot.level;
      const evo = orbSlot.evolved;
      const baseDmg = 12 * (1 + 0.16 * (level - 1)) * (evo ? 1.42 : 1);

      // Lv3+ Kindred Threads & Evolution Closed Light Ring: light threads between spirits damage crossing enemies
      if ((level >= 3 || evo) && orbs.length >= 2) {
        const links = orbs.length === 2 ? 1 : orbs.length;
        const threadDmg = baseDmg * (evo ? 0.92 : 0.62);
        const searchR = 7.5 * scale;
        const neighborCount = sim.grid.queryInto(p.x, p.z, searchR, this.neighbors);
        let zappedAny = false;
        let zapX = p.x;
        let zapZ = p.z;
        for (let n = 0; n < neighborCount; n++) {
          const enemy = this.neighbors[n];
          if (enemy.hp <= 0) continue;
          const nextAllowed = this.spiritThreadContacts.get(enemy.id) ?? 0;
          if (w.elapsed < nextAllowed) continue;
          const hitDistSq = (enemy.radius + (evo ? 0.38 : 0.26)) ** 2;
          let crossed = false;
          for (let i = 0; i < links; i++) {
            const a = orbs[i];
            const b = orbs[(i + 1) % orbs.length];
            if (pointSegmentDistSq(enemy.x, enemy.z, a.x, a.z, b.x, b.z) <= hitDistSq) {
              crossed = true;
              break;
            }
          }
          if (crossed) {
            this.spiritThreadContacts.set(enemy.id, w.elapsed + (evo ? 0.3 : 0.38));
            sim.hit(enemy, threadDmg, orbSlot, evo ? 4.5 : 2.5, p);
            zappedAny = true;
            zapX = enemy.x;
            zapZ = enemy.z;
          }
        }
        if (zappedAny) {
          w.events.push({
            type: 'weapon_ability',
            weaponId: 'spirit_orbs',
            ability: 'kindred_thread_zap',
            x: zapX,
            z: zapZ,
            radius: 1.0,
            evolved: evo,
          });
        }
      }

      // Lv5 Seeker: every 4s one spirit darts to the nearest elite or boss (across all live enemies), hits it, and returns
      if (level >= 5 && !evo && orbs.length > 0) {
        this.seekerCooldown -= dt;
        if (this.seekerCooldown <= 0) {
          const idleOrb = orbs.find((o) => {
            const fl = this.flights.get(o.id);
            return fl && (!fl.seekerPhase || fl.seekerPhase === 'idle');
          });
          if (idleOrb) {
            let eliteOrBoss: EnemySnapshot | null = null;
            let eliteDist = Infinity;
            let fallback: EnemySnapshot | null = null;
            let fallbackHp = -1;
            let fallbackDist = Infinity;
            for (const e of w.enemies) {
              if (e.hp <= 0) continue;
              const d = distance(p, e);
              if (e.isBoss || e.isElite) {
                if (d < eliteDist) {
                  eliteDist = d;
                  eliteOrBoss = e;
                }
              } else if (e.maxHp > fallbackHp || (e.maxHp === fallbackHp && d < fallbackDist)) {
                fallbackHp = e.maxHp;
                fallbackDist = d;
                fallback = e;
              }
            }
            const target = eliteOrBoss ?? fallback;
            if (target) {
              const fl = this.flights.get(idleOrb.id)!;
              const distToTarget = distance(idleOrb, target);
              fl.seekerPhase = 'out';
              fl.seekerTimer = 0;
              fl.seekerDuration = clamp(distToTarget / 32, 0.24, 0.56);
              fl.seekerTargetId = target.id;
              fl.seekerStart = { x: idleOrb.x, z: idleOrb.z };
              fl.seekerEnd = { x: target.x, z: target.z };
              this.seekerCooldown = 4.0;
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'spirit_orbs',
                ability: 'spirit_seeker_launch',
                x: idleOrb.x,
                z: idleOrb.z,
                targetX: target.x,
                targetZ: target.z,
              });
            }
          }
        }
      }

      // Evolution Sanctuary Ring: closed ring of light blocks EVERY enemy projectile and turns each into a beam at nearest living enemy
      if (evo && orbs.length >= 3) {
        const ringR = distance(p, orbs[0]);
        let blockedAny = false;
        for (const proj of w.projectiles) {
          if (!proj.fromEnemy || proj.age >= proj.duration) continue;
          const distToPlayer = distance(p, proj);
          if (distToPlayer <= ringR + proj.radius + 0.55) {
            proj.age = proj.duration;
            blockedAny = true;
            let target: EnemySnapshot | null = null;
            let bestDist = Infinity;
            for (const e of w.enemies) {
              if (e.hp <= 0) continue;
              const d = distance(proj, e);
              if (d < bestDist) {
                bestDist = d;
                target = e;
              }
            }
            if (target) {
              const beamDmg = baseDmg * 3.1;
              sim.hit(target, beamDmg, orbSlot, 10, proj);
              sim.areaDamage(target, 1.5 * scale, beamDmg * 0.45, orbSlot, 5, (_pt, id) => id !== target!.id);
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'spirit_orbs',
                ability: 'sanctuary_beam',
                x: proj.x,
                z: proj.z,
                targetX: target.x,
                targetZ: target.z,
                radius: 1.5 * scale,
                evolved: true,
              });
            } else {
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'spirit_orbs',
                ability: 'spirit_block',
                x: proj.x,
                z: proj.z,
                radius: 1.4,
                evolved: true,
              });
            }
          }
        }
        if (blockedAny) {
          let write = 0;
          for (let i = 0; i < w.projectiles.length; i++) {
            const s = w.projectiles[i];
            if (s.age < s.duration) {
              w.projectiles[write++] = s;
            } else {
              this.flights.delete(s.id);
            }
          }
          w.projectiles.length = write;
        }
      }
    }
  }

  private cast(sim: Simulation, slot: WeaponSlotState, interval: number) {
    const w = sim.world,
      p = w.player,
      level = slot.level,
      evo = slot.evolved;
    // A rank-V arrow volley uses at most the two closest enemies and the strongest.
    let nearest: EnemySnapshot | undefined;
    let nextNearest: EnemySnapshot | undefined;
    let strongest: EnemySnapshot | undefined;
    let nearestDistance = 19, nextDistance = 19, strongestDistance = Infinity;
    for (const enemy of w.enemies) {
      if (enemy.hp <= 0) continue;
      const d = distance(p, enemy);
      if (d >= 19) continue;
      if (d < nearestDistance) {
        nextNearest = nearest;
        nextDistance = nearestDistance;
        nearest = enemy;
        nearestDistance = d;
      } else if (d < nextDistance) {
        nextNearest = enemy;
        nextDistance = d;
      }
      if (!strongest || enemy.hp > strongest.hp || (enemy.hp === strongest.hp && d < strongestDistance)) {
        strongest = enemy;
        strongestDistance = d;
      }
    }
    let pot: BreakablePotState | undefined;
    let potDistance = 15;
    for (const candidate of w.pots) {
      if (candidate.broken) continue;
      const d = distance(p, candidate);
      if (d < potDistance) {
        pot = candidate;
        potDistance = d;
      }
    }
    const aim = slot.id === 'gale_blade' && pot && (!nearest || potDistance + 1 < nearestDistance)
      ? pot : nearest ?? pot;
    const direction = aim ? bearing(p, aim) : p.facingAngle;
    const target = aim ?? { x: p.x + 7 * Math.sin(direction), z: p.z + 7 * Math.cos(direction) };
    const scale = 1 + 0.09 * rank(w, 'echo_prism');
    let reach = 1;
    const damage = (base: number) => base * (1 + 0.16 * (level - 1)) * (evo ? 1.42 : 1);
    const spawn = (
      kind: ProjectileKind,
      at: Vec2,
      to: Vec2,
      duration: number,
      radius: number,
      base: number,
      phase = 0,
      angle = direction,
      flightReach = reach,
      extra?: Partial<Flight>,
    ) => {
      const id = sim.nextId++;
      const shot: ProjectileSnapshot = {
        id,
        kind,
        x: at.x,
        y: 1,
        z: at.z,
        vx: 0,
        vz: 0,
        vy: 0,
        angle,
        radius,
        age: 0,
        duration,
        evolved: evo,
        fromEnemy: false,
      };
      w.projectiles.push(shot);
      this.flights.set(id, {
        slot,
        origin: { x: at.x, z: at.z },
        target: { x: to.x, z: to.z },
        direction: angle,
        phase,
        reach: flightReach,
        damage: damage(base),
        contacts: new Map(),
        ...extra,
      });
    };
    if (slot.id === 'gale_blade') {
      this.galeSwingCount++;
      const isThirdBeat = this.galeSwingCount % 3 === 0;
      const sweepSign = this.left ? 1 : -1;
      reach = (3.6 + 0.24 * level + (evo ? 1.6 : 0)) * scale;

      if (evo) {
        // Tempest Sever: every swing is a full circle
        spawn('tempest_wave', p, target, 0.26, reach, 17, sweepSign, direction, reach);
        p.attackKind = 'spin_attack';
        if (isThirdBeat) {
          // Every 3rd swing throws 4 wind crescents in a cross that curve back to you
          const crossReach = 6.8 * scale;
          for (let k = 0; k < 4; k++) {
            const a = direction + (k * Math.PI) / 2;
            spawn('wind_edge', p, target, 1.05, 1.45 * scale, 14, 1, a, crossReach, { returning: true });
          }
          w.events.push({
            type: 'weapon_ability',
            weaponId: 'gale_blade',
            ability: 'tempest_cross',
            x: p.x,
            z: p.z,
            angle: direction,
            radius: crossReach,
            evolved: true,
          });
        } else {
          // Non-3rd-beat swings still fire Wind Edge forward so Evo stays strictly above Lv5
          spawn('wind_edge', p, target, 0.48, 1.35 * scale, 12, 1, direction, 4.8 * scale);
        }
      } else if (level >= 3 && isThirdBeat) {
        // Lv3 Third Beat: every 3rd swing is a full 360° spin slash with heavy knockback & hit-stop
        const spinReach = reach * 1.22;
        spawn('gale_spin', p, target, 0.28, spinReach, 21, sweepSign, direction, spinReach);
        p.attackKind = 'spin_attack';
        w.events.push({
          type: 'weapon_ability',
          weaponId: 'gale_blade',
          ability: 'third_beat',
          x: p.x,
          z: p.z,
          angle: direction,
          radius: spinReach,
        });
        if (level >= 4) {
          spawn('wind_edge', p, target, 0.48, 1.3 * scale, 12, 1, direction, 4.6 * scale);
          w.events.push({
            type: 'weapon_ability',
            weaponId: 'gale_blade',
            ability: 'wind_edge',
            x: p.x,
            z: p.z,
            angle: direction,
            radius: 4.6 * scale,
          });
        }
      } else {
        // Base forward slash (Lv1+)
        spawn('gale_slash', p, target, 0.23, reach, 16, sweepSign, direction, reach);
        p.attackKind = this.left ? 'slash_left' : 'slash_right';
        // Lv2 Backcut: every swing also slashes behind you with a slightly smaller crescent
        if (level >= 2) {
          const backReach = reach * 0.78;
          spawn('gale_slash', p, target, 0.22, backReach, 12.5, -sweepSign, direction + Math.PI, backReach);
          w.events.push({
            type: 'weapon_ability',
            weaponId: 'gale_blade',
            ability: 'backcut',
            x: p.x,
            z: p.z,
            angle: direction + Math.PI,
            radius: backReach,
          });
        }
        // Lv4 Wind Edge: launches a short flying wind crescent (~4m) that pierces enemies
        if (level >= 4) {
          spawn('wind_edge', p, target, 0.48, 1.3 * scale, 12, 1, direction, 4.6 * scale);
          w.events.push({
            type: 'weapon_ability',
            weaponId: 'gale_blade',
            ability: 'wind_edge',
            x: p.x,
            z: p.z,
            angle: direction,
            radius: 4.6 * scale,
          });
        }
      }
      this.left = !this.left;
      if (!p.isDashing) p.facingAngle = direction;
    } else {
      switch (slot.id) {
        case 'rune_boomerang':
          reach = (8 + 0.65 * level) * scale;
          if (evo) {
            // Persistent twin chakrams are driven continuously in tick(); cast pulses their harmonic surge
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'rune_boomerang',
              ability: 'chakram_surge',
              x: p.x,
              z: p.z,
              radius: this.chakramRadius,
              evolved: true,
            });
          } else {
            const rad = 0.9 * scale;
            const dmg = damage(15);
            if (level >= 4) {
              // Lv4+ Catch & Throw: reuse a bounded Twin Arc pair continuously re-thrown on catch
              let activeCount = 0;
              for (const s of w.projectiles) if (s.kind === 'boomerang') activeCount++;
              if (activeCount < 1) {
                this.spawnBoomerangFlight(sim, slot, direction, reach, 1.05, rad, dmg, 1, false);
                activeCount++;
              }
              if (activeCount < 2) {
                this.spawnBoomerangFlight(sim, slot, direction, reach, 1.05, rad, dmg, -1, false);
                w.events.push({
                  type: 'weapon_ability',
                  weaponId: 'rune_boomerang',
                  ability: 'twin_arc',
                  x: p.x,
                  z: p.z,
                  angle: direction,
                  radius: reach,
                });
              }
            } else {
              this.spawnBoomerangFlight(sim, slot, direction, reach, 1.05, rad, dmg, 1, false);
              if (level >= 3) {
                // Lv3 Twin Arc: mirrored curve forming a figure-eight
                this.spawnBoomerangFlight(sim, slot, direction, reach, 1.05, rad, dmg, -1, false);
                w.events.push({
                  type: 'weapon_ability',
                  weaponId: 'rune_boomerang',
                  ability: 'twin_arc',
                  x: p.x,
                  z: p.z,
                  angle: direction,
                  radius: reach,
                });
              }
            }
          }
          break;
        case 'spirit_orbs': {
          reach = (evo ? 3.55 : 2.75 + 0.14 * level) * scale;
          const count = evo ? 5 : level === 1 ? 1 : level === 2 ? 2 : 3;
          // Preserve an actively darting Lv5 Seeker orb if count didn't change, otherwise refresh cleanly
          const existing = this.projectilesOfKind(w.projectiles, 'spirit_orb');
          if (existing.length === count && existing.every((s) => s.evolved === evo)) {
            for (const s of existing) {
              s.age = 0;
              s.duration = interval + 0.2;
              const fl = this.flights.get(s.id);
              if (fl) {
                fl.level = level;
                fl.reach = reach;
                fl.damage = damage(12);
                fl.contacts.clear();
              }
            }
          } else {
            for (const s of existing) {
              s.age = s.duration;
              this.flights.delete(s.id);
            }
            for (let i = 0; i < count; i++) {
              spawn('spirit_orb', p, target, interval + 0.2, 0.72 * scale, 12, (i * TAU) / count, direction, reach, {
                level,
                orbIndex: i,
                seekerPhase: 'idle',
              });
            }
          }
          // Distinct level cues for Lv2 Breathing Orbit and Lv3+ Kindred Threads
          if (!evo && level === 2) {
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'spirit_orbs',
              ability: 'breathing_orbit',
              x: p.x,
              z: p.z,
              radius: reach,
            });
          } else if (!evo && level >= 3) {
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'spirit_orbs',
              ability: 'kindred_threads',
              x: p.x,
              z: p.z,
              radius: reach,
            });
          }
          break;
        }
        case 'ember_bombs': {
          reach = (2.7 + 0.2 * level + (evo ? 2 : 0)) * scale;
          const best = this.clusterTarget(sim, reach, 0) ?? target;
          if (evo) {
            // Calamity Meteor: freeze enemies in the impact zone in Chrono Amber for 0.6 s,
            // then drop a meteor from the sky at t = 0.6 s to shatter them!
            const neighborCount = sim.grid.queryInto(best.x, best.z, reach + 2.0, this.neighbors);
            for (let n = 0; n < neighborCount; n++) {
              const e = this.neighbors[n];
              if (e.hp > 0 && distance(best, e) <= reach + e.radius) {
                e.amberTimer = Math.max(e.amberTimer ?? 0, 0.65);
              }
            }
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'ember_bombs',
              ability: 'amber_freeze',
              x: best.x,
              z: best.z,
              radius: reach,
              evolved: true,
            });
            const skyOrigin = { x: best.x - 3.6, z: best.z - 2.4 };
            spawn('meteor_bomb', skyOrigin, best, 0.6, 0.72, 36, 0, direction, reach, { level });
          } else {
            spawn('ember_bomb', p, best, 0.7, 0.5, 32, 0, direction, reach, { level });
            // Lv5 Twin Lob: throw a second bomb at the second-densest cluster
            if (level >= 5) {
              let second: Vec2 | undefined = this.clusterTarget(sim, reach, 0, best);
              if (!second) {
                const oppAngle = bearing(p, best) + Math.PI * 0.72;
                second = { x: p.x + Math.sin(oppAngle) * 5.2, z: p.z + Math.cos(oppAngle) * 5.2 };
              }
              spawn('ember_bomb', p, second, 0.82, 0.5, 30, 0, bearing(p, second), reach, { level });
              w.events.push({
                type: 'weapon_ability',
                weaponId: 'ember_bombs',
                ability: 'twin_lob',
                x: p.x,
                z: p.z,
                targetX: second.x,
                targetZ: second.z,
                radius: reach,
              });
            }
          }
          break;
        }
        case 'skyfall_arrows': {
          this.skyfallCastCount++;
          reach = (1.65 + 0.14 * level + (evo ? 0.9 : 0)) * scale;
          const marked = level >= 2 ? w.enemies.find((e) => e.hp > 0 && e.markedPrey) : undefined;
          if (evo) {
            // Divine Barrage: open a sky rune circle pulling nearby foes together for 1 s, then rain 12 arrows
            const center = marked ?? this.clusterTarget(sim, 6.5 * scale, -1) ?? target;
            const vortexR = 7.4 * scale;
            spawn('sky_vortex', center, center, 1.0, vortexR, 21, 0, direction, vortexR, { level });
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'skyfall_arrows',
              ability: 'divine_vortex',
              x: center.x,
              z: center.z,
              radius: vortexR,
              evolved: true,
            });
          } else if (level >= 3 && this.skyfallCastCount % 3 === 0) {
            // Lv3 Rain Line: every 3rd cast drops a line of 5 arrows sweeping ahead of your movement
            const heading = Math.hypot(p.vx, p.vz) > 0.35 ? Math.atan2(p.vx, p.vz) : p.facingAngle;
            const stepDist = 2.05 * scale;
            for (let i = 0; i < 5; i++) {
              const dist = 2.8 * scale + i * stepDist;
              const at = { x: p.x + Math.sin(heading) * dist, z: p.z + Math.cos(heading) * dist };
              spawn('skyfall_arrow', at, at, 0.28 + i * 0.085, 0.35, 22, 0, heading, reach, { level });
            }
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'skyfall_arrows',
              ability: 'rain_line',
              x: p.x,
              z: p.z,
              angle: heading,
              radius: 2.8 * scale + 4 * stepDist,
            });
          } else {
            const count = 1 + Math.floor(level / 2);
            for (let i = 0; i < count; i++) {
              const at = (i === 0 ? marked ?? nearest : i === 1 ? strongest : nextNearest) ?? target;
              spawn('skyfall_arrow', at, at, 0.36 + 0.1 * i, 0.35, 22, 0, direction, reach, { level });
            }
          }
          break;
        }
        case 'gale_pulse': {
          // Evolution Zephyr Dominion: pulses grow with your max HP and each pulse gives a hit-absorbing wind shield
          const hpGrowth = evo ? 1 + Math.max(0, (p.maxHp - 100) / 100) * 0.38 : 1;
          reach = (5 + 0.43 * level + (evo ? 2.4 : 0)) * hpGrowth * scale;
          spawn('gale_pulse', p, p, 0.52, 0, 17, 0, direction, reach, {
            level,
            pulseHitCount: 0,
            didSecondWind: false,
            isEcho: false,
          });
          // Lv2+ Echo Ring: smaller second ring follows 0.4 s later
          if (level >= 2) {
            this.pendingEchoRings.push({
              delay: 0.4,
              slot,
              reach: reach * 0.68,
              damage: damage(17) * 0.72,
              evolved: evo,
            });
          }
          if (evo) {
            p.windShield = true;
            w.events.push({
              type: 'weapon_ability',
              weaponId: 'gale_pulse',
              ability: 'wind_shield_gain',
              x: p.x,
              z: p.z,
              radius: 1.5,
              evolved: true,
            });
          }
          w.events.push({
            type: 'explosion',
            kind: 'gale',
            x: p.x,
            z: p.z,
            radius: reach,
            evolved: evo,
          });
          break;
        }
      }
      if (sim.attackTimer <= 0 || p.attackKind === 'cast') p.attackKind = 'cast';
    }
    p.attackSequence++;
    sim.attackTimer = 0.23;
    w.events.push({
      type: 'weapon_cast',
      weaponId: slot.id,
      evolved: evo,
      level,
      x: p.x,
      z: p.z,
      angle: direction,
      radius: reach,
    });
  }
}
