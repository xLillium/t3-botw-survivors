import type {
  BlessingId,
  UpgradeChoice,
  WeaponId,
  WeaponSlotState,
  WorldSnapshot,
} from '../types/contracts.js';

export const relics = {
  gale_blade: [
    'Gale Blade',
    'Tempest Sever',
    'hylian_whetstone',
    'Cleave nearby foes with a sweeping wind blade.',
  ],
  rune_boomerang: [
    'Rune Boomerang',
    'Astral Chakram',
    'swiftleaf_feather',
    'Throw a piercing rune that curves back to your hand.',
  ],
  spirit_orbs: [
    'Spirit Orbs',
    'Sanctuary Ring',
    'echo_prism',
    'Summon orbiting spirits that strike on contact.',
  ],
  ember_bombs: [
    'Ember Bombs',
    'Calamity Meteor',
    'chrono_amber',
    'Lob an explosive ember into a cluster of enemies.',
  ],
  skyfall_arrows: [
    'Skyfall Arrows',
    'Divine Barrage',
    'magnet_stone',
    'Call down arrows on nearby and powerful foes.',
  ],
  gale_pulse: [
    'Gale Pulse',
    'Zephyr Dominion',
    'hearty_truffle',
    'Release a spreading wind ring that repels foes and clears orbs.',
  ],
} as const;
export const blessings = {
  swiftleaf_feather: ['Swiftleaf Feather', 'Move faster and recover dash stamina faster.'],
  hearty_truffle: ['Hearty Truffle', 'Gain 20 maximum health and restore 20 health.'],
  magnet_stone: ['Magnet Stone', 'Draw Spirit Shards from farther away.'],
  hylian_whetstone: ['Hylian Whetstone', 'Deal 14% more base damage per rank.'],
  chrono_amber: ['Chrono Amber', 'Reduce weapon cooldowns by 7% per rank.'],
  echo_prism: ['Echo Prism', 'Widen weapon effects and spirit orbits.'],
} as const;
export const weaponIds = Object.keys(relics) as WeaponId[];
export const blessingIds = Object.keys(blessings) as BlessingId[];

export const weaponRankDescriptions: Partial<
  Record<WeaponId, Partial<Record<2 | 3 | 4 | 5 | 'evolution', string>>>
> = {
  gale_blade: {
    2: 'NEW: Backcut - every swing also slashes behind you with a smaller crescent.',
    3: 'NEW: Third Beat - every 3rd swing is a 360° spin slash with heavy knockback and hit-stop.',
    4: 'NEW: Wind Edge - each slash launches a flying wind crescent that pierces enemies.',
    5: 'NEW: Dash Cut - dashing through enemies slashes everything along the dash path.',
    evolution:
      'EVOLVE: Tempest Sever - 360° swings, 4 returning wind crescents every 3rd swing, and crits leave cutting gusts.',
  },
  rune_boomerang: {
    2: 'NEW: Ricochet - bounces once to a nearby enemy on its way back.',
    3: 'NEW: Twin Arc - throws a second mirrored boomerang in a figure-eight.',
    4: 'NEW: Catch and Throw - instantly re-throws faster on catch, with double return damage.',
    5: 'NEW: Rune Trail - leaves a glowing trail for 1 s that damages crossing foes.',
    evolution:
      'EVOLVE: Astral Chakram - twin chakrams spiral out as you move (speed boosts damage); dashing pulls them through you.',
  },
  spirit_orbs: {
    2: 'NEW: Breathing Orbit - 2 spirits expand and contract to hit near and mid range.',
    3: 'NEW: Kindred Threads - 3 spirits linked by light threads that damage crossing foes.',
    4: 'NEW: Warding Lights - spirits block enemy projectiles from Stalkers and the Warden.',
    5: 'NEW: Seeker - every 4 s one spirit darts to the nearest elite or boss and returns.',
    evolution:
      'EVOLVE: Sanctuary Ring - 5 spirits form a closed light ring that turns blocked projectiles into enemy-seeking beams.',
  },
  ember_bombs: {
    2: 'NEW: Scatter Sparks - each explosion throws 3 small embers that bounce once and pop.',
    3: 'NEW: Fuse Chain - enemies killed by a blast explode themselves in chain reactions.',
    4: 'NEW: Scorched Earth - the crater burns for 2 s, damaging enemies and breaking pots.',
    5: 'NEW: Twin Lob - throws a second bomb at the second-densest enemy cluster.',
    evolution:
      'EVOLVE: Calamity Meteor - freezes foes in amber for 0.6 s, then a meteor shatters them and leaves a burning ember storm.',
  },
  skyfall_arrows: {
    2: 'NEW: Marked Prey - marks the strongest foe on screen; arrows prioritize it for +50% damage.',
    3: 'NEW: Rain Line - every 3rd cast drops a line of 5 arrows sweeping ahead of your movement.',
    4: 'NEW: Shatterfall - arrows that kill split into 3 shards that fly outward along the ground.',
    5: 'NEW: Sky Pin - arrows pin their target in place for 0.5 s and cancel attack wind-ups.',
    evolution:
      'EVOLVE: Divine Barrage - a sky rune circle pulls nearby foes together for 1 s, then rains 12 arrows on them.',
  },
  gale_pulse: {
    2: 'NEW: Echo Ring - a smaller second wind ring follows 0.4 s after each pulse.',
    3: 'NEW: Updraft - launches enemies at the ring edge airborne for 0.6 s (+30% damage taken).',
    4: 'NEW: Return to Sender - reflects enemy projectiles back at enemies as wind shards.',
    5: 'NEW: Second Wind - a pulse hitting 8 or more enemies restores health.',
    evolution:
      'EVOLVE: Zephyr Dominion - permanent push-back cyclone, pulses grow with max HP, and each pulse grants a wind shield.',
  },
};

export function describeWeaponUpgrade(
  id: WeaponId,
  nextLevel: number,
  isEvolution: boolean,
): string {
  const table = weaponRankDescriptions[id];
  if (isEvolution && table?.evolution) return table.evolution;
  if (!isEvolution && nextLevel >= 2 && nextLevel <= 5) {
    const entry = table?.[nextLevel as 2 | 3 | 4 | 5];
    if (entry) return entry;
  }
  return relics[id][3];
}

export function weaponSlot(id: WeaponId, level = 1): WeaponSlotState {
  const [name, evolvedName, evolutionBlessing] = relics[id];
  return {
    id,
    level,
    name,
    evolvedName,
    evolutionBlessing,
    maxLevel: 5,
    evolved: false,
    cooldownRatio: 0,
    totalDamage: 0,
  };
}

export function rank(world: WorldSnapshot, id: BlessingId) {
  return world.blessings.find((b) => b.id === id)?.level ?? 0;
}

export function draft(world: WorldSnapshot, random: () => number): UpgradeChoice[] {
  const options: UpgradeChoice[] = [];
  const evolutions: UpgradeChoice[] = [];
  for (const id of weaponIds) {
    const [name, evolution, blessing, description] = relics[id];
    const slot = world.weapons.find((w) => w.id === id);
    const level = slot?.level ?? 0;
    const ready = level === 5 && !slot?.evolved && rank(world, blessing) > 0;
    if (level === 5 && !ready) continue;
    const kind = ready ? 'evolution' : 'weapon';
    const nextLevel = ready ? 5 : level + 1;
    (ready ? evolutions : options).push({
      id: kind + '_' + id,
      kind,
      weaponId: id,
      title: ready ? evolution : name,
      subtitle: ready ? 'Weapon Evolution' : 'Relic · Rank ' + nextLevel,
      description: describeWeaponUpgrade(id, nextLevel, ready) || description,
      currentLevel: level,
      nextLevel,
      isNew: !level,
      isEvolution: ready,
      synergyHint: name + ' V + ' + blessings[blessing][0] + ' → ' + evolution,
    });
  }
  for (const id of blessingIds) {
    const level = rank(world, id);
    if (level === 5) continue;
    options.push({
      id: 'blessing_' + id,
      kind: 'blessing',
      blessingId: id,
      title: blessings[id][0],
      subtitle: 'Blessing · Rank ' + (level + 1),
      description: blessings[id][1],
      currentLevel: level,
      nextLevel: level + 1,
      isNew: !level,
      isEvolution: false,
    });
  }
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  const choices = [...evolutions, ...options].slice(0, 3);
  if (!choices.length)
    choices.push({
      id: 'heal',
      kind: 'heal',
      title: 'Heart Bloom',
      subtitle: 'Restoration',
      description: 'Restore half your maximum health.',
      currentLevel: 0,
      nextLevel: 0,
      isNew: false,
      isEvolution: false,
    });
  return choices;
}

export function applyUpgrade(world: WorldSnapshot, choice: UpgradeChoice) {
  const p = world.player;
  if (choice.weaponId) {
    const slot = world.weapons.find((w) => w.id === choice.weaponId);
    if (!slot) world.weapons.push(weaponSlot(choice.weaponId));
    else if (choice.isEvolution) {
      slot.evolved = true;
      world.events.push({
        type: 'evolution_unlocked',
        weaponId: slot.id,
        evolvedName: slot.evolvedName,
        x: p.x,
        z: p.z,
      });
      world.bannerText = slot.evolvedName + ' awakened!';
      world.bannerTimer = 3;
    } else slot.level++;
  } else if (choice.blessingId) {
    const id = choice.blessingId;
    const slot = world.blessings.find((b) => b.id === id);
    if (slot) slot.level++;
    else world.blessings.push({ id, name: blessings[id][0], level: 1, maxLevel: 5 });
    if (id === 'hearty_truffle') {
      p.maxHp += 20;
      p.hp += 20;
    }
    if (id === 'magnet_stone') p.pickupRadius += 1.25;
  } else p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.5);
}
