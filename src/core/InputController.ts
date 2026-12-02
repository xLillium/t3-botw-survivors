import * as THREE from 'three';

type PointerState = {
  active: boolean;
  id: number | null;
  centerX: number;
  centerY: number;
  /** Max knob travel in px (and full-deflection radius), from the live stick width. */
  radius: number;
};

/** Knob travel as a fraction of the stick's rendered width, so every phone width feels identical. */
const KNOB_TRAVEL_RATIO = 0.34;

export class InputController {
  private readonly events = new AbortController();
  private readonly moveZone: HTMLElement | null;
  private captureTarget: HTMLElement | null = null;
  private readonly keys = new Set<string>();
  private readonly pointer = new THREE.Vector2();
  private readonly keyVector = new THREE.Vector2();
  private readonly pointerState: PointerState = {
    active: false,
    id: null,
    centerX: 0,
    centerY: 0,
    radius: 1,
  };

  private dashDown = false;
  private dashPointerId: number | null = null;

  private readonly onKeyDown = (event: KeyboardEvent) => {
    this.keys.add(event.code);
    if (event.code === 'Space' || event.code === 'ShiftLeft' || event.code === 'ShiftRight') {
      this.dashDown = true;
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    this.keys.delete(event.code);
    if (event.code === 'Space' || event.code === 'ShiftLeft' || event.code === 'ShiftRight') {
      this.dashDown =
        this.dashPointerId !== null ||
        this.keys.has('Space') ||
        this.keys.has('ShiftLeft') ||
        this.keys.has('ShiftRight');
    }
  };

  private readonly onStickDown = (event: PointerEvent) => {
    if (!this.stick || !isPrimaryButton(event) || this.pointerState.active) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    const floating = target === this.moveZone;
    const rect = this.stick.getBoundingClientRect();
    // A thumb can land again during the return animation. Measure the visible
    // center for direct drags and subtract its translation for floating drags.
    const transform = getComputedStyle(this.stick).transform;
    const offset = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
    this.stick.dataset.active = 'true';
    this.pointerState.active = true;
    this.pointerState.id = event.pointerId;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    this.pointerState.centerX = floating ? event.clientX : centerX;
    this.pointerState.centerY = floating ? event.clientY : centerY;
    if (floating) {
      const bounds = target.getBoundingClientRect();
      const halfWidth = Math.min(rect.width, bounds.width) / 2;
      const halfHeight = Math.min(rect.height, bounds.height) / 2;
      const x = THREE.MathUtils.clamp(event.clientX, bounds.left + halfWidth, bounds.right - halfWidth);
      const y = THREE.MathUtils.clamp(event.clientY, bounds.top + halfHeight, bounds.bottom - halfHeight);
      this.stick.style.setProperty('--stick-float-x', (offset.m41 + x - centerX) + 'px');
      this.stick.style.setProperty('--stick-float-y', (offset.m42 + y - centerY) + 'px');
    } else {
      this.stick.style.setProperty('--stick-float-x', offset.m41 + 'px');
      this.stick.style.setProperty('--stick-float-y', offset.m42 + 'px');
    }
    this.pointerState.radius = Math.max(1, rect.width * KNOB_TRAVEL_RATIO);
    this.captureTarget = target;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic test events do not always have a capturable pointer id.
    }
    this.updatePointer(event.clientX, event.clientY);
  };

  private readonly onStickMove = (event: PointerEvent) => {
    if (!this.pointerState.active || event.pointerId !== this.pointerState.id) return;
    event.preventDefault();
    this.updatePointer(event.clientX, event.clientY);
  };

  private readonly onStickUp = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerState.id) return;
    if (event.cancelable) event.preventDefault();
    this.releaseStick();
  };

  private readonly onDashDown = (event: PointerEvent) => {
    if (!this.dashButton || !isPrimaryButton(event) || this.dashPointerId !== null) return;
    event.preventDefault();
    this.dashPointerId = event.pointerId;
    try {
      // Capture keeps the press alive while a thumb rolls slightly off the emblem.
      this.dashButton.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic test events do not always have a capturable pointer id.
    }
    this.setDash(true);
    if (event.pointerType === 'touch') {
      try { navigator.vibrate?.(12); } catch { /* haptics are optional */ }
    }
  };

  private readonly onDashUp = (event: PointerEvent) => {
    if (event.pointerId !== this.dashPointerId) return;
    if (event.cancelable) event.preventDefault();
    this.dashPointerId = null;
    this.setDash(false);
  };

  private readonly onDashLeave = (event: PointerEvent) => {
    // With pointer capture active the press survives leaving the button; without it, release.
    if (this.dashPointerId !== event.pointerId) return;
    if (this.dashButton?.hasPointerCapture?.(event.pointerId)) return;
    this.dashPointerId = null;
    this.setDash(false);
  };

  private readonly onContextMenu = (event: Event) => {
    // Long-press on touch screens must not open the browser context menu mid-fight.
    event.preventDefault();
  };

  private readonly onBlur = () => {
    this.clearInputs();
  };

  constructor(
    private readonly stick: HTMLElement | null,
    private readonly knob: HTMLElement | null,
    private readonly dashButton: HTMLElement | null,
    moveZone?: HTMLElement | null,
  ) {
    this.moveZone = moveZone ?? stick?.parentElement?.querySelector<HTMLElement>('#touch-move-zone') ?? null;
    const options = { signal: this.events.signal };
    window.addEventListener('keydown', this.onKeyDown, options);
    window.addEventListener('keyup', this.onKeyUp, options);
    window.addEventListener('blur', this.onBlur, options);
    window.addEventListener('orientationchange', this.onBlur, options);
    screen.orientation?.addEventListener('change', this.onBlur, options);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clearInputs();
    }, options);
    for (const surface of [stick, this.moveZone]) {
      surface?.addEventListener('pointerdown', this.onStickDown, options);
      surface?.addEventListener('pointermove', this.onStickMove, options);
      surface?.addEventListener('pointerup', this.onStickUp, options);
      surface?.addEventListener('pointercancel', this.onStickUp, options);
      surface?.addEventListener('lostpointercapture', this.onStickUp, options);
      surface?.addEventListener('contextmenu', this.onContextMenu, options);
    }
    dashButton?.addEventListener('pointerdown', this.onDashDown, options);
    dashButton?.addEventListener('pointerup', this.onDashUp, options);
    dashButton?.addEventListener('pointercancel', this.onDashUp, options);
    dashButton?.addEventListener('lostpointercapture', this.onDashUp, options);
    dashButton?.addEventListener('pointerleave', this.onDashLeave, options);
    dashButton?.addEventListener('contextmenu', this.onContextMenu, options);
  }

  readMovement(target: THREE.Vector2): THREE.Vector2 {
    this.keyVector.set(0, 0);
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) this.keyVector.x -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) this.keyVector.x += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) this.keyVector.y -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) this.keyVector.y += 1;

    target.copy(this.keyVector).add(this.pointer);
    if (target.lengthSq() > 1) target.normalize();
    return target;
  }

  isDashHeld(): boolean {
    return this.dashDown;
  }

  clearInputs(): void {
    this.keys.clear();
    if (this.dashPointerId !== null && this.dashButton?.hasPointerCapture(this.dashPointerId)) {
      this.dashButton.releasePointerCapture(this.dashPointerId);
    }
    this.dashPointerId = null;
    this.setDash(false);
    this.releaseStick();
  }

  dispose(): void {
    this.events.abort();
    this.clearInputs();
  }

  private updatePointer(clientX: number, clientY: number): void {
    const dx = clientX - this.pointerState.centerX;
    const dy = clientY - this.pointerState.centerY;
    this.pointer.set(dx / this.pointerState.radius, dy / this.pointerState.radius);
    if (this.pointer.lengthSq() > 1) this.pointer.normalize();
    this.updateKnob();
  }

  private releaseStick(): void {
    const id = this.pointerState.id;
    if (id !== null && this.captureTarget?.hasPointerCapture(id)) this.captureTarget.releasePointerCapture(id);
    this.captureTarget = null;
    this.pointerState.active = false;
    this.pointerState.id = null;
    this.pointer.set(0, 0);
    if (this.stick) {
      delete this.stick.dataset.active;
      this.stick.style.setProperty('--stick-float-x', '0px');
      this.stick.style.setProperty('--stick-float-y', '0px');
    }
    this.updateKnob();
  }

  private setDash(down: boolean): void {
    // Keyboard dash keeps working while a touch press is released, and vice versa.
    this.dashDown = down || this.keys.has('Space') || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    if (!this.dashButton) return;
    if (down) this.dashButton.dataset.pressed = 'true';
    else delete this.dashButton.dataset.pressed;
  }

  private updateKnob(): void {
    const mag = this.pointer.length();
    this.stick?.style.setProperty('--stick-mag', mag.toFixed(3));
    if (mag > 0.001) {
      // CSS conic-gradient convention: 0deg = up (12 o'clock), increasing clockwise.
      const deg = (THREE.MathUtils.radToDeg(Math.atan2(this.pointer.x, -this.pointer.y)) + 360) % 360;
      this.stick?.style.setProperty('--stick-angle', deg.toFixed(1) + 'deg');
    }
    if (!this.knob) return;
    const travel = this.pointerState.radius;
    const x = (this.pointer.x * travel).toFixed(1);
    const y = (this.pointer.y * travel).toFixed(1);
    this.knob.style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`;
  }
}

function isPrimaryButton(event: PointerEvent): boolean {
  // Touch and pen always qualify; mouse only with the main button (no right-click drags).
  return event.pointerType !== 'mouse' || event.button === 0;
}
