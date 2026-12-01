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
    if (!isPrimaryButton(event)) return;
    event.preventDefault();
    // A second finger on the stick never steals it from the first.
    if (this.pointerState.active && this.pointerState.id !== event.pointerId) return;
    const rect = this.stick.getBoundingClientRect();
    this.pointerState.active = true;
    this.pointerState.id = event.pointerId;
    this.pointerState.centerX = rect.left + rect.width / 2;
    this.pointerState.centerY = rect.top + rect.height / 2;
    this.pointerState.radius = Math.max(1, rect.width * KNOB_TRAVEL_RATIO);
    this.stick.dataset.active = 'true';
    try {
      this.stick.setPointerCapture(event.pointerId);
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
    if (!isPrimaryButton(event)) return;
    event.preventDefault();
    this.dashPointerId = event.pointerId;
    try {
      // Capture keeps the press alive while a thumb rolls slightly off the emblem.
      this.dashButton.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic test events do not always have a capturable pointer id.
    }
    this.setDash(true);
  };

  private readonly onDashUp = (event: PointerEvent) => {
    if (this.dashPointerId !== null && event.pointerId !== this.dashPointerId) return;
    if (event.cancelable) event.preventDefault();
    this.dashPointerId = null;
    this.setDash(false);
  };

  private readonly onDashLeave = (event: PointerEvent) => {
    // With pointer capture active the press survives leaving the button; without it, release.
    if (this.dashPointerId !== event.pointerId) return;
    if (this.dashButton.hasPointerCapture?.(event.pointerId)) return;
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
    private readonly stick: HTMLElement,
    private readonly knob: HTMLElement,
    private readonly dashButton: HTMLElement,
  ) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.stick.addEventListener('pointerdown', this.onStickDown);
    this.stick.addEventListener('pointermove', this.onStickMove);
    this.stick.addEventListener('pointerup', this.onStickUp);
    this.stick.addEventListener('pointercancel', this.onStickUp);
    this.stick.addEventListener('lostpointercapture', this.onStickUp);
    this.stick.addEventListener('contextmenu', this.onContextMenu);
    this.dashButton.addEventListener('pointerdown', this.onDashDown);
    this.dashButton.addEventListener('pointerup', this.onDashUp);
    this.dashButton.addEventListener('pointercancel', this.onDashUp);
    this.dashButton.addEventListener('lostpointercapture', this.onDashUp);
    this.dashButton.addEventListener('pointerleave', this.onDashLeave);
    this.dashButton.addEventListener('contextmenu', this.onContextMenu);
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
    this.dashPointerId = null;
    this.setDash(false);
    this.releaseStick();
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.stick.removeEventListener('pointerdown', this.onStickDown);
    this.stick.removeEventListener('pointermove', this.onStickMove);
    this.stick.removeEventListener('pointerup', this.onStickUp);
    this.stick.removeEventListener('pointercancel', this.onStickUp);
    this.stick.removeEventListener('lostpointercapture', this.onStickUp);
    this.stick.removeEventListener('contextmenu', this.onContextMenu);
    this.dashButton.removeEventListener('pointerdown', this.onDashDown);
    this.dashButton.removeEventListener('pointerup', this.onDashUp);
    this.dashButton.removeEventListener('pointercancel', this.onDashUp);
    this.dashButton.removeEventListener('lostpointercapture', this.onDashUp);
    this.dashButton.removeEventListener('pointerleave', this.onDashLeave);
    this.dashButton.removeEventListener('contextmenu', this.onContextMenu);
    delete this.stick.dataset.active;
    delete this.dashButton.dataset.pressed;
  }

  private updatePointer(clientX: number, clientY: number): void {
    const dx = clientX - this.pointerState.centerX;
    const dy = clientY - this.pointerState.centerY;
    this.pointer.set(dx / this.pointerState.radius, dy / this.pointerState.radius);
    if (this.pointer.lengthSq() > 1) this.pointer.normalize();
    this.updateKnob();
  }

  private releaseStick(): void {
    this.pointerState.active = false;
    this.pointerState.id = null;
    this.pointer.set(0, 0);
    delete this.stick.dataset.active;
    this.updateKnob();
  }

  private setDash(down: boolean): void {
    // Keyboard dash keeps working while a touch press is released, and vice versa.
    this.dashDown = down || this.keys.has('Space') || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    if (down) this.dashButton.dataset.pressed = 'true';
    else delete this.dashButton.dataset.pressed;
  }

  private updateKnob(): void {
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
