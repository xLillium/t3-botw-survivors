import { ARENA_RADIUS, VICTORY_TIME_SECONDS } from '../types/contracts.js';
import type { EnemyKind, EnemySnapshot, ProjectileSnapshot, ObstacleDef } from '../types/contracts.js';
import { bearing, clamp, distance, Simulation, slideActor, TAU } from './simulation.js';

const profiles = {
  chuchu: { hp: 16, speed: 1.75, radius: 0.52, damage: 8 },
  boko: { hp: 29, speed: 2.55, radius: 0.55, damage: 11 },
  keese: { hp: 13, speed: 3.85, radius: 0.38, damage: 7 },
  lizal: { hp: 49, speed: 2.85, radius: 0.62, damage: 13 },
  stalker: { hp: 490, speed: 1.9, radius: 1.22, damage: 16 },
  warden: { hp: 1600, speed: 2.3, radius: 1.9, damage: 22 },
} as const;
interface Brain {
  wait: number;
  charge: number;
  windup: number;
  burst: number;
  angle: number;
  sequence: number;
  enraged: boolean;
  volleys: number;
}
const windups = { lunge: 0.72, laser: 1.15, slam: 1.2, volley: 1.05 } as const;
const patterns = {
  stalker: ['laser', 'volley'],
  warden: ['slam', 'volley'],
  enraged: ['slam', 'volley', 'volley'],
} as const;
const waveLabels = ['Meadow Awakening', 'Dusk Swarm', 'Relic Surge', 'The Ancient Warden'];
const milestoneTimes = [105, 210, VICTORY_TIME_SECONDS];
const noObstacles: ObstacleDef[] = [];
const laserLength = 22;
const names = { stalker: 'Ancient Stalker', warden: 'Ancient Warden Colossus' } as const;
export class Waves {
  private readonly neighbors = new Array<EnemySnapshot>(256);
  private brains = new Map<number, Brain>();
  private orbTurns = new WeakMap<ProjectileSnapshot, number>();
  private spawnIn = 1.25;
  private milestone = 0;
  private endlessBoss = 0;

  open(sim: Simulation) {
    for (let i = 0; i < 8; i++)
      this.spawn(sim, i % 3 === 2 ? 'boko' : 'chuchu', 4.4 + i * 0.83, i * 2.4 + sim.random() * 0.4);
  }
  presetBoss(sim: Simulation) {
    this.milestone = 3;
    this.spawn(sim, 'warden', 7, 0.6);
  }
  suppressMilestones() {
    this.milestone = 3;
  }
  spawn(sim: Simulation, kind: EnemyKind, range: number, angle = sim.random() * TAU) {
    const w = sim.world,
      p = w.player,
      spec = profiles[kind],
      boss = kind === 'stalker' || kind === 'warden';
    const elite = !boss && w.elapsed > 70 && sim.random() < 0.08;
    const scaling =
      1 + Math.min(0.7, w.elapsed * 0.0018) + (w.endlessMode ? Math.max(0, w.elapsed - 270) * 0.005 : 0);
    const hp = Math.round(spec.hp * scaling * (elite ? 2 : 1));
    const e: EnemySnapshot = {
      id: sim.nextId++,
      kind,
      x: p.x + range * Math.sin(angle),
      z: p.z + range * Math.cos(angle),
      vx: 0,
      vz: 0,
      facingAngle: angle + Math.PI,
      radius: spec.radius * (elite ? 1.18 : 1),
      hp,
      maxHp: hp,
      isElite: elite,
      isBoss: boss,
      hitFlash: 0,
      walkPhase: sim.random() * TAU,
      telegraphKind: 'none',
      telegraphProgress: 0,
      telegraphRadius: 0,
      telegraphTargetX: p.x,
      telegraphTargetZ: p.z,
    };
    // At the cliff edge an outward spawn would clamp on top of the player. Spawn inward instead.
    if (
      Math.hypot(e.x, e.z) > ARENA_RADIUS - e.radius &&
      Math.hypot(p.x, p.z) > ARENA_RADIUS - range / 2
    ) {
      const inward = bearing(p, { x: 0, z: 0 }) + (sim.random() - 0.5) * 1.8;
      e.x = p.x + range * Math.sin(inward);
      e.z = p.z + range * Math.cos(inward);
    }
    slideActor(e, e.radius, w.obstacles);
    w.enemies.push(e);
    sim.knockback.set(e, { x: 0, z: 0 });
    this.brains.set(e.id, {
      wait: boss ? 1 : 2 + sim.random() * 2,
      charge: 0,
      windup: 0,
      burst: 0,
      angle,
      sequence: 0,
      enraged: false,
      volleys: 0,
    });
    if (kind === 'warden' || kind === 'stalker') {
      w.activeBoss = { id: e.id, kind, name: names[kind], hp, maxHp: hp };
      w.events.push({ type: 'boss_spawned', kind, name: names[kind], x: e.x, z: e.z });
      w.bannerText = names[kind] + ' awakens!';
      w.bannerTimer = 3;
    }
    return e;
  }
  private direct(sim: Simulation, dt: number) {
    const w = sim.world,
      t = w.elapsed;
    const index = t < 60 ? 0 : t < 135 ? 1 : t < 225 ? 2 : 3;
    w.waveNumber = w.endlessMode ? 5 + Math.floor(Math.max(0, t - 270) / 45) : index + 1;
    w.waveLabel = w.endlessMode
      ? 'Endless Wilds'
      : waveLabels[index];
    const warm = clamp((t - 45) / 225);
    w.sunWarmth = warm * warm * (3 - 2 * warm);
    if (this.milestone < 3 && t >= milestoneTimes[this.milestone]) {
      this.spawn(sim, this.milestone === 2 ? 'warden' : 'stalker', 12);
      this.milestone++;
    }
    if (w.endlessMode) {
      if (!this.endlessBoss) this.endlessBoss = t + 45;
      if (t >= this.endlessBoss) {
        this.spawn(sim, 'warden', 13);
        this.endlessBoss += 45;
      }
    }
    this.spawnIn -= dt;
    if (this.spawnIn > 0) return;
    this.spawnIn = Math.max(0.31, 1.8 - t * 0.0045);
    const cap = Math.min(210, 24 + Math.floor(t * 0.42));
    const count = Math.min(cap - w.enemies.length, 1 + index + (w.endlessMode ? 2 : 0));
    const heading = sim.random() * TAU;
    for (let i = 0; i < count; i++) {
      const roll = sim.random();
      const kind =
        t > 72 && roll < 0.18
          ? 'lizal'
          : t >= 60 && roll < 0.43
            ? 'keese'
            : roll > 0.65
              ? 'boko'
              : 'chuchu';
      this.spawn(sim, kind, 11 + sim.random() * 6, heading + i * 0.18);
    }
  }

  private shoot(
    sim: Simulation, x: number, z: number, angle: number, speed: number, radius: number, duration = 3.3,
  ) {
    const orb: ProjectileSnapshot = {
      id: sim.nextId++,
      kind: 'enemy_orb',
      x,
      y: 0.85,
      z,
      vx: Math.sin(angle) * speed,
      vz: Math.cos(angle) * speed,
      vy: 0,
      angle,
      radius,
      age: 0,
      duration,
      evolved: false,
      fromEnemy: true,
    };
    sim.world.projectiles.push(orb);
    return orb;
  }
  private volley(sim: Simulation, e: EnemySnapshot, b: Brain) {
    const radial = e.kind === 'warden';
    const count = radial ? (b.enraged ? 16 : 14) : 7;
    const stagger = b.volleys % 2;
    b.volleys++;
    for (let i = 0; i < count; i++) {
      const flank = i - 3;
      const angle = b.angle + (radial ? TAU * (i + 0.5 * stagger) / count : flank * 0.19);
      const speed = radial ? (b.enraged ? 8.2 : 6.5) : 8 + Math.abs(flank) * 0.32;
      const x = e.x + e.radius * Math.sin(angle);
      const z = e.z + e.radius * Math.cos(angle);
      const orb = this.shoot(sim, x, z, angle, speed, 0.38);
      if (radial) this.orbTurns.set(orb, (stagger ? -1 : 1) * (b.enraged ? 0.36 : 0.24));
    }
  }
  private aimLaser(e: EnemySnapshot, angle: number) {
    e.facingAngle = angle;
    e.telegraphTargetX = e.x + Math.sin(angle) * laserLength;
    e.telegraphTargetZ = e.z + Math.cos(angle) * laserLength;
  }
  private special(sim: Simulation, e: EnemySnapshot, b: Brain, dt: number): boolean {
    const w = sim.world,
      p = w.player;
    if (!e.isBoss && e.kind !== 'lizal') return false;
    if (e.kind === 'warden' && !b.enraged && e.hp <= e.maxHp / 2) {
      b.enraged = true;
      b.sequence = 0;
      b.wait = Math.min(b.wait, 1.85);
      w.bannerText = 'Ancient Warden surges with malice!';
      w.bannerTimer = 2.4;
    }
    if (b.burst > 0) {
      b.burst -= dt;
      e.vx = 14 * Math.sin(b.angle);
      e.vz = 14 * Math.cos(b.angle);
      return true;
    }
    if (b.charge > 0) {
      b.charge = Math.max(0, b.charge - dt);
      e.telegraphProgress = 1 - b.charge / b.windup;
      if (e.telegraphKind === 'laser' && e.telegraphProgress <= 0.58) {
        const delta = bearing(e, p) - b.angle;
        b.angle += Math.atan2(Math.sin(delta), Math.cos(delta)) * (1 - Math.exp(-10 * dt));
        this.aimLaser(e, b.angle);
      }
      e.facingAngle = b.angle;
      e.vx *= 0.8;
      e.vz *= 0.8;
      if (b.charge > 1e-9) return true;
      b.charge = 0;
      if (e.telegraphKind === 'slam') {
        const center = { x: e.telegraphTargetX, z: e.telegraphTargetZ };
        w.events.push({
          type: 'explosion',
          kind: 'boss_slam',
          ...center,
          radius: e.telegraphRadius,
          evolved: false,
        });
        w.cameraTrauma = Math.max(w.cameraTrauma, 0.55);
        if (distance(center, p) <= e.telegraphRadius) sim.hurt(27, e);
      } else if (e.telegraphKind === 'lunge') b.burst = 0.48;
      else if (e.telegraphKind === 'laser') {
        // Resolve the locked beam against the hero's current position, so moving
        // sideways out of the targeting line (or dashing through it) avoids damage.
        const dx = p.x - e.x,
          dz = p.z - e.z;
        const along = dx * Math.sin(b.angle) + dz * Math.cos(b.angle);
        const across = Math.abs(dx * Math.cos(b.angle) - dz * Math.sin(b.angle));
        if (along >= 0 && along <= laserLength && across <= e.telegraphRadius + 0.42) sim.hurt(20, e);
        for (const offset of [0, 0.45, 0.9])
          this.shoot(
            sim,
            e.x - offset * Math.sin(b.angle),
            e.z - offset * Math.cos(b.angle),
            b.angle,
            24,
            0.34,
            laserLength / 24,
          );
      } else this.volley(sim, e, b);
      e.telegraphKind = 'none';
      e.telegraphProgress = 0;
      e.telegraphRadius = 0;
      b.wait = e.kind === 'warden' ? (b.enraged ? 1.85 : 2.35) : e.kind === 'lizal' ? 3.2 : 2.4;
      return true;
    }
    b.wait -= dt;
    const d = distance(e, p);
    if (b.wait > 0 || d > (e.kind === 'lizal' ? 8 : 18)) return false;
    const pattern = e.kind === 'stalker' ? patterns.stalker : b.enraged ? patterns.enraged : patterns.warden;
    e.telegraphKind = e.kind === 'lizal' ? 'lunge' : pattern[b.sequence % pattern.length];
    b.sequence++;
    b.windup = e.telegraphKind === 'volley' && e.kind === 'stalker' ? 0.95 : windups[e.telegraphKind];
    b.charge = b.windup;
    b.angle = bearing(e, p);
    e.telegraphProgress = 0.001;
    e.telegraphRadius = 1;
    if (e.telegraphKind === 'laser') {
      e.telegraphRadius = 0.65;
      this.aimLaser(e, b.angle);
    } else if (e.telegraphKind === 'slam') {
      e.telegraphRadius = b.enraged ? 4.5 : 4.1;
      const lead = Math.min(0.28, 3.5 / (Math.hypot(p.vx, p.vz) || 1));
      e.telegraphTargetX = p.x + p.vx * lead;
      e.telegraphTargetZ = p.z + p.vz * lead;
    } else {
      e.telegraphTargetX = p.x;
      e.telegraphTargetZ = p.z;
    }
    return true;
  }
  tick(sim: Simulation, dt: number) {
    this.direct(sim, dt);
    const w = sim.world,
      p = w.player;
    sim.grid.rebuild(w.enemies);
    const recoilDecay = Math.exp(-8 * dt);
    for (const e of w.enemies) {
      const b = this.brains.get(e.id)!;
      // Steer only the pursuit velocity. Telegraphs and lunges keep their
      // authored speed while the hit impulse decays independently.
      const recoil = sim.knockback.get(e)!;
      e.vx -= recoil.x;
      e.vz -= recoil.z;
      const spec = profiles[e.kind],
        d = distance(e, p);
      e.hitFlash = Math.max(0, e.hitFlash - dt * 4.8);
      // Calamity Meteor Chrono-Amber stasis: freeze movement, walk cycle, and attack wind-ups
      if ((e.amberTimer ?? 0) > 0) {
        e.amberTimer = Math.max(0, (e.amberTimer ?? 0) - dt);
        e.vx = 0;
        e.vz = 0;
        recoil.x = 0;
        recoil.z = 0;
        continue;
      }
      // Skyfall Arrows Lv5 Sky Pin: pin enemy in place and cancel any attack wind-up
      if ((e.pinTimer ?? 0) > 0) {
        e.pinTimer = Math.max(0, (e.pinTimer ?? 0) - dt);
        if (b.charge > 0 || b.burst > 0 || e.telegraphKind !== 'none') {
          b.charge = 0;
          b.burst = 0;
          b.wait = Math.max(b.wait, 1.4);
          e.telegraphKind = 'none';
          e.telegraphProgress = 0;
          e.telegraphRadius = 0;
        }
        e.vx = 0;
        e.vz = 0;
        recoil.x = 0;
        recoil.z = 0;
        continue;
      }
      // Gale Pulse Lv3 Updraft: enemies launched into the air drift on knockback and deal no ground contact damage
      if ((e.airborneTimer ?? 0) > 0) {
        e.airborneTimer = Math.max(0, (e.airborneTimer ?? 0) - dt);
        recoil.x *= recoilDecay;
        recoil.z *= recoilDecay;
        e.vx = recoil.x;
        e.vz = recoil.z;
        e.x += e.vx * dt;
        e.z += e.vz * dt;
        slideActor(e, e.radius, e.kind === 'keese' ? noObstacles : w.obstacles);
        continue;
      }
      e.walkPhase += dt * (e.kind === 'keese' ? 8 : 4);
      if (!this.special(sim, e, b, dt)) {
        let angle = bearing(e, p),
          speed: number = spec.speed;
        if (e.kind === 'chuchu') speed *= 0.8 + 0.65 * Math.sin(e.walkPhase);
        if (e.kind === 'keese') angle += 0.62 * Math.sin(e.walkPhase * 0.7);
        if (e.kind === 'lizal' && d > 4) angle += 0.65 * Math.sign(Math.cos(e.id));
        if (e.kind === 'boko') angle += 0.22 * Math.sin(e.id + d * 0.2);
        if (e.kind === 'stalker' && d < 8) angle += d < 4 ? Math.PI : Math.PI * 0.48;
        let vx = Math.sin(angle) * speed,
          vz = Math.cos(angle) * speed;
        const neighborCount = sim.grid.queryInto(e.x, e.z, 2.4, this.neighbors);
        for (let n = 0; n < neighborCount; n++) {
          const other = this.neighbors[n];
          if (other === e) continue;
          const dx = e.x - other.x,
            dz = e.z - other.z,
            gap = e.radius + other.radius;
          if (Math.abs(dx) >= gap || Math.abs(dz) >= gap) continue;
          const separation = Math.hypot(dx, dz);
          if (separation < gap && separation > 0.001) {
            const strength = ((gap - separation) * 4) / separation;
            vx += dx * strength;
            vz += dz * strength;
          }
        }
        const blend = 1 - Math.exp(-7 * dt);
        e.vx += (vx - e.vx) * blend;
        e.vz += (vz - e.vz) * blend;
        e.facingAngle = bearing(e, p);
      }
      recoil.x *= recoilDecay;
      recoil.z *= recoilDecay;
      // The Stalker braces its legs, keeping the locked lane fixed even under knockback.
      if (e.telegraphKind === 'laser') e.vx = e.vz = recoil.x = recoil.z = 0;
      e.vx += recoil.x;
      e.vz += recoil.z;
      e.x += e.vx * dt;
      e.z += e.vz * dt;
      slideActor(e, e.radius, e.kind === 'keese' ? noObstacles : w.obstacles);
      if (e.telegraphKind === 'none' && distance(e, p) < e.radius + 0.43)
        sim.hurt(spec.damage + (b.burst > 0 ? 5 : 0), e);
    }
    sim.grid.rebuild(w.enemies);
  }
  enemyShots(sim: Simulation, dt: number) {
    const w = sim.world,
      p = w.player;
    for (const orb of w.projectiles) {
      if (!orb.fromEnemy || orb.age >= orb.duration) continue;
      orb.age += dt;
      const turn = this.orbTurns.get(orb);
      if (turn !== undefined) {
        orb.angle += turn * dt;
        const speed = Math.hypot(orb.vx, orb.vz);
        orb.vx = Math.sin(orb.angle) * speed;
        orb.vz = Math.cos(orb.angle) * speed;
      }
      orb.x += orb.vx * dt;
      orb.z += orb.vz * dt;
      if (distance(orb, p) <= orb.radius + 0.42) {
        sim.hurt(14, orb);
        orb.age = orb.duration;
      }
    }
    let kept = 0;
    for (const shot of w.projectiles) {
      if (shot.age < shot.duration) w.projectiles[kept++] = shot;
    }
    w.projectiles.length = kept;
  }
  reap(sim: Simulation) {
    const w = sim.world;
    let kept = 0;
    for (const enemy of w.enemies) {
      if (enemy.hp > 0) w.enemies[kept++] = enemy;
      else this.brains.delete(enemy.id);
    }
    w.enemies.length = kept;
    if (!w.activeBoss) {
      const boss = w.enemies.find((e) => e.kind === 'warden') ?? w.enemies.find((e) => e.isBoss);
      if (boss && (boss.kind === 'stalker' || boss.kind === 'warden')) {
        w.activeBoss = {
          id: boss.id,
          kind: boss.kind,
          name: names[boss.kind],
          hp: boss.hp,
          maxHp: boss.maxHp,
        };
      }
    }
  }
}
