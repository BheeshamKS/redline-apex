import { TUNING } from '../config/tuning.ts';
import type { BikeState } from '../game/types.ts';

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Synthesised race audio (no sample files): engine note from RPM and throttle,
 * wind and tyre noise with speed and slip, boost hiss, crash impact and UI beeps.
 * Nothing is created until unlock() runs from a user gesture.
 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private engineOscs: OscillatorNode[] = [];
  private engineOscGains: GainNode[] = [];
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private tyreGain!: GainNode;
  private tyreFilter!: BiquadFilterNode;
  private boostGain!: GainNode;
  private noiseBuffer!: AudioBuffer;
  private muted = false;
  private volume = 0.85;

  get ready(): boolean {
    return this.ctx !== null;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Create the audio graph. Must be called from a click / key / touch handler. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    comp.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(comp);

    // Two seconds of white noise shared by wind, tyres, boost and crashes.
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let seed = 1234567;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    this.noiseBuffer = buf;

    // --- Engine: stacked oscillators through a low-pass ---------------------------
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 500;
    this.engineFilter.Q.value = 1.4;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.0001;
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);
    // Harmonics of the firing frequency: half (rumble), 1, 2 (rasp) and 4 (howl).
    const parts: { mult: number; type: OscillatorType; gain: number }[] = [
      { mult: 0.5, type: 'square', gain: 0.32 },
      { mult: 1, type: 'sawtooth', gain: 0.5 },
      { mult: 2, type: 'sawtooth', gain: 0.28 },
      { mult: 4, type: 'sawtooth', gain: 0.12 },
    ];
    for (const p of parts) {
      const osc = ctx.createOscillator();
      osc.type = p.type;
      osc.frequency.value = 40 * p.mult;
      const g = ctx.createGain();
      g.gain.value = p.gain;
      osc.connect(g);
      g.connect(this.engineFilter);
      osc.start();
      this.engineOscs.push(osc);
      this.engineOscGains.push(g);
    }

    // --- Wind ---------------------------------------------------------------------
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = buf;
    windSrc.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 700;
    this.windFilter.Q.value = 0.6;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    windSrc.start();

    // --- Tyre scrub ---------------------------------------------------------------
    const tyreSrc = ctx.createBufferSource();
    tyreSrc.buffer = buf;
    tyreSrc.loop = true;
    tyreSrc.playbackRate.value = 1.3;
    this.tyreFilter = ctx.createBiquadFilter();
    this.tyreFilter.type = 'bandpass';
    this.tyreFilter.frequency.value = 1100;
    this.tyreFilter.Q.value = 2.2;
    this.tyreGain = ctx.createGain();
    this.tyreGain.gain.value = 0;
    tyreSrc.connect(this.tyreFilter);
    this.tyreFilter.connect(this.tyreGain);
    this.tyreGain.connect(this.master);
    tyreSrc.start();

    // --- Boost hiss ---------------------------------------------------------------
    const boostSrc = ctx.createBufferSource();
    boostSrc.buffer = buf;
    boostSrc.loop = true;
    boostSrc.playbackRate.value = 1.7;
    const boostFilter = ctx.createBiquadFilter();
    boostFilter.type = 'highpass';
    boostFilter.frequency.value = 2400;
    this.boostGain = ctx.createGain();
    this.boostGain.gain.value = 0;
    boostSrc.connect(boostFilter);
    boostFilter.connect(this.boostGain);
    this.boostGain.connect(this.master);
    boostSrc.start();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Silence everything while paused or in the menu. */
  fadeOut(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.engineGain.gain.setTargetAtTime(0.0001, t, 0.08);
    this.windGain.gain.setTargetAtTime(0, t, 0.08);
    this.tyreGain.gain.setTargetAtTime(0, t, 0.08);
    this.boostGain.gain.setTargetAtTime(0, t, 0.08);
  }

  /** Per-frame mix update from the player's bike state. `active` is false when paused or in menus. */
  update(state: BikeState, speedKmh: number, active: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    if (!active || state.crashed) {
      this.fadeOut();
      return;
    }
    const e = TUNING.engine;
    const rpmFrac = clamp((state.rpm - e.idleRpm) / (e.redlineRpm - e.idleRpm), 0, 1);
    const throttle = clamp(state.throttle, 0, 1);
    const firing = (state.rpm / 60) * 2; // Hz, two firing pulses per crank turn
    for (let i = 0; i < this.engineOscs.length; i++) {
      const mult = [0.5, 1, 2, 4][i];
      const target = Math.max(18, firing * mult);
      this.engineOscs[i].frequency.setTargetAtTime(target, t, 0.03);
      const load = i === 3 ? 0.4 + throttle * 0.6 : 0.55 + throttle * 0.45;
      this.engineOscGains[i].gain.setTargetAtTime([0.32, 0.5, 0.28, 0.12][i] * load, t, 0.05);
    }
    this.engineFilter.frequency.setTargetAtTime(320 + throttle * 1500 + rpmFrac * 2300, t, 0.04);
    this.engineGain.gain.setTargetAtTime(0.055 + throttle * 0.085 + rpmFrac * 0.04, t, 0.05);

    const speedFrac = clamp(speedKmh / 280, 0, 1);
    this.windGain.gain.setTargetAtTime(0.3 * Math.pow(speedFrac, 1.7), t, 0.1);
    this.windFilter.frequency.setTargetAtTime(450 + speedFrac * 1100, t, 0.1);

    const slip = clamp(Math.abs(state.vLat) / 5 + state.wheelspin * 0.6 + (state.frontLocked ? 0.6 : 0) + (state.rearLocked ? 0.4 : 0), 0, 1.5);
    const onGrass = state.surface === 'grass' ? clamp(speedKmh / 80, 0, 1) * 0.35 : 0;
    this.tyreGain.gain.setTargetAtTime(clamp(slip * 0.14 + onGrass, 0, 0.25), t, 0.05);
    this.tyreFilter.frequency.setTargetAtTime(onGrass > 0 ? 380 : 850 + slip * 600, t, 0.06);

    this.boostGain.gain.setTargetAtTime(state.boosting ? 0.11 : 0, t, 0.04);
  }

  /** Countdown beep: 3-2-1 are short low beeps, GO is a longer high one. */
  beep(kind: 'count' | 'go' | 'finish'): void {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const notes = kind === 'count' ? [440] : kind === 'go' ? [880] : [660, 880, 1320];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = kind === 'finish' ? 'triangle' : 'square';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      const start = t + i * 0.13;
      const dur = kind === 'count' ? 0.16 : kind === 'go' ? 0.45 : 0.24;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(0.16, start + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(g);
      g.connect(this.master);
      osc.start(start);
      osc.stop(start + dur + 0.03);
    });
  }

  /** Crash: low thud plus a filtered burst of scraping noise. */
  crash(): void {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(120, t);
    thud.frequency.exponentialRampToValueAtTime(32, t + 0.28);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.5, t);
    tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    thud.connect(tg);
    tg.connect(this.master);
    thud.start(t);
    thud.stop(t + 0.35);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2600, t);
    filter.frequency.exponentialRampToValueAtTime(240, t + 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.42, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.65);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + 0.7);
  }
}
