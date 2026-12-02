export interface MobileEnvState {
  isMobile: boolean;
  isTouch: boolean;
  isPortrait: boolean;
  isLandscape: boolean;
  isStandalone: boolean;
  isFullscreen: boolean;
  canInstallPrompt: boolean;
  isIosSafari: boolean;
  canFullscreen: boolean;
  installDismissed: boolean;
  rotatePromptDismissed: boolean;
  rotatedMidRun: boolean;
}

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const INSTALL_DISMISSED = 'wildsong.pwa.installDismissed';
const rootElement = () => document.documentElement as HTMLElement & { webkitRequestFullscreen?(): void };
const fullscreenDocument = () =>
  document as Document & {
    webkitFullscreenElement?: Element;
    webkitFullscreenEnabled?: boolean;
    webkitExitFullscreen?(): void;
  };
const fullscreenElement = () => document.fullscreenElement ?? fullscreenDocument().webkitFullscreenElement;

// Module-scoped capture ensures a Hero Studio round trip (Game.dispose -> new Game)
// never drops the browser's one-shot beforeinstallprompt event.
let sharedDeferredInstallPrompt: InstallPrompt | null = null;
const installPromptSubscribers = new Set<() => void>();
let installPromptListenerBound = false;

function ensureGlobalInstallListeners(): void {
  if (installPromptListenerBound || typeof window === 'undefined') return;
  installPromptListenerBound = true;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    sharedDeferredInstallPrompt = event as InstallPrompt;
    for (const notify of installPromptSubscribers) notify();
  });
  window.addEventListener('appinstalled', () => {
    sharedDeferredInstallPrompt = null;
    for (const notify of installPromptSubscribers) notify();
  });
}

export class MobilePwa {
  private readonly events = new AbortController();
  private readonly listeners = new Set<(state: MobileEnvState) => void>();
  private readonly fullscreen = matchMedia('(display-mode: fullscreen)');
  private readonly standalone = matchMedia('(display-mode: standalone)');
  private active = false;
  private wakeLock: WakeLockSentinel | null = null;
  private requestingLock = false;
  private installDismissed = false;
  private rotatePromptDismissed = false;
  private rotatedMidRun = false;
  private state: MobileEnvState;

  constructor(onChange?: (state: MobileEnvState) => void) {
    ensureGlobalInstallListeners();
    try { this.installDismissed = localStorage.getItem(INSTALL_DISMISSED) === '1'; } catch { /* private browsing */ }
    this.state = this.detect();
    if (onChange) this.listeners.add(onChange);
    installPromptSubscribers.add(this.refresh);
    this.syncViewportVars();
    const options = { signal: this.events.signal };
    window.addEventListener('resize', this.onResize, options);
    window.addEventListener('orientationchange', this.onResize, options);
    window.visualViewport?.addEventListener('resize', this.onResize, options);
    window.visualViewport?.addEventListener('scroll', this.onResize, options);
    this.fullscreen.addEventListener('change', this.refresh, options);
    this.standalone.addEventListener('change', this.refresh, options);
    document.addEventListener('fullscreenchange', this.refresh, options);
    document.addEventListener('webkitfullscreenchange', this.refresh, options);
    document.addEventListener('visibilitychange', this.syncWakeLock, options);
  }

  registerServiceWorker(): void {
    try {
      if ('serviceWorker' in navigator && (import.meta.env.PROD || window.location.search.includes('sw=1'))) {
        void navigator.serviceWorker.register('/sw.js').catch(() => {});
      }
    } catch { /* registration can be disabled by browser policy */ }
  }

  getState(): MobileEnvState { return { ...this.state }; }

  onStateChange(fn: (state: MobileEnvState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  setActiveGameplay(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    void this.syncWakeLock();
  }

  async requestInstall(): Promise<'accepted' | 'dismissed' | 'ios-guide' | 'unavailable'> {
    const event = sharedDeferredInstallPrompt;
    if (!event) return this.state.isIosSafari ? 'ios-guide' : 'unavailable';
    sharedDeferredInstallPrompt = null;
    try {
      const prompting = event.prompt();
      this.refresh();
      await prompting;
      const { outcome } = await event.userChoice;
      if (outcome === 'dismissed') this.dismissInstall();
      return outcome;
    } catch {
      this.refresh();
      return 'unavailable';
    }
  }

  async toggleFullscreen(): Promise<boolean> {
    try {
      if (fullscreenElement()) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else fullscreenDocument().webkitExitFullscreen?.();
      } else {
        if (!this.state.canFullscreen) return false;
        if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
        else rootElement().webkitRequestFullscreen?.();
        if (this.state.isMobile) await this.tryLockLandscape();
      }
    } catch { /* fullscreen can require a fresh user gesture */ }
    this.refresh();
    return this.state.isFullscreen;
  }

  async tryLockLandscape(): Promise<boolean> {
    try {
      const orientation = screen.orientation as ScreenOrientation & { lock?(mode: 'landscape'): Promise<void> };
      if (!orientation?.lock) return false;
      await orientation.lock('landscape');
      return true;
    } catch { return false; }
  }

  dismissInstall(): void {
    this.installDismissed = true;
    try { localStorage.setItem(INSTALL_DISMISSED, '1'); } catch { /* keep in memory */ }
    this.refresh();
  }

  dismissRotatePrompt(): void {
    this.rotatePromptDismissed = true;
    this.rotatedMidRun = false;
    this.refresh();
  }

  syncViewportVars(): void {
    const viewport = window.visualViewport;
    const style = document.documentElement.style;
    style.setProperty('--ws-app-height', (viewport?.height ?? window.innerHeight) + 'px');
    style.setProperty('--ws-app-width', (viewport?.width ?? window.innerWidth) + 'px');
  }

  dispose(): void {
    this.events.abort();
    installPromptSubscribers.delete(this.refresh);
    this.listeners.clear();
    this.active = false;
    const style = document.documentElement.style;
    style.removeProperty('--ws-app-height');
    style.removeProperty('--ws-app-width');
    void this.syncWakeLock();
  }

  private readonly onResize = () => {
    this.syncViewportVars();
    this.refresh();
  };

  private detect(): MobileEnvState {
    const touchPoints = navigator.maxTouchPoints;
    const ua = navigator.userAgent;
    const isTouch = matchMedia('(pointer: coarse)').matches ||
      (touchPoints > 0 && matchMedia('(hover: none)').matches);
    const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && touchPoints > 1);
    const isStandalone = this.fullscreen.matches || this.standalone.matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const isIosSafari = isIos && !isStandalone;
    const isPortrait = window.innerHeight > window.innerWidth;
    const fsDoc = fullscreenDocument();
    const fsEnabled = document.fullscreenEnabled ?? fsDoc.webkitFullscreenEnabled ?? true;
    return {
      isMobile: isTouch && (Math.min(window.innerWidth, window.innerHeight) <= 600 || isIos || /Android|Mobi/i.test(ua)),
      isTouch, isPortrait, isLandscape: !isPortrait, isStandalone,
      isFullscreen: Boolean(fullscreenElement()) || this.fullscreen.matches,
      canInstallPrompt: !!sharedDeferredInstallPrompt, isIosSafari,
      canFullscreen: Boolean(fsEnabled && (rootElement().requestFullscreen || rootElement().webkitRequestFullscreen)) && !isIosSafari,
      installDismissed: this.installDismissed, rotatePromptDismissed: this.rotatePromptDismissed,
      rotatedMidRun: this.rotatedMidRun,
    };
  }

  private readonly refresh = () => {
    const next = this.detect();
    if (next.isLandscape || !next.isMobile) this.rotatedMidRun = false;
    else if (this.active && this.state.isLandscape && !this.rotatePromptDismissed) this.rotatedMidRun = true;
    next.rotatedMidRun = this.rotatedMidRun;
    for (const key of Object.keys(next) as (keyof MobileEnvState)[]) {
      if (next[key] === this.state[key]) continue;
      this.state = next;
      for (const fn of this.listeners) fn(this.getState());
      break;
    }
  };

  private readonly syncWakeLock = async (): Promise<void> => {
    if (!this.active || document.hidden || this.events.signal.aborted) {
      const lock = this.wakeLock;
      this.wakeLock = null;
      await lock?.release().catch(() => {});
      return;
    }
    if (this.requestingLock || (this.wakeLock && !this.wakeLock.released)) return;
    this.requestingLock = true;
    try {
      if (!navigator.wakeLock) return;
      const lock = await navigator.wakeLock.request('screen');
      if (!this.active || document.hidden || this.events.signal.aborted) void lock.release().catch(() => {});
      else this.wakeLock = lock;
    } catch { /* unavailable in low power mode or restricted contexts */ }
    finally { this.requestingLock = false; }
  };
}
