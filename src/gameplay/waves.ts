import { ARENA_RADIUS, VICTORY_TIME_SECONDS } from '../types/contracts.js';
import type { EnemyKind, EnemySnapshot, Vec2 } from '../types/contracts.js';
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
}
const names = { stalker: 'Ancient Stalker', warden: 'Ancient Warden Colossus' } as const;
export class Waves {
  private brains = new Map<number, Brain>();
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
      : ['Meadow Awakening', 'Dusk Swarm', 'Relic Surge', 'The Ancient Warden'][index];
    const warm = clamp((t - 45) / 225);
    w.sunWarmth = warm * warm * (3 - 2 * warm);
    if (this.milestone < 3 && t >= [105, 210, VICTORY_TIME_SECONDS][this.milestone]) {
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

  private shoot(sim: Simulation, from: Vec2, angle: number, speed: number, radius: number) {
    sim.world.projectiles.push({
      id: sim.nextId++,
      kind: 'enemy_orb',
      x: from.x,
      y: 0.85,
      z: from.z,
      vx: Math.sin(angle) * speed,
      vz: Math.cos(angle) * speed,
      vy: 0,
      angle,
      radius,
      age: 0,
      duration: 3.3,
      evolved: false,
      fromEnemy: true,
    });
  }
  private special(sim: Simulation, e: EnemySnapshot, b: Brain, dt: number): boolean {
    const w = sim.world,
      p = w.player;
    if (!e.isBoss && e.kind !== 'lizal') return false;
    if (b.burst > 0) {
      b.burst -= dt;
      e.vx = 14 * Math.sin(b.angle);
      e.vz = 14 * Math.cos(b.angle);
      return true;
    }
    if (b.charge > 0) {
      b.charge = Math.max(0, b.charge - dt);
      e.telegraphProgress = 1 - b.charge / b.windup;
      e.facingAngle = b.angle;
      e.vx *= 0.8;
      e.vz *= 0.8;
      if (b.charge > 0) return true;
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
        if (distance(center, p) <= e.telegraphRadius + 0.35) sim.hurt(27, e);
      } else if (e.telegraphKind === 'lunge') b.burst = 0.48;
      else if (e.telegraphKind === 'laser') {
        // Resolve the locked beam against the hero's current position, so moving
        // sideways out of the targeting line (or dashing through it) avoids damage.
        const dx = p.x - e.x,
          dz = p.z - e.z;
        const along = dx * Math.sin(b.angle) + dz * Math.cos(b.angle);
        const across = Math.abs(dx * Math.cos(b.angle) - dz * Math.sin(b.angle));
        if (along >= 0 && along <= 22 && across <= e.telegraphRadius + 0.42) sim.hurt(20, e);
        for (const offset of [0, 0.45, 0.9])
          this.shoot(
            sim,
            { x: e.x - offset * Math.sin(b.angle), z: e.z - offset * Math.cos(b.angle) },
            b.angle,
            24,
            0.34,
          );
      } else {
        const radial = e.kind === 'warden',
          n = radial ? 14 : 5;
        for (let i = 0; i < n; i++) {
          const angle = b.angle + (radial ? (TAU * i) / n : (i - 2) * 0.21);
          const muzzle = { x: e.x + e.radius * Math.sin(angle), z: e.z + e.radius * Math.cos(angle) };
          this.shoot(sim, muzzle, angle, radial ? 6.5 : 8, 0.38);
        }
      }
      e.telegraphKind = 'none';
      e.telegraphProgress = 0;
      e.telegraphRadius = 0;
      b.wait = e.kind === 'lizal' ? 3.2 : 2.4;
      return true;
    }
    b.wait -= dt;
    const d = distance(e, p);
    if (b.wait > 0 || d > (e.kind === 'lizal' ? 8 : 18)) return false;
    e.telegraphKind =
      e.kind === 'lizal'
        ? 'lunge'
        : e.kind === 'stalker'
          ? b.sequence % 2
            ? 'volley'
            : 'laser'
          : b.sequence % 2
            ? 'volley'
            : 'slam';
    b.sequence++;
    b.windup = e.kind === 'lizal' ? 0.72 : 1.15;
    b.charge = b.windup;
    b.angle = bearing(e, p);
    e.telegraphProgress = 0.001;
    if (e.telegraphKind === 'laser') {
      // Publish exact 22m laser lane endpoint so the rendered beam matches the hitbox 1:1
      e.telegraphTargetX = e.x + Math.sin(b.angle) * 22;
      e.telegraphTargetZ = e.z + Math.cos(b.angle) * 22;
    } else {
      e.telegraphTargetX = p.x;
      e.telegraphTargetZ = p.z;
    }
    e.telegraphRadius = e.telegraphKind === 'slam' ? 3.8 : e.telegraphKind === 'laser' ? 0.65 : 1;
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
        for (const other of sim.grid.nearby(e.x, e.z, 2.4)) {
          if (other === e) continue;
          const dx = e.x - other.x,
            dz = e.z - other.z,
            gap = e.radius + other.radius;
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
      e.vx += recoil.x;
      e.vz += recoil.z;
      e.x += e.vx * dt;
      e.z += e.vz * dt;
      slideActor(e, e.radius, e.kind === 'keese' ? [] : w.obstacles);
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
      orb.x += orb.vx * dt;
      orb.z += orb.vz * dt;
      if (distance(orb, p) <= orb.radius + 0.42) {
        sim.hurt(14, orb);
        orb.age = orb.duration;
      }
    }
    w.projectiles = w.projectiles.filter((s) => s.age < s.duration);
  }
  reap(sim: Simulation) {
    const w = sim.world;
    w.enemies = w.enemies.filter((e) => {
      if (e.hp > 0) return true;
      this.brains.delete(e.id);
      return false;
    });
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
