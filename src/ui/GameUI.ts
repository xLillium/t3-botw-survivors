import type { GraphicsQuality } from '../core/PostPipeline';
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
import { blessingIcon, heartIcon, ICONS, weaponIcon, type HeartFill } from './icons';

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
}

const HP_PER_HEART = 20;
const END_SCREEN_ARM_MS = 750;
const LEVELUP_ARM_MS = 280;
const STAMINA_EXHAUSTED_RATIO = 0.25;
const STAMINA_RADIUS = 17;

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

  // State caches
  private phase: GamePhase | null = null;
  private phaseEnteredAt = 0;
  private hidden = false;
  private muted = false;
  private disposed = false;

  private heartCount = -1;
  private heartUnits: number[] = [];
  private heartsLow = false;
  private lastStamina = -1;
  private staminaState = '';
  private staminaDash = '';
  private levelText = '';
  private timeText = '';
  private waveText = '';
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
  private xpLabel = '';
  private weaponsSig = '';
  private blessingsSig = '';
  private cooldownEls: HTMLElement[] = [];
  private cooldownCache: number[] = [];
  private choicesSig = '';
  private choices: UpgradeChoice[] = [];
  private choiceLocked = false;
  private endSig = '';
  private lastFrameTime = 0;
  private lastElapsed = 0;
  private lastHoverSound = 0;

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

    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('pointerover', this.onPointerOver);
    window.addEventListener('keydown', this.onKeyDown);

    document.body.dataset.wsUi = 'mounted';
    this.applyPhase('title');
    this.setMuted(false);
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

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.root.classList.toggle('is-hidden', hidden);
    if (hidden) document.body.dataset.wsUiHidden = 'true';
    else delete document.body.dataset.wsUiHidden;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeEventListener('click', this.onClick);
    this.root.removeEventListener('pointerover', this.onPointerOver);
    window.removeEventListener('keydown', this.onKeyDown);
    this.root.remove();
    delete document.body.dataset.wsUi;
    delete document.body.dataset.wsPhase;
    delete document.body.dataset.wsUiHidden;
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
    <p class="ws-title__kicker">An ancient melody stirs upon the plateau</p>
    <h1 class="ws-title__name">WILDSONG</h1>
    <div class="ws-rule" aria-hidden="true"><span></span><i></i><span></span></div>
    <p class="ws-title__subtitle">Echoes of the Ruins</p>
  </header>
  <div class="ws-title__actions">
    <button type="button" class="ws-btn ws-btn--primary" data-action="start">
      <span>Begin Journey</span><kbd>Enter</kbd>
    </button>
    <button type="button" class="ws-btn ws-btn--ghost" data-action="showcase">
      <span>Hero Animation Studio</span>
    </button>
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
        <div class="ws-boss__bar">
          <div class="ws-boss__lag"></div>
          <div class="ws-boss__fill"></div>
          <i class="ws-boss__cap ws-boss__cap--l"></i><i class="ws-boss__cap ws-boss__cap--r"></i>
        </div>
      </div>
    </div>
    <div class="ws-hud__tr">
      <div class="ws-kills" title="Foes vanquished">${ICONS.swords}<strong>0</strong></div>
      <button type="button" class="ws-icon-btn" data-action="mute" aria-label="Mute audio"></button>
      <button type="button" class="ws-icon-btn" data-action="pause" aria-label="Pause" title="Pause (Esc / P)">${ICONS.pause}</button>
    </div>
  </div>
  <div class="ws-banner" aria-live="polite"><span class="ws-banner__text"></span></div>
  <div class="ws-hud__bottom">
    <div class="ws-xp" role="progressbar" aria-label="Spirit experience" aria-valuemin="0" aria-valuemax="100">
      <div class="ws-xp__fill"></div>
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
    <p class="ws-modal__foot">Press <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> or tap a tablet</p>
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
      <div class="ws-pause__settings">
        <button type="button" class="ws-btn ws-btn--ghost" data-action="pause-mute"></button>
        <button type="button" class="ws-btn ws-btn--ghost" data-action="quality">Graphics: High</button>
      </div>
    </div>
    <div class="ws-legend">
      <h3>Controls</h3>
      <dl>
        <dt><kbd>WASD</kbd> <kbd>Arrows</kbd></dt><dd>Move &amp; weave</dd>
        <dt><kbd>Space</kbd> <kbd>Shift</kbd></dt><dd>Wind-Dash (stamina)</dd>
        <dt><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd></dt><dd>Choose blessing</dd>
        <dt><kbd>Esc</kbd> <kbd>P</kbd></dt><dd>Pause / resume</dd>
        <dt><kbd>M</kbd></dt><dd>Toggle audio</dd>
      </dl>
    </div>
  </div>
</section>

<section class="ws-screen ws-modal ws-end" role="dialog" aria-modal="true" aria-labelledby="ws-end-title"></section>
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
      this.choicesSig = '';
      this.choiceLocked = false;
    }
    if (phase !== 'victory' && phase !== 'gameover') this.endSig = '';
    if (phase === 'playing' && (prev === 'title' || prev === 'gameover' || prev === 'victory')) {
      this.resetHudCaches();
    }
    // Drop any keyboard focus left on a now-hidden control so Space/Enter never re-triggers it.
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.root.contains(active)) active.blur();
  }

  private resetHudCaches(): void {
    this.heartCount = -1;
    this.lastStamina = -1;
    this.bossLag = 1;
    this.bossVisible = false;
    this.bossEl.hidden = true;
    this.root.classList.remove('has-boss');
    this.bannerShown = null;
    this.bannerEl.classList.remove('is-shown');
    this.weaponsSig = '';
    this.blessingsSig = '';
  }

  private isArmed(ms: number): boolean {
    return performance.now() - this.phaseEnteredAt >= ms;
  }

  /* ---------------------------------------------------------------- */
  /* HUD updates                                                       */
  /* ---------------------------------------------------------------- */

  private updateVitals(s: WorldSnapshot): void {
    const p = s.player;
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
    this.heartsEl.setAttribute('aria-label', `Hearts ${Math.ceil(hp)} of ${Math.round(maxHp)}`);
    const low = hp > 0 && hp <= maxHp * 0.25;
    if (low !== this.heartsLow) {
      this.heartsLow = low;
      this.heartsEl.classList.toggle('is-low', low);
    }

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

    const lv = `${p.level}`;
    if (lv !== this.levelText) {
      const leveled = this.levelText !== '';
      this.levelText = lv;
      this.levelValueEl.textContent = lv;
      if (leveled) this.retrigger(this.levelValueEl.parentElement as HTMLElement, 'is-bump');
    }
  }

  private updateClock(s: WorldSnapshot): void {
    const t = formatTime(s.elapsed);
    if (t !== this.timeText) {
      this.timeText = t;
      this.timeEl.textContent = t;
    }
    const label = s.waveLabel ? `Wave ${s.waveNumber} · ${s.waveLabel}` : `Wave ${s.waveNumber}`;
    const wave = s.endlessMode ? `Endless Wilds · ${label}` : label;
    if (wave !== this.waveText) {
      this.waveText = wave;
      this.waveEl.textContent = wave;
      this.waveEl.classList.toggle('is-endless', s.endlessMode);
    }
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
    if (text && text === this.bannerShown && !refreshed) {
      if (elapsed - this.bannerShownAtElapsed > 1.45) {
        this.bannerEl.classList.remove('is-shown');
      }
      return;
    }
    this.bannerShown = text;
    if (text) {
      this.bannerShownAtElapsed = elapsed;
      this.bannerTextEl.textContent = text;
      this.bannerEl.dataset.tone = bannerTone(text);
      this.bannerEl.classList.remove('is-shown');
      void this.bannerEl.offsetWidth; // restart slide-in animation
      this.bannerEl.classList.add('is-shown');
    } else {
      this.bannerEl.classList.remove('is-shown');
    }
  }

  private updateCounters(s: WorldSnapshot): void {
    const kills = formatCompact(s.player.kills);
    if (kills !== this.killsText) {
      this.killsText = kills;
      this.killsEl.textContent = kills;
    }
    const ratio = Math.max(0, Math.min(1, s.player.xp / Math.max(1, s.player.xpToNext)));
    const xp = ratio.toFixed(3);
    if (xp !== this.xpText) {
      this.xpText = xp;
      this.xpFillEl.style.transform = `scaleX(${xp})`;
      this.xpEl.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    }
    const label = `${Math.floor(s.player.xp)} / ${Math.ceil(s.player.xpToNext)}`;
    if (label !== this.xpLabel) {
      this.xpLabel = label;
      this.xpLabelEl.textContent = label;
    }
  }

  private updateDock(weapons: WeaponSlotState[], blessings: BlessingSlotState[]): void {
    const wSig = weapons.map((w) => `${w.id}:${w.level}:${w.evolved ? 1 : 0}`).join('|');
    if (wSig !== this.weaponsSig) {
      const prevIds = new Set(this.weaponsSig.split('|').map((x) => x.split(':')[0]));
      const prevSig = this.weaponsSig;
      this.weaponsSig = wSig;
      this.dockWeaponsEl.innerHTML = weapons
        .map((w) => {
          const name = w.evolved ? w.evolvedName || w.name : w.name;
          const fresh = prevSig !== '' && !prevIds.has(w.id);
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

    const bSig = blessings.map((b) => `${b.id}:${b.level}`).join('|');
    if (bSig !== this.blessingsSig) {
      this.blessingsSig = bSig;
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
  }

  /* ---------------------------------------------------------------- */
  /* Level-up drawer                                                   */
  /* ---------------------------------------------------------------- */

  private updateLevelUp(s: WorldSnapshot): void {
    const sig = `${s.player.level}#${s.upgradeChoices.map((c) => c.id).join('|')}`;
    if (sig === this.choicesSig) return;
    this.choicesSig = sig;
    this.choices = s.upgradeChoices.slice(0, 3);
    this.choiceLocked = false;
    this.phaseEnteredAt = performance.now();
    this.levelupSubEl.textContent = `Level ${s.player.level} reached · choose a relic`;
    this.cardsEl.innerHTML = this.choices.map((c, i) => this.cardHtml(c, i)).join('');
  }

  private cardHtml(c: UpgradeChoice, index: number): string {
    const classes = ['ws-card'];
    if (c.isEvolution || c.kind === 'evolution') classes.push('ws-card--evolution');
    else if (c.isNew) classes.push('ws-card--new');
    if (c.kind === 'heal') classes.push('ws-card--heal');
    let badge: string;
    if (c.isEvolution || c.kind === 'evolution') badge = '<span class="ws-card__ribbon">Evolution</span>';
    else if (c.kind === 'heal') badge = '<span class="ws-card__badge ws-card__badge--heal">Restore</span>';
    else if (c.isNew) badge = '<span class="ws-card__badge ws-card__badge--new">New</span>';
    else badge = `<span class="ws-card__badge">LV ${c.currentLevel} <b>→</b> ${c.nextLevel}</span>`;
    const subtitle = c.subtitle || choiceKindLabel(c);
    const synergy = c.synergyHint
      ? `<span class="ws-card__synergy">${ICONS.spark}<span>${escapeHtml(c.synergyHint)}</span></span>`
      : '';
    return `<button type="button" class="${classes.join(' ')}" data-choice-index="${index}" style="--i:${index}"
  aria-label="${escapeHtml(`${index + 1}: ${c.title}. ${c.description}`)}">
  <kbd class="ws-card__key">${index + 1}</kbd>
  ${badge}
  <span class="ws-card__emblem">${choiceIcon(c)}</span>
  <span class="ws-card__body">
    <span class="ws-card__kind">${escapeHtml(subtitle)}</span>
    <span class="ws-card__title">${escapeHtml(c.title)}</span>
    <span class="ws-card__desc">${escapeHtml(c.description)}</span>
    ${synergy}
  </span>
</button>`;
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
    const sig = `${s.phase}#${s.player.kills}#${s.player.level}#${Math.floor(s.elapsed)}#${s.weapons.length}`;
    if (sig === this.endSig) return;
    this.endSig = sig;
    const victory = s.phase === 'victory';
    this.endEl.dataset.variant = victory ? 'victory' : 'defeat';

    const weapons = [...s.weapons].sort((a, b) => b.totalDamage - a.totalDamage);
    const maxDamage = Math.max(1, ...weapons.map((w) => w.totalDamage));
    const totalDamage = weapons.reduce((sum, w) => sum + w.totalDamage, 0);
    const rows = weapons
      .map((w) => {
        const pct = Math.max(2, (w.totalDamage / maxDamage) * 100);
        const share = totalDamage > 0 ? Math.round((w.totalDamage / totalDamage) * 100) : 0;
        const name = w.evolved ? w.evolvedName || w.name : w.name;
        return `<li class="ws-dmg${w.evolved ? ' is-evolved' : ''}">
  <span class="ws-dmg__icon">${weaponIcon(w.id)}</span>
  <span class="ws-dmg__main">
    <span class="ws-dmg__name">${escapeHtml(name)} <em>LV ${w.level}</em></span>
    <span class="ws-dmg__bar"><i style="transform:scaleX(${(pct / 100).toFixed(3)})"></i></span>
  </span>
  <span class="ws-dmg__val">${formatCompact(w.totalDamage)}<small>${share}%</small></span>
</li>`;
      })
      .join('');

    const actions = victory
      ? `<button type="button" class="ws-btn ws-btn--primary" data-action="endless"><span>Enter Endless Wilds</span><kbd>E</kbd></button>
         <button type="button" class="ws-btn ws-btn--ghost" data-action="restart"><span>Play Again</span><kbd>Enter</kbd></button>`
      : `<button type="button" class="ws-btn ws-btn--primary" data-action="restart">${ICONS.restart}<span>Rise Again</span><kbd>Enter</kbd></button>`;

    this.endEl.innerHTML = `
<div class="ws-panel ws-end__panel">
  <header class="ws-end__head">
    <div class="ws-end__crest">${ICONS.crest}</div>
    <p class="ws-end__kicker">${victory ? 'The plateau sings once more' : 'The wilds grow quiet…'}</p>
    <h2 id="ws-end-title" class="ws-end__title">${victory ? 'Victory' : 'Fallen'}</h2>
    <p class="ws-end__sub">${victory ? 'The Ancient Warden has been vanquished' : 'Aelion kneels as the ancient song fades'}</p>
  </header>
  <dl class="ws-stats">
    <div class="ws-stat">${ICONS.hourglass}<dt>Time Survived</dt><dd>${formatTime(s.elapsed)}</dd></div>
    <div class="ws-stat">${ICONS.spark}<dt>Level Reached</dt><dd>${s.player.level}</dd></div>
    <div class="ws-stat">${ICONS.swords}<dt>Foes Vanquished</dt><dd>${formatCompact(s.player.kills)}</dd></div>
  </dl>
  ${
    rows
      ? `<section class="ws-breakdown"><h3>Relic Damage</h3><ol>${rows}</ol></section>`
      : ''
  }
  <div class="ws-end__actions">${actions}</div>
</div>`;
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                             */
  /* ---------------------------------------------------------------- */

  private readonly onClick = (event: MouseEvent): void => {
    if (this.hidden) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const card = target.closest<HTMLElement>('[data-choice-index]');
    if (card && this.root.contains(card)) {
      card.blur();
      this.choose(Number(card.dataset.choiceIndex));
      return;
    }
    const btn = target.closest<HTMLElement>('[data-action]');
    if (!btn || !this.root.contains(btn)) return;
    btn.blur();
    this.runAction(btn.dataset.action ?? '');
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

  private runAction(action: string): void {
    const phase = this.phase;
    switch (action) {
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
  /* Helpers                                                           */
  /* ---------------------------------------------------------------- */

  private retrigger(node: HTMLElement, className: string): void {
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
  }
}
