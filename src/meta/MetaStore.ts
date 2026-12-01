import { blessingIds, blessings, relics, weaponIds } from '../gameplay/upgrades.js';
import type { BlessingId, EnemyKind, WeaponId, WorldSnapshot } from '../types/contracts.js';
import type { CodexEntry, MetaBonuses, MetaSnapshot, MetaUpgradeId, RunRewardSummary } from './types.js';

const STORAGE_KEY = 'wildsong:meta:v1';
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const upgrades = {
  heart_vessel: {
    name: 'Heart Vessel',
    tagline: 'A hearth ember sealed in red glass.',
    costs: [25, 60, 115, 190, 290],
    effect: (r: number) => `+${10 * r} Max HP`,
  },
  ancient_edge: {
    name: 'Ancient Edge',
    tagline: 'An edge honed against a Guardian tooth.',
    costs: [30, 70, 130, 215, 325],
    effect: (r: number) => `+${6 * r}% Weapon Damage`,
  },
  traveler_boots: {
    name: "Traveler's Boots",
    tagline: 'Wind rattles the buckles even on a still day.',
    costs: [25, 60, 115, 190, 290],
    effect: (r: number) => `+${4 * r}% Move Speed`,
  },
  stamina_vessel: {
    name: 'Stamina Vessel',
    tagline: 'A green spiral offering carried by cliff runners.',
    costs: [20, 50, 100, 170, 260],
    effect: (r: number) => `+${12 * r} Max Stamina & +${8 * r}% Stamina Regen`,
  },
  magnet_charm: {
    name: 'Magnet Charm',
    tagline: 'A river stone that draws loose shards upstream.',
    costs: [20, 50, 100, 170, 260],
    effect: (r: number) => `+${10 * r}% Pickup Radius`,
  },
  rupee_blessing: {
    name: 'Rupee Seeker',
    tagline: 'Merchants rub the little silver fox for luck.',
    costs: [35, 80, 150, 240, 360],
    effect: (r: number) => `+${15 * r}% Rupees Earned`,
  },
} satisfies Record<
  MetaUpgradeId,
  { name: string; tagline: string; costs: number[]; effect: (rank: number) => string }
>;
const upgradeIds = Object.keys(upgrades) as MetaUpgradeId[];

// Each pair of field notes belongs to the relic and its awakened form, respectively.
const weaponNotes: Record<WeaponId, [string, string, string, string]> = {
  gale_blade: [
    'Held edgewise, the blade whistles the tune shepherds use to call their flocks off the plateau.',
    '16 base damage per sweep',
    'The final whetstone pass frees the wind trapped in the fuller. Grass bends in a ring around the bearer.',
    'Sweeps through a full circle',
  ],
  rune_boomerang: [
    'A blue groove runs along the inner arm. Even with the thrower out of sight, the rune remembers the way home.',
    '15 base damage on a piercing return flight',
    'Split along its glowing seam, the rune returns as two discs, each following a different wind.',
    'Two returning chakrams per cast',
  ],
  spirit_orbs: [
    'These lights once led pilgrims through the mist. Now they keep pace with the last traveler on the road.',
    '12 base contact damage',
    'Through a cut prism, two more lights appear where the line of pilgrims once broke.',
    'Five orbiting spirits at rank V',
  ],
  ember_bombs: [
    'A potter fired the shells in a mountain vent. Each one is warm enough to thaw frost from a glove.',
    '32 base damage in a clustered blast',
    'For an instant the amber holds the ember against the sky. The shadow beneath it spreads before it falls.',
    'Blast radius increases by 2 m before area bonuses',
  ],
  skyfall_arrows: [
    'Thin shafts of light fall through clear skies. Hunters say a lost archer still watches the ridge.',
    '22 base damage per strike',
    'The magnet stone pulls a whole quiver from the clouds. Its arrows seek the largest shadows and the nearest feet.',
    'Six descending strikes at rank V',
  ],
  gale_pulse: [
    'A hollow shrine reed carries a note too low to hear. Loose leaves lift before the wave arrives.',
    'Expanding ring repels enemies and clears hostile orbs',
    'Fed by a living root, the reed exhales enough wind to flatten a circle of meadow grass.',
    'Outer reach increases by 3 m before area bonuses',
  ],
};

const blessingNotes: Record<BlessingId, [string, string]> = {
  hylian_whetstone: [
    'An old guard wore a thumbprint into this stone while keeping watch over the gate.',
    '+14% base weapon damage per rank',
  ],
  swiftleaf_feather: [
    'On the high ridges, runners stitch this light green plume into the tongue of a boot.',
    '+8.5% move speed and +10% stamina recovery per rank',
  ],
  echo_prism: [
    'Tap one face and an answer rings from the opposite wall of the shrine.',
    '+9% weapon effect scale per rank',
  ],
  chrono_amber: [
    'A wingbeat hangs unfinished inside the amber. Hold it close and a relic answers sooner.',
    'Weapon intervals shorten by 7% per rank',
  ],
  magnet_stone: [
    'The red half points toward iron. The blue half turns toward the light of fallen spirits.',
    '+1.25 m pickup radius per rank',
  ],
  hearty_truffle: [
    'This broad red cap grows below ruined kitchens, where warm stones shelter its roots.',
    '+20 maximum HP and 20 healing per rank',
  ],
};

type CatalogEntry = Omit<CodexEntry, 'unlocked' | 'count'>;
const enemyNotes: Record<EnemyKind, [string, string, string, string]> = {
  chuchu: [
    'Chuchu',
    'Meadow slime',
    'A tremble passes through the jelly before each hop. Children once watched for it in puddles after rain.',
    '16 base HP · 8 contact damage',
  ],
  boko: [
    'Bokoblin',
    'Ruin scavenger',
    'A trail of chipped pots often leads to a camp. When one scout spots a traveler, its whole band rushes the trail.',
    '29 base HP · 11 contact damage',
  ],
  keese: [
    'Keese',
    'Cave flier',
    'At dusk these small wings pour from cracks in the stone. Their crooked flight carries them over fallen pillars.',
    '13 base HP · flies over obstacles',
  ],
  lizal: [
    'Lizalfos',
    'Plateau ambusher',
    'It shows its flank until the last few strides, then folds its legs beneath it and springs.',
    '49 base HP · 0.72 s lunge windup',
  ],
  stalker: [
    'Ancient Stalker',
    'Guardian scout',
    'Six feet bite into the earth as the eye follows its quarry. Once the red line holds still, step across it.',
    '22 m lock-on beam · seven-orb fan',
  ],
  warden: [
    'Ancient Warden Colossus',
    'Keeper of the plateau',
    'Beneath the last shrine, the old sentinel still hears its orders. Crack the shell and malice seeps through the command seals.',
    'Slam and spiral volley · enrages at half health',
  ],
};
const evolutionIds = Object.fromEntries(weaponIds.map((id) => [id, 'evolution_' + id])) as Record<
  WeaponId,
  string
>;
const noUnlocks: string[] = [];
Object.freeze(noUnlocks);
const catalog: CatalogEntry[] = [];
for (const id of weaponIds) {
  const [name, evolved, blessing] = relics[id];
  const [lore, statLine, evolvedLore, evolvedStats] = weaponNotes[id];
  const synergyText = `${name} V + ${blessings[blessing][0]} I unlocks ${evolved}.`;
  catalog.push(
    {
      id,
      name,
      category: 'weapons',
      subtitle: 'Ancient relic',
      iconKind: 'weapon',
      iconKey: id,
      lore,
      statLine,
      synergyText,
    },
    {
      id: evolutionIds[id],
      name: evolved,
      category: 'evolutions',
      subtitle: 'Awakened relic',
      iconKind: 'weapon',
      iconKey: id,
      isEvolution: true,
      lore: evolvedLore,
      statLine: evolvedStats,
      synergyText,
    },
  );
}
for (const id of blessingIds) {
  const [lore, statLine] = blessingNotes[id];
  const weapon = weaponIds.find((key) => relics[key][2] === id)!;
  catalog.push({
    id,
    name: blessings[id][0],
    category: 'blessings',
    subtitle: 'Shrine blessing',
    iconKind: 'blessing',
    iconKey: id,
    lore,
    statLine,
    synergyText: catalog.find((entry) => entry.id === weapon)!.synergyText,
  });
}
for (const id of Object.keys(enemyNotes) as EnemyKind[]) {
  const [name, subtitle, lore, statLine] = enemyNotes[id];
  catalog.push({
    id,
    name,
    category: 'enemies',
    subtitle,
    iconKind: 'enemy',
    iconKey: id,
    lore,
    statLine,
  });
}

function whole(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(0, Math.floor(value)))
    : 0;
}
function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function loadSave(raw?: unknown) {
  const saved = fields(raw);
  const ranks = {} as Record<MetaUpgradeId, number>;
  for (const id of upgradeIds) ranks[id] = whole(fields(saved.ranks)[id], upgrades[id].costs.length);
  const codex: Record<string, { unlocked: boolean; count: number }> = {};
  for (const { id } of catalog) {
    const entry = fields(fields(saved.codex)[id]);
    const count = whole(entry.count);
    codex[id] = { unlocked: id === 'gale_blade' || entry.unlocked === true || count > 0, count };
  }
  const runsPlayed = whole(saved.runsPlayed);
  return {
    rupees: whole(saved.rupees),
    totalRupeesEarned: whole(saved.totalRupeesEarned),
    runsPlayed,
    victories: whole(saved.victories, runsPlayed),
    bestTimeSeconds: whole(saved.bestTimeSeconds),
    bestKills: whole(saved.bestKills),
    ranks,
    codex,
  };
}

export class MetaStore {
  private storage?: Store;
  private save = loadSave();
  private readonly equipmentSeen = new Set<string>();
  private readonly shrines = new Set<string>();
  private readonly runUnlocks: string[] = [];
  private readonly tickKills = new Set<number>();
  private readonly tickBosses = new Set<string>();
  private lastElapsed = -1;
  private bosses = 0;
  private settledThrough = -1;
  private rewardPercent = 100;
  private settlement?: RunRewardSummary;

  constructor(storage?: Store) {
    let json: string | null = null;
    try {
      this.storage = storage ?? globalThis.localStorage;
      json = this.storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      this.storage = undefined;
    }
    if (json) {
      try {
        this.save = loadSave(JSON.parse(json));
      } catch {
        this.save = loadSave();
      }
    }
  }
  private persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.save));
    } catch {
      this.storage = undefined;
    }
  }
  getBonuses(): MetaBonuses {
    const r = this.save.ranks;
    return {
      bonusMaxHp: 10 * r.heart_vessel,
      damageMultiplier: 1 + 0.06 * r.ancient_edge,
      speedMultiplier: 1 + 0.04 * r.traveler_boots,
      bonusMaxStamina: 12 * r.stamina_vessel,
      staminaRegenMultiplier: 1 + 0.08 * r.stamina_vessel,
      pickupRadiusMultiplier: 1 + 0.1 * r.magnet_charm,
      rupeeMultiplier: 1 + 0.15 * r.rupee_blessing,
    };
  }
  private spent(): number {
    let total = 0;
    for (const id of upgradeIds)
      for (let i = 0; i < this.save.ranks[id]; i++) total += upgrades[id].costs[i];
    return total;
  }
  getSnapshot(): MetaSnapshot {
    const { rupees, totalRupeesEarned, runsPlayed, victories, bestTimeSeconds, bestKills } = this.save;
    const codex = catalog.map((entry) => ({ ...entry, ...this.save.codex[entry.id] }));
    return {
      rupees,
      totalRupeesEarned,
      runsPlayed,
      victories,
      bestTimeSeconds,
      bestKills,
      totalSpentRupees: this.spent(),
      bonuses: this.getBonuses(),
      codex,
      codexTotalCount: codex.length,
      codexUnlockedCount: codex.filter((entry) => entry.unlocked).length,
      upgrades: upgradeIds.map((id) => {
        const { name, tagline, costs, effect } = upgrades[id];
        const rank = this.save.ranks[id];
        const nextCost = costs[rank] ?? null;
        return {
          id,
          name,
          tagline,
          effectPerRank: effect(1),
          currentEffect: effect(rank),
          rank,
          maxRank: costs.length,
          nextCost,
          canAfford: nextCost !== null && rupees >= nextCost,
        };
      }),
    };
  }
  buyUpgrade(id: MetaUpgradeId): boolean {
    if (!Object.hasOwn(upgrades, id)) return false;
    const cost = upgrades[id].costs[this.save.ranks[id]];
    if (cost === undefined || cost > this.save.rupees) return false;
    this.save.rupees -= cost;
    this.save.ranks[id]++;
    this.persist();
    return true;
  }
  resetUpgrades(): number {
    const refund = this.spent();
    if (!refund) return 0;
    for (const id of upgradeIds) this.save.ranks[id] = 0;
    this.save.rupees = whole(this.save.rupees + refund);
    this.persist();
    return refund;
  }
  beginRun(): void {
    this.equipmentSeen.clear();
    this.shrines.clear();
    this.tickKills.clear();
    this.tickBosses.clear();
    this.runUnlocks.length = 0;
    this.lastElapsed = -1;
    this.bosses = 0;
    this.settledThrough = -1;
    this.settlement = undefined;
  }
  private discover(id: string): void {
    const entry = this.save.codex[id];
    if (!entry.unlocked) {
      entry.unlocked = true;
      this.runUnlocks.push(id);
    }
  }
  private equip(id: string): void {
    if (this.equipmentSeen.has(id)) return;
    this.equipmentSeen.add(id);
    this.discover(id);
    this.save.codex[id].count = whole(this.save.codex[id].count + 1);
  }
  private observe(snapshot: WorldSnapshot): void {
    for (const slot of snapshot.weapons) {
      this.equip(slot.id);
      if (slot.evolved) this.equip(evolutionIds[slot.id]);
    }
    for (const slot of snapshot.blessings) this.equip(slot.id);
    for (const enemy of snapshot.enemies) this.discover(enemy.kind);
    if (this.lastElapsed !== snapshot.elapsed) {
      this.tickKills.clear();
      this.tickBosses.clear();
      this.lastElapsed = snapshot.elapsed;
    }
    for (const event of snapshot.events) {
      if (event.type === 'enemy_killed' && !this.tickKills.has(event.enemyId)) {
        this.tickKills.add(event.enemyId);
        this.discover(event.enemyKind);
        const entry = this.save.codex[event.enemyKind];
        entry.count = whole(entry.count + 1);
      } else if (event.type === 'evolution_unlocked') {
        this.equip(event.weaponId);
        this.equip(evolutionIds[event.weaponId]);
      } else if (event.type === 'shrine_activated') {
        this.shrines.add(event.shrineId);
      } else if (event.type === 'boss_defeated') {
        this.discover(event.kind);
        const key = `${event.kind}/${event.x}/${event.z}`;
        if (!this.tickBosses.has(key)) {
          this.tickBosses.add(key);
          this.bosses++;
        }
      }
    }
  }
  recordRunTick(snapshot: WorldSnapshot): string[] {
    const start = this.runUnlocks.length;
    this.observe(snapshot);
    if (this.runUnlocks.length === start) return noUnlocks;
    this.persist();
    return this.runUnlocks.slice(start);
  }
  finalizeRun(snapshot: WorldSnapshot): RunRewardSummary {
    const previous = this.settlement;
    if (previous && (!snapshot.endlessMode || snapshot.elapsed <= this.settledThrough))
      return { ...previous, newCodexUnlocks: [...previous.newCodexUnlocks] };
    this.observe(snapshot);
    for (const shrine of snapshot.shrines)
      if (shrine.status === 'completed') this.shrines.add(shrine.id);
    const won = snapshot.phase === 'victory' || snapshot.endlessMode;
    const kills = whole(snapshot.player.kills);
    const seconds = whole(snapshot.elapsed);
    if (!previous) this.rewardPercent = Math.round(100 * this.getBonuses().rupeeMultiplier);
    const scaled = (amount: number) => whole(Math.round((amount * this.rewardPercent) / 100));
    const killRupees = scaled(Math.floor(kills / 4));
    const timeRupees = scaled(Math.floor(seconds / 10));
    const shrineRupees = scaled(12 * this.shrines.size);
    const bossRupees = scaled(25 * Math.max(this.bosses, won ? 1 : 0));
    const victoryBonus = won ? scaled(50) : 0;
    const rupeesEarned = whole(killRupees + timeRupees + shrineRupees + bossRupees + victoryBonus);
    const s = this.save;
    // Endless continues the victorious run. Credit only its additional earnings.
    const credit = Math.max(0, rupeesEarned - (previous?.rupeesEarned ?? 0));
    s.rupees = whole(s.rupees + credit);
    s.totalRupeesEarned = whole(s.totalRupeesEarned + credit);
    if (!previous) {
      s.runsPlayed = whole(s.runsPlayed + 1);
      if (won) s.victories = whole(s.victories + 1);
    }
    s.bestTimeSeconds = Math.max(s.bestTimeSeconds, seconds);
    s.bestKills = Math.max(s.bestKills, kills);
    this.settlement = {
      rupeesEarned,
      totalRupees: s.rupees,
      killRupees,
      timeRupees,
      shrineRupees,
      bossRupees,
      victoryBonus,
      newCodexUnlocks: [...this.runUnlocks],
    };
    this.settledThrough = snapshot.elapsed;
    this.persist();
    return { ...this.settlement, newCodexUnlocks: [...this.settlement.newCodexUnlocks] };
  }
}
