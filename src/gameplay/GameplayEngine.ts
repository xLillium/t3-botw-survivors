import type { InputIntent, WorldSnapshot, GameplayEvent, WeaponId } from '../types/contracts.js';
import { ZERO_META_BONUSES, type MetaBonuses } from '../meta/types.js';
import { createSeededRandom } from '../utils/random.js';
import { applyUpgrade, blessings, describeWeaponUpgrade, draft, rank, relics, weaponSlot } from './upgrades.js';
import { clamp, distance, Simulation, slideActor, TAU } from './simulation.js';
import { Arsenal } from './weapons.js';
import { Waves } from './waves.js';

const FIXED_DT = 1 / 60;
type TestState = 'title' | 'playing' | 'levelup' | 'boss' | 'victory' | 'gameover';

export class GameplayEngine {
  private seed: number;
  private sim: Simulation;
  private metaBonuses: Readonly<MetaBonuses> = ZERO_META_BONUSES;
  private waves = new Waves();
  private arsenal = new Arsenal();
  private accumulator = 0;
  private dashQueued = false;
  private dashHeld = false;
  private dashLeft = 0;
  private dashAngle = 0;
  private comboTimer = 0;
  private combo = 0;
  private readonly pullTime = new Map<number, number>();
  private readonly emptyEvents: GameplayEvent[] = [];
  private pendingEvents: GameplayEvent[] = [];
  private viewAspect = 16 / 9;

  constructor(seed = 0x57494c44) {
    this.seed = seed;
    this.sim = new Simulation(createSeededRandom(seed));
    this.sim.viewAspect = this.viewAspect;
    this.layout();
  }
  /** Supply deterministic viewport aspect ratio so on-screen targeting (e.g. Marked Prey) matches the player's camera view. */
  setViewAspect(aspect: number): void {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    this.viewAspect = Math.min(3.2, Math.max(0.35, aspect));
    this.sim.viewAspect = this.viewAspect;
  }
  /** Permanent upgrades take effect when the next run is initialized. */
  setMetaBonuses(bonuses?: Partial<MetaBonuses>): void {
    this.metaBonuses = { ...ZERO_META_BONUSES, ...bonuses };
  }
  reset(seed = this.seed): void {
    this.seed = seed;
    this.sim = new Simulation(createSeededRandom(seed), this.metaBonuses);
    this.sim.viewAspect = this.viewAspect;
    this.waves = new Waves();
    this.arsenal = new Arsenal();
    this.accumulator = this.dashLeft = this.combo = this.comboTimer = this.dashAngle = 0;
    this.dashHeld = this.dashQueued = false;
    this.pendingEvents = [];
    this.pullTime.clear();
    this.layout();
  }
  private layout() {
    const s = this.sim,
      w = s.world;
    for (const [i, angle] of [(-3 * Math.PI) / 4, (3 * Math.PI) / 4, 0].entries()) {
      w.shrines.push({
        id: 'shrine-' + (i + 1),
        x: 22 * Math.sin(angle),
        z: 22 * Math.cos(angle),
        radius: 3,
        progress: 0,
        cooldown: 0,
        status: i === 0 ? 'active' : 'dormant',
      });
    }
    for (let i = 0; i < 10; i++) {
      const angle = ((i + 0.25 + s.random() * 0.4) * TAU) / 10,
        r = i % 2 ? 31 + s.random() * 6 : 13 + s.random() * 3;
      w.obstacles.push({
        id: 'ruin-' + i,
        x: r * Math.sin(angle),
        z: r * Math.cos(angle),
        radius: 0.85 + s.random() * 0.6,
        kind: i % 3 === 0 ? 'ruin_arch' : 'pillar',
      });
    }
    while (w.pots.length < 14) {
      const angle = s.random() * TAU,
        r = 11 + s.random() * 27;
      const at = { x: r * Math.sin(angle), z: r * Math.cos(angle) };
      if (
        w.obstacles.some((o) => distance(o, at) < o.radius + 1) ||
        w.shrines.some((o) => distance(o, at) < o.radius + 1) ||
        w.pots.some((o) => distance(o, at) < 1.5)
      )
        continue;
      w.pots.push({ id: s.nextId++, ...at, hp: 15, broken: false });
    }
  }
  startRun(): void {
    this.reset();
    this.sim.world.phase = 'playing';
    this.waves.open(this.sim);
  }
  setPaused(paused: boolean): void {
    const w = this.sim.world;
    if (paused && w.phase === 'playing') {
      w.phase = 'paused';
      this.accumulator = 0;
      this.dashQueued = false;
    } else if (!paused && w.phase === 'paused') w.phase = 'playing';
  }
  continueEndless(): void {
    const w = this.sim.world;
    if (w.phase !== 'victory') return;
    w.endlessMode = true;
    w.phase = 'playing';
    w.waveLabel = 'Endless Wilds';
    w.waveNumber = 5;
    w.player.animState = 'idle';
    w.player.invulnTimer = 1;
    this.accumulator = 0;
  }
  chooseUpgrade(choiceId: string): boolean {
    const w = this.sim.world;
    const choice = w.upgradeChoices.find((c) => c.id === choiceId);
    if (w.phase !== 'levelup' || !choice) return false;
    w.events = [];
    applyUpgrade(w, choice);
    this.pendingEvents.push(...w.events);
    w.upgradeChoices = [];
    w.phase = 'playing';
    w.player.animState = 'idle';
    return true;
  }
  step(dt: number, input: InputIntent): WorldSnapshot {
    this.stepLive(dt, input);
    return this.getSnapshot();
  }

  /** Borrowed read-only view for synchronous rendering. Use getSnapshot() to retain or edit state. */
  getLiveSnapshot(): WorldSnapshot {
    return this.sim.world;
  }

  /** Advance the fixed-step simulation without making a detached copy. */
  stepLive(dt: number, input: InputIntent): WorldSnapshot {
    const w = this.sim.world;
    w.events = this.pendingEvents;
    if (w.phase === 'playing') {
      this.accumulator += Number.isFinite(dt) ? clamp(dt, 0, 0.25) : 0;
      if (input.dashPressed && !this.dashHeld) this.dashQueued = true;
      this.dashHeld = input.dashPressed;
      while (this.accumulator + 1e-10 >= FIXED_DT && w.phase === 'playing') {
        this.accumulator = Math.max(0, this.accumulator - FIXED_DT);
        this.tick(input);
      }
    }
    if (w.phase !== 'playing') {
      this.accumulator = 0;
      this.dashQueued = false;
      w.cameraTrauma = 0;
    }
    // Publish each nonempty batch exactly once. Eventless frames reuse the empty buffer.
    if (w.events.length) this.pendingEvents = [];
    else {
      this.emptyEvents.length = 0;
      w.events = this.emptyEvents;
    }
    return w;
  }
  private move(input: InputIntent, dt: number) {
    const s = this.sim,
      w = s.world,
      p = w.player;
    const mx = Number.isFinite(input.moveX) ? input.moveX : 0,
      mz = Number.isFinite(input.moveZ) ? input.moveZ : 0;
    const magnitude = Math.hypot(mx, mz),
      divisor = Math.max(1, magnitude);
    const feather = rank(w, 'swiftleaf_feather');
    p.invulnTimer = Math.max(0, p.invulnTimer - dt);
    p.hurtTimer = Math.max(0, p.hurtTimer - dt);
    if (this.dashQueued && this.dashLeft <= 0 && p.stamina >= 35) {
      this.dashLeft = 0.24;
      this.dashAngle = magnitude > 0.05 ? Math.atan2(mx, mz) : p.facingAngle;
      p.stamina -= 35;
      p.invulnTimer = Math.max(0.24, p.invulnTimer);
      w.events.push({ type: 'player_dash', x: p.x, z: p.z, angle: this.dashAngle });
    }
    this.dashQueued = false;
    if (this.dashLeft > 0) {
      p.facingAngle = this.dashAngle;
      const dashSpeed = (18 + feather) * Math.min(1, this.dashLeft / dt);
      p.vx = Math.sin(this.dashAngle) * dashSpeed;
      p.vz = Math.cos(this.dashAngle) * dashSpeed;
      this.dashLeft = Math.max(0, this.dashLeft - dt);
      p.isDashing = true;
      p.dashProgress = 1 - this.dashLeft / 0.24;
    } else {
      p.isDashing = false;
      p.dashProgress = 0;
      const regen = 26 * (1 + 0.1 * feather) * s.metaBonuses.staminaRegenMultiplier;
      p.stamina = Math.min(p.maxStamina, p.stamina + regen * dt);
      const speed = 5.8 * s.metaBonuses.speedMultiplier * (1 + 0.085 * feather);
      const blend = 1 - Math.exp(-(p.hurtTimer > 0 ? 6 : magnitude > 0.02 ? 17 : 22) * dt);
      p.vx += ((mx / divisor) * speed - p.vx) * blend;
      p.vz += ((mz / divisor) * speed - p.vz) * blend;
      if (magnitude > 0.05) p.facingAngle = Math.atan2(mx, mz);
    }
    const beforeX = p.x,
      beforeZ = p.z;
    p.x += p.vx * dt;
    p.z += p.vz * dt;
    slideActor(p, 0.43, w.obstacles);
    p.vx = (p.x - beforeX) / dt;
    p.vz = (p.z - beforeZ) / dt;
    p.speed = Math.hypot(p.vx, p.vz);
  }
  private shrine(dt: number) {
    const s = this.sim,
      w = s.world,
      p = w.player;
    const shrine = w.shrines.find((o) => o.status === 'active' || o.status === 'charging');
    if (!shrine) return;
    if (distance(shrine, p) > shrine.radius) {
      shrine.progress = 0;
      shrine.status = 'active';
      return;
    }
    shrine.status = 'charging';
    shrine.progress = Math.min(1, shrine.progress + dt / 3.5);
    if (shrine.progress < 1 - 1e-9) return;
    shrine.progress = 1;
    shrine.status = 'completed';
    const next = w.shrines.find((o) => o.status === 'dormant');
    if (next) next.status = 'active';
    w.events.push(
      { type: 'shrine_activated', shrineId: shrine.id, x: shrine.x, z: shrine.z },
      { type: 'explosion', kind: 'shrine', x: shrine.x, z: shrine.z, radius: 10, evolved: false },
    );
    s.area(shrine, 10, 110, undefined, 16);
    p.hp = Math.min(p.maxHp, p.hp + 35);
    s.drop('chest', shrine, 1);
    w.cameraTrauma = 0.75;
    w.bannerText = 'Shrine purified!';
    w.bannerTimer = 2.5;
  }
  private collect(dt: number) {
    const s = this.sim,
      w = s.world,
      p = w.player;
    let kept = 0;
    for (const item of w.pickups) {
      item.age += dt;
      let d = distance(p, item);
      if (d < p.pickupRadius && item.age > 0.15) item.magnetized = true;
      if (item.magnetized && d > 0.58) {
        const time = Math.min(0.75, (this.pullTime.get(item.id) ?? 0) + dt);
        this.pullTime.set(item.id, time);
        const speed = 5 + 72 * time * time;
        const f = Math.min(1, (speed * dt) / d);
        item.x += (p.x - item.x) * f;
        item.z += (p.z - item.z) * f;
        d = distance(p, item);
      }
      if (!item.magnetized || d > 0.58) {
        w.pickups[kept++] = item;
        continue;
      }
      this.pullTime.delete(item.id);
      this.combo = this.comboTimer > 0 ? this.combo + 1 : 0;
      this.comboTimer = 0.8;
      w.events.push({
        type: 'pickup_collected',
        kind: item.kind,
        x: item.x,
        z: item.z,
        value: item.value,
        comboIndex: this.combo,
      });
      if (item.kind === 'heart') p.hp = Math.min(p.maxHp, p.hp + item.value);
      else if (item.kind === 'chest') s.chestDrafts++;
      else if (item.kind === 'magnet') {
        for (const shard of w.pickups) if (shard.kind.startsWith('xp_')) shard.magnetized = true;
      } else p.xp += item.value;
    }
    w.pickups.length = kept;
    if (p.xp >= p.xpToNext) {
      p.xp -= p.xpToNext;
      p.level++;
      p.xpToNext = Math.floor(6 + p.level * 2.7);
      this.openDraft();
    } else if (s.chestDrafts > 0) {
      s.chestDrafts--;
      this.openDraft();
    }
  }
  private openDraft() {
    const w = this.sim.world,
      p = w.player;
    w.phase = 'levelup';
    p.animState = 'levelup';
    w.upgradeChoices = draft(w, this.sim.random);
    w.events.push({ type: 'level_up', level: p.level, x: p.x, z: p.z });
  }
  private tick(input: InputIntent) {
    const s = this.sim,
      w = s.world,
      p = w.player,
      dt = FIXED_DT;
    w.cameraTrauma = Math.max(0, w.cameraTrauma - 4.6 * dt);
    if (w.hitstopTimer > 0) {
      w.hitstopTimer = w.hitstopTimer <= dt + 1e-9 ? 0 : w.hitstopTimer - dt;
      return;
    }
    w.elapsed += dt;
    w.bannerTimer = Math.max(0, w.bannerTimer - dt);
    if (!w.bannerTimer) w.bannerText = null;
    s.hitstopCooldown = Math.max(0, s.hitstopCooldown - dt);
    s.attackTimer = Math.max(0, s.attackTimer - dt);
    s.killTimer = Math.max(0, s.killTimer - dt);
    if (!s.killTimer) p.streak = 0;
    this.comboTimer = Math.max(0, this.comboTimer - dt);
    this.move(input, dt);
    this.waves.tick(s, dt);
    if (w.phase === 'playing') this.arsenal.tick(s, dt);
    if (w.phase === 'playing') this.waves.enemyShots(s, dt);
    if (w.phase === 'playing') this.shrine(dt);
    this.waves.reap(s);
    if (w.phase === 'playing') this.collect(dt);
    if (w.phase === 'playing')
      p.animState = p.isDashing
        ? 'dash'
        : p.hurtTimer > 0
          ? 'hurt'
          : s.attackTimer > 0
            ? p.attackKind
            : p.speed > 3.1
              ? 'run'
              : p.speed > 0.18
                ? 'walk'
                : 'idle';
    else if (w.phase === 'victory') p.animState = 'victory';
  }
  getSnapshot(): WorldSnapshot {
    const w = this.sim.world;
    return {
      ...w,
      player: { ...w.player },
      activeBoss: w.activeBoss ? { ...w.activeBoss } : null,
      weapons: w.weapons.map((o) => ({ ...o })),
      blessings: w.blessings.map((o) => ({ ...o })),
      upgradeChoices: w.upgradeChoices.map((o) => ({ ...o })),
      enemies: w.enemies.map((o) => ({ ...o })),
      projectiles: w.projectiles.map((o) => ({ ...o })),
      pickups: w.pickups.map((o) => ({ ...o })),
      shrines: w.shrines.map((o) => ({ ...o })),
      pots: w.pots.map((o) => ({ ...o })),
      obstacles: w.obstacles.map((o) => ({ ...o })),
      events: w.events.map((o) => ({ ...o })),
    };
  }
  forceTestState(state: TestState): WorldSnapshot {
    if (state === 'title') {
      this.reset();
      return this.getSnapshot();
    }
    this.startRun();
    const s = this.sim,
      w = s.world,
      p = w.player;
    if (state === 'levelup') {
      p.level = 2;
      p.xpToNext = 11;
      this.openDraft();
    }
    if (state === 'boss' || state === 'victory') {
      w.elapsed = 270;
      w.waveLabel = 'The Ancient Warden';
      w.waveNumber = 4;
      w.sunWarmth = 1;
      p.level = 18;
      p.kills = 212;
      w.weapons = [
        weaponSlot('gale_blade', 5),
        weaponSlot('spirit_orbs', 4),
        weaponSlot('skyfall_arrows', 3),
      ];
      w.weapons[0].evolved = true;
      w.blessings = [{ id: 'hylian_whetstone', name: 'Hylian Whetstone', level: 2, maxLevel: 5 }];
      this.waves.presetBoss(s);
      if (state === 'victory') {
        const boss = w.enemies[w.enemies.length - 1];
        s.hit(boss, boss.hp);
        this.waves.reap(s);
      }
    }
    if (state === 'gameover') {
      w.elapsed = 83;
      p.kills = 38;
      p.level = 4;
      s.hurt(p.maxHp, p);
    }
    return this.getSnapshot();
  }
  forceVfxShowcase(evolved = false): WorldSnapshot {
    this.startRun();
    const s = this.sim,
      w = s.world,
      p = w.player;
    w.elapsed = evolved ? 270 : 120;
    w.waveLabel = evolved ? 'The Ancient Warden' : 'Wilds Arsenal Showcase';
    w.waveNumber = evolved ? 4 : 3;
    w.sunWarmth = evolved ? 1 : 0.35;
    p.level = evolved ? 22 : 12;
    p.kills = evolved ? 240 : 95;
    p.hp = p.maxHp = 220;
    w.weapons = [
      weaponSlot('gale_blade', 5),
      weaponSlot('rune_boomerang', 5),
      weaponSlot('spirit_orbs', 5),
      weaponSlot('ember_bombs', 5),
      weaponSlot('skyfall_arrows', 5),
      weaponSlot('gale_pulse', 5),
    ];
    if (evolved) {
      for (const slot of w.weapons) slot.evolved = true;
    }
    w.blessings = [
      { id: 'hylian_whetstone', name: 'Hylian Whetstone', level: 3, maxLevel: 5 },
      { id: 'chrono_amber', name: 'Chrono Amber', level: 3, maxLevel: 5 },
      { id: 'echo_prism', name: 'Echo Prism', level: 2, maxLevel: 5 },
    ];
    this.waves.presetBoss(s);
    return this.getSnapshot();
  }
  forceWeaponTest(
    weaponId: WeaponId,
    level: number,
    evolved = false,
    options?: {
      enemyCount?: number;
      withStalker?: boolean;
      withElite?: boolean;
      withPots?: boolean;
      bannerText?: string;
    },
  ): WorldSnapshot {
    this.startRun();
    const s = this.sim,
      w = s.world,
      p = w.player;
    const clampedLevel = Math.max(1, Math.min(5, Math.round(level)));
    w.elapsed = evolved ? 150 : 75;
    w.waveLabel = options?.bannerText ?? `${relics[weaponId][evolved ? 1 : 0]} · ${evolved ? 'Evolved' : `LV ${clampedLevel}`}`;
    w.waveNumber = evolved ? 4 : 2;
    w.sunWarmth = evolved ? 0.55 : 0.12;
    p.level = evolved ? 14 : 2 + clampedLevel * 2;
    p.hp = p.maxHp = 160;
    p.stamina = p.maxStamina = 100;
    p.xp = 0;
    p.xpToNext = 99999;
    this.waves.suppressMilestones();
    const slot = weaponSlot(weaponId, evolved ? 5 : clampedLevel);
    slot.evolved = evolved;
    w.weapons = [slot];
    const evoBlessing = relics[weaponId][2];
    w.blessings = evolved
      ? [{ id: evoBlessing, name: blessings[evoBlessing][0], level: 2, maxLevel: 5 }]
      : [];
    if (evolved && evoBlessing === 'hearty_truffle') {
      p.maxHp = p.hp = 200;
    }
    w.enemies = [];
    const enemyCount = options?.enemyCount ?? 22;
    for (let i = 0; i < enemyCount; i++) {
      const a = (i / enemyCount) * TAU + (i % 2) * 0.12;
      const dist = 3.2 + (i % 4) * 1.9;
      const kind = i % 5 === 0 ? 'lizal' : i % 2 === 0 ? 'boko' : 'chuchu';
      const foe = this.waves.spawn(s, kind, dist, a);
      if (options?.withElite && i === 0) {
        foe.isElite = true;
        foe.hp = foe.maxHp = Math.round(foe.maxHp * 3.5);
        foe.radius *= 1.18;
      } else {
        foe.hp = foe.maxHp = Math.round(foe.maxHp * 1.6);
      }
    }
    if (options?.withStalker) {
      const stalker = this.waves.spawn(s, 'stalker', 8.5, 0.35);
      stalker.hp = stalker.maxHp = 900;
    }
    if (options?.withPots) {
      w.pots = [];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + 0.3;
        w.pots.push({
          id: s.nextId++,
          x: Math.sin(a) * 4.8,
          z: Math.cos(a) * 4.8,
          hp: 15,
          broken: false,
        });
      }
    }
    if (options?.bannerText) {
      w.bannerText = options.bannerText;
      w.bannerTimer = 2.6;
    }
    s.grid.rebuild(w.enemies);
    return this.getSnapshot();
  }
  forceWeaponLevelUp(weaponId: WeaponId, currentLevel: number, readyForEvolution = false): WorldSnapshot {
    this.startRun();
    const w = this.sim.world;
    const p = w.player;
    p.level = currentLevel + 1;
    const clamped = Math.max(1, Math.min(5, Math.round(currentLevel)));
    const slot = weaponSlot(weaponId, clamped);
    w.weapons = [slot];
    const [name, evoName, blessingId] = relics[weaponId];
    if (readyForEvolution) {
      w.blessings = [{ id: blessingId, name: blessings[blessingId][0], level: 1, maxLevel: 5 }];
    }
    w.phase = 'levelup';
    p.animState = 'levelup';
    const cards = [];
    const nextLv = readyForEvolution ? 5 : Math.min(5, clamped + 1);
    cards.push({
      id: (readyForEvolution ? 'evolution_' : 'weapon_') + weaponId,
      kind: (readyForEvolution ? 'evolution' : 'weapon') as 'evolution' | 'weapon',
      weaponId,
      title: readyForEvolution ? evoName : name,
      subtitle: readyForEvolution ? 'Weapon Evolution' : `Relic · Rank ${nextLv}`,
      description: describeWeaponUpgrade(weaponId, nextLv, readyForEvolution),
      currentLevel: clamped,
      nextLevel: nextLv,
      isNew: false,
      isEvolution: readyForEvolution,
      synergyHint: `${name} V + ${blessings[blessingId][0]} → ${evoName}`,
    });
    // Fill remaining 2 slots with other sample levels of the same weapon for clear visual preview
    const extras = [2, 3, 4, 5].filter((lv) => lv !== nextLv).slice(0, 2);
    for (const lv of extras) {
      cards.push({
        id: `preview_${weaponId}_${lv}`,
        kind: 'weapon' as const,
        weaponId,
        title: name,
        subtitle: `Relic · Rank ${lv}`,
        description: describeWeaponUpgrade(weaponId, lv, false),
        currentLevel: lv - 1,
        nextLevel: lv,
        isNew: false,
        isEvolution: false,
        synergyHint: `${name} V + ${blessings[blessingId][0]} → ${evoName}`,
      });
    }
    w.upgradeChoices = cards;
    return this.getSnapshot();
  }
  spawnTestEnemyOrbs(count = 8): void {
    const s = this.sim;
    const w = s.world;
    const p = w.player;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + 0.2;
      const dist = 7.6;
      const ox = p.x + Math.sin(a) * dist;
      const oz = p.z + Math.cos(a) * dist;
      const toPlayer = a + Math.PI;
      w.projectiles.push({
        id: s.nextId++,
        kind: 'enemy_orb',
        x: ox,
        y: 0.85,
        z: oz,
        vx: Math.sin(toPlayer) * 6.4,
        vy: 0,
        vz: Math.cos(toPlayer) * 6.4,
        angle: toPlayer,
        radius: 0.38,
        age: 0,
        duration: 3.5,
        evolved: false,
        fromEnemy: true,
      });
    }
  }
}
