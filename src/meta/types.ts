import type { BlessingId, EnemyKind, WeaponId } from '../types/contracts.js';

export type MetaUpgradeId =
  | 'heart_vessel'
  | 'ancient_edge'
  | 'traveler_boots'
  | 'stamina_vessel'
  | 'magnet_charm'
  | 'rupee_blessing';

export interface MetaBonuses {
  bonusMaxHp: number;
  damageMultiplier: number;
  speedMultiplier: number;
  bonusMaxStamina: number;
  staminaRegenMultiplier: number;
  pickupRadiusMultiplier: number;
  rupeeMultiplier: number;
}

export const ZERO_META_BONUSES: Readonly<MetaBonuses> = Object.freeze({
  bonusMaxHp: 0,
  damageMultiplier: 1,
  speedMultiplier: 1,
  bonusMaxStamina: 0,
  staminaRegenMultiplier: 1,
  pickupRadiusMultiplier: 1,
  rupeeMultiplier: 1,
});

export interface MetaUpgradeView {
  id: MetaUpgradeId;
  name: string;
  tagline: string;
  effectPerRank: string;
  currentEffect: string;
  rank: number;
  maxRank: number;
  nextCost: number | null;
  canAfford: boolean;
}

export type CodexCategory = 'weapons' | 'evolutions' | 'blessings' | 'enemies';

export interface CodexEntry {
  id: string;
  category: CodexCategory;
  name: string;
  subtitle: string;
  lore: string;
  statLine: string;
  iconKind: 'weapon' | 'blessing' | 'enemy';
  iconKey: WeaponId | BlessingId | EnemyKind;
  isEvolution?: boolean;
  synergyText?: string;
  unlocked: boolean;
  count: number;
}

export interface MetaSnapshot {
  rupees: number;
  totalRupeesEarned: number;
  runsPlayed: number;
  victories: number;
  bestTimeSeconds: number;
  bestKills: number;
  upgrades: MetaUpgradeView[];
  bonuses: MetaBonuses;
  codex: CodexEntry[];
  codexUnlockedCount: number;
  codexTotalCount: number;
  totalSpentRupees: number;
}

export interface RunRewardSummary {
  rupeesEarned: number;
  totalRupees: number;
  killRupees: number;
  timeRupees: number;
  shrineRupees: number;
  bossRupees: number;
  victoryBonus: number;
  newCodexUnlocks: string[];
}
