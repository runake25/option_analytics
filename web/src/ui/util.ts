/** Joins class names, skipping falsy values. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/**
 * The first column of a wide table, pinned while the rest scrolls sideways (with useScrollFade and od-fade-r). Give it
 * an opaque background so the scrolled cells pass under it: bg-panel, or bg-inherit from a row with an opaque tint.
 */
export const PIN = 'sticky left-0 z-[1]';

const HEAT_VARS = ['--heat-0', '--heat-1', '--heat-2', '--heat-3', '--heat-4'];

/**
 * Implied-volatility heat colour. `t` in [0, 1] (e.g. (iv - lo) / (hi - lo)) maps onto the
 * indigo -> magenta -> amber ramp defined in styles/app.css, so it follows the theme.
 * `alpha` in [0, 1] keeps cell text readable when used as a background.
 */
export function heat(t: number, alpha = 1): string {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (HEAT_VARS.length - 1);
  const i = Math.min(HEAT_VARS.length - 2, Math.floor(x));
  const f = x - i;
  const mix = `color-mix(in oklab, var(${HEAT_VARS[i]}) ${Math.round((1 - f) * 100)}%, var(${HEAT_VARS[i + 1]}))`;
  return alpha >= 1 ? mix : `color-mix(in oklab, ${mix} ${Math.round(alpha * 100)}%, transparent)`;
}

/** Position of `v` between `lo` and `hi`, clamped to [0, 1]. */
export function unit(v: number, lo: number, hi: number): number {
  if (!(hi > lo)) return 0.5;
  return Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
}

/** Tailwind text colour for a signed value: green above zero, red below, muted at zero. */
export function signTone(v: number): string {
  return v > 0 ? 'text-pos' : v < 0 ? 'text-neg' : 'text-muted';
}

/** True when keyboard focus is in a text field (shortcuts must not fire there). */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}
