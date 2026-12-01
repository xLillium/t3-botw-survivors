import type {
  ProjectileSnapshot,
  ProjectileKind,
  Vec2,
  WeaponId,
  WeaponSlotState,
} from '../types/contracts.js';
import { bearing, clamp, distance, Simulation, TAU } from './simulation.js';
import { rank } from './upgrades.js';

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
}

export class Arsenal {
  private remaining = new Map<WeaponId, number>();
  private flights = new Map<number, Flight>();
  private left = true;

  tick(sim: Simulation, dt: number) {
    const w = sim.world,
      p = w.player;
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
      const prev = { x: shot.x, y: shot.y, z: shot.z };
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
              : shot.kind === 'boomerang' || shot.kind === 'chakram'
                ? 0.38
                : Infinity),
        );
        return true;
      };
      switch (shot.kind) {
        case 'gale_slash':
        case 'tempest_wave': {
          const evolved = shot.evolved;
          shot.x = p.x;
          shot.z = p.z;
          shot.angle = f.direction + (t - 0.5) * (evolved ? TAU : 2.45) * f.phase;
          sim.area(p, f.reach, f.damage, f.slot, 9, (point, id, radius) => {
            const a = bearing(p, point) - f.direction;
            return (
              (evolved || Math.cos(a) > 0.28 || distance(p, point) < radius + 0.8) && oneHit(point, id)
            );
          });
          break;
        }
        case 'boomerang':
        case 'chakram': {
          const forward = Math.sin(t * Math.PI) * f.reach,
            side = Math.sin(t * TAU) * (shot.evolved ? 3.4 : 1.8);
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
          shot.angle += dt * 13;
          sim.area(shot, shot.radius, f.damage, f.slot, 3, oneHit);
          break;
        }
        case 'spirit_orb': {
          const a = w.elapsed * (shot.evolved ? 2.7 : 2.15) + f.phase;
          shot.x = p.x + Math.sin(a) * f.reach;
          shot.z = p.z + Math.cos(a) * f.reach;
          shot.y = 1 + 0.22 * Math.sin(2 * a);
          sim.area(shot, shot.radius, f.damage, f.slot, 3, oneHit);
          break;
        }
        case 'ember_bomb':
        case 'meteor_bomb':
          shot.x = f.origin.x * (1 - t) + f.target.x * t;
          shot.z = f.origin.z * (1 - t) + f.target.z * t;
          shot.y = (1 - t) * 1.3 + 4 * t * (1 - t) * (shot.evolved ? 9 : 5);
          if (t >= 1) {
            w.events.push({
              type: 'explosion',
              kind: 'ember',
              x: shot.x,
              z: shot.z,
              radius: f.reach,
              evolved: shot.evolved,
            });
            sim.area(shot, f.reach, f.damage, f.slot, 14);
            w.cameraTrauma = Math.max(w.cameraTrauma, shot.evolved ? 0.68 : 0.4);
          }
          break;
        case 'skyfall_arrow':
          shot.y = 10 * (1 - t * t);
          if (t >= 1) {
            w.events.push({
              type: 'skyfall_strike',
              x: shot.x,
              z: shot.z,
              radius: f.reach,
              evolved: shot.evolved,
            });
            sim.area(shot, f.reach, f.damage, f.slot, 5);
          }
          break;
        case 'gale_pulse': {
          shot.radius = t * f.reach;
          sim.area(shot, shot.radius, f.damage, f.slot, 22, oneHit);
          for (const orb of w.projectiles) {
            if (orb.fromEnemy && distance(shot, orb) <= shot.radius + orb.radius) orb.age = orb.duration;
          }
          break;
        }
      }
      shot.vx = (shot.x - prev.x) / dt;
      shot.vy = (shot.y - prev.y) / dt;
      shot.vz = (shot.z - prev.z) / dt;
      if (t >= 1) this.flights.delete(shot.id);
    }
    w.projectiles = w.projectiles.filter((s) => s.age < s.duration);
  }

  private cast(sim: Simulation, slot: WeaponSlotState, interval: number) {
    const w = sim.world,
      p = w.player,
      level = slot.level,
      evo = slot.evolved;
    const candidates = w.enemies
      .filter((e) => e.hp > 0 && distance(p, e) < 19)
      .sort((a, b) => distance(p, a) - distance(p, b));
    const pots = w.pots
      .filter((o) => !o.broken && distance(p, o) < 15)
      .sort((a, b) => distance(p, a) - distance(p, b));
    const nearest = candidates[0];
    const aim =
      slot.id === 'gale_blade' &&
      pots[0] &&
      (!nearest || distance(p, pots[0]) + 1 < distance(p, nearest))
        ? pots[0]
        : (nearest ?? pots[0]);
    const direction = aim ? bearing(p, aim) : p.facingAngle;
    const target = aim ?? { x: p.x + 7 * Math.sin(direction), z: p.z + 7 * Math.cos(direction) };
    const scale = 1 + 0.09 * rank(w, 'echo_prism');
    let reach = 1;
    const damage = (base: number) => base * (1 + 0.25 * (level - 1)) * (evo ? 1.48 : 1);
    const spawn = (
      kind: ProjectileKind,
      at: Vec2,
      to: Vec2,
      duration: number,
      radius: number,
      base: number,
      phase = 0,
      angle = direction,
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
        origin: { x: p.x, z: p.z },
        target: { x: to.x, z: to.z },
        direction: angle,
        phase,
        reach,
        damage: damage(base),
        contacts: new Map(),
      });
    };
    if (slot.id === 'gale_blade') {
      reach = (3.6 + 0.24 * level + (evo ? 1.6 : 0)) * scale;
      spawn(evo ? 'tempest_wave' : 'gale_slash', p, target, 0.23, reach, 16, this.left ? 1 : -1);
      p.attackKind = evo ? 'spin_attack' : this.left ? 'slash_left' : 'slash_right';
      this.left = !this.left;
      if (!p.isDashing) p.facingAngle = direction;
    } else {
      switch (slot.id) {
        case 'rune_boomerang':
          reach = (8 + 0.65 * level) * scale;
          spawn(evo ? 'chakram' : 'boomerang', p, target, 1.05, (evo ? 1.45 : 0.9) * scale, 15);
          if (evo) spawn('chakram', p, target, 1.05, 1.45 * scale, 15, 0, direction + 0.55);
          break;
        case 'spirit_orbs': {
          reach = (2.65 + 0.13 * level) * scale;
          const count = 1 + Math.floor(level / 2) + (evo ? 2 : 0);
          // Replace the previous formation atomically when its period changes on upgrade.
          for (const s of w.projectiles)
            if (s.kind === 'spirit_orb') {
              s.age = s.duration;
              this.flights.delete(s.id);
            }
          for (let i = 0; i < count; i++)
            spawn('spirit_orb', p, target, interval, 0.72 * scale, 12, (i * TAU) / count);
          break;
        }
        case 'ember_bombs': {
          reach = (2.7 + 0.2 * level + (evo ? 2 : 0)) * scale;
          let best = target,
            high = 0;
          for (const e of candidates) {
            const n = sim.grid
              .nearby(e.x, e.z, reach)
              .filter((o) => o.hp > 0 && distance(e, o) <= reach).length;
            if (n > high) {
              high = n;
              best = e;
            }
          }
          spawn(evo ? 'meteor_bomb' : 'ember_bomb', p, best, 0.7, 0.5, 32);
          break;
        }
        case 'skyfall_arrows': {
          reach = (1.65 + 0.14 * level + (evo ? 0.9 : 0)) * scale;
          const count = 1 + Math.floor(level / 2) + (evo ? 3 : 0);
          const strongest = [...candidates].sort((a, b) => b.hp - a.hp);
          for (let i = 0; i < count; i++) {
            const at = (i % 2 ? strongest[Math.floor(i / 2)] : candidates[Math.floor(i / 2)]) ?? target;
            spawn('skyfall_arrow', at, at, 0.38 + 0.1 * i, 0.35, 22);
          }
          break;
        }
        case 'gale_pulse':
          reach = (5 + 0.43 * level + (evo ? 3 : 0)) * scale;
          spawn('gale_pulse', p, p, 0.52, 0, 17);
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
      if (sim.attackTimer <= 0 || p.attackKind === 'cast') p.attackKind = 'cast';
    }
    p.attackSequence++;
    sim.attackTimer = 0.23;
    w.events.push({
      type: 'weapon_cast',
      weaponId: slot.id,
      evolved: evo,
      x: p.x,
      z: p.z,
      angle: direction,
      radius: reach,
    });
  }
}
