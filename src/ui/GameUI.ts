import type { MobileEnvState } from '../core/MobilePwa';
import type { GraphicsQuality } from '../core/PostPipeline';
export type { MobileEnvState };
/**
 * WILDSONG: Echoes of the Ruins — DOM HUD & menu layer.
 *
 * Mounts inside a single overlay container (e.g. `<div id="ui-root">`) and is
 * driven entirely by `update(snapshot)` every frame. All DOM writes are
 * diffed against cached values so a 60 fps update loop stays allocation-light.
 */
import '../styles/botw-ui.css';
import type {
  BlessingSlotState,
  GamePhase,
  UpgradeChoice,
  WeaponSlotState,
  WorldSnapshot,
} from '../types/contracts';
import type { CodexCategory, MetaSnapshot, MetaUpgradeId, RunRewardSummary } from '../meta/types';
import { blessingIcon, heartIcon, ICONS, weaponIcon, type HeartFill } from './icons';
import {
  CODEX_TABS,
  formatNumber,
  renderCodexPanel,
  renderRunReward,
  renderShrinePanel,
  type MetaModal,
} from './MetaPanels';

export interface GameUICallbacks {
  onStartRun: () => void;
  onRestartRun: () => void;
  onChooseUpgrade: (choiceId: string) => void;
  onTogglePause: () => void;
  onToggleQuality: () => void;
  onContinueEndless: () => void;
  /** Toggles audio and returns the new muted state. */
  onToggleMute: () => boolean;
  onOpenHeroShowcase?: () => void;
  /** Optional hook so the host can route UI chimes to the SoundEngine. */
  onUiSound?: (kind: 'hover' | 'click' | 'confirm') => void;
  /** Shrine of Blessings purchase; returns true when the Rupees were spent. */
  onBuyMetaUpgrade?: (id: MetaUpgradeId) => boolean;
  /** Refunds every Rupee offered at the Shrine of Blessings. */
  onResetMetaUpgrades?: () => void;
  /** Fires the deferred `beforeinstallprompt` (Android / desktop Chromium). iOS Safari opens the local guide instead. */
  onRequestInstall?: () => void;
  /** Enters / leaves document fullscreen (host owns the Fullscreen API call). */
  onToggleFullscreen?: () => void;
  /** Player asked to stop seeing install nudges (persist `installDismissed`). */
  onDismissInstall?: () => void;
  /** Player dismissed the portrait rotate pill / mid-run rotate gate ("Continue in Portrait"). */
  onDismissRotatePrompt?: () => void;
}

const DEFAULT_MOBILE_STATE: MobileEnvState = {
  isMobile: false,
  isTouch: false,
  isPortrait: false,
  isLandscape: true,
  isStandalone: false,
  isFullscreen: false,
  canInstallPrompt: false,
  isIosSafari: false,
  canFullscreen: false,
  installDismissed: false,
  rotatePromptDismissed: false,
  rotatedMidRun: false,
};

/**
 * Best-effort snapshot of the device environment. GameUI seeds itself with this so
 * touch controls / orientation styling are right before the host's first
 * `setMobileState`; the host may reuse it and layer on what only it knows
 * (`canInstallPrompt` from `beforeinstallprompt`, persisted dismissals, `rotatedMidRun`).
 */
export function detectMobileEnvState(): MobileEnvState {
  if (typeof window === 'undefined' || typeof document === 'undefined') return { ...DEFAULT_MOBILE_STATE };
  const mm = (query: string): boolean => typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const nav = navigator as Navigator & { standalone?: boolean };
  const ua = nav.userAgent || '';
  const touchPoints = nav.maxTouchPoints || 0;
  const isTouch = mm('(pointer: coarse)') || (touchPoints > 0 && mm('(hover: none)'));
  const isIos = /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && touchPoints > 1);
  const shortSide = Math.min(window.innerWidth, window.innerHeight);
  const isMobile = isTouch && (shortSide <= 600 || /Android.+Mobile|iPhone|iPod/i.test(ua));
  const isPortrait = window.innerHeight > window.innerWidth;
  const isStandalone = mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)') || nav.standalone === true;
  const doc = document as Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null };
  return {
    isMobile,
    isTouch,
    isPortrait,
    isLandscape: !isPortrait,
    isStandalone,
    isFullscreen: !!(document.fullscreenElement || doc.webkitFullscreenElement),
    canInstallPrompt: false,
    isIosSafari: isIos && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua),
    canFullscreen: !!(document.fullscreenEnabled || doc.webkitFullscreenEnabled),
    installDismissed: false,
    rotatePromptDismissed: false,
    rotatedMidRun: false,
  };
}

/** Actions that stay live while the install guide or the rotate gate covers the screen. */
const DEVICE_ACTIONS: ReadonlySet<string> = new Set(['install-app', 'fullscreen', 'dismiss-install', 'dismiss-rotate']);

const HP_PER_HEART = 20;
const END_SCREEN_ARM_MS = 750;
const LEVELUP_ARM_MS = 280;
const STAMINA_EXHAUSTED_RATIO = 0.25;
const STAMINA_RADIUS = 17;
/** Matches GameplayEngine's dash gate (`p.stamina >= 35`). */
const DASH_STAMINA_COST = 35;
const PURCHASE_FLASH_MS = 900;
const RESET_ARM_MS = 3200;

/** Phases from which each meta modal may be opened (and stays open). */
const MODAL_PHASES: Record<MetaModal, ReadonlySet<GamePhase>> = {
  shrine: new Set<GamePhase>(['title', 'victory', 'gameover']),
  codex: new Set<GamePhase>(['title', 'paused', 'victory', 'gameover']),
};

/** Actions that stay live while a Shrine/Codex modal covers the screen. */
const MODAL_ACTIONS: ReadonlySet<string> = new Set(['close-modal', 'codex-tab', 'buy-upgrade', 'reset-upgrades']);

const HUD_PHASES: ReadonlySet<GamePhase> = new Set<GamePhase>(['playing', 'levelup', 'paused']);

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  html?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}

function q<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T & Element>(selector);
  if (!found) throw new Error(`[GameUI] missing element ${selector}`);
  return found;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function formatCompact(value: number): string {
  const v = Math.max(0, Math.round(value));
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return `${v}`;
}

function pips(level: number, maxLevel: number, className: string): string {
  const max = Math.max(1, Math.min(10, maxLevel));
  let out = `<span class="${className}" aria-hidden="true">`;
  for (let i = 0; i < max; i++) out += `<i class="${i < level ? 'on' : ''}"></i>`;
  return `${out}</span>`;
}

function choiceIcon(choice: UpgradeChoice): string {
  if (choice.kind === 'heal') return ICONS.heartFull;
  if (choice.weaponId) return weaponIcon(choice.weaponId);
  if (choice.blessingId) return blessingIcon(choice.blessingId);
  return ICONS.spark;
}

function choiceKindLabel(choice: UpgradeChoice): string {
  switch (choice.kind) {
    case 'weapon':
      return 'Relic Weapon';
    case 'blessing':
      return 'Blessing';
    case 'evolution':
      return 'Relic Evolution';
    case 'heal':
      return 'Restoration';
    default:
      return 'Relic';
  }
}

/** Relics and blessings both cap at rank 5 today; prefer the live slot's cap when owned. */
const DEFAULT_MAX_LEVEL = 5;

function choiceMaxLevel(choice: UpgradeChoice, s: WorldSnapshot): number {
  if (choice.weaponId) return s.weapons.find((w) => w.id === choice.weaponId)?.maxLevel ?? DEFAULT_MAX_LEVEL;
  if (choice.blessingId) return s.blessings.find((b) => b.id === choice.blessingId)?.maxLevel ?? DEFAULT_MAX_LEVEL;
  return DEFAULT_MAX_LEVEL;
}

function bannerTone(text: string): 'danger' | 'shrine' | 'triumph' | 'neutral' {
  const t = text.toLowerCase();
  if (/(awaken|descend|warden|stalker|beware|danger|approach|boss)/.test(t)) return 'danger';
  if (/(shrine|purif|rune|ancient light)/.test(t)) return 'shrine';
  if (/(evolv|victory|defeat|vanquish|level|blessing|chest)/.test(t)) return 'triumph';
  return 'neutral';
}

export class GameUI {
  private readonly callbacks: GameUICallbacks;
  private readonly root: HTMLDivElement;

  // Cached element refs
  private readonly heartsEl: HTMLElement;
  private readonly staminaEl: HTMLElement;
  private readonly staminaArc: SVGCircleElement;
  private readonly levelValueEl: HTMLElement;
  private readonly timeEl: HTMLElement;
  private readonly waveEl: HTMLElement;
  private readonly bossEl: HTMLElement;
  private readonly bossNameEl: HTMLElement;
  private readonly bossFillEl: HTMLElement;
  private readonly bossLagEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly bannerTextEl: HTMLElement;
  private readonly killsEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly xpEl: HTMLElement;
  private readonly xpFillEl: HTMLElement;
  private readonly xpLabelEl: HTMLElement;
  private readonly dockWeaponsEl: HTMLElement;
  private readonly dockBlessingsEl: HTMLElement;
  private readonly levelupSubEl: HTMLElement;
  private readonly cardsEl: HTMLElement;
  private readonly pauseQualityBtn: HTMLButtonElement;
  private readonly pauseAudioBtn: HTMLButtonElement;
  private readonly endEl: HTMLElement;
  private readonly shrineEl: HTMLElement;
  private readonly codexEl: HTMLElement;
  private readonly titleRupeeEl: HTMLElement;
  private readonly titleCodexEl: HTMLElement;
  private readonly dashButtonEl: HTMLElement | null;

  // State caches
  private phase: GamePhase | null = null;
  private phaseEnteredAt = 0;
  private hidden = false;
  private muted = false;
  private disposed = false;

  private previousHp = -1;
  private previousMaxHp = -1;
  private previousMaxStamina = -1;
  private previousDashing = false;
  private heartCount = -1;
  private ariaHp = -1;
  private ariaMaxHp = -1;
  private heartUnits: number[] = [];
  private heartsLow = false;
  private lastStamina = -1;
  private staminaState = '';
  private staminaDash = '';
  private lastLevelValue = -1;
  private levelIncreased = false;
  private lastKillsValue = -1;
  private lastXpRatio = -1;
  private lastXpGainAt = 0;
  private lastXpFlashAt = -1000;
  private lastShrineRupees = -1;
  private clockSecond = -1;
  private waveNumber = -1;
  private waveLabel = '';
  private endless = false;
  private bossVisible = false;
  private bossName = '';
  private bossRatio = 1;
  private bossLag = 1;
  private bossLagHold = 0;
  private bossFillText = '';
  private bossLagText = '';
  private bannerShown: string | null = null;
  private bannerShownAtElapsed = -10;
  private lastBannerTimer = 0;
  private killsText = '';
  private xpText = '';
  private xpValue = -1;
  private xpTarget = -1;
  private resetDock = true;
  private weaponSlots: WeaponSlotState[] = [];
  private blessingSlots: BlessingSlotState[] = [];
  private bannerVisible = false;
  private readonly restarts = new Map<HTMLElement, Map<string, number>>();
  private cooldownEls: HTMLElement[] = [];
  private cooldownCache: number[] = [];
  private choicesLevel = -1;
  private choices: UpgradeChoice[] = [];
  private choiceLocked = false;
  private endSig = '';
  private lastFrameTime = 0;
  private lastElapsed = 0;
  private lastHoverSound = 0;

  // Meta progression (Shrine of Blessings / Relic Codex / run reward)
  private meta: MetaSnapshot | null = null;
  private runReward: RunRewardSummary | null = null;
  private modal: MetaModal | null = null;
  private codexTab: CodexCategory = 'weapons';
  private titleMetaSig = '';
  private purchaseFlash: { id: string; kind: 'bought' | 'denied'; at: number } | null = null;
  private resetArmedUntil = 0;
  private resetTimer: number | null = null;
  private endArmTimer: number | null = null;
  private bossKills = new Set<string>();
  private dashReady = '';
  private dashFill = '';

  // Mobile / PWA environment
  private mobile: MobileEnvState = { ...DEFAULT_MOBILE_STATE };
  private mobileSig = '';
  private installOpen = false;
  private readonly advisoryEl: HTMLElement;
  private readonly advisoryActionEl: HTMLButtonElement;
  private readonly titleInstallEl: HTMLButtonElement;
  private readonly titleInstallSepEl: HTMLElement;
  private readonly hudFullscreenBtn: HTMLButtonElement;
  private readonly rotatePillEl: HTMLElement;
  private readonly gateEl: HTMLElement;
  private readonly gateInstallEl: HTMLButtonElement;
  private readonly installEl: HTMLElement;
  private readonly pauseFullscreenBtn: HTMLButtonElement;
  private readonly pauseInstallBtn: HTMLButtonElement;

  constructor(container: HTMLElement, callbacks: GameUICallbacks) {
    this.callbacks = callbacks;
    this.root = el('div', 'ws-ui');
    this.root.dataset.phase = 'title';
    this.root.innerHTML = this.template();
    container.appendChild(this.root);

    this.heartsEl = q(this.root, '.ws-hearts');
    this.staminaEl = q(this.root, '.ws-stamina');
    this.staminaArc = q<SVGCircleElement>(this.root, '.ws-stamina__arc');
    this.levelValueEl = q(this.root, '.ws-level strong');
    this.timeEl = q(this.root, '.ws-clock__time');
    this.waveEl = q(this.root, '.ws-clock__wave');
    this.bossEl = q(this.root, '.ws-boss');
    this.bossNameEl = q(this.root, '.ws-boss__name');
    this.bossFillEl = q(this.root, '.ws-boss__fill');
    this.bossLagEl = q(this.root, '.ws-boss__lag');
    this.bannerEl = q(this.root, '.ws-banner');
    this.bannerTextEl = q(this.root, '.ws-banner__text');
    this.killsEl = q(this.root, '.ws-kills strong');
    this.muteBtn = q<HTMLButtonElement>(this.root, '[data-action="mute"]');
    this.xpEl = q(this.root, '.ws-xp');
    this.xpFillEl = q(this.root, '.ws-xp__fill');
    this.xpLabelEl = q(this.root, '.ws-xp__label');
    this.dockWeaponsEl = q(this.root, '.ws-dock__weapons');
    this.dockBlessingsEl = q(this.root, '.ws-dock__blessings');
    this.levelupSubEl = q(this.root, '.ws-levelup__sub');
    this.cardsEl = q(this.root, '.ws-cards');
    this.pauseQualityBtn = q<HTMLButtonElement>(this.root, '[data-action="quality"]');
    this.pauseAudioBtn = q<HTMLButtonElement>(this.root, '[data-action="pause-mute"]');
    this.endEl = q(this.root, '.ws-end');
    this.shrineEl = q(this.root, '.ws-shrine');
    this.codexEl = q(this.root, '.ws-codex');
    this.titleRupeeEl = q(this.root, '.ws-title__meta [data-badge="rupees"]');
    this.titleCodexEl = q(this.root, '.ws-title__meta [data-badge="codex"]');
    this.dashButtonEl = document.getElementById('dash-button');
    this.advisoryEl = q(this.root, '.ws-mobile-advisory');
    this.advisoryActionEl = q<HTMLButtonElement>(this.root, '.ws-mobile-advisory__action');
    this.titleInstallEl = q<HTMLButtonElement>(this.root, '.ws-title__link--device');
    this.titleInstallSepEl = q(this.root, '.ws-title__sep--device');
    this.hudFullscreenBtn = q<HTMLButtonElement>(this.root, '.ws-hud__tr [data-action="fullscreen"]');
    this.rotatePillEl = q(this.root, '.ws-rotate-pill');
    this.gateEl = q(this.root, '.ws-rotate-gate');
    this.gateInstallEl = q<HTMLButtonElement>(this.root, '.ws-rotate-gate__install');
    this.installEl = q(this.root, '.ws-install-modal');
    this.pauseFullscreenBtn = q<HTMLButtonElement>(this.root, '.ws-pause__settings [data-action="fullscreen"]');
    this.pauseInstallBtn = q<HTMLButtonElement>(this.root, '.ws-pause__settings [data-action="install-app"]');

    this.mobile = detectMobileEnvState();

    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('pointerover', this.onPointerOver);
    window.addEventListener('keydown', this.onKeyDown);

    document.body.dataset.wsUi = 'mounted';
    this.applyPhase('title');
    this.setMuted(false);
    this.renderTitleMeta();
    this.renderMobile();
  }

  /* ---------------------------------------------------------------- */
  /* Public API                                                        */
  /* ---------------------------------------------------------------- */

  update(snapshot: WorldSnapshot): void {
    if (this.disposed) return;
    const now = performance.now();
    const dt = this.lastFrameTime ? Math.min(0.1, (now - this.lastFrameTime) / 1000) : 0;
    this.lastFrameTime = now;

    if (snapshot.phase !== this.phase) this.applyPhase(snapshot.phase);
    // A fresh run (restart from pause, etc.) rewinds the clock: clear transient HUD state.
    if (snapshot.elapsed + 0.5 < this.lastElapsed) this.resetHudCaches();
    this.lastElapsed = snapshot.elapsed;

    if (snapshot.events.length) this.trackBossKills(snapshot);

    if (HUD_PHASES.has(snapshot.phase)) {
      this.updateVitals(snapshot);
      this.updateClock(snapshot);
      this.updateBoss(snapshot, dt);
      this.updateBanner(snapshot.bannerText, snapshot.elapsed, snapshot.bannerTimer);
      this.updateCounters(snapshot);
      this.updateDock(snapshot.weapons, snapshot.blessings);
    } else if (this.bannerShown !== null) {
      this.updateBanner(null, snapshot.elapsed, 0);
    }

    if (snapshot.phase === 'levelup') this.updateLevelUp(snapshot);
    if (snapshot.phase === 'victory' || snapshot.phase === 'gameover') this.updateEndScreen(snapshot);
  }

  setQuality(quality: GraphicsQuality): void {
    this.pauseQualityBtn.textContent = quality === 'high' ? 'Graphics: High' : 'Graphics: Low';
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.muteBtn.innerHTML = muted ? ICONS.audioOff : ICONS.audioOn;
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    this.muteBtn.setAttribute('aria-label', muted ? 'Unmute audio' : 'Mute audio');
    this.muteBtn.title = muted ? 'Unmute (M)' : 'Mute (M)';
    this.muteBtn.classList.toggle('is-muted', muted);
    this.pauseAudioBtn.innerHTML = `${muted ? ICONS.audioOff : ICONS.audioOn}<span>${muted ? 'Audio: Off' : 'Audio: On'}</span>`;
  }

  isMuted(): boolean {
    return this.muted;
  }

  /** Latest persistent progression state (Rupees, Shrine ranks, Codex). */
  setMetaSnapshot(meta: MetaSnapshot): void {
    if (this.disposed) return;
    this.meta = meta;
    this.renderTitleMeta();
    if (this.modal === 'shrine') this.renderShrine();
    else if (this.modal === 'codex') this.renderCodex();
  }

  /** Rupees earned by the run that just ended (null clears the summary block). */
  setRunReward(reward: RunRewardSummary | null): void {
    if (this.disposed) return;
    this.runReward = reward;
  }

  openModal(modal: 'shrine' | 'codex' | null): void {
    if (this.disposed) return;
    if (modal === this.modal) {
      if (modal) this.focusModal();
      return;
    }
    this.disarmReset();
    if (modal && this.installOpen) this.closeInstallGuide();
    this.modal = modal;
    this.syncModalAttrs();
    if (modal) {
      if (modal === 'shrine') this.renderShrine();
      else this.renderCodex();
      this.focusModal();
    } else {
      this.purchaseFlash = null;
      const active = document.activeElement;
      if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
    }
  }

  /** True while any overlay owns input: Shrine/Codex, the iOS install guide or the mid-run rotate gate. */
  isModalOpen(): boolean {
    return this.modal !== null || this.installOpen || this.isRotateGateOpen();
  }

  /**
   * Pushes the device environment (orientation, standalone/fullscreen, install
   * capability, dismissals). Cheap to call every resize: diffed by signature.
   */
  setMobileState(state: MobileEnvState): void {
    if (this.disposed) return;
    this.mobile = { ...state };
    this.renderMobile();
  }

  /** Opens the "Add to Home Screen" visual guide (iOS Safari has no install prompt). */
  openInstallGuide(): void {
    if (this.disposed || this.installOpen) return;
    if (this.modal) this.openModal(null);
    this.installOpen = true;
    this.syncModalAttrs();
    const panel = this.installEl.querySelector<HTMLElement>('.ws-install-modal__panel');
    try {
      panel?.focus({ preventScroll: true });
    } catch {
      panel?.focus();
    }
  }

  closeInstallGuide(): void {
    if (!this.installOpen) return;
    this.installOpen = false;
    this.syncModalAttrs();
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.installEl.contains(active)) active.blur();
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.root.classList.toggle('is-hidden', hidden);
    if (hidden) document.body.dataset.wsUiHidden = 'true';
    else delete document.body.dataset.wsUiHidden;
    this.syncModalAttrs();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entries of this.restarts.values()) {
      for (const frame of entries.values()) cancelAnimationFrame(frame);
    }
    this.restarts.clear();
    this.root.removeEventListener('click', this.onClick);
    this.root.removeEventListener('pointerover', this.onPointerOver);
    window.removeEventListener('keydown', this.onKeyDown);
    if (this.resetTimer !== null) window.clearTimeout(this.resetTimer);
    if (this.endArmTimer !== null) window.clearTimeout(this.endArmTimer);
    if (this.dashButtonEl) {
      delete this.dashButtonEl.dataset.staminaReady;
      this.dashButtonEl.style.removeProperty('--ws-stamina');
    }
    this.root.remove();
    delete document.body.dataset.wsUi;
    delete document.body.dataset.wsPhase;
    delete document.body.dataset.wsUiHidden;
    delete document.body.dataset.wsModal;
    // Device attributes (data-ws-mobile/touch/orientation/standalone/fullscreen) describe the
    // device, not this UI instance, so they stay for the next mount (Hero Studio round-trips).
  }

  /* ---------------------------------------------------------------- */
  /* Template                                                          */
  /* ---------------------------------------------------------------- */

  private template(): string {
    const circumference = 2 * Math.PI * STAMINA_RADIUS;
    return `
<section class="ws-screen ws-title" aria-label="Title screen">
  <div class="ws-title__veil" aria-hidden="true"></div>
  <header class="ws-title__head">
    <div class="ws-title__crest">${ICONS.crest}</div>
    <h1 class="ws-title__name">WILDSONG</h1>
    <div class="ws-rule" aria-hidden="true"><span></span><i></i><span></span></div>
    <p class="ws-title__subtitle">Echoes of the Ruins</p>
  </header>
  <aside class="ws-mobile-advisory" aria-label="Best played in landscape" hidden>
    <span class="ws-mobile-advisory__corners" aria-hidden="true"></span>
    <span class="ws-mobile-advisory__icon" aria-hidden="true">${ICONS.rotatePhone}</span>
    <span class="ws-mobile-advisory__text">
      <strong class="ws-mobile-advisory__title">Rotate for Full Wilds</strong>
      <span class="ws-mobile-advisory__sub">Landscape gives wider arena sightlines &amp; dual-thumb control</span>
    </span>
    <button type="button" class="ws-mobile-advisory__action" data-action="install-app" hidden></button>
  </aside>
  <div class="ws-title__actions">
    <button type="button" class="ws-btn ws-btn--primary ws-btn--crest" data-action="start">
      <span>Begin Journey</span><kbd>Enter</kbd>
    </button>
    <nav class="ws-title__meta" aria-label="Journey menu">
      <button type="button" class="ws-title__link" data-action="open-shrine" aria-label="Shrine of Blessings" title="Shrine of Blessings">
        <span class="ws-btn__glyph">${ICONS.shrine}</span><span class="ws-title__link-label">Shrine</span>
        <span class="ws-pill ws-pill--rupee" data-badge="rupees" hidden></span>
      </button>
      <i class="ws-title__sep" aria-hidden="true"></i>
      <button type="button" class="ws-title__link" data-action="open-codex" aria-label="Relic Codex" title="Relic Codex">
        <span class="ws-btn__glyph">${ICONS.codex}</span><span class="ws-title__link-label">Codex</span>
        <span class="ws-pill ws-pill--codex" data-badge="codex" hidden></span>
      </button>
      <i class="ws-title__sep" aria-hidden="true"></i>
      <button type="button" class="ws-title__link" data-action="showcase" aria-label="Hero Animation Studio" title="Hero Animation Studio">
        <span class="ws-btn__glyph">${ICONS.studio}</span><span class="ws-title__link-label">Hero Studio</span>
      </button>
      <i class="ws-title__sep ws-title__sep--device" aria-hidden="true" hidden></i>
      <button type="button" class="ws-title__link ws-title__link--device" data-action="install-app" hidden></button>
    </nav>
  </div>
  <footer class="ws-title__hints">
    <span class="ws-hint"><kbd>WASD</kbd><b>/</b><kbd>Arrows</kbd> Move</span>
    <span class="ws-hint-dot" aria-hidden="true">·</span>
    <span class="ws-hint"><kbd>Space</kbd><b>/</b><kbd>Shift</kbd> Wind-Dash</span>
    <span class="ws-hint-dot" aria-hidden="true">·</span>
    <span class="ws-hint">${ICONS.spark}Auto-Cast Relics</span>
  </footer>
</section>

<div class="ws-hud" aria-label="Adventure status">
  <div class="ws-hud__top">
    <div class="ws-hud__tl">
      <div class="ws-stamina" role="img" aria-label="Stamina">
        <svg viewBox="0 0 44 44" aria-hidden="true" focusable="false">
          <circle class="ws-stamina__track" cx="22" cy="22" r="${STAMINA_RADIUS}"/>
          <circle class="ws-stamina__arc" cx="22" cy="22" r="${STAMINA_RADIUS}"
            stroke-dasharray="${circumference.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="0"/>
        </svg>
        <span class="ws-stamina__icon">${ICONS.dash}</span>
      </div>
      <div class="ws-vitals">
        <div class="ws-hearts" role="img" aria-label="Hearts"></div>
        <div class="ws-level"><span>LV</span><strong>1</strong></div>
      </div>
    </div>
    <div class="ws-hud__tc">
      <div class="ws-clock">
        <span class="ws-clock__time">00:00</span>
        <span class="ws-clock__wave">Wave 1</span>
      </div>
      <div class="ws-boss" hidden>
        <div class="ws-boss__name"></div>
        <div class="ws-boss__bar" role="img" aria-label="Boss vitality">
          <div class="ws-boss__lag"></div>
          <div class="ws-boss__fill"></div>
          <i class="ws-boss__cap ws-boss__cap--l"></i><i class="ws-boss__cap ws-boss__cap--r"></i>
        </div>
      </div>
      <div class="ws-banner" aria-live="polite"><span class="ws-banner__text"></span></div>
      <div class="ws-rotate-pill" role="status" hidden>
        <span class="ws-rotate-pill__icon" aria-hidden="true">${ICONS.rotatePhone}</span>
        <span class="ws-rotate-pill__text">Rotate phone to landscape</span>
        <button type="button" class="ws-rotate-pill__close" data-action="dismiss-rotate" aria-label="Dismiss rotate hint" title="Dismiss">${ICONS.close}</button>
      </div>
    </div>
    <div class="ws-hud__tr">
      <div class="ws-kills" title="Foes vanquished">${ICONS.swords}<strong>0</strong></div>
      <button type="button" class="ws-icon-btn ws-icon-btn--fullscreen" data-action="fullscreen" aria-label="Enter fullscreen" title="Fullscreen" hidden>${ICONS.fullscreenEnter}</button>
      <button type="button" class="ws-icon-btn" data-action="mute" aria-label="Mute audio"></button>
      <button type="button" class="ws-icon-btn" data-action="pause" aria-label="Pause" title="Pause (Esc / P)">${ICONS.pause}</button>
    </div>
  </div>
  <div class="ws-hud__bottom">
    <div class="ws-xp" role="progressbar" aria-label="Spirit experience" aria-valuemin="0" aria-valuemax="100">
      <div class="ws-xp__fill"></div>
      <div class="ws-xp__flash" aria-hidden="true"></div>
      <span class="ws-xp__label"></span>
    </div>
    <div class="ws-dock">
      <div class="ws-dock__weapons"></div>
      <div class="ws-dock__blessings"></div>
    </div>
  </div>
</div>

<section class="ws-screen ws-modal ws-levelup" role="dialog" aria-modal="true" aria-labelledby="ws-levelup-title">
  <div class="ws-panel ws-levelup__panel">
    <header class="ws-modal__head">
      <div class="ws-rule ws-rule--small" aria-hidden="true"><span></span><i></i><span></span></div>
      <h2 id="ws-levelup-title">Blessing of the Wilds</h2>
      <p class="ws-levelup__sub">Choose a relic</p>
    </header>
    <div class="ws-cards"></div>
    <p class="ws-modal__foot ws-levelup__foot">
      <span class="ws-foot--keys">Press <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> or click a relic</span>
      <span class="ws-foot--touch">Tap a relic to claim it</span>
    </p>
  </div>
</section>

<section class="ws-screen ws-modal ws-pause" role="dialog" aria-modal="true" aria-labelledby="ws-pause-title">
  <div class="ws-panel ws-pause__panel">
    <header class="ws-modal__head">
      <div class="ws-rule ws-rule--small" aria-hidden="true"><span></span><i></i><span></span></div>
      <h2 id="ws-pause-title">Respite</h2>
      <p>The wind holds its breath</p>
    </header>
    <div class="ws-pause__actions">
      <button type="button" class="ws-btn ws-btn--primary" data-action="resume">${ICONS.play}<span>Resume</span><kbd>Esc</kbd></button>
      <button type="button" class="ws-btn ws-btn--ghost" data-action="restart">${ICONS.restart}<span>Restart Journey</span></button>
      <button type="button" class="ws-btn ws-btn--ghost" data-action="open-codex">${ICONS.codex}<span>Relic Codex</span></button>
      <div class="ws-pause__settings">
        <button type="button" class="ws-btn ws-btn--ghost" data-action="pause-mute"></button>
        <button type="button" class="ws-btn ws-btn--ghost" data-action="quality">Graphics: High</button>
        <button type="button" class="ws-btn ws-btn--ghost ws-pause__device" data-action="fullscreen" hidden></button>
        <button type="button" class="ws-btn ws-btn--ghost ws-pause__device" data-action="install-app" hidden></button>
      </div>
    </div>
    <div class="ws-legend">
      <h3>Controls</h3>
      <dl>
        <dt><kbd>WASD</kbd> <kbd>Arrows</kbd></dt><dd>Move &amp; weave</dd>
        <dt><kbd>Space</kbd> <kbd>Shift</kbd></dt><dd>Wind-Dash (stamina)</dd>
        <dt><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd></dt><dd>Claim a relic</dd>
        <dt><kbd>Esc</kbd> <kbd>P</kbd></dt><dd>Pause / resume</dd>
        <dt><kbd>M</kbd></dt><dd>Toggle audio</dd>
      </dl>
    </div>
  </div>
</section>

<section class="ws-screen ws-modal ws-end" role="dialog" aria-modal="true" aria-labelledby="ws-end-title"></section>

<section class="ws-screen ws-modal ws-meta ws-shrine" role="dialog" aria-modal="true" aria-labelledby="ws-shrine-title"></section>
<section class="ws-screen ws-modal ws-meta ws-codex" role="dialog" aria-modal="true" aria-labelledby="ws-codex-title"></section>

<section class="ws-screen ws-rotate-gate" role="dialog" aria-modal="true" aria-labelledby="ws-rotate-gate-title" data-ws-modal="rotate">
  <div class="ws-rotate-gate__inner">
    <span class="ws-rotate-gate__emblem" aria-hidden="true"><i class="ws-rotate-gate__halo"></i>${ICONS.rotatePhone}</span>
    <div class="ws-rule ws-rule--small" aria-hidden="true"><span></span><i></i><span></span></div>
    <h2 id="ws-rotate-gate-title" class="ws-rotate-gate__title">Rotate Back to Landscape</h2>
    <p class="ws-rotate-gate__sub">Run paused so you stay safe while turning your phone</p>
    <div class="ws-rotate-gate__actions">
      <button type="button" class="ws-btn ws-btn--ghost ws-rotate-gate__continue" data-action="dismiss-rotate"><span>Continue in Portrait</span></button>
      <button type="button" class="ws-rotate-gate__install" data-action="install-app" hidden></button>
    </div>
  </div>
</section>

<section class="ws-screen ws-modal ws-install-modal" data-modal="install" data-ws-modal="install" role="dialog" aria-modal="true" aria-labelledby="ws-install-title">
  <div class="ws-panel ws-install-modal__panel" tabindex="-1">
    <header class="ws-modal__head">
      <span class="ws-install-modal__emblem" aria-hidden="true">${ICONS.installApp}</span>
      <div class="ws-rule ws-rule--small" aria-hidden="true"><span></span><i></i><span></span></div>
      <h2 id="ws-install-title">Install WILDSONG</h2>
      <p>Play fullscreen from your Home Screen</p>
    </header>
    <ol class="ws-install-steps">
      <li class="ws-install-step" style="--i:0">
        <span class="ws-install-step__num" aria-hidden="true">1</span>
        <span class="ws-install-step__icon" aria-hidden="true">${ICONS.iosShare}</span>
        <span class="ws-install-step__text">Tap <b>Share</b> in Safari's toolbar</span>
      </li>
      <li class="ws-install-step" style="--i:1">
        <span class="ws-install-step__num" aria-hidden="true">2</span>
        <span class="ws-install-step__icon" aria-hidden="true">${ICONS.iosAddHome}</span>
        <span class="ws-install-step__text">Choose <b>Add to Home Screen</b></span>
      </li>
      <li class="ws-install-step" style="--i:2">
        <span class="ws-install-step__num" aria-hidden="true">3</span>
        <span class="ws-install-step__icon ws-install-step__icon--crest" aria-hidden="true">${ICONS.crest}</span>
        <span class="ws-install-step__text">Open <b>WILDSONG</b> from your Home Screen for true fullscreen play</span>
      </li>
    </ol>
    <div class="ws-install-modal__actions">
      <button type="button" class="ws-btn ws-btn--primary" data-action="close-modal"><span>Got It</span></button>
      <button type="button" class="ws-install-modal__hide" data-action="dismiss-install">Don't show install tips again</button>
    </div>
  </div>
</section>
`;
  }

  /* ---------------------------------------------------------------- */
  /* Phase handling                                                    */
  /* ---------------------------------------------------------------- */

  private applyPhase(phase: GamePhase): void {
    const prev = this.phase;
    this.phase = phase;
    this.phaseEnteredAt = performance.now();
    this.root.dataset.phase = phase;
    document.body.dataset.wsPhase = phase;

    if (phase !== 'levelup') {
      this.choicesLevel = -1;
      this.choiceLocked = false;
    }
    if (phase !== 'victory' && phase !== 'gameover') this.endSig = '';
    if (phase === 'playing' && (prev === 'title' || prev === 'gameover' || prev === 'victory')) {
      this.resetHudCaches(prev === 'victory');
      this.runReward = null;
    }
    if (this.modal && !MODAL_PHASES[this.modal].has(phase)) this.openModal(null);
    if (this.installOpen && prev !== null && prev !== phase) this.installOpen = false;
    // The rotate gate only exists mid-run, so its visibility follows the phase too.
    this.syncModalAttrs();
    // Drop any keyboard focus left on a now-hidden control so Space/Enter never re-triggers it.
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
  }

  private resetHudCaches(keepBossKills = false): void {
    this.previousHp = -1;
    this.heartCount = -1;
    this.lastStamina = -1;
    this.bossLag = 1;
    this.bossVisible = false;
    this.bossEl.hidden = true;
    this.root.classList.remove('has-boss');
    this.bannerShown = null;
    this.bannerEl.classList.remove('is-shown');
    this.bannerVisible = false;
    this.cancelRestart(this.bannerEl, 'is-shown');
    if (!keepBossKills) this.bossKills.clear();
    this.resetDock = true;
    this.blessingSlots.length = 0;
    this.dashReady = '';
    this.dashFill = '';
    this.lastLevelValue = -1;
    this.lastKillsValue = -1;
    this.lastXpRatio = -1;
    this.levelIncreased = false;
  }

  private isArmed(ms: number): boolean {
    return performance.now() - this.phaseEnteredAt >= ms;
  }

  /* ---------------------------------------------------------------- */
  /* HUD updates                                                       */
  /* ---------------------------------------------------------------- */

  private updateVitals(s: WorldSnapshot): void {
    const p = s.player;
    if (p.hp !== this.previousHp || p.maxHp !== this.previousMaxHp) {
      this.updateHearts(p);
      this.previousHp = p.hp;
      this.previousMaxHp = p.maxHp;
    }
    if (p.stamina !== this.lastStamina || p.maxStamina !== this.previousMaxStamina ||
        p.isDashing !== this.previousDashing || (p.isDashing && this.staminaState === 'recharging')) {
      this.updateStamina(p);
      this.previousMaxStamina = p.maxStamina;
      this.previousDashing = p.isDashing;
    }

    if (p.level !== this.lastLevelValue) {
      const lv = String(p.level);
      const leveled = this.lastLevelValue >= 0;
      this.levelIncreased = this.lastLevelValue >= 0 && p.level > this.lastLevelValue;
      this.lastLevelValue = p.level;
      this.levelValueEl.textContent = lv;
      if (leveled) {
        this.retrigger(this.levelValueEl.parentElement as HTMLElement, 'is-bump');
        this.retrigger(this.levelValueEl, 'is-punch');
      }
    }
  }

  private updateHearts(p: WorldSnapshot['player']): void {
    const maxHp = Math.max(1, p.maxHp);
    const count = Math.max(1, Math.ceil(maxHp / HP_PER_HEART - 1e-6));
    if (count !== this.heartCount) {
      this.heartCount = count;
      this.heartUnits = new Array<number>(count).fill(-1);
      this.heartsEl.innerHTML = '';
      for (let i = 0; i < count; i++) {
        const h = el('span', 'ws-heart');
        h.style.setProperty('--i', String(i));
        this.heartsEl.appendChild(h);
      }
    }
    const hp = Math.max(0, p.hp);
    const halfUnits = hp > 0 ? Math.max(1, Math.round(hp / (HP_PER_HEART / 2))) : 0;
    const children = this.heartsEl.children;
    for (let i = 0; i < count; i++) {
      const units = Math.max(0, Math.min(2, halfUnits - i * 2));
      if (units === this.heartUnits[i]) continue;
      const node = children[i] as HTMLElement;
      const prev = this.heartUnits[i];
      this.heartUnits[i] = units;
      const fill: HeartFill = units >= 2 ? 'full' : units === 1 ? 'half' : 'empty';
      node.innerHTML = heartIcon(fill);
      node.dataset.fill = fill;
      if (prev > units && prev !== -1) this.retrigger(node, 'is-hit');
      else if (prev !== -1 && prev < units) this.retrigger(node, 'is-heal');
    }
    const ariaHp = Math.ceil(hp), ariaMaxHp = Math.round(maxHp);
    if (ariaHp !== this.ariaHp || ariaMaxHp !== this.ariaMaxHp) {
      this.ariaHp = ariaHp;
      this.ariaMaxHp = ariaMaxHp;
      this.heartsEl.setAttribute('aria-label', `Hearts ${ariaHp} of ${ariaMaxHp}`);
    }
    const low = hp > 0 && hp <= maxHp * 0.25;
    if (low !== this.heartsLow) {
      this.heartsLow = low;
      this.heartsEl.classList.toggle('is-low', low);
    }
  }

  private updateStamina(p: WorldSnapshot['player']): void {
    // Stamina wheel
    const maxSt = Math.max(1, p.maxStamina || 100);
    const ratio = Math.max(0, Math.min(1, p.stamina / maxSt));
    const circumference = 2 * Math.PI * STAMINA_RADIUS;
    const offset = (circumference * (1 - ratio)).toFixed(1);
    if (offset !== this.staminaDash) {
      this.staminaDash = offset;
      this.staminaArc.setAttribute('stroke-dashoffset', offset);
    }
    const recharging = this.lastStamina >= 0 && p.stamina > this.lastStamina + 1e-4 && ratio < 0.999;
    this.lastStamina = p.stamina;
    const state =
      ratio >= 0.999
        ? 'full'
        : ratio < STAMINA_EXHAUSTED_RATIO
          ? 'exhausted'
          : recharging
            ? 'recharging'
            : p.isDashing
              ? 'draining'
              : this.staminaState === 'recharging'
                ? 'recharging'
                : 'active';
    if (state !== this.staminaState) {
      this.staminaState = state;
      this.staminaEl.dataset.state = state;
    }
    this.updateDashButton(p.stamina, ratio);
  }

  private updateClock(s: WorldSnapshot): void {
    const second = Math.floor(s.elapsed);
    if (second !== this.clockSecond) {
      this.clockSecond = second;
      this.timeEl.textContent = formatTime(second);
    }
    if (this.waveNumber === s.waveNumber && this.waveLabel === s.waveLabel && this.endless === s.endlessMode) return;
    this.waveNumber = s.waveNumber;
    this.waveLabel = s.waveLabel;
    this.endless = s.endlessMode;
    const label = s.waveLabel ? `Wave ${s.waveNumber} · ${s.waveLabel}` : `Wave ${s.waveNumber}`;
    const wave = s.endlessMode ? `Endless Wilds · ${label}` : label;
    this.waveEl.textContent = wave;
    this.waveEl.classList.toggle('is-endless', s.endlessMode);
  }

  private updateBoss(s: WorldSnapshot, dt: number): void {
    const boss = s.activeBoss;
    const visible = !!boss && boss.hp > 0;
    if (visible !== this.bossVisible) {
      this.bossVisible = visible;
      this.bossEl.hidden = !visible;
      this.root.classList.toggle('has-boss', visible);
      if (visible) {
        this.bossLag = 1;
        this.bossLagHold = 0;
        this.retrigger(this.bossEl, 'is-entering');
      }
    }
    if (!boss || !visible) return;
    if (boss.name !== this.bossName) {
      this.bossName = boss.name;
      this.bossNameEl.textContent = boss.name;
    }
    const ratio = Math.max(0, Math.min(1, boss.hp / Math.max(1, boss.maxHp)));
    if (ratio === this.bossRatio && ratio === this.bossLag && this.bossFillText && this.bossLagText === this.bossFillText) return;
    if (ratio < this.bossRatio - 1e-4) this.bossLagHold = 0.45;
    this.bossRatio = ratio;
    if (ratio >= this.bossLag) this.bossLag = ratio;
    else if (this.bossLagHold > 0) this.bossLagHold -= dt;
    else this.bossLag = Math.max(ratio, this.bossLag - Math.max(0.004, (this.bossLag - ratio) * 4 * dt));

    const fill = ratio.toFixed(3);
    if (fill !== this.bossFillText) {
      this.bossFillText = fill;
      this.bossFillEl.style.transform = `scaleX(${fill})`;
    }
    const lag = this.bossLag.toFixed(3);
    if (lag !== this.bossLagText) {
      this.bossLagText = lag;
      this.bossLagEl.style.transform = `scaleX(${lag})`;
    }
  }

  private updateBanner(text: string | null, elapsed = 0, bannerTimer = 0): void {
    const refreshed = !!text && bannerTimer > this.lastBannerTimer + 0.05;
    this.lastBannerTimer = bannerTimer;
    // Keep banners brief (1.45s max) so they never linger over active combat
    if (text === this.bannerShown && !refreshed) {
      if (this.bannerVisible && elapsed - this.bannerShownAtElapsed > 1.45) {
        this.bannerVisible = false;
        this.cancelRestart(this.bannerEl, 'is-shown');
        this.bannerEl.classList.remove('is-shown');
      }
      return;
    }
    this.bannerShown = text;
    this.bannerVisible = !!text;
    if (text) {
      this.bannerShownAtElapsed = elapsed;
      this.bannerTextEl.textContent = text;
      this.bannerEl.dataset.tone = bannerTone(text);
      this.retrigger(this.bannerEl, 'is-shown');
    } else {
      this.cancelRestart(this.bannerEl, 'is-shown');
      this.bannerEl.classList.remove('is-shown');
    }
  }

  private updateCounters(s: WorldSnapshot): void {
    const kills = s.player.kills === this.lastKillsValue ? this.killsText : formatCompact(s.player.kills);
    if (kills !== this.killsText) {
      const gained = this.lastKillsValue >= 0 && s.player.kills > this.lastKillsValue;
      this.killsText = kills;
      this.killsEl.textContent = kills;
      if (gained) this.retrigger(this.killsEl, 'is-punch');
    }
    this.lastKillsValue = s.player.kills;
    const ratio = Math.max(0, Math.min(1, s.player.xp / Math.max(1, s.player.xpToNext)));
    const xp = ratio === this.lastXpRatio ? this.xpText : ratio.toFixed(3);
    // Flash when the bar fills: a level_up event, a level increment, or the ratio reaching full.
    let filled = this.levelIncreased;
    this.levelIncreased = false;
    if (!filled) {
      for (const e of s.events) {
        if (e.type === 'level_up') {
          filled = true;
          break;
        }
      }
    }
    if (!filled && this.lastXpRatio >= 0 && this.lastXpRatio < 0.999 && ratio >= 0.999) filled = true;
    const gain = this.lastXpRatio >= 0 && ratio > this.lastXpRatio + 1e-4;
    this.lastXpRatio = ratio;
    if (filled) {
      const flashAt = performance.now();
      if (flashAt - this.lastXpFlashAt > 300) {
        this.lastXpFlashAt = flashAt;
        this.retrigger(this.xpEl, 'is-xp-flash');
      }
    } else if (gain) {
      const now = performance.now();
      if (now - this.lastXpGainAt > 140) {
        this.lastXpGainAt = now;
        this.retrigger(this.xpFillEl, 'is-xp-gain');
      }
    }
    if (xp !== this.xpText) {
      this.xpText = xp;
      this.xpFillEl.style.transform = `scaleX(${xp})`;
      this.xpEl.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    }
    const value = Math.floor(s.player.xp);
    const target = Math.ceil(s.player.xpToNext);
    if (value !== this.xpValue || target !== this.xpTarget) {
      this.xpValue = value;
      this.xpTarget = target;
      this.xpLabelEl.textContent = `${value} / ${target}`;
    }
  }

  private updateDock(weapons: WeaponSlotState[], blessings: BlessingSlotState[]): void {
    let changed = this.resetDock || weapons.length !== this.weaponSlots.length;
    for (let i = 0; !changed && i < weapons.length; i++) {
      const w = weapons[i], prev = this.weaponSlots[i];
      changed = w.id !== prev.id || w.level !== prev.level || w.evolved !== prev.evolved;
    }
    if (changed) {
      const previous = this.weaponSlots;
      this.weaponSlots = weapons.map(w => ({ ...w }));
      this.dockWeaponsEl.innerHTML = weapons
        .map((w) => {
          const name = w.evolved ? w.evolvedName || w.name : w.name;
          const fresh = !this.resetDock && previous.length > 0 && !previous.some(slot => slot.id === w.id);
          return `<div class="ws-slot ws-slot--weapon${w.evolved ? ' is-evolved' : ''}${fresh ? ' is-new' : ''}" title="${escapeHtml(name)} · LV ${w.level}">
  <span class="ws-slot__icon">${weaponIcon(w.id)}</span>
  <span class="ws-slot__cd"></span>
  ${w.evolved ? '<span class="ws-slot__evo" aria-hidden="true"></span>' : ''}
  ${pips(w.level, w.maxLevel, 'ws-pips')}
</div>`;
        })
        .join('');
      this.cooldownEls = Array.from(this.dockWeaponsEl.querySelectorAll<HTMLElement>('.ws-slot__cd'));
      this.cooldownCache = new Array<number>(this.cooldownEls.length).fill(-1);
    }
    for (let i = 0; i < this.cooldownEls.length; i++) {
      const w = weapons[i];
      if (!w) continue;
      const cd = Math.round(Math.max(0, Math.min(1, w.cooldownRatio)) * 40) / 40;
      if (cd !== this.cooldownCache[i]) {
        this.cooldownCache[i] = cd;
        this.cooldownEls[i].style.transform = `scaleY(${cd})`;
      }
    }

    changed = blessings.length !== this.blessingSlots.length;
    for (let i = 0; !changed && i < blessings.length; i++) {
      changed = blessings[i].id !== this.blessingSlots[i].id || blessings[i].level !== this.blessingSlots[i].level;
    }
    if (changed) {
      this.blessingSlots = blessings.map(b => ({ ...b }));
      this.dockBlessingsEl.innerHTML = blessings
        .map(
          (b) => `<div class="ws-slot ws-slot--blessing" title="${escapeHtml(b.name)} · LV ${b.level}">
  <span class="ws-slot__icon">${blessingIcon(b.id)}</span>
  <span class="ws-slot__lv">${b.level}</span>
</div>`,
        )
        .join('');
      this.dockBlessingsEl.hidden = blessings.length === 0;
    }
    this.resetDock = false;
  }

  /* ---------------------------------------------------------------- */
  /* Level-up drawer                                                   */
  /* ---------------------------------------------------------------- */

  private updateLevelUp(s: WorldSnapshot): void {
    if (s.player.level === this.choicesLevel && s.upgradeChoices.length === this.choices.length &&
        s.upgradeChoices.every((choice, index) => choice.id === this.choices[index].id)) return;
    this.choicesLevel = s.player.level;
    this.choices = s.upgradeChoices.slice(0, 3);
    this.choiceLocked = false;
    this.phaseEnteredAt = performance.now();
    this.levelupSubEl.textContent = `Level ${s.player.level} reached · choose a relic`;
    this.cardsEl.innerHTML = this.choices.map((c, i) => this.cardHtml(c, i, choiceMaxLevel(c, s))).join('');
  }

  private cardHtml(c: UpgradeChoice, index: number, maxLevel: number): string {
    const evolution = c.isEvolution || c.kind === 'evolution';
    const tone = evolution ? 'evolution' : c.kind === 'heal' ? 'heal' : c.kind === 'blessing' ? 'blessing' : 'weapon';
    const classes = ['ws-card', `ws-card--${tone}`];
    if (c.isNew && !evolution) classes.push('ws-card--new');
    let badge: string;
    if (evolution) badge = '<span class="ws-card__ribbon">Evolved</span>';
    else if (c.kind === 'heal') badge = '<span class="ws-card__badge ws-card__badge--heal">Restore</span>';
    else if (c.isNew) badge = '<span class="ws-card__badge ws-card__badge--new">New</span>';
    else badge = `<span class="ws-card__badge">LV ${c.currentLevel}<b aria-hidden="true">›</b>${c.nextLevel}</span>`;
    // Rank track: owned ranks lit, the rank this choice grants glows; evolutions show a full gilded track.
    let track = '';
    if (c.kind !== 'heal') {
      const max = Math.max(1, Math.min(10, maxLevel));
      const owned = evolution ? max : Math.min(max, c.currentLevel);
      const next = evolution ? -1 : Math.min(max, c.nextLevel) - 1;
      let marks = '';
      for (let i = 0; i < max; i++) marks += `<i class="${i < owned ? 'on' : i === next ? 'next' : ''}"></i>`;
      const label = evolution ? 'Awakened' : `Rank ${Math.min(max, c.nextLevel)} / ${max}`;
      track = `<span class="ws-card__track"><span class="ws-card__pips" aria-hidden="true">${marks}</span><small>${label}</small></span>`;
    }
    const synergy = c.synergyHint
      ? `<span class="ws-card__synergy">${ICONS.spark}<span>${escapeHtml(c.synergyHint)}</span></span>`
      : '';
    const descHtml = this.formatChoiceDescription(c.description);
    return `<button type="button" class="${classes.join(' ')}" data-choice-index="${index}" style="--i:${index}"
  aria-label="${escapeHtml(`${index + 1}: ${c.title}. ${choiceKindLabel(c)}. ${c.description}`)}">
  <span class="ws-card__corners" aria-hidden="true"></span>
  <kbd class="ws-card__key">${index + 1}</kbd>
  ${badge}
  <span class="ws-card__emblem">${choiceIcon(c)}</span>
  <span class="ws-card__body">
    <span class="ws-card__kind">${choiceKindLabel(c)}</span>
    <span class="ws-card__title">${escapeHtml(c.title)}</span>
    ${track}
    <span class="ws-card__desc">${descHtml}</span>
    ${synergy}
  </span>
</button>`;
  }

  private formatChoiceDescription(description: string): string {
    const match = /^(NEW|EVOLVE):\s*([^-—]+?)\s*[-—]\s*(.+)$/.exec(description);
    if (match) {
      const [, prefix, ability, detail] = match;
      const tone = prefix === 'EVOLVE' ? ' ws-card__tag--evo' : '';
      return `<span class="ws-card__tag${tone}">${escapeHtml(prefix)}</span> <strong class="ws-card__ability">${escapeHtml(ability.trim())}</strong> — ${escapeHtml(detail)}`;
    }
    if (description.startsWith('NEW: ')) {
      return `<span class="ws-card__tag">NEW</span> ${escapeHtml(description.slice(5))}`;
    }
    if (description.startsWith('EVOLVE: ')) {
      return `<span class="ws-card__tag ws-card__tag--evo">EVOLVE</span> ${escapeHtml(description.slice(8))}`;
    }
    return escapeHtml(description);
  }

  private choose(index: number): void {
    if (this.phase !== 'levelup' || this.choiceLocked) return;
    if (!this.isArmed(LEVELUP_ARM_MS)) return;
    const choice = this.choices[index];
    if (!choice) return;
    this.choiceLocked = true;
    const card = this.cardsEl.querySelector<HTMLElement>(`[data-choice-index="${index}"]`);
    card?.classList.add('is-chosen');
    this.cardsEl.classList.add('has-choice');
    this.callbacks.onUiSound?.('confirm');
    this.callbacks.onChooseUpgrade(choice.id);
  }

  /* ---------------------------------------------------------------- */
  /* Victory / defeat                                                  */
  /* ---------------------------------------------------------------- */

  private updateEndScreen(s: WorldSnapshot): void {
    const reward = this.runReward;
    const rewardSig = reward ? `${reward.rupeesEarned}:${reward.totalRupees}:${reward.newCodexUnlocks.length}` : '-';
    const sig = `${s.phase}#${s.player.kills}#${s.player.level}#${Math.floor(s.elapsed)}#${s.weapons.length}#${rewardSig}#${this.meta?.rupees ?? -1}#${this.meta?.codexUnlockedCount ?? -1}`;
    if (sig === this.endSig) return;
    this.endSig = sig;
    const victory = s.phase === 'victory';
    this.endEl.dataset.variant = victory ? 'victory' : 'defeat';

    const elapsed = Number.isFinite(s.elapsed) ? Math.max(0, s.elapsed) : 0;
    const dmgOf = (w: WeaponSlotState): number => (Number.isFinite(w.totalDamage) ? Math.max(0, w.totalDamage) : 0);
    const weapons = [...s.weapons].sort((a, b) => dmgOf(b) - dmgOf(a));
    const totalDamage = weapons.reduce((sum, w) => sum + dmgOf(w), 0);
    const maxDamage = weapons.length ? dmgOf(weapons[0]) : 0;
    const rows = weapons
      .map((w, i) => {
        const dmg = dmgOf(w);
        const scale = maxDamage > 0 ? Math.max(dmg > 0 ? 0.02 : 0, dmg / maxDamage) : 0;
        const share = totalDamage > 0 ? Math.round((dmg / totalDamage) * 100) : 0;
        const dps = dmg / Math.max(1, elapsed);
        const name = w.evolved ? w.evolvedName || w.name : w.name;
        const evoBadge = w.evolved ? '<span class="ws-dmg__evo">Evolved</span>' : '';
        return `<li class="ws-dmg${w.evolved ? ' is-evolved' : ''}" style="--i:${i}">
  <span class="ws-dmg__icon">${weaponIcon(w.id)}</span>
  <span class="ws-dmg__main">
    <span class="ws-dmg__name"><span class="ws-dmg__label">${escapeHtml(name)}</span>${evoBadge}<em>LV ${w.level}</em></span>
    <span class="ws-dmg__bar"><i style="transform:scaleX(${scale.toFixed(3)})"></i></span>
  </span>
  <span class="ws-dmg__val"><strong>${formatCompact(dmg)}</strong><small>${formatCompact(dps)} DPS · ${share}%</small></span>
</li>`;
      })
      .join('');

    const shrines = s.shrines.reduce((n, sh) => n + (sh.status === 'completed' ? 1 : 0), 0);
    const bosses = Math.max(this.bossKills.size, victory ? 1 : 0);
    const armed = this.isArmed(END_SCREEN_ARM_MS) ? '' : ' data-arming="true"';
    const meta = this.meta;
    const rupeeBadge = meta && meta.rupees > 0 ? `<span class="ws-pill ws-pill--rupee">${ICONS.rupee}<b>${formatNumber(meta.rupees)}</b></span>` : '';
    const codexBadge = meta ? `<span class="ws-pill ws-pill--codex">${meta.codexUnlockedCount}/${meta.codexTotalCount}</span>` : '';
    const actions = `
      ${
        victory
          ? `<button type="button" class="ws-btn ws-btn--primary ws-end__wide" data-action="endless"><span>Endless Wilds</span><kbd>E</kbd></button>
             <button type="button" class="ws-btn ws-btn--ghost ws-end__wide" data-action="restart">${ICONS.restart}<span>Play Again</span><kbd>Enter</kbd></button>`
          : `<button type="button" class="ws-btn ws-btn--primary ws-end__wide" data-action="restart">${ICONS.restart}<span>Play Again</span><kbd>Enter</kbd></button>`
      }
      <button type="button" class="ws-btn ws-btn--ghost ws-btn--meta" data-action="open-shrine"><span class="ws-btn__glyph">${ICONS.shrine}</span><span>Shrine of Blessings</span>${rupeeBadge}</button>
      <button type="button" class="ws-btn ws-btn--ghost ws-btn--meta" data-action="open-codex"><span class="ws-btn__glyph">${ICONS.codex}</span><span>Relic Codex</span>${codexBadge}</button>`;

    this.endEl.innerHTML = `
<div class="ws-panel ws-end__panel">
  <header class="ws-end__head">
    <div class="ws-end__crest">${ICONS.crest}</div>
    <h2 id="ws-end-title" class="ws-end__title">${victory ? 'Victory' : 'Fallen'}</h2>
    <p class="ws-end__sub">${victory ? 'The Ancient Warden has been vanquished' : 'Aelion kneels as the ancient song fades'}</p>
  </header>
  <dl class="ws-stats">
    <div class="ws-stat">${ICONS.hourglass}<dt>Time Survived</dt><dd>${formatTime(elapsed)}</dd></div>
    <div class="ws-stat">${ICONS.swords}<dt>Foes Felled</dt><dd>${s.player.kills < 100_000 ? formatNumber(s.player.kills) : formatCompact(s.player.kills)}</dd></div>
    <div class="ws-stat">${ICONS.spark}<dt>Level Reached</dt><dd>${s.player.level}</dd></div>
    <div class="ws-stat">${ICONS.shrine}<dt>Shrines · Bosses</dt><dd>${shrines}<i>·</i>${bosses}</dd></div>
  </dl>
  ${reward ? renderRunReward(reward, meta) : ''}
  ${
    rows
      ? `<section class="ws-breakdown"><h3>Damage per Relic</h3><ol>${rows}</ol>
         <p class="ws-breakdown__total">Total <b>${formatCompact(totalDamage)}</b> · ${formatCompact(totalDamage / Math.max(1, elapsed))} DPS</p></section>`
      : ''
  }
  <div class="ws-end__actions"${armed}>${actions}</div>
</div>`;
    if (this.endArmTimer !== null) {
      window.clearTimeout(this.endArmTimer);
      this.endArmTimer = null;
    }
    if (armed) {
      this.endArmTimer = window.setTimeout(() => {
        this.endArmTimer = null;
        this.endEl.querySelector('.ws-end__actions')?.removeAttribute('data-arming');
      }, Math.max(0, END_SCREEN_ARM_MS - (performance.now() - this.phaseEnteredAt)));
    }
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                             */
  /* ---------------------------------------------------------------- */

  private readonly onClick = (event: MouseEvent): void => {
    if (this.hidden) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (this.installOpen && target === this.installEl) {
      this.callbacks.onUiSound?.('click');
      this.closeInstallGuide();
      return;
    }
    // Tapping the dimmed backdrop around a Shrine/Codex panel closes it.
    if (this.modal && (target === this.shrineEl || target === this.codexEl)) {
      this.callbacks.onUiSound?.('click');
      this.openModal(null);
      return;
    }
    const card = target.closest<HTMLElement>('[data-choice-index]');
    if (card && this.root.contains(card)) {
      card.blur();
      this.choose(Number(card.dataset.choiceIndex));
      return;
    }
    const btn = target.closest<HTMLElement>('[data-action]');
    if (!btn || !this.root.contains(btn)) return;
    if (btn instanceof HTMLButtonElement && btn.disabled) return;
    const action = btn.dataset.action ?? '';
    // Keep focus inside an open modal (tabs, purchases) for keyboard users.
    if (!this.modal || action === 'close-modal') btn.blur();
    this.runAction(action, btn);
  };

  private readonly onPointerOver = (event: PointerEvent): void => {
    if (event.pointerType === 'touch' || this.hidden) return;
    const target = event.target as HTMLElement | null;
    const btn = target?.closest('button');
    if (!btn) return;
    const related = event.relatedTarget as Node | null;
    if (related && btn.contains(related)) return;
    const now = performance.now();
    if (now - this.lastHoverSound < 70) return;
    this.lastHoverSound = now;
    this.callbacks.onUiSound?.('hover');
  };

  private runAction(action: string, btn?: HTMLElement): void {
    const phase = this.phase;
    if (DEVICE_ACTIONS.has(action)) {
      this.runDeviceAction(action);
      return;
    }
    if (this.installOpen) {
      if (action === 'close-modal') {
        this.callbacks.onUiSound?.('click');
        this.closeInstallGuide();
      } else if (action.startsWith('mute')) {
        this.toggleMute();
      }
      return;
    }
    // The rotate gate covers the run: only device actions (handled above) and audio stay live.
    if (this.isRotateGateOpen() && !action.startsWith('mute')) return;
    if (this.modal && !action.startsWith('mute') && !MODAL_ACTIONS.has(action)) return;
    switch (action) {
      case 'open-shrine':
      case 'open-codex': {
        const modal: MetaModal = action === 'open-shrine' ? 'shrine' : 'codex';
        if (!phase || !MODAL_PHASES[modal].has(phase)) return;
        if ((phase === 'victory' || phase === 'gameover') && !this.isArmed(END_SCREEN_ARM_MS)) return;
        this.callbacks.onUiSound?.('click');
        this.openModal(modal);
        return;
      }
      case 'close-modal':
        if (!this.modal) return;
        this.callbacks.onUiSound?.('click');
        this.openModal(null);
        return;
      case 'codex-tab': {
        const tab = btn?.dataset.tab as CodexCategory | undefined;
        if (this.modal !== 'codex' || !tab || tab === this.codexTab) return;
        this.setCodexTab(tab, true);
        return;
      }
      case 'buy-upgrade': {
        const id = btn?.dataset.upgradeId as MetaUpgradeId | undefined;
        if (this.modal === 'shrine' && id) this.buyUpgrade(id);
        return;
      }
      case 'reset-upgrades':
        if (this.modal === 'shrine') this.resetUpgrades();
        return;
      case 'start':
        if (phase !== 'title') return;
        this.callbacks.onUiSound?.('confirm');
        this.callbacks.onStartRun();
        return;
      case 'showcase':
        if (phase !== 'title') return;
        this.callbacks.onUiSound?.('click');
        this.callbacks.onOpenHeroShowcase?.();
        return;
      case 'pause':
        if (phase !== 'playing' && phase !== 'paused') return;
        this.callbacks.onUiSound?.('click');
        this.callbacks.onTogglePause();
        return;
      case 'resume':
        if (phase !== 'paused') return;
        this.callbacks.onUiSound?.('click');
        this.callbacks.onTogglePause();
        return;
      case 'restart':
        if (phase !== 'paused' && phase !== 'gameover' && phase !== 'victory') return;
        if (phase !== 'paused' && !this.isArmed(END_SCREEN_ARM_MS)) return;
        this.callbacks.onUiSound?.('confirm');
        this.callbacks.onRestartRun();
        return;
      case 'endless':
        if (phase !== 'victory' || !this.isArmed(END_SCREEN_ARM_MS)) return;
        this.callbacks.onUiSound?.('confirm');
        this.callbacks.onContinueEndless();
        return;
      case 'quality':
        if (phase === 'paused') {
          this.callbacks.onUiSound?.('click');
          this.callbacks.onToggleQuality();
        }
        return;
      case 'mute':
      case 'pause-mute':
        this.toggleMute();
        return;
      default:
        return;
    }
  }

  private runDeviceAction(action: string): void {
    const m = this.mobile;
    switch (action) {
      case 'install-app': {
        this.callbacks.onUiSound?.('click');
        const allowInstall = !m.isStandalone && !m.installDismissed;
        if (allowInstall && m.canInstallPrompt && this.callbacks.onRequestInstall) {
          this.callbacks.onRequestInstall();
        } else if (allowInstall && m.isIosSafari) {
          this.openInstallGuide();
        } else if (m.canFullscreen && !m.isStandalone) {
          this.callbacks.onToggleFullscreen?.();
        }
        return;
      }
      case 'fullscreen':
        if (!this.callbacks.onToggleFullscreen) return;
        this.callbacks.onUiSound?.('click');
        this.callbacks.onToggleFullscreen();
        return;
      case 'dismiss-install':
        this.callbacks.onUiSound?.('click');
        this.closeInstallGuide();
        // Optimistic: hide the nudges now; the host persists and pushes the confirmed state.
        this.mobile = { ...m, installDismissed: true };
        this.renderMobile();
        this.callbacks.onDismissInstall?.();
        return;
      case 'dismiss-rotate':
        this.callbacks.onUiSound?.('click');
        this.mobile = { ...m, rotatePromptDismissed: true, rotatedMidRun: false };
        this.renderMobile();
        this.callbacks.onDismissRotatePrompt?.();
        return;
      default:
        return;
    }
  }

  private isRotateGateOpen(): boolean {
    const m = this.mobile;
    return m.isMobile && m.rotatedMidRun && m.isPortrait && !this.hidden && this.phase !== null && HUD_PHASES.has(this.phase);
  }

  /** Mirrors the topmost overlay onto `.ws-ui[data-modal]` / `body[data-ws-modal]` (hides touch controls). */
  private syncModalAttrs(): void {
    const gate = this.isRotateGateOpen();
    const key: string | null = this.modal ?? (this.installOpen ? 'install' : gate ? 'rotate' : null);
    if (key) {
      this.root.dataset.modal = key;
      document.body.dataset.wsModal = key;
    } else {
      delete this.root.dataset.modal;
      delete document.body.dataset.wsModal;
    }
    this.root.dataset.installOpen = this.installOpen ? 'true' : 'false';
    this.root.dataset.rotateGate = gate ? 'true' : 'false';
    this.gateEl.setAttribute('aria-hidden', String(!gate));
    this.installEl.setAttribute('aria-hidden', String(!this.installOpen));
  }

  private renderMobile(): void {
    const m = this.mobile;
    const body = document.body.dataset;
    body.wsMobile = String(m.isMobile);
    body.wsTouch = String(m.isTouch);
    body.wsOrientation = m.isPortrait ? 'portrait' : 'landscape';
    body.wsStandalone = String(m.isStandalone);
    body.wsFullscreen = String(m.isFullscreen);

    const sig = [
      m.isMobile, m.isTouch, m.isPortrait, m.isStandalone, m.isFullscreen, m.canInstallPrompt,
      m.isIosSafari, m.canFullscreen, m.installDismissed, m.rotatePromptDismissed, m.rotatedMidRun,
    ]
      .map((v) => (v ? 1 : 0))
      .join('');
    if (sig !== this.mobileSig) {
      this.mobileSig = sig;
      // Offer only what can actually run: the native prompt and fullscreen need host
      // callbacks; the iOS "Add to Home Screen" guide is local and always works.
      const canInstall = !m.isStandalone && ((m.canInstallPrompt && !!this.callbacks.onRequestInstall) || m.isIosSafari);
      const showInstall = canInstall && !m.installDismissed;
      const canFs = !m.isStandalone && m.canFullscreen && !!this.callbacks.onToggleFullscreen;
      const deviceLabel = showInstall ? 'Install App' : canFs ? 'Fullscreen' : '';
      const deviceIcon = showInstall ? ICONS.installApp : ICONS.fullscreenEnter;

      // A. Title advisory (portrait phones) with an inline Install / Fullscreen button.
      this.advisoryEl.hidden = !(m.isMobile && m.isPortrait);
      const advisoryAction = deviceLabel;
      this.advisoryActionEl.hidden = !advisoryAction;
      this.advisoryActionEl.innerHTML = advisoryAction ? `${deviceIcon}<span>${advisoryAction}</span>` : '';

      // Title meta-bar pill (landscape phones), never on desktop.
      const pill = m.isMobile && m.isLandscape && !!deviceLabel;
      this.titleInstallEl.hidden = !pill;
      this.titleInstallSepEl.hidden = !pill;
      this.titleInstallEl.setAttribute('aria-label', showInstall ? 'Install WILDSONG as an app' : 'Play fullscreen');
      this.titleInstallEl.innerHTML = pill
        ? `<span class="ws-btn__glyph">${deviceIcon}</span><span class="ws-title__link-label">${showInstall ? 'Install' : 'Fullscreen'}</span>`
        : '';

      // HUD + pause fullscreen toggles (mobile only: desktop keeps F11 and its clean corner).
      const fsToggle = m.isMobile && canFs;
      const fsLabel = m.isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen';
      this.hudFullscreenBtn.hidden = !fsToggle;
      this.hudFullscreenBtn.innerHTML = m.isFullscreen ? ICONS.fullscreenExit : ICONS.fullscreenEnter;
      this.hudFullscreenBtn.setAttribute('aria-label', fsLabel);
      this.hudFullscreenBtn.setAttribute('aria-pressed', String(m.isFullscreen));
      this.hudFullscreenBtn.title = m.isFullscreen ? 'Exit fullscreen' : 'Fullscreen';
      this.pauseFullscreenBtn.hidden = !fsToggle;
      this.pauseFullscreenBtn.innerHTML = `${m.isFullscreen ? ICONS.fullscreenExit : ICONS.fullscreenEnter}<span>${m.isFullscreen ? 'Windowed' : 'Fullscreen'}</span>`;
      this.pauseInstallBtn.hidden = !(m.isMobile && showInstall);
      this.pauseInstallBtn.innerHTML = `${ICONS.installApp}<span>Install App</span>`;

      // B. Gameplay portrait pill.
      this.rotatePillEl.hidden = !(m.isMobile && m.isPortrait && !m.rotatePromptDismissed && !m.rotatedMidRun);

      // C. Mid-run gate: optional install / fullscreen link.
      const gateLink = showInstall ? 'Install for Fullscreen' : canFs ? 'Go Fullscreen' : '';
      this.gateInstallEl.hidden = !gateLink;
      this.gateInstallEl.innerHTML = gateLink ? `${deviceIcon}<span>${gateLink}</span>` : '';
    }
    this.syncModalAttrs();
  }

  private toggleMute(): void {
    const muted = this.callbacks.onToggleMute();
    this.setMuted(muted);
    if (!muted) this.callbacks.onUiSound?.('click');
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (this.hidden || this.disposed) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
    ) {
      return;
    }
    const phase = this.phase;
    const code = event.code;
    const key = event.key;

    if (code === 'KeyM' && !event.repeat) {
      this.toggleMute();
      return;
    }

    // The install guide and the rotate gate swallow navigation keys; Esc closes the guide.
    if (this.installOpen || this.isRotateGateOpen()) {
      if (key === 'Escape' && this.installOpen) {
        event.preventDefault();
        if (!event.repeat) {
          this.callbacks.onUiSound?.('click');
          this.closeInstallGuide();
        }
      } else if (key === 'Enter' || key === 'Escape' || code === 'KeyP' || code === 'KeyE') {
        event.preventDefault();
      }
      return;
    }

    // An open Shrine/Codex modal swallows navigation keys: Esc closes it first.
    if (this.modal) {
      if (key === 'Escape') {
        event.preventDefault();
        if (!event.repeat) {
          this.callbacks.onUiSound?.('click');
          this.openModal(null);
        }
      } else if (this.modal === 'codex' && (key === 'ArrowLeft' || key === 'ArrowRight') && !event.repeat) {
        event.preventDefault();
        const idx = CODEX_TABS.findIndex((t) => t.id === this.codexTab);
        const step = key === 'ArrowLeft' ? -1 : 1;
        const next = CODEX_TABS[(idx + step + CODEX_TABS.length) % CODEX_TABS.length];
        this.setCodexTab(next.id, true);
      } else if (code === 'KeyP' || code === 'KeyE') {
        event.preventDefault();
      }
      return;
    }

    if (phase === 'levelup') {
      const digit =
        code === 'Digit1' || code === 'Numpad1' || key === '1'
          ? 0
          : code === 'Digit2' || code === 'Numpad2' || key === '2'
            ? 1
            : code === 'Digit3' || code === 'Numpad3' || key === '3'
              ? 2
              : -1;
      if (digit >= 0) {
        event.preventDefault();
        if (!event.repeat) this.choose(digit);
      }
      return;
    }

    if (key === 'Escape' || code === 'KeyP') {
      if (phase === 'playing' || phase === 'paused') {
        event.preventDefault();
        if (!event.repeat) {
          this.callbacks.onUiSound?.('click');
          this.callbacks.onTogglePause();
        }
      }
      return;
    }

    const enterConfirm = key === 'Enter' || code === 'NumpadEnter';
    if (enterConfirm) {
      if (phase === 'title') {
        event.preventDefault();
        if (!event.repeat) this.runAction('start');
      } else if (phase === 'gameover' || phase === 'victory') {
        event.preventDefault();
        if (!event.repeat) this.runAction('restart');
      }
      return;
    }

    if (code === 'KeyE' && phase === 'victory' && !event.repeat) {
      event.preventDefault();
      this.runAction('endless');
    }
  };

  /* ---------------------------------------------------------------- */
  /* Meta progression: Shrine of Blessings & Relic Codex               */
  /* ---------------------------------------------------------------- */

  private renderTitleMeta(): void {
    const meta = this.meta;
    const sig = meta ? `${meta.rupees}|${meta.codexUnlockedCount}/${meta.codexTotalCount}` : '-';
    if (sig === this.titleMetaSig) return;
    const prevRupees = this.titleMetaSig.split('|')[0];
    this.titleMetaSig = sig;
    if (!meta) {
      this.titleRupeeEl.hidden = true;
      this.titleCodexEl.hidden = true;
      return;
    }
    this.titleRupeeEl.hidden = meta.rupees <= 0;
    this.titleRupeeEl.innerHTML = `${ICONS.rupee}<b>${formatNumber(meta.rupees)}</b>`;
    if (prevRupees !== '' && prevRupees !== '-' && prevRupees !== String(meta.rupees)) {
      this.retrigger(this.titleRupeeEl, 'is-punch');
    }
    this.titleCodexEl.hidden = false;
    this.titleCodexEl.textContent = `${meta.codexUnlockedCount}/${meta.codexTotalCount}`;
  }

  private renderShrine(): void {
    const now = performance.now();
    const flash = this.purchaseFlash && now - this.purchaseFlash.at < PURCHASE_FLASH_MS ? this.purchaseFlash : null;
    const focusedId = this.focusedUpgradeId();
    this.shrineEl.innerHTML = renderShrinePanel(this.meta, {
      canBuy: !!this.callbacks.onBuyMetaUpgrade,
      canReset: !!this.callbacks.onResetMetaUpgrades,
      resetArmed: now < this.resetArmedUntil,
      flashId: flash?.id ?? null,
      flashKind: flash?.kind ?? null,
    });
    if (focusedId) this.restoreFocus(`.ws-boon[data-upgrade-id="${focusedId}"] .ws-boon__buy`, this.shrineEl);
    const rupees = this.meta?.rupees ?? -1;
    if (this.lastShrineRupees >= 0 && rupees >= 0 && rupees !== this.lastShrineRupees) {
      this.shrineEl.querySelector<HTMLElement>('.ws-shrine__amount strong')?.classList.add('is-punch');
    }
    if (rupees >= 0) this.lastShrineRupees = rupees;
  }

  private renderCodex(): void {
    this.codexEl.innerHTML = renderCodexPanel(this.meta, this.codexTab);
  }

  private setCodexTab(tab: CodexCategory, focusTab: boolean): void {
    if (!CODEX_TABS.some((t) => t.id === tab)) return;
    this.codexTab = tab;
    this.callbacks.onUiSound?.('click');
    if (this.modal !== 'codex') return;
    this.renderCodex();
    if (focusTab) this.restoreFocus(`.ws-codex__tab[data-tab="${tab}"]`, this.codexEl);
  }

  private focusModal(): void {
    const host = this.modal === 'shrine' ? this.shrineEl : this.modal === 'codex' ? this.codexEl : null;
    host?.scrollTo?.({ top: 0 });
    const panel = host?.querySelector<HTMLElement>('.ws-meta__panel');
    try {
      panel?.focus({ preventScroll: true });
    } catch {
      panel?.focus();
    }
  }

  private focusedUpgradeId(): string | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.shrineEl.contains(active)) return null;
    return active.closest<HTMLElement>('[data-upgrade-id]')?.dataset.upgradeId ?? null;
  }

  private restoreFocus(selector: string, scope: HTMLElement): void {
    const target = scope.querySelector<HTMLElement>(selector);
    if (!target || (target instanceof HTMLButtonElement && target.disabled)) return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      target.focus();
    }
  }

  private buyUpgrade(id: MetaUpgradeId): void {
    const view = this.meta?.upgrades.find((u) => u.id === id);
    const buy = this.callbacks.onBuyMetaUpgrade;
    if (!view || !buy || view.nextCost === null || view.rank >= view.maxRank) return;
    this.disarmReset();
    const ok = buy(id);
    this.purchaseFlash = { id, kind: ok ? 'bought' : 'denied', at: performance.now() };
    this.callbacks.onUiSound?.(ok ? 'confirm' : 'click');
    // The host usually pushes a fresh MetaSnapshot synchronously; re-render either way
    // so the glow (or the denied shake) lands on the newest card markup.
    if (this.modal === 'shrine') this.renderShrine();
    const purse = this.shrineEl.querySelector<HTMLElement>('.ws-shrine__purse');
    if (ok && purse) this.retrigger(purse, 'is-spent');
  }

  private resetUpgrades(): void {
    const reset = this.callbacks.onResetMetaUpgrades;
    if (!reset || !this.meta || this.meta.totalSpentRupees <= 0) return;
    if (performance.now() >= this.resetArmedUntil) {
      // First tap arms the refund; a second tap within the window confirms it.
      this.resetArmedUntil = performance.now() + RESET_ARM_MS;
      this.callbacks.onUiSound?.('click');
      if (this.resetTimer !== null) window.clearTimeout(this.resetTimer);
      this.resetTimer = window.setTimeout(() => {
        this.resetTimer = null;
        this.resetArmedUntil = 0;
        if (this.modal === 'shrine') this.renderShrine();
      }, RESET_ARM_MS);
      this.renderShrine();
      this.restoreFocus('.ws-shrine__reset', this.shrineEl);
      return;
    }
    this.disarmReset();
    reset();
    this.purchaseFlash = null;
    this.callbacks.onUiSound?.('confirm');
    if (this.modal === 'shrine') this.renderShrine();
    const purse = this.shrineEl.querySelector<HTMLElement>('.ws-shrine__purse');
    if (purse) this.retrigger(purse, 'is-refund');
  }

  private disarmReset(): void {
    this.resetArmedUntil = 0;
    if (this.resetTimer !== null) {
      window.clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
  }

  private trackBossKills(s: WorldSnapshot): void {
    for (const e of s.events) {
      if (e.type !== 'boss_defeated') continue;
      // Snapshots can be re-read within a frame; key on kind + position to dedupe.
      this.bossKills.add(`${e.kind}@${e.x.toFixed(1)},${e.z.toFixed(1)}`);
    }
  }

  private updateDashButton(stamina: number, ratio: number): void {
    const btn = this.dashButtonEl;
    if (!btn) return;
    const ready = stamina >= DASH_STAMINA_COST ? 'true' : 'false';
    if (ready !== this.dashReady) {
      this.dashReady = ready;
      btn.dataset.staminaReady = ready;
    }
    const fill = (Math.round(ratio * 24) / 24).toFixed(3);
    if (fill !== this.dashFill) {
      this.dashFill = fill;
      btn.style.setProperty('--ws-stamina', fill);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Helpers                                                           */
  /* ---------------------------------------------------------------- */

  private retrigger(node: HTMLElement, className: string): void {
    this.cancelRestart(node, className);
    if (!node.classList.contains(className)) {
      node.classList.add(className);
      return;
    }
    node.classList.remove(className);
    // Let the browser paint the removed class before restarting its CSS animation.
    const entries = this.restarts.get(node) ?? new Map<string, number>();
    this.restarts.set(node, entries);
    entries.set(className, requestAnimationFrame(() => {
      entries.set(className, requestAnimationFrame(() => {
        node.classList.add(className);
        entries.delete(className);
        if (!entries.size) this.restarts.delete(node);
      }));
    }));
  }

  private cancelRestart(node: HTMLElement, className: string): void {
    const entries = this.restarts.get(node);
    const frame = entries?.get(className);
    if (entries && frame !== undefined) {
      cancelAnimationFrame(frame);
      entries.delete(className);
      if (!entries.size) this.restarts.delete(node);
    }
  }
}
