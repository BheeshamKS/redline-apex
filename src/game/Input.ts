import type { BikeInput } from './types.ts';

const PREVENT_DEFAULT = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
const DEADZONE = 0.14;

export interface InputFrame {
  bike: BikeInput;
  camera: boolean; // C / gamepad Y
  pause: boolean; // Esc or P / gamepad Start
  restart: boolean; // R / gamepad Back
  mute: boolean; // M / gamepad LB
  confirm: boolean; // Enter / gamepad A
  any: boolean; // any key, click or pad press this frame (unlocks audio)
}

interface TouchState {
  left: boolean;
  right: boolean;
  throttle: boolean;
  brake: boolean;
  boost: boolean;
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

function curveStick(v: number): number {
  if (Math.abs(v) < DEADZONE) return 0;
  const n = clamp((Math.abs(v) - DEADZONE) / (1 - DEADZONE), 0, 1);
  return Math.sign(v) * Math.pow(n, 1.45);
}

/**
 * Unified controls: keyboard, standard gamepad (left stick steers, triggers
 * throttle / front brake) and on-screen touch buttons for phones and tablets.
 */
export class InputManager {
  private readonly down = new Set<string>();
  private readonly edges = { camera: false, pause: false, restart: false, mute: false, confirm: false, any: false };
  private readonly touch: TouchState = { left: false, right: false, throttle: false, brake: false, boost: false };
  private touchBoost = false;
  private padButtons: boolean[] = [];
  private padConnected = false;
  private attached = false;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (PREVENT_DEFAULT.has(event.code)) event.preventDefault();
    if (event.repeat) return;
    this.down.add(event.code);
    this.edges.any = true;
    switch (event.code) {
      case 'KeyC':
        this.edges.camera = true;
        break;
      case 'Escape':
      case 'KeyP':
        this.edges.pause = true;
        break;
      case 'KeyR':
        this.edges.restart = true;
        break;
      case 'KeyM':
        this.edges.mute = true;
        break;
      case 'Enter':
      case 'NumpadEnter':
        this.edges.confirm = true;
        break;
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.down.delete(event.code);
  };

  private readonly onBlur = (): void => {
    this.down.clear();
    this.touch.left = this.touch.right = this.touch.throttle = this.touch.brake = this.touch.boost = false;
  };

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.edges.any = true;
    const target = event.target;
    if (target instanceof HTMLElement && target.dataset.touch) {
      event.preventDefault();
      this.setTouch(target.dataset.touch, true);
      try {
        target.setPointerCapture?.(event.pointerId);
      } catch {
        // The pointer may already be gone (or be synthetic); the button still works.
      }
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const target = event.target;
    if (target instanceof HTMLElement && target.dataset.touch) this.setTouch(target.dataset.touch, false);
  };

  private readonly onTouchStart = (): void => {
    document.body.classList.add('touch-on');
  };

  private setTouch(action: string, value: boolean): void {
    switch (action) {
      case 'left':
        this.touch.left = value;
        break;
      case 'right':
        this.touch.right = value;
        break;
      case 'throttle':
        this.touch.throttle = value;
        break;
      case 'brake':
        this.touch.brake = value;
        break;
      case 'boost':
        this.touch.boost = value;
        break;
    }
  }

  attach(touchRoot?: HTMLElement | null): void {
    if (this.attached) return;
    this.attached = true;
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerdown', this.onPointerDown, { passive: false });
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    window.addEventListener('touchstart', this.onTouchStart, { passive: true });
    if (touchRoot) this.buildTouchControls(touchRoot);
    if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch-on');
    window.addEventListener('gamepadconnected', () => (this.padConnected = true));
    window.addEventListener('gamepaddisconnected', () => (this.padConnected = false));
  }

  private buildTouchControls(root: HTMLElement): void {
    const make = (action: string, label: string, cls: string): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `touch-btn ${cls}`;
      b.dataset.touch = action;
      b.textContent = label;
      b.setAttribute('aria-label', action);
      b.tabIndex = -1;
      return b;
    };
    root.innerHTML = '';
    const left = document.createElement('div');
    left.className = 'touch-group touch-steer';
    left.append(make('left', '◀', 'steer'), make('right', '▶', 'steer'));
    const right = document.createElement('div');
    right.className = 'touch-group touch-drive';
    right.append(make('brake', 'BRAKE', 'brake'), make('throttle', 'GAS', 'gas'), make('boost', 'BOOST', 'boost'));
    root.append(left, right);
  }

  /** Drop touch presses and one-shot edges. Held keys stay held: a key pressed during
   *  the countdown or pause keeps working when the race resumes (no stray keydown). */
  releaseAll(): void {
    this.touch.left = this.touch.right = this.touch.throttle = this.touch.brake = this.touch.boost = false;
    this.edges.camera = this.edges.pause = this.edges.restart = this.edges.mute = this.edges.confirm = this.edges.any = false;
  }

  poll(): InputFrame {
    const held = (...codes: string[]): boolean => codes.some((c) => this.down.has(c));
    const brakeKey = held('KeyS', 'ArrowDown');
    let throttle = held('KeyW', 'ArrowUp') ? 1 : 0;
    let frontBrake = brakeKey ? 1 : 0;
    // S is the main brake: full front plus a light rear share for stability.
    let rearBrake = held('Space') ? 1 : brakeKey ? 0.15 : 0;
    let steer = (held('KeyD', 'ArrowRight') ? 1 : 0) - (held('KeyA', 'ArrowLeft') ? 1 : 0);
    let boost = held('ShiftLeft', 'ShiftRight');

    // --- Touch -------------------------------------------------------------------
    if (this.touch.left) steer -= 1;
    if (this.touch.right) steer += 1;
    if (this.touch.throttle) throttle = Math.max(throttle, 1);
    if (this.touch.brake) {
      throttle = 0;
      frontBrake = Math.max(frontBrake, 1);
      rearBrake = Math.max(rearBrake, 0.15);
    }
    if (this.touch.boost) boost = true;

    // --- Gamepad -----------------------------------------------------------------
    let pad: Gamepad | null = null;
    if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      try {
        const pads = navigator.getGamepads();
        for (const p of pads) {
          if (p && p.connected) {
            pad = p;
            break;
          }
        }
      } catch {
        pad = null;
      }
    }
    if (pad) {
      const btn = (i: number): number => (pad && pad.buttons[i] ? (pad.buttons[i] as GamepadButton).value : 0);
      const pressed = (i: number): boolean => btn(i) > 0.5;
      const prev = this.padButtons;
      const edge = (i: number): boolean => pressed(i) && !prev[i];
      if (edge(3)) this.edges.camera = true;
      if (edge(9)) this.edges.pause = true;
      if (edge(8)) this.edges.restart = true;
      if (edge(4)) this.edges.mute = true;
      if (edge(0)) this.edges.confirm = true;
      if (pad.buttons.some((b) => b.pressed)) this.edges.any = true;
      this.padButtons = pad.buttons.map((b) => b.pressed || b.value > 0.5);

      const stick = curveStick(pad.axes[0] ?? 0);
      if (Math.abs(stick) > Math.abs(steer)) steer = stick;
      if (btn(7) > 0.05) throttle = Math.max(throttle, btn(7));
      frontBrake = Math.max(frontBrake, btn(6), pressed(1) ? 1 : 0);
      if (pressed(0) || pressed(2)) boost = true;
    } else if (this.padConnected) {
      this.padConnected = false;
    }
    void this.touchBoost;

    const frame: InputFrame = {
      bike: {
        throttle: clamp(throttle, 0, 1),
        frontBrake: clamp(frontBrake, 0, 1),
        rearBrake: clamp(rearBrake, 0, 1),
        steer: clamp(steer, -1, 1),
        boost,
      },
      camera: this.edges.camera,
      pause: this.edges.pause,
      restart: this.edges.restart,
      mute: this.edges.mute,
      confirm: this.edges.confirm,
      any: this.edges.any,
    };
    this.edges.camera = this.edges.pause = this.edges.restart = this.edges.mute = this.edges.confirm = this.edges.any = false;
    return frame;
  }
}
