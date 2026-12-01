/**
 * WILDSONG meta-progression panels: Shrine of Blessings, Relic Codex and the
 * Rupee reward block of the run summary.
 *
 * Every function here is a pure `data -> HTML string` renderer. GameUI owns
 * the DOM, the modal state and the click routing (`data-action` attributes);
 * this module only turns `MetaSnapshot` / `RunRewardSummary` into markup.
 */
import type {
  CodexCategory,
  CodexEntry,
  MetaSnapshot,
  MetaUpgradeView,
  RunRewardSummary,
} from '../meta/types';
import type { BlessingId, EnemyKind, WeaponId } from '../types/contracts';
import { blessingIcon, enemyIcon, ICONS, metaUpgradeIcon, weaponIcon } from './icons';

export type MetaModal = 'shrine' | 'codex';

export const CODEX_TABS: readonly { id: CodexCategory; label: string; verb: string }[] = [
  { id: 'weapons', label: 'Weapons', verb: 'Drafted' },
  { id: 'evolutions', label: 'Evolutions', verb: 'Awakened' },
  { id: 'blessings', label: 'Blessings', verb: 'Received' },
  { id: 'enemies', label: 'Foes', verb: 'Felled' },
];

const LOCKED_HINTS: Record<CodexCategory, string> = {
  weapons: 'Draft this relic at a level-up to record its echo.',
  evolutions: 'Raise a relic to its peak beside its kindred blessing.',
  blessings: 'Accept this blessing at a level-up to record it.',
  enemies: 'Fell this foe upon the plateau to learn its nature.',
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatNumber(value: number): string {
  const v = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return v.toLocaleString('en-US');
}

function rankPips(rank: number, maxRank: number): string {
  const max = Math.max(1, Math.min(10, maxRank));
  let out = `<span class="ws-boon__pips" role="img" aria-label="Rank ${rank} of ${max}">`;
  for (let i = 0; i < max; i++) out += `<i class="${i < rank ? 'on' : ''}"></i>`;
  return `${out}</span>`;
}

export function codexIcon(entry: Pick<CodexEntry, 'iconKind' | 'iconKey'>): string {
  if (entry.iconKind === 'weapon') return weaponIcon(entry.iconKey as WeaponId);
  if (entry.iconKind === 'blessing') return blessingIcon(entry.iconKey as BlessingId);
  return enemyIcon(entry.iconKey as EnemyKind);
}

function panelClose(label: string): string {
  return `<button type="button" class="ws-meta__close" data-action="close-modal" aria-label="Close ${escapeHtml(label)}" title="Close (Esc)">${ICONS.close}</button>`;
}

function panelHead(id: string, title: string, sub: string, icon: string): string {
  return `<header class="ws-modal__head ws-meta__head">
    <span class="ws-meta__emblem" aria-hidden="true">${icon}</span>
    <div class="ws-rule ws-rule--small" aria-hidden="true"><span></span><i></i><span></span></div>
    <h2 id="${id}">${escapeHtml(title)}</h2>
    <p>${escapeHtml(sub)}</p>
  </header>`;
}

/* ------------------------------------------------------------------ */
/* Shrine of Blessings                                                 */
/* ------------------------------------------------------------------ */

export interface ShrineRenderOptions {
  canBuy: boolean;
  canReset: boolean;
  resetArmed: boolean;
  /** Upgrade id that was just purchased (plays the glow) and its outcome. */
  flashId: string | null;
  flashKind: 'bought' | 'denied' | null;
}

function boonCard(u: MetaUpgradeView, opts: ShrineRenderOptions): string {
  const maxed = u.rank >= u.maxRank || u.nextCost === null;
  const affordable = !maxed && u.canAfford && opts.canBuy;
  const classes = ['ws-boon'];
  if (maxed) classes.push('is-maxed');
  else if (!u.canAfford) classes.push('is-poor');
  if (u.rank > 0) classes.push('is-owned');
  if (opts.flashId === u.id && opts.flashKind === 'bought') classes.push('is-purchased');
  if (opts.flashId === u.id && opts.flashKind === 'denied') classes.push('is-denied');

  const next = maxed
    ? `<div class="ws-boon__fx-row is-max"><dt>Next</dt><dd>Fully awakened</dd></div>`
    : `<div class="ws-boon__fx-row"><dt>Per Rank</dt><dd>${escapeHtml(u.effectPerRank)}</dd></div>`;
  const current = `<div class="ws-boon__fx-row is-active"><dt>Active</dt><dd>${escapeHtml(u.rank > 0 ? u.currentEffect : 'Dormant')}</dd></div>`;

  let buy: string;
  if (maxed) {
    buy = `<span class="ws-boon__maxed">${ICONS.spark}<span>Maxed</span></span>`;
  } else {
    const cost = formatNumber(u.nextCost ?? 0);
    const label = affordable
      ? `Offer ${cost} Rupees for ${u.name} rank ${u.rank + 1}`
      : `${u.name} rank ${u.rank + 1} needs ${cost} Rupees`;
    buy = `<button type="button" class="ws-boon__buy" data-action="buy-upgrade" data-upgrade-id="${escapeHtml(u.id)}"
      aria-label="${escapeHtml(label)}"${affordable ? '' : ' disabled aria-disabled="true"'}>
      <span class="ws-boon__buy-label">${affordable ? 'Offer' : 'Need'}</span>
      <span class="ws-boon__cost">${ICONS.rupee}<b>${cost}</b></span>
    </button>`;
  }

  return `<article class="${classes.join(' ')}" data-upgrade-id="${escapeHtml(u.id)}">
  <span class="ws-boon__icon" aria-hidden="true">${metaUpgradeIcon(u.id)}</span>
  <div class="ws-boon__head">
    <h3>${escapeHtml(u.name)}</h3>
    <p>${escapeHtml(u.tagline)}</p>
  </div>
  <div class="ws-boon__rank">${rankPips(u.rank, u.maxRank)}<span>Rank ${u.rank}/${u.maxRank}</span></div>
  <dl class="ws-boon__fx">${current}${next}</dl>
  <div class="ws-boon__foot">${buy}</div>
</article>`;
}

export function renderShrinePanel(meta: MetaSnapshot | null, opts: ShrineRenderOptions): string {
  const head = panelHead('ws-shrine-title', 'Shrine of Blessings', 'Offer Rupees for boons that endure every journey', ICONS.shrine);
  if (!meta) {
    return `<div class="ws-panel ws-meta__panel ws-shrine__panel" tabindex="-1">
  ${panelClose('Shrine of Blessings')}
  ${head}
  <p class="ws-meta__empty">${ICONS.veiled}<span>The shrine slumbers. Return after your first journey.</span></p>
</div>`;
  }

  const spent = Math.max(0, meta.totalSpentRupees);
  const canReset = opts.canReset && spent > 0;
  const resetLabel = opts.resetArmed ? 'Confirm Refund' : 'Reset &amp; Refund';
  return `<div class="ws-panel ws-meta__panel ws-shrine__panel" tabindex="-1">
  ${panelClose('Shrine of Blessings')}
  ${head}
  <div class="ws-shrine__bank">
    <div class="ws-shrine__purse" role="status" aria-label="${formatNumber(meta.rupees)} Rupees available">
      <span class="ws-shrine__rupee" aria-hidden="true">${ICONS.rupee}</span>
      <span class="ws-shrine__amount"><strong>${formatNumber(meta.rupees)}</strong><small>Rupees</small></span>
    </div>
    <div class="ws-shrine__ledger">
      <span class="ws-shrine__spent">Offered <b>${formatNumber(spent)}</b></span>
      <span class="ws-shrine__earned">Lifetime <b>${formatNumber(meta.totalRupeesEarned)}</b></span>
      <button type="button" class="ws-shrine__reset${opts.resetArmed ? ' is-armed' : ''}" data-action="reset-upgrades"
        ${canReset ? '' : 'disabled aria-disabled="true"'}>${ICONS.restart}<span>${resetLabel}</span></button>
    </div>
  </div>
  <div class="ws-shrine__grid">${meta.upgrades.map((u) => boonCard(u, opts)).join('')}</div>
  <p class="ws-modal__foot">Blessings carry into every new journey · <kbd>Esc</kbd> to close</p>
</div>`;
}

/* ------------------------------------------------------------------ */
/* Relic Codex                                                         */
/* ------------------------------------------------------------------ */

function codexEntry(entry: CodexEntry, verb: string): string {
  if (!entry.unlocked) {
    const hint =
      entry.category === 'enemies' && entry.iconKey === 'warden'
        ? 'Endure until the sun sets and face what wakes beneath the plateau.'
        : LOCKED_HINTS[entry.category];
    return `<article class="ws-entry is-locked" data-codex-id="${escapeHtml(entry.id)}">
  <span class="ws-entry__icon" aria-hidden="true">${ICONS.veiled}</span>
  <div class="ws-entry__body">
    <h3>???</h3>
    <p class="ws-entry__sub">Unrecorded echo</p>
    <p class="ws-entry__hint">${escapeHtml(hint)}</p>
  </div>
</article>`;
  }
  const evo = entry.isEvolution || entry.category === 'evolutions';
  const synergy = entry.synergyText
    ? `<span class="ws-entry__badge ws-entry__badge--synergy">${ICONS.spark}<span>${escapeHtml(entry.synergyText)}</span></span>`
    : '';
  const count = `<span class="ws-entry__badge ws-entry__badge--count">${escapeHtml(verb)} <b>×${formatNumber(entry.count)}</b></span>`;
  return `<article class="ws-entry${evo ? ' is-evolution' : ''}" data-codex-id="${escapeHtml(entry.id)}">
  <span class="ws-entry__icon" aria-hidden="true">${codexIcon(entry)}</span>
  <div class="ws-entry__body">
    <h3>${escapeHtml(entry.name)}</h3>
    <p class="ws-entry__sub">${escapeHtml(entry.subtitle)}</p>
    <p class="ws-entry__lore">${escapeHtml(entry.lore)}</p>
    ${entry.statLine ? `<p class="ws-entry__stat">${escapeHtml(entry.statLine)}</p>` : ''}
    <div class="ws-entry__badges">${synergy}${count}</div>
  </div>
</article>`;
}

export function renderCodexPanel(meta: MetaSnapshot | null, tab: CodexCategory): string {
  const head = panelHead('ws-codex-title', 'Relic Codex', 'Echoes recorded upon the Sheikah slate', ICONS.codex);
  if (!meta) {
    return `<div class="ws-panel ws-meta__panel ws-codex__panel" tabindex="-1">
  ${panelClose('Relic Codex')}
  ${head}
  <p class="ws-meta__empty">${ICONS.veiled}<span>The slate is silent. Echoes appear as you journey.</span></p>
</div>`;
  }

  const total = Math.max(0, meta.codexTotalCount || meta.codex.length);
  const unlocked = Math.max(0, Math.min(total, meta.codexUnlockedCount));
  const ratio = total > 0 ? unlocked / total : 0;
  const tabs = CODEX_TABS.map((t) => {
    const entries = meta.codex.filter((e) => e.category === t.id);
    const got = entries.filter((e) => e.unlocked).length;
    const selected = t.id === tab;
    return `<button type="button" role="tab" class="ws-codex__tab${selected ? ' is-active' : ''}" id="ws-codex-tab-${t.id}"
      data-action="codex-tab" data-tab="${t.id}" aria-selected="${selected}" aria-controls="ws-codex-list" tabindex="${selected ? 0 : -1}">
      <span>${t.label}</span><small>${got}/${entries.length}</small>
    </button>`;
  }).join('');
  const active = CODEX_TABS.find((t) => t.id === tab) ?? CODEX_TABS[0];
  const list = meta.codex.filter((e) => e.category === active.id);
  const body = list.length
    ? list.map((e) => codexEntry(e, active.verb)).join('')
    : `<p class="ws-meta__empty">${ICONS.veiled}<span>No echoes of this kind are known.</span></p>`;

  return `<div class="ws-panel ws-meta__panel ws-codex__panel" tabindex="-1">
  ${panelClose('Relic Codex')}
  ${head}
  <div class="ws-codex__progress" role="progressbar" aria-label="Codex discovered" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${unlocked}">
    <div class="ws-codex__bar"><i style="transform:scaleX(${ratio.toFixed(3)})"></i></div>
    <span><b>${unlocked}</b> / ${total} Discovered</span>
  </div>
  <div class="ws-codex__tabs" role="tablist" aria-label="Codex categories">${tabs}</div>
  <div class="ws-codex__list" id="ws-codex-list" role="tabpanel" aria-labelledby="ws-codex-tab-${active.id}">${body}</div>
  <p class="ws-modal__foot"><kbd>←</kbd> <kbd>→</kbd> switch pages · <kbd>Esc</kbd> to close</p>
</div>`;
}

/* ------------------------------------------------------------------ */
/* Run summary: Rupees earned                                          */
/* ------------------------------------------------------------------ */

function humanizeId(id: string): string {
  const tail = id.includes(':') ? id.slice(id.lastIndexOf(':') + 1) : id;
  return tail
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

export function renderRunReward(reward: RunRewardSummary, meta: MetaSnapshot | null): string {
  const parts: [string, number][] = [
    ['Foes', reward.killRupees],
    ['Time', reward.timeRupees],
    ['Shrines', reward.shrineRupees],
    ['Bosses', reward.bossRupees],
    ['Victory', reward.victoryBonus],
  ];
  const chips = parts
    .filter(([, v]) => Number.isFinite(v) && v > 0)
    .map(([label, v]) => `<li class="ws-reward__chip${label === 'Victory' ? ' is-victory' : ''}"><span>${label}</span><b>+${formatNumber(v)}</b></li>`)
    .join('');

  const unlocks = (reward.newCodexUnlocks ?? [])
    .map((id) => {
      const entry = meta?.codex.find((e) => e.id === id);
      const name = entry?.name ?? humanizeId(id);
      const icon = entry ? codexIcon(entry) : ICONS.codex;
      return `<li class="ws-reward__unlock"><span class="ws-reward__unlock-icon" aria-hidden="true">${icon}</span><span>${escapeHtml(name)}</span></li>`;
    })
    .join('');

  const earned = Math.max(0, reward.rupeesEarned);
  return `<section class="ws-reward" aria-label="Rupees earned this run">
  <div class="ws-reward__head">
    <span class="ws-reward__rupee" aria-hidden="true">${ICONS.rupee}</span>
    <div class="ws-reward__sum">
      <small>Rupees Earned</small>
      <strong>+${formatNumber(earned)}</strong>
    </div>
    <div class="ws-reward__bank">
      <small>Bank</small>
      <span>${ICONS.rupee}<b>${formatNumber(reward.totalRupees)}</b></span>
    </div>
  </div>
  ${chips ? `<ul class="ws-reward__chips">${chips}</ul>` : `<p class="ws-reward__none">The plateau offered no Rupees this time.</p>`}
  ${
    unlocks
      ? `<div class="ws-reward__codex"><h4>${ICONS.codex}<span>New Codex Echoes</span></h4><ul>${unlocks}</ul></div>`
      : ''
  }
</section>`;
}
