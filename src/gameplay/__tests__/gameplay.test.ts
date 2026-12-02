import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import type { GameplayEvent, InputIntent, WeaponId, EnemyKind } from '../../types/contracts.js';

// Node 22 strips types but does not map TypeScript's ESM .js specifiers back to
// source files. Keep this resolver local to the source-mode test process.
register(
  'data:text/javascript,' +
    encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/gameplay/'))
      return nextResolve(specifier.slice(0,-3)+'.ts',context);
    return nextResolve(specifier, context);
  }`),
);
const { GameplayEngine } = await import('../GameplayEngine.js');
const { weaponSlot, weaponIds, blessingIds, relics, draft } = await import('../upgrades.js');
type Engine = InstanceType<typeof GameplayEngine>;
const idle: InputIntent = { moveX: 0, moveZ: 0, dashPressed: false };
const east: InputIntent = { ...idle, moveX: 1 };
const frame = 1 / 60;

function fixture(seed = 17) {
  const engine = new GameplayEngine(seed);
  engine.startRun();
  const world = engine['sim'].world;
  world.enemies = [];
  world.weapons = [];
  world.pots = [];
  world.obstacles = [];
  engine['waves']['spawnIn'] = 1000;
  return { engine, world, sim: engine['sim'] };
}
function run(engine: Engine, seconds: number, input = idle) {
  const events: GameplayEvent[] = [];
  for (let i = 0; i < Math.round(seconds / frame); i++) events.push(...engine.step(frame, input).events);
  return events;
}
function spawn(engine: Engine, kind: EnemyKind, range: number) {
  return engine['waves'].spawn(engine['sim'], kind, range, 0);
}

test('seeded runs reproduce drafts and event order, with frame-independent active simulation', () => {
  function replay(batch: number, allowDrafts = true) {
    const e = new GameplayEngine(12);
    e.startRun();
    // Drafts intentionally suspend the clock mid-frame until input arrives.
    if (!allowDrafts) e['sim'].world.player.xpToNext = 1000;
    const events: GameplayEvent[] = [];
    for (let i = 0; i < 240; i += batch) {
      const w = e.step(frame * batch, {
        moveX: i < 120 ? 1 : 0,
        moveZ: i >= 120 ? 1 : 0,
        dashPressed: i >= 120 && i < 122,
      });
      events.push(...w.events);
      if (w.phase === 'levelup') e.chooseUpgrade(w.upgradeChoices[0].id);
    }
    const w = e.getSnapshot();
    w.events = [];
    return { w, events };
  }
  assert.deepEqual(replay(1), replay(1));
  assert.deepEqual(replay(1, false), replay(2, false));
  const e = new GameplayEngine(12);
  const layout = e.getSnapshot();
  assert.equal(layout.phase, 'title');
  assert.equal(layout.shrines.length, 3);
  assert.equal(layout.pots.length, 14);
  assert.equal(layout.obstacles.length, 10);
  assert.ok(
    [...layout.obstacles, ...layout.pots].every(
      (o) => Math.hypot(o.x, o.z) - ('radius' in o ? o.radius : 0.45) > 10,
    ),
  );
  e.reset(13);
  assert.notDeepEqual(layout.pots, e.getSnapshot().pots);
  e.reset(12);
  assert.deepEqual(e.getSnapshot(), layout);
  e.startRun();
  assert.ok(e.getSnapshot().enemies.length >= 6);
  e.getSnapshot().player.hp = 0;
  assert.equal(e.getSnapshot().player.hp, 100);
});

test('movement accelerates, coasts to rest, slides along ruins and stays inside the cliff', () => {
  const { engine, world } = fixture();
  const first = engine.step(frame, east).player.speed;
  run(engine, 0.3, east);
  assert.ok(world.player.speed > first && world.player.speed > 5);
  run(engine, 0.5);
  assert.ok(world.player.speed < 0.01);
  world.player.x = 0;
  world.player.z = 0.65;
  world.obstacles = [{ id: 'pillar', kind: 'pillar', x: 2, z: 0, radius: 1 }];
  for (let i = 0; i < 70; i++) {
    engine.step(frame, east);
    assert.ok(Math.hypot(world.player.x - 2, world.player.z) >= 1.43 - 1e-8);
  }
  assert.ok(world.player.x > 3 && world.player.z > 0.65);
  world.player.x = 45;
  run(engine, 1, east);
  assert.ok(Math.hypot(world.player.x, world.player.z) <= world.arenaRadius - 0.43 + 1e-8);
});

test('dash buffers short frames, spends 35 stamina, protects on contact, and regenerates at 26/s', () => {
  const { engine, world } = fixture();
  spawn(engine, 'chuchu', 0.3);
  assert.equal(engine.step(frame / 2, { ...east, dashPressed: true }).events.length, 0);
  const tick = engine.step(frame / 2, east);
  assert.ok(tick.events.some((e) => e.type === 'player_dash'));
  assert.equal(tick.player.stamina, 65);
  assert.equal(tick.player.hp, 100);
  assert.ok(tick.player.invulnTimer > 0);
  run(engine, 14 * frame, east);
  assert.ok(world.player.x > 4);
  run(engine, 0.5);
  assert.equal(world.player.isDashing, false);
  assert.ok(Math.abs(world.player.stamina - 78) < 1e-8);
  const held = run(engine, 2, { ...east, dashPressed: true });
  assert.equal(held.filter((e) => e.type === 'player_dash').length, 1);
});

for (const id of weaponIds) {
  for (const evolved of [false, true])
    test(id + (evolved ? ' evolution' : ' base') + ' casts, hits, and records damage', () => {
      const { engine, world, sim } = fixture();
      const slot = weaponSlot(id, evolved ? 5 : 1);
      world.weapons = [slot];
      if (evolved) {
        const blessingId = relics[id][2];
        world.blessings.push({ id: blessingId, name: blessingId, level: 1, maxLevel: 5 });
        engine['openDraft']();
        const offer = world.upgradeChoices.find((c) => c.kind === 'evolution');
        assert.ok(offer);
        assert.ok(engine.chooseUpgrade(offer.id));
        assert.ok(engine.getSnapshot().events.some((e) => e.type === 'evolution_unlocked'));
      }
      const enemy = spawn(engine, 'chuchu', 3.2);
      enemy.hp = enemy.maxHp = 10000;
      const shots = new Set<string>(),
        events: GameplayEvent[] = [];
      for (let i = 0; i < 110; i++) {
        const w = engine.step(frame, idle);
        events.push(...w.events);
        for (const shot of w.projectiles)
          if (!shot.fromEnemy) {
            assert.equal(shot.evolved, evolved);
            shots.add(shot.kind);
          }
      }
      const kinds: Record<WeaponId, string> = {
        gale_blade: evolved ? 'tempest_wave' : 'gale_slash',
        rune_boomerang: evolved ? 'chakram' : 'boomerang',
        spirit_orbs: 'spirit_orb',
        ember_bombs: evolved ? 'meteor_bomb' : 'ember_bomb',
        skyfall_arrows: 'skyfall_arrow',
        gale_pulse: 'gale_pulse',
      };
      assert.ok(shots.has(kinds[id]));
      assert.ok(
        events.some((e) => e.type === 'weapon_cast' && e.weaponId === id && e.evolved === evolved),
      );
      assert.ok(events.some((e) => e.type === 'enemy_hit' && e.weaponId === id));
      assert.ok(slot.totalDamage > 0);
      assert.equal(slot.totalDamage, enemy.maxHp - enemy.hp);
      if (id === 'gale_blade')
        assert.equal(sim.world.player.attackKind, evolved ? 'spin_attack' : 'slash_right');
      if (id === 'ember_bombs')
        assert.ok(events.some((e) => e.type === 'explosion' && e.kind === 'ember'));
      if (id === 'skyfall_arrows') assert.ok(events.some((e) => e.type === 'skyfall_strike'));
      if (evolved) assert.equal(events.filter((e) => e.type === 'evolution_unlocked').length, 1);
    });
}

test('blessings affect speed, stamina, health, pull range, damage, cooldown and area', () => {
  function stats(upgraded: boolean) {
    const { engine, world } = fixture();
    world.weapons = [weaponSlot('gale_blade')];
    if (upgraded)
      for (const id of blessingIds) {
        world.phase = 'levelup';
        world.upgradeChoices = [
          {
            id,
            kind: 'blessing',
            blessingId: id,
            title: id,
            subtitle: '',
            description: '',
            currentLevel: 0,
            nextLevel: 1,
            isNew: true,
            isEvolution: false,
          },
        ];
        assert.ok(engine.chooseUpgrade(id));
      }
    world.player.stamina = 50;
    const e = spawn(engine, 'chuchu', 2);
    e.hp = 1000;
    const snapshot = engine.step(frame, east);
    const cast = snapshot.events.find((e) => e.type === 'weapon_cast');
    assert.ok(cast?.type === 'weapon_cast');
    return {
      p: snapshot.player,
      damage: snapshot.weapons[0].totalDamage,
      reach: cast.radius,
      recasts: run(engine, 0.89, east).filter((e) => e.type === 'weapon_cast').length,
    };
  }
  const a = stats(false),
    b = stats(true);
  for (const key of ['speed', 'stamina', 'maxHp', 'hp', 'pickupRadius'] as const)
    assert.ok(b.p[key] > a.p[key]);
  assert.ok(b.damage > a.damage && b.reach > a.reach && b.recasts > a.recasts);
});

test('kill drops XP, magnet collects distant shards in combos, level-ups preserve overflow', () => {
  const { engine, world, sim } = fixture();
  world.weapons = [weaponSlot('gale_blade')];
  const enemy = spawn(engine, 'chuchu', 1);
  enemy.hp = 1;
  let events = run(engine, 0.6);
  assert.ok(events.some((e) => e.type === 'enemy_killed'));
  assert.equal(world.player.kills, 1);
  assert.equal(world.player.xp, 2);
  sim.drop('magnet', world.player, 1);
  sim.drop('xp_large', { x: 18, z: 0 }, 22);
  sim.drop('xp_medium', { x: 18, z: 0.1 }, 4);
  events = run(engine, 3);
  assert.ok(events.some((e) => e.type === 'pickup_collected' && e.comboIndex > 0));
  assert.equal(world.phase, 'levelup');
  assert.equal(world.upgradeChoices.length, 3);
  assert.equal(engine.chooseUpgrade('bogus'), false);
  const elapsed = world.elapsed;
  engine.step(0.2, east);
  assert.equal(world.elapsed, elapsed);
  assert.equal(engine.chooseUpgrade(world.upgradeChoices[0].id), true);
  assert.ok(world.player.xp >= world.player.xpToNext);
  engine.step(frame, idle);
  assert.equal(world.player.level, 3);
});

test('maxed inventory offers healing and a mismatched blessing cannot unlock evolution', () => {
  const { engine, world, sim } = fixture();
  world.weapons = [weaponSlot('gale_blade', 5)];
  world.blessings = [{ id: 'chrono_amber', name: 'Chrono Amber', level: 5, maxLevel: 5 }];
  assert.ok(!draft(world, sim.random).some((c) => c.isEvolution));
  world.weapons = weaponIds.map((id) => ({ ...weaponSlot(id, 5), evolved: true }));
  world.blessings = blessingIds.map((id) => ({ id, name: id, level: 5, maxLevel: 5 }));
  world.player.hp = 20;
  engine['openDraft']();
  assert.deepEqual(
    world.upgradeChoices.map((c) => c.id),
    ['heal'],
  );
  assert.ok(engine.chooseUpgrade('heal'));
  assert.equal(world.player.hp, 70);
});

test('shrine requires continuous occupancy, purifies once, heals and awards a chest draft', () => {
  const { engine, world } = fixture();
  const shrine = world.shrines[0],
    p = world.player;
  p.hp = 40;
  p.x = shrine.x;
  p.z = shrine.z;
  run(engine, 1);
  assert.ok(shrine.progress > 0.27 && shrine.progress < 0.3);
  p.x += 5;
  engine.step(frame, idle);
  assert.equal(shrine.progress, 0);
  p.x = shrine.x;
  run(engine, 3.45);
  assert.equal(shrine.status, 'charging');
  const foe = spawn(engine, 'chuchu', 6);
  const events = run(engine, 0.1);
  assert.equal(shrine.status, 'completed');
  assert.equal(world.shrines[1].status, 'active');
  assert.equal(events.filter((e) => e.type === 'shrine_activated').length, 1);
  assert.ok(events.some((e) => e.type === 'explosion' && e.kind === 'shrine'));
  assert.equal(foe.hp, 0);
  assert.equal(p.hp, 75);
  assert.ok(world.pickups.some((o) => o.kind === 'chest'));
  run(engine, 0.3);
  assert.equal(world.phase, 'levelup');
  assert.equal(p.level, 1);
});

test('a weapon shatters pots exactly once and drops a reward', () => {
  const { engine, world, sim } = fixture();
  world.weapons = [weaponSlot('gale_blade')];
  world.pots = [{ id: sim.nextId++, x: 0, z: 2, hp: 15, broken: false }];
  const events = run(engine, 0.1);
  assert.equal(events.filter((e) => e.type === 'pot_broken').length, 1);
  assert.equal(world.pots[0].broken, true);
  assert.equal(world.pickups.length, 1);
  assert.ok(['heart', 'magnet', 'xp_large'].includes(world.pickups[0].kind));
});

test('pulse intercepts enemy orbs before they can hit the player', () => {
  const { engine, world, sim } = fixture();
  world.weapons = [weaponSlot('gale_pulse')];
  world.projectiles.push({
    id: sim.nextId++,
    kind: 'enemy_orb',
    x: 0,
    y: 1,
    z: 2,
    vx: 0,
    vy: 0,
    vz: -4,
    angle: 0,
    radius: 0.4,
    age: 0,
    duration: 4,
    evolved: false,
    fromEnemy: true,
  });
  run(engine, 0.6);
  assert.ok(!world.projectiles.some((o) => o.fromEnemy));
  assert.equal(world.player.hp, 100);
});

test('wave milestones spawn both stalkers and the Warden, defeating it unlocks endless waves', () => {
  const { engine, world } = fixture();
  for (const [t, kind] of [
    [105, 'stalker'],
    [210, 'stalker'],
    [270, 'warden'],
  ] as const) {
    world.elapsed = t - frame / 2;
    const w = engine.step(frame, idle);
    assert.ok(w.events.some((e) => e.type === 'boss_spawned' && e.kind === kind));
    assert.equal(w.activeBoss?.kind, kind);
  }
  assert.equal(world.sunWarmth, 1);
  const boss = world.enemies.find((e) => e.kind === 'warden')!;
  world.weapons = [weaponSlot('gale_blade', 5)];
  boss.x = 0;
  boss.z = 1;
  boss.hp = 1;
  const events = run(engine, 0.1);
  assert.ok(events.some((e) => e.type === 'boss_defeated' && e.kind === 'warden'));
  assert.equal(world.phase, 'victory');
  assert.equal(world.player.animState, 'victory');
  assert.ok(world.hitstopTimer > 0);
  engine.continueEndless();
  run(engine, 0.25);
  assert.equal(world.endlessMode, true);
  assert.equal(world.phase, 'playing');
  world.elapsed += 46;
  const more = engine.step(frame, idle);
  assert.ok(more.events.some((e) => e.type === 'boss_spawned' && e.kind === 'warden'));
});

for (const kind of ['lizal', 'stalker', 'warden'] as const)
  test(kind + ' telegraphs before its special attack', () => {
    const { engine, world } = fixture();
    const enemy = spawn(engine, kind, 6);
    world.player.invulnTimer = 100;
    const seen = new Set<string>(),
      events: GameplayEvent[] = [];
    let orb = false,
      burst = false;
    for (let i = 0; i < 700; i++) {
      const w = engine.step(frame, idle);
      events.push(...w.events);
      if (enemy.telegraphKind !== 'none') {
        seen.add(enemy.telegraphKind);
        assert.ok(enemy.telegraphProgress >= 0 && enemy.telegraphProgress <= 1);
        assert.ok(enemy.telegraphRadius > 0);
      }
      if (w.projectiles.some((o) => o.fromEnemy)) orb = true;
      if (Math.hypot(enemy.vx, enemy.vz) > 10) burst = true;
    }
    if (kind === 'lizal') assert.ok(seen.has('lunge') && burst);
    if (kind === 'stalker') assert.ok(seen.has('laser') && seen.has('volley') && orb);
    if (kind === 'warden')
      assert.ok(
        seen.has('slam') &&
          seen.has('volley') &&
          orb &&
          events.some((e) => e.type === 'explosion' && e.kind === 'boss_slam'),
      );
  });

test('pause, lethal damage, restart, and visual presets respect phase and seed', () => {
  const { engine, world } = fixture();
  engine.setPaused(true);
  run(engine, 1, east);
  assert.equal(world.elapsed, 0);
  engine.setPaused(false);
  world.player.hp = 1;
  spawn(engine, 'boko', 0.4);
  const w = engine.step(frame, idle);
  assert.equal(w.phase, 'gameover');
  assert.equal(w.player.hp, 0);
  assert.equal(w.player.animState, 'defeat');
  assert.ok(w.events.some((e) => e.type === 'player_hurt'));
  assert.equal(engine.step(0.2, idle).events.length, 0);
  engine.startRun();
  assert.equal(engine.getSnapshot().player.hp, 100);
  for (const state of ['title', 'playing', 'levelup', 'boss', 'victory', 'gameover'] as const) {
    const a = engine.forceTestState(state);
    assert.deepEqual(a, engine.forceTestState(state));
    assert.equal(a.phase, state === 'boss' ? 'playing' : state);
    if (state === 'boss') assert.equal(a.activeBoss?.kind, 'warden');
  }
});

test('a public-API-only run can clear three shrines, draft a build and defeat the scheduled Warden', () => {
  const engine = new GameplayEngine(12);
  engine.startRun();
  let world = engine.getSnapshot();
  const bosses: EnemyKind[] = [];
  for (let turn = 0; turn < 5500 && world.phase === 'playing'; turn++) {
    const shrine = world.shrines.find((s) => s.status === 'active' || s.status === 'charging');
    const boss = world.enemies.find((e) => e.isBoss);
    const angle = turn * 0.05;
    const target = boss
      ? { x: boss.x + 7 * Math.sin(angle), z: boss.z + 7 * Math.cos(angle) }
      : (shrine ?? { x: 12 * Math.sin(angle * 0.5), z: 12 * Math.cos(angle * 0.5) });
    const dx = target.x - world.player.x,
      dz = target.z - world.player.z,
      length = Math.max(1, Math.hypot(dx, dz));
    world = engine.step(1 / 12, { moveX: dx / length, moveZ: dz / length, dashPressed: false });
    for (const event of world.events) if (event.type === 'boss_spawned') bosses.push(event.kind);
    if (world.phase === 'levelup') {
      const choices = world.upgradeChoices;
      const choice =
        choices.find((c) => c.isEvolution) ??
        choices.find((c) => c.kind === 'weapon' && c.isNew) ??
        choices.find((c) => c.kind === 'weapon') ??
        choices[0];
      assert.ok(engine.chooseUpgrade(choice.id));
      world = engine.getSnapshot();
    }
  }
  assert.deepEqual(bosses, ['stalker', 'stalker', 'warden']);
  assert.ok(world.shrines.every((s) => s.status === 'completed'));
  assert.equal(world.phase, 'victory');
  assert.ok(world.elapsed >= 270 && world.player.hp > 0);
});

test('gale_blade levels unlock Backcut, Third Beat, Wind Edge, Dash Cut, and Tempest Sever', () => {
  // Lv2 Backcut: hits enemy directly behind the aimed target
  {
    const { engine, world } = fixture(21);
    world.weapons = [weaponSlot('gale_blade', 2)];
    const front = spawn(engine, 'boko', 2.2);
    const back = engine['waves'].spawn(engine['sim'], 'boko', 2.2, Math.PI);
    front.hp = front.maxHp = back.hp = back.maxHp = 500;
    const events = run(engine, 0.35);
    assert.ok(front.hp < 500 && back.hp < 500, 'Lv2 Backcut should hit both front and rear enemies');
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'backcut'));
  }

  // Lv3 Third Beat: every 3rd swing is a 360° spin slash with heavy knockback and hit-stop
  {
    const { engine, world } = fixture(22);
    world.weapons = [weaponSlot('gale_blade', 3)];
    const flank = engine['waves'].spawn(engine['sim'], 'boko', 3.4, Math.PI / 2);
    flank.hp = flank.maxHp = 500;
    let sawSpin = false;
    let sawThirdBeat = false;
    for (let i = 0; i < 160; i++) {
      const snap = engine.step(frame, idle);
      if (snap.projectiles.some((p) => p.kind === 'gale_spin')) sawSpin = true;
      if (snap.events.some((e) => e.type === 'weapon_ability' && e.ability === 'third_beat')) sawThirdBeat = true;
    }
    assert.ok(sawSpin && sawThirdBeat, 'Lv3 Third Beat should trigger 360° gale_spin on 3rd swing');
    assert.ok(flank.hp < 500, 'Lv3 Third Beat should hit flanking enemy in 360° arc');
  }

  // Lv4 Wind Edge: launches a flying wind crescent (~4m) that pierces enemies
  {
    const { engine, world } = fixture(23);
    world.weapons = [weaponSlot('gale_blade', 4)];
    const near = spawn(engine, 'boko', 2.0);
    const far = spawn(engine, 'boko', 5.2);
    near.hp = near.maxHp = far.hp = far.maxHp = 500;
    let sawEdge = false;
    for (let i = 0; i < 35; i++) {
      const snap = engine.step(frame, idle);
      if (snap.projectiles.some((p) => p.kind === 'wind_edge')) sawEdge = true;
    }
    assert.ok(sawEdge, 'Lv4 Wind Edge should spawn wind_edge projectile');
    assert.ok(far.hp < 500, 'Lv4 Wind Edge should pierce and hit enemy ~5m away');
  }

  // Lv5 Dash Cut: dashing through enemies slashes everything along the dash path
  {
    const { engine, world } = fixture(24);
    world.weapons = [weaponSlot('gale_blade', 5)];
    // Delay regular slash so only Dash Cut damages
    engine['arsenal']['remaining'].set('gale_blade', 5);
    const foe = engine['waves'].spawn(engine['sim'], 'boko', 2.4, Math.PI / 2);
    foe.hp = foe.maxHp = 500;
    const events = run(engine, 0.3, { ...east, dashPressed: true });
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'dash_cut'));
    assert.ok(foe.hp < 500, 'Lv5 Dash Cut should slash enemy along dash path');
  }

  // Evolution Tempest Sever: 4 returning crescents every 3rd swing + crits leave cutting gust
  {
    const { engine, world } = fixture(25);
    const slot = weaponSlot('gale_blade', 5);
    slot.evolved = true;
    world.weapons = [slot];
    for (let i = 0; i < 16; i++) {
      const f = engine['waves'].spawn(engine['sim'], 'boko', 3.4, (i / 16) * Math.PI * 2);
      f.hp = f.maxHp = 2000;
    }
    let sawCross = false;
    let sawGust = false;
    for (let i = 0; i < 200; i++) {
      const snap = engine.step(frame, idle);
      if (snap.events.some((e) => e.type === 'weapon_ability' && e.ability === 'tempest_cross')) sawCross = true;
      if (snap.projectiles.some((p) => p.kind === 'cutting_gust')) sawGust = true;
    }
    assert.ok(sawCross, 'Tempest Sever should throw 4-way cross on 3rd swing');
    assert.ok(sawGust, 'Tempest Sever crits should leave cutting_gust');
  }

  // Level-up cards describe new behaviors in one line
  {
    const { engine, world, sim } = fixture(26);
    world.weapons = [weaponSlot('gale_blade', 1)];
    const choices = draft(world, sim.random);
    // Check via forceWeaponLevelUp that Lv2 card says NEW: Backcut
    const snap = engine.forceWeaponLevelUp('gale_blade', 1, false);
    assert.ok(snap.upgradeChoices[0].description.startsWith('NEW: Backcut'));
    assert.ok(choices.length === 3);
  }
});

test('rune_boomerang levels unlock Ricochet, Twin Arc, Catch & Throw, Rune Trail, and Astral Chakram', () => {
  // Lv2 Ricochet: bounces to a nearby enemy on its way back
  {
    const { engine, world } = fixture(31);
    world.weapons = [weaponSlot('rune_boomerang', 2)];
    const a = spawn(engine, 'boko', 6.0);
    const b = engine['waves'].spawn(engine['sim'], 'boko', 6.2, 0.55);
    a.hp = a.maxHp = b.hp = b.maxHp = 500;
    const events = run(engine, 1.4);
    assert.ok(
      events.some((e) => e.type === 'weapon_ability' && e.ability === 'boomerang_ricochet'),
      'Lv2 Ricochet should bounce to a nearby enemy',
    );
    assert.ok(b.hp < 500, 'Lv2 Ricochet target should take damage');
  }

  // Lv3 Twin Arc: spawns 2 mirrored boomerangs simultaneously
  {
    const { engine, world } = fixture(32);
    world.weapons = [weaponSlot('rune_boomerang', 3)];
    spawn(engine, 'boko', 6.0).hp = 500;
    const snap = engine.step(frame, idle);
    const booms = snap.projectiles.filter((p) => p.kind === 'boomerang');
    assert.equal(booms.length, 2, 'Lv3 Twin Arc should spawn 2 boomerangs');
  }

  // Lv4 Catch and Throw: instantly re-throws faster when caught and deals double return damage
  {
    const { engine, world } = fixture(33);
    world.weapons = [weaponSlot('rune_boomerang', 4)];
    spawn(engine, 'boko', 5.0).hp = 500;
    const events = run(engine, 1.3);
    assert.ok(
      events.some((e) => e.type === 'weapon_ability' && e.ability === 'catch_and_throw'),
      'Lv4 Catch and Throw should re-throw on catch',
    );
  }

  // Lv5 Rune Trail: leaves glowing rune_trail hazards lasting 1s
  {
    const { engine, world } = fixture(34);
    world.weapons = [weaponSlot('rune_boomerang', 5)];
    spawn(engine, 'boko', 5.5).hp = 500;
    let sawTrail = false;
    for (let i = 0; i < 45; i++) {
      const snap = engine.step(frame, idle);
      if (snap.projectiles.some((p) => p.kind === 'rune_trail')) sawTrail = true;
    }
    assert.ok(sawTrail, 'Lv5 Rune Trail should spawn rune_trail projectiles');
  }

  // Evolution Astral Chakram: spirals outward while moving, speed boosts damage, dash pulls through player
  {
    const { engine, world } = fixture(35);
    const slot = weaponSlot('rune_boomerang', 5);
    slot.evolved = true;
    world.weapons = [slot];
    engine.step(frame, idle);
    const stillRadius = engine['arsenal']['chakramRadius'];
    run(engine, 0.9, east);
    const movingRadius = engine['arsenal']['chakramRadius'];
    assert.ok(movingRadius > stillRadius + 1.5, 'Astral Chakram should spiral outward while moving');
    const events = run(engine, 0.25, { ...east, dashPressed: true });
    assert.ok(
      events.some((e) => e.type === 'weapon_ability' && e.ability === 'chakram_pull'),
      'Dashing with Astral Chakram should pull chakrams back through Aelion',
    );
  }
});

test('spirit_orbs levels unlock Breathing Orbit, Kindred Threads, Warding Lights, Seeker, and Sanctuary Ring', () => {
  // Lv2 Breathing Orbit: 2 spirits whose orbit expands and contracts
  {
    const { engine, world } = fixture(41);
    world.weapons = [weaponSlot('spirit_orbs', 2)];
    let minR = Infinity,
      maxR = 0;
    for (let i = 0; i < 160; i++) {
      const snap = engine.step(frame, idle);
      const orbs = snap.projectiles.filter((p) => p.kind === 'spirit_orb');
      assert.equal(orbs.length, 2);
      const r = Math.hypot(orbs[0].x - snap.player.x, orbs[0].z - snap.player.z);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
    }
    assert.ok(maxR - minR > 1.8, 'Lv2 Breathing Orbit should expand and contract significantly');
  }

  // Lv3 Kindred Threads: 3 spirits linked by light threads that damage enemies crossing them
  {
    const { engine, world } = fixture(42);
    world.weapons = [weaponSlot('spirit_orbs', 3)];
    const foe = spawn(engine, 'boko', 2.0);
    foe.hp = foe.maxHp = 500;
    const snap0 = engine.step(frame, idle);
    assert.equal(snap0.projectiles.filter((p) => p.kind === 'spirit_orb').length, 3);
    run(engine, 1.5);
    assert.ok(foe.hp < 500, 'Lv3 Kindred Threads should damage enemy crossing the triangle');
  }

  // Lv4 Warding Lights: spirits block enemy projectiles
  {
    const { engine, world, sim } = fixture(43);
    world.weapons = [weaponSlot('spirit_orbs', 4)];
    const snap = engine.step(frame, idle);
    const orb = snap.projectiles.find((p) => p.kind === 'spirit_orb')!;
    world.projectiles.push({
      id: sim.nextId++,
      kind: 'enemy_orb',
      x: orb.x,
      y: 0.85,
      z: orb.z,
      vx: 0,
      vy: 0,
      vz: 0,
      angle: 0,
      radius: 0.38,
      age: 0,
      duration: 3,
      evolved: false,
      fromEnemy: true,
    });
    const events = run(engine, 0.1);
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'spirit_block'));
    assert.ok(!world.projectiles.some((p) => p.fromEnemy));
  }

  // Lv5 Seeker: darts to nearest elite or boss, hits it, and returns
  {
    const { engine, world } = fixture(44);
    world.weapons = [weaponSlot('spirit_orbs', 5)];
    const elite = spawn(engine, 'lizal', 9.0);
    elite.isElite = true;
    elite.hp = elite.maxHp = 800;
    const events = run(engine, 2.2);
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'spirit_seeker_launch'));
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'spirit_seeker_hit'));
    assert.ok(elite.hp < 800, 'Lv5 Seeker should dart out and damage distant elite');
  }

  // Evolution Sanctuary Ring: 5 spirits closed light ring blocks every enemy projectile and shoots a beam at nearest enemy
  {
    const { engine, world } = fixture(45);
    const slot = weaponSlot('spirit_orbs', 5);
    slot.evolved = true;
    world.weapons = [slot];
    const target = spawn(engine, 'boko', 10.0);
    target.hp = target.maxHp = 1000;
    const snap = engine.step(frame, idle);
    assert.equal(snap.projectiles.filter((p) => p.kind === 'spirit_orb').length, 5);
    engine.spawnTestEnemyOrbs(6);
    const events = run(engine, 1.0);
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'sanctuary_beam'));
    assert.ok(target.hp < 1000, 'Sanctuary Ring should turn blocked projectiles into beams hitting nearest enemy');
  }
});

test('ember_bombs levels unlock Scatter Sparks, Fuse Chain, Scorched Earth, Twin Lob, and Calamity Meteor', () => {
  // Lv2 Scatter Sparks: explosion throws 3 bouncing embers that pop
  {
    const { engine, world } = fixture(51);
    world.weapons = [weaponSlot('ember_bombs', 2)];
    const foe = spawn(engine, 'boko', 4.0);
    foe.hp = foe.maxHp = 500;
    let maxScatters = 0;
    let pops = 0;
    for (let i = 0; i < 110; i++) {
      const snap = engine.step(frame, idle);
      maxScatters = Math.max(maxScatters, snap.projectiles.filter((p) => p.kind === 'scatter_ember').length);
      pops += snap.events.filter((e) => e.type === 'weapon_ability' && e.ability === 'scatter_pop').length;
    }
    assert.equal(maxScatters, 3, 'Lv2 Scatter Sparks should spawn 3 bouncing embers');
    assert.equal(pops, 3, 'All 3 scatter embers should pop');
  }

  // Lv3 Fuse Chain: enemies killed by a blast explode themselves
  {
    const { engine, world } = fixture(52);
    world.weapons = [weaponSlot('ember_bombs', 3)];
    const a = spawn(engine, 'chuchu', 4.0);
    a.hp = a.maxHp = 10;
    const b = engine['waves'].spawn(engine['sim'], 'boko', 5.2, 0.2);
    b.hp = b.maxHp = 500;
    const events = run(engine, 1.3);
    assert.ok(
      events.some((e) => e.type === 'weapon_ability' && e.ability === 'fuse_chain'),
      'Lv3 Fuse Chain should detonate enemies killed by a blast',
    );
  }

  // Lv4 Scorched Earth: crater burns for 2 s, damaging enemies and breaking pots inside it
  {
    const { engine, world, sim } = fixture(53);
    world.weapons = [weaponSlot('ember_bombs', 4)];
    const foe = spawn(engine, 'boko', 4.0);
    foe.hp = foe.maxHp = 800;
    let sawCrater = false;
    for (let i = 0; i < 55; i++) {
      const snap = engine.step(frame, idle);
      if (snap.projectiles.some((p) => p.kind === 'scorched_crater')) {
        sawCrater = true;
        // Place a fresh pot inside the burning crater after the initial explosion
        if (world.pots.length === 0) {
          world.pots.push({ id: sim.nextId++, x: foe.x, z: foe.z, hp: 10, broken: false });
        }
      }
    }
    run(engine, 0.8);
    assert.ok(sawCrater, 'Lv4 Scorched Earth should leave a burning crater');
    assert.ok(world.pots[0]?.broken, 'Lv4 Scorched Earth crater should break pots inside it');
  }

  // Lv5 Twin Lob: throws a second bomb at the second-densest cluster
  {
    const { engine, world } = fixture(54);
    world.weapons = [weaponSlot('ember_bombs', 5)];
    spawn(engine, 'boko', 4.5).hp = 500;
    engine['waves'].spawn(engine['sim'], 'boko', 6.5, Math.PI).hp = 500;
    const snap = engine.step(frame, idle);
    assert.equal(snap.projectiles.filter((p) => p.kind === 'ember_bomb').length, 2, 'Lv5 Twin Lob should throw 2 bombs');
  }

  // Evolution Calamity Meteor: freezes enemies in amber for 0.6 s, meteor shatters amber, leaves ember storm
  {
    const { engine, world } = fixture(55);
    const slot = weaponSlot('ember_bombs', 5);
    slot.evolved = true;
    world.weapons = [slot];
    const foe = spawn(engine, 'lizal', 4.5);
    foe.hp = foe.maxHp = 1000;
    const snap0 = engine.step(frame, idle);
    assert.ok((snap0.enemies[0].amberTimer ?? 0) > 0.5, 'Calamity Meteor should freeze enemies in amber for ~0.6s');
    const events = run(engine, 0.8);
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'amber_shatter'));
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'ember_storm'));
    assert.ok(world.projectiles.some((p) => p.kind === 'scorched_crater' && p.evolved));
  }
});

test('skyfall_arrows levels unlock Marked Prey, Rain Line, Shatterfall, Sky Pin, and Divine Barrage', () => {
  // Lv2 Marked Prey: marks strongest foe and deals +50% damage
  {
    const { engine, world } = fixture(61);
    world.weapons = [weaponSlot('skyfall_arrows', 2)];
    const weak = spawn(engine, 'chuchu', 3.0);
    const strong = engine['waves'].spawn(engine['sim'], 'lizal', 6.0, 1.2);
    strong.isElite = true;
    strong.hp = strong.maxHp = 800;
    const snap = engine.step(frame, idle);
    assert.equal(snap.enemies.find((e) => e.id === strong.id)?.markedPrey, true);
    assert.equal(snap.enemies.find((e) => e.id === weak.id)?.markedPrey, false);
    run(engine, 0.6);
    assert.ok(strong.hp < 800, 'Lv2 Marked Prey should be prioritized by Skyfall Arrows');
  }

  // Lv3 Rain Line: every 3rd cast drops 5 arrows in a line ahead of movement
  {
    const { engine, world } = fixture(62);
    world.weapons = [weaponSlot('skyfall_arrows', 3)];
    spawn(engine, 'boko', 4.0).hp = 1000;
    let sawRainLine = false;
    let maxArrows = 0;
    for (let i = 0; i < 360; i++) {
      const snap = engine.step(frame, east);
      maxArrows = Math.max(maxArrows, snap.projectiles.filter((p) => p.kind === 'skyfall_arrow').length);
      if (snap.events.some((e) => e.type === 'weapon_ability' && e.ability === 'rain_line')) sawRainLine = true;
    }
    assert.ok(sawRainLine, 'Lv3 Rain Line should trigger on 3rd cast');
    assert.ok(maxArrows >= 5, 'Lv3 Rain Line should drop 5 arrows');
  }

  // Lv4 Shatterfall: arrows that kill split into 3 shards along the ground
  {
    const { engine, world } = fixture(63);
    world.weapons = [weaponSlot('skyfall_arrows', 4)];
    const chuchu = spawn(engine, 'chuchu', 4.0);
    chuchu.hp = chuchu.maxHp = 10;
    let maxShards = 0;
    for (let i = 0; i < 45; i++) {
      const snap = engine.step(frame, idle);
      maxShards = Math.max(maxShards, snap.projectiles.filter((p) => p.kind === 'skyfall_shard').length);
    }
    assert.equal(maxShards, 3, 'Lv4 Shatterfall should split arrow kill into 3 ground shards');
  }

  // Lv5 Sky Pin: pins enemy in place for 0.5 s and cancels attack wind-up
  {
    const { engine, world } = fixture(64);
    world.weapons = [weaponSlot('skyfall_arrows', 5)];
    const stalker = spawn(engine, 'stalker', 5.0);
    stalker.hp = stalker.maxHp = 1000;
    stalker.telegraphKind = 'laser';
    stalker.telegraphProgress = 0.5;
    engine['waves']['brains'].get(stalker.id)!.charge = 0.6;
    const events = run(engine, 0.55);
    assert.ok((stalker.pinTimer ?? 0) > 0, 'Lv5 Sky Pin should pin enemy in place');
    assert.equal(stalker.telegraphKind, 'none', 'Lv5 Sky Pin should cancel attack wind-up');
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'sky_pin_cancel'));
  }

  // Evolution Divine Barrage: pulls nearby enemies for 1 s, then rains 12 arrows
  {
    const { engine, world } = fixture(65);
    const slot = weaponSlot('skyfall_arrows', 5);
    slot.evolved = true;
    world.weapons = [slot];
    const centerFoe = spawn(engine, 'lizal', 6.0);
    centerFoe.isElite = true;
    centerFoe.hp = centerFoe.maxHp = 1000;
    const outer = engine['waves'].spawn(engine['sim'], 'boko', 11.0, 0.15);
    outer.hp = outer.maxHp = 500;
    const startDist = Math.hypot(outer.x - centerFoe.x, outer.z - centerFoe.z);
    let sawBarrage = false;
    let maxArrows = 0;
    for (let i = 0; i < 95; i++) {
      const snap = engine.step(frame, idle);
      maxArrows = Math.max(maxArrows, snap.projectiles.filter((p) => p.kind === 'skyfall_arrow').length);
      if (snap.events.some((e) => e.type === 'weapon_ability' && e.ability === 'divine_barrage')) sawBarrage = true;
    }
    const endDist = Math.hypot(outer.x - centerFoe.x, outer.z - centerFoe.z);
    assert.ok(endDist < startDist - 1.5, 'Divine Barrage sky circle should pull nearby enemies inward');
    assert.ok(sawBarrage && maxArrows >= 12, 'Divine Barrage should rain 12 arrows onto the group');
  }
});

test('gale_pulse levels unlock Echo Ring, Updraft, Return to Sender, Second Wind, and Zephyr Dominion', () => {
  // Lv2 Echo Ring: smaller second ring follows 0.4 s after each pulse
  {
    const { engine, world } = fixture(71);
    world.weapons = [weaponSlot('gale_pulse', 2)];
    const events = run(engine, 0.6);
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'echo_ring'));
  }

  // Lv3 Updraft: enemies at ring edge launch airborne for 0.6 s and take +30% damage from every weapon
  {
    const { engine, world, sim } = fixture(72);
    world.weapons = [weaponSlot('gale_pulse', 3)];
    const foe = spawn(engine, 'lizal', 4.6);
    foe.hp = foe.maxHp = 1000;
    run(engine, 0.55);
    assert.ok((foe.airborneTimer ?? 0) > 0, 'Lv3 Updraft should launch edge enemy airborne');
    const hpBeforeAir = foe.hp;
    sim.hit(foe, 100, undefined, 0);
    const airDamage = hpBeforeAir - foe.hp;
    foe.airborneTimer = 0;
    const hpBeforeGround = foe.hp;
    sim.hit(foe, 100, undefined, 0);
    const groundDamage = hpBeforeGround - foe.hp;
    assert.equal(airDamage, 130, 'Airborne enemies should take +30% damage from every weapon');
    assert.equal(groundDamage, 100);
  }

  // Lv4 Return to Sender: enemy projectiles caught by the ring reflect back as wind shards
  {
    const { engine, world, sim } = fixture(73);
    world.weapons = [weaponSlot('gale_pulse', 4)];
    const foe = spawn(engine, 'boko', 7.0);
    foe.hp = foe.maxHp = 500;
    world.projectiles.push({
      id: sim.nextId++,
      kind: 'enemy_orb',
      x: 0,
      y: 0.9,
      z: 2.2,
      vx: 0,
      vy: 0,
      vz: -4,
      angle: 0,
      radius: 0.4,
      age: 0,
      duration: 4,
      evolved: false,
      fromEnemy: true,
    });
    let sawShard = false;
    for (let i = 0; i < 45; i++) {
      const snap = engine.step(frame, idle);
      if (snap.projectiles.some((p) => p.kind === 'wind_shard')) sawShard = true;
    }
    assert.ok(sawShard, 'Lv4 Return to Sender should reflect enemy orb as wind_shard');
    assert.ok(foe.hp < 500, 'Reflected wind shard should damage enemy');
  }

  // Lv5 Second Wind: hitting 8 or more enemies restores health
  {
    const { engine, world } = fixture(74);
    world.weapons = [weaponSlot('gale_pulse', 5)];
    world.player.hp = 60;
    for (let i = 0; i < 10; i++) {
      const f = engine['waves'].spawn(engine['sim'], 'boko', 3.2, (i / 10) * Math.PI * 2);
      f.hp = f.maxHp = 500;
    }
    const events = run(engine, 0.55);
    assert.ok(events.some((e) => e.type === 'weapon_ability' && e.ability === 'second_wind'));
    assert.ok(world.player.hp > 60, 'Lv5 Second Wind should restore health when hitting >= 8 foes');
  }

  // Evolution Zephyr Dominion: permanent push-back cyclone, pulses grow with max HP, grants hit-absorbing wind shield
  {
    const { engine, world, sim } = fixture(75);
    const slot = weaponSlot('gale_pulse', 5);
    slot.evolved = true;
    world.weapons = [slot];
    world.player.maxHp = 220;
    world.player.hp = 220;
    const foe = spawn(engine, 'boko', 2.0);
    foe.hp = foe.maxHp = 1000;
    const snap = engine.step(frame, idle);
    assert.ok(snap.projectiles.some((p) => p.kind === 'zephyr_cyclone'), 'Zephyr Dominion should spawn permanent cyclone');
    assert.equal(snap.player.windShield, true, 'Zephyr Dominion pulse should grant wind shield');
    const castEv = snap.events.find((e) => e.type === 'weapon_cast' && e.weaponId === 'gale_pulse');
    assert.ok(castEv && castEv.type === 'weapon_cast' && castEv.radius > 12, 'Zephyr Dominion pulse should grow with max HP');
    // Wind shield absorbs one hit completely
    sim.hurt(40, foe);
    assert.equal(world.player.hp, 220, 'Wind shield should absorb one hit without losing HP');
    assert.equal(world.player.windShield, false, 'Wind shield should be consumed after absorbing a hit');
  }
});

test('review regressions: view-bounded Marked Prey, moving-hero Chakram recall, bounded Catch & Throw, full-map Seeker/Sanctuary, stasis immobility', () => {
  // 1. Skyfall Lv2 Marked Prey never marks an off-screen enemy behind the camera over a visible foe
  {
    const { engine, world } = fixture(17);
    engine.setViewAspect(1280 / 720);
    world.weapons = [weaponSlot('skyfall_arrows', 2)];
    const boko = spawn(engine, 'boko', 3.0);
    boko.x = 0;
    boko.z = -3.0; // 3 m ahead of stationary hero (in view)
    boko.hp = boko.maxHp = 80;
    const lizal = spawn(engine, 'lizal', 15.0);
    lizal.x = 0;
    lizal.z = 15.0; // 15 m toward/behind camera (off-screen)
    lizal.hp = lizal.maxHp = 500;
    const snap = engine.step(frame, idle);
    assert.equal(boko.markedPrey, true, 'Visible Boko ahead of hero should be marked');
    assert.equal(lizal.markedPrey, false, 'Off-screen Lizal behind camera must NOT be marked');
    const arrows = snap.projectiles.filter((p) => p.kind === 'skyfall_arrow');
    assert.ok(arrows.length > 0, 'Skyfall should cast arrows');
    assert.ok(
      arrows.some((a) => Math.hypot(a.x - boko.x, a.z - boko.z) < 0.6),
      'Skyfall volley should prioritize the visible marked Boko',
    );
  }

  // 2. Astral Chakram dash recall dynamically tracks the moving hero and passes right through them
  {
    const { engine, world } = fixture(17);
    const slot = weaponSlot('rune_boomerang', 5);
    slot.evolved = true;
    world.weapons = [slot];
    engine.step(frame, idle);
    let minD0 = Infinity;
    let minD1 = Infinity;
    let sawPullEvent = false;
    for (let i = 0; i < 20; i++) {
      const snap = engine.step(frame, i === 0 ? { ...east, dashPressed: true } : east);
      if (snap.events.some((e) => e.type === 'weapon_ability' && e.ability === 'chakram_pull')) {
        sawPullEvent = true;
      }
      const ch = snap.projectiles.filter((p) => p.kind === 'chakram');
      assert.equal(ch.length, 2);
      minD0 = Math.min(minD0, Math.hypot(ch[0].x - snap.player.x, ch[0].z - snap.player.z));
      minD1 = Math.min(minD1, Math.hypot(ch[1].x - snap.player.x, ch[1].z - snap.player.z));
    }
    assert.ok(sawPullEvent, 'Astral Chakram dash recall should emit chakram_pull aligned with crossing');
    assert.ok(minD0 < 0.65 && minD1 < 0.65, `Both chakrams should slice right through moving hero (got ${minD0.toFixed(2)}m, ${minD1.toFixed(2)}m)`);
  }

  // 3. Catch & Throw reuses a bounded pair across 60s with zero flight leaks and catches every return
  {
    const { engine, world } = fixture(17);
    world.weapons = [weaponSlot('rune_boomerang', 4)];
    let catches = 0;
    for (let i = 0; i < 60 * 60; i++) {
      const snap = engine.step(frame, idle);
      for (const e of snap.events) {
        if (e.type === 'weapon_ability' && e.ability === 'catch_and_throw') catches++;
      }
    }
    const booms = world.projectiles.filter((p) => p.kind === 'boomerang');
    const flightCount = engine['arsenal']['flights'].size;
    assert.equal(booms.length, 2, 'Catch & Throw should keep a bounded pair of 2 live boomerangs');
    assert.equal(flightCount, 2, `Flights map must not leak records (got ${flightCount})`);
    assert.ok(catches >= 120, `Continuous catches over 60s should never stall (got ${catches} catches)`);
  }

  // 4. Seeker targets distant living elite over nearby normal foe; Sanctuary Ring beams distant living foe
  {
    const { engine, world } = fixture(48);
    world.weapons = [weaponSlot('spirit_orbs', 5)];
    const boko = spawn(engine, 'boko', 4.8);
    boko.hp = boko.maxHp = 200;
    const stalker = spawn(engine, 'stalker', 19.6);
    stalker.isElite = true;
    stalker.hp = stalker.maxHp = 400;
    const events = run(engine, 2.2);
    const launch = events.find((e) => e.type === 'weapon_ability' && e.ability === 'spirit_seeker_launch');
    assert.ok(
      launch && launch.type === 'weapon_ability' && Math.hypot((launch.targetX ?? 0) - stalker.x, (launch.targetZ ?? 0) - stalker.z) < 2.0,
      'Lv5 Seeker should select the living Stalker elite at 19.6m over nearby Boko',
    );
    assert.ok(stalker.hp < 400, 'Lv5 Seeker should hit the distant elite');

    const { engine: eng2, world: w2, sim: sim2 } = fixture(49);
    const evoOrb = weaponSlot('spirit_orbs', 5);
    evoOrb.evolved = true;
    w2.weapons = [evoOrb];
    const farBoko = spawn(eng2, 'boko', 31.0);
    farBoko.hp = farBoko.maxHp = 300;
    eng2.step(frame, idle);
    w2.projectiles.push({
      id: sim2.nextId++,
      kind: 'enemy_orb',
      x: 2.0,
      y: 0.9,
      z: 0,
      vx: -4,
      vy: 0,
      vz: 0,
      angle: 0,
      radius: 0.4,
      age: 0,
      duration: 4,
      evolved: false,
      fromEnemy: true,
    });
    const evoEvents = run(eng2, 0.2);
    assert.ok(
      evoEvents.some((e) => e.type === 'weapon_ability' && e.ability === 'sanctuary_beam'),
      'Sanctuary Ring should fire a beam at a living enemy 31m away',
    );
    assert.ok(farBoko.hp < 300, 'Sanctuary Ring beam should damage the living enemy at 31m');
  }

  // 5. Zephyr Dominion cyclone & Divine Barrage vortex respect Chrono Amber freeze and Sky Pin stasis
  {
    const { engine, world } = fixture(77);
    const gp = weaponSlot('gale_pulse', 5);
    gp.evolved = true;
    world.weapons = [gp];
    const lizal = spawn(engine, 'lizal', 1.05);
    lizal.x = 0;
    lizal.z = 1.05;
    lizal.hp = lizal.maxHp = 800;
    lizal.amberTimer = 0.65;
    run(engine, 0.4);
    assert.ok(
      Math.abs(lizal.z - 1.05) < 0.01 && Math.abs(lizal.x) < 0.01,
      `Amber-frozen enemy must stay put inside Zephyr Dominion cyclone (moved to x=${lizal.x.toFixed(2)}, z=${lizal.z.toFixed(2)})`,
    );
  }

  // 6. Spirit Orbs Lv2 Breathing Orbit & Lv3 Kindred Threads emit distinct ability cues
  {
    const { engine, world } = fixture(81);
    world.weapons = [weaponSlot('spirit_orbs', 2)];
    const lv2Events = run(engine, 0.1);
    assert.ok(
      lv2Events.some((e) => e.type === 'weapon_ability' && e.ability === 'breathing_orbit'),
      'Spirit Orbs Lv2 should emit breathing_orbit audio/ability cue',
    );
    world.weapons = [weaponSlot('spirit_orbs', 3)];
    const lv3Events = run(engine, 3.2);
    assert.ok(
      lv3Events.some((e) => e.type === 'weapon_ability' && e.ability === 'kindred_threads'),
      'Spirit Orbs Lv3 should emit kindred_threads audio/ability cue',
    );
  }
});
