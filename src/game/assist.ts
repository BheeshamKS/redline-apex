import type { BikeInput, BikeState } from './types.ts';

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Rider aids for digital controls (keyboard, touch, gamepad buttons). A traction-control
 * style throttle trim at lean and under wheelspin lets the player hold the throttle
 * through a corner without spinning the rear tire away. Steering and brakes stay manual:
 * enter a corner too fast, brake hard while leaned, or run onto the grass and you crash.
 */
export function applyRiderAids(input: BikeInput, state: BikeState): BikeInput {
  if (input.throttle <= 0 || state.crashed) return input;
  const lean = Math.abs(state.lean);
  const leanTrim = lean > 0.26 ? clamp(1 - (lean - 0.26) * 2.4, 0.22, 1) : 1;
  const spinTrim = lean > 0.12 && state.wheelspin > 0.2 ? clamp(1 - (state.wheelspin - 0.2) * 2, 0.25, 1) : 1;
  const trim = Math.min(leanTrim, spinTrim);
  if (trim >= 0.999) return input;
  return { ...input, throttle: input.throttle * trim };
}
