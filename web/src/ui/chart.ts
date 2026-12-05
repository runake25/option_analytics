import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';

export interface Size {
  w: number;
  h: number;
}

const NONE: Size = { w: 0, h: 0 };

/**
 * Client width and height of the element the returned ref is attached to, in CSS pixels, kept current with a
 * ResizeObserver. A callback ref, so an element that mounts after an empty state is measured too, and the first
 * reading lands before paint.
 */
export function useChartSize<T extends HTMLElement>(): [(el: T | null) => (() => void) | undefined, Size] {
  const [size, setSize] = useState(NONE);
  const ref = useCallback((el: T | null) => {
    if (!el) return;
    const read = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

/** While `on`, a pointerdown anywhere outside `inside` calls `away`: a tap elsewhere drops a reading pinned by touch. */
export function useTapAway(on: boolean, inside: RefObject<Element | null>, away: () => void) {
  useEffect(() => {
    if (!on) return;
    const down = (e: globalThis.PointerEvent) => {
      if (!inside.current?.contains(e.target as Node)) away();
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [on, inside, away]);
}

/**
 * The cell of a grid being read, keyed by `K`. A mouse reads on hover; a tap keeps its reading until a tap outside
 * `grid` (a touch the browser takes over for scrolling drops it). Spread `cell(key)` on each cell.
 */
export function useCellReadout<K, E extends Element = HTMLDivElement>() {
  const [read, setRead] = useState<{ at: K; touch: boolean } | null>(null);
  const grid = useRef<E>(null);
  const unpin = useCallback(() => setRead(null), []);
  useTapAway(!!read?.touch, grid, unpin);
  return {
    at: read?.at ?? null,
    touch: !!read?.touch,
    grid,
    cell: (at: K) => ({
      onPointerEnter: (e: PointerEvent<Element>) => setRead({ at, touch: e.pointerType !== 'mouse' }),
      onPointerLeave: (e: PointerEvent<Element>) => {
        if (e.pointerType === 'mouse') setRead(null);
      },
      onPointerCancel: unpin,
    }),
  };
}

/**
 * Callback ref for a horizontal scroller: marks data-more-left / data-more-right while there is more content beyond
 * that edge, for the od-fade-x (both edges) and od-fade-r (right edge, beside a pinned first column) fades.
 */
export function useScrollFade<T extends HTMLElement>(): (el: T | null) => (() => void) | undefined {
  return useCallback((el: T | null) => {
    if (!el) return;
    const edges = () => {
      el.toggleAttribute('data-more-left', el.scrollLeft > 2);
      el.toggleAttribute('data-more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    };
    edges();
    el.addEventListener('scroll', edges, { passive: true });
    // The content can grow without the scroller resizing (more chips, a wider table), so watch both.
    const ro = new ResizeObserver(edges);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return () => {
      el.removeEventListener('scroll', edges);
      ro.disconnect();
    };
  }, []);
}

type Via = 'mouse' | 'touch' | 'key';

interface Reading {
  i: number;
  via: Via;
}

export interface Scrub {
  /** The index being read, or null. */
  i: number | null;
  /** How the reading was made. */
  via: Via | null;
  /** Spread onto the plot element. */
  plot: {
    tabIndex: number;
    'aria-keyshortcuts': string;
    style: CSSProperties;
    onPointerDown: (e: PointerEvent<Element>) => void;
    onPointerMove: (e: PointerEvent<Element>) => void;
    onPointerUp: (e: PointerEvent<Element>) => void;
    onPointerCancel: (e: PointerEvent<Element>) => void;
    onPointerLeave: (e: PointerEvent<Element>) => void;
    onKeyDown: (e: KeyboardEvent<Element>) => void;
    onBlur: () => void;
  };
}

/** Index of the one of `n` items whose x position `at(i)` is closest to `x`, or null when there are none. */
export function nearest(n: number, at: (i: number) => number, x: number): number | null {
  if (!n) return null;
  let best = 0;
  for (let i = 1; i < n; i++) if (Math.abs(at(i) - x) < Math.abs(at(best) - x)) best = i;
  return best;
}

const xIn = (e: PointerEvent<Element>) => e.clientX - e.currentTarget.getBoundingClientRect().left;

/**
 * Reads a chart at an index picked from the pointer's x. A mouse reads on hover. A finger or pen reads where it touches
 * and while it drags, and the reading stays after the lift until a tap outside the plot or Escape; a touch the browser
 * takes over for scrolling restores the reading from before it. Left and right arrows step the reading while the plot
 * has focus. `pick` maps x, in CSS px from the plot's left edge, to an index or to null for none.
 */
export function useScrub(count: number, pick: (x: number) => number | null, onChange?: (i: number | null) => void): Scrub {
  const [reading, setReading] = useState<Reading | null>(null);
  const plot = useRef<Element | null>(null);
  const gesture = useRef<{ id: number; before: Reading | null } | null>(null);
  const set = (r: Reading | null) => {
    if (r?.i === reading?.i && r?.via === reading?.via) return;
    setReading(r);
    if (r?.i !== reading?.i) onChange?.(r ? r.i : null);
  };
  const clear = useCallback(() => {
    setReading(null);
    onChange?.(null);
  }, [onChange]);
  useTapAway(reading?.via === 'touch', plot, clear);

  return {
    i: reading?.i ?? null,
    via: reading?.via ?? null,
    plot: {
      tabIndex: 0,
      'aria-keyshortcuts': 'ArrowLeft ArrowRight',
      // A horizontal scrub reads the chart; a vertical swipe still scrolls the page.
      style: { touchAction: 'pan-y' },
      onPointerDown: (e) => {
        if (e.pointerType === 'mouse') return;
        plot.current = e.currentTarget;
        // A touch is already captured by the element it landed on; a pen is not.
        if (!(e.target as Element).hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId);
        gesture.current = { id: e.pointerId, before: reading };
        const i = pick(xIn(e));
        if (i !== null) set({ i, via: 'touch' });
      },
      onPointerMove: (e) => {
        if (e.pointerType === 'mouse') {
          const i = pick(xIn(e));
          set(i === null ? null : { i, via: 'mouse' });
        } else if (gesture.current?.id === e.pointerId) {
          const i = pick(xIn(e));
          if (i !== null) set({ i, via: 'touch' });
        }
      },
      onPointerUp: (e) => {
        if (gesture.current?.id === e.pointerId) gesture.current = null;
      },
      onPointerCancel: (e) => {
        if (gesture.current?.id !== e.pointerId) return;
        const { before } = gesture.current;
        gesture.current = null;
        set(before);
      },
      onPointerLeave: (e) => {
        if (e.pointerType === 'mouse' && reading?.via === 'mouse') set(null);
      },
      onKeyDown: (e) => {
        if (e.key === 'Escape' && reading) return set(null);
        if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || !count) return;
        e.preventDefault();
        const next = (reading?.i ?? count - 1) + (e.key === 'ArrowLeft' ? -1 : 1);
        set({ i: Math.max(0, Math.min(count - 1, next)), via: 'key' });
      },
      onBlur: () => {
        if (reading?.via === 'key') set(null);
      },
    },
  };
}
