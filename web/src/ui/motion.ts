import { useLayoutEffect, useRef, type RefObject } from 'react';

/*
 * The little motion this desk tool keeps is state, not decoration: a selection thumb that follows the chosen item and
 * an expand/collapse. Both are CSS transitions; styles/app.css clamps them under the reduced-motion preference.
 */

export function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const ACTIVE = '[aria-pressed="true"], [aria-selected="true"], [aria-current="page"]';

/**
 * A selection thumb that slides between the items of a group (tabs, segmented buttons, expiry chips, the rail).
 * Put `<span ref={thumb} className="od-ind ..." />` inside the positioned container; the hook moves it onto the active
 * item whenever `key` changes or the container resizes. The first placement is instant so nothing flies in on load.
 */
export function useIndicator<C extends HTMLElement>(key: unknown, selector = ACTIVE): [RefObject<C | null>, RefObject<HTMLSpanElement | null>] {
  const box = useRef<C>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const last = useRef('');
  useLayoutEffect(() => {
    const c = box.current;
    const t = thumb.current;
    if (!c || !t) return;
    const place = (animate: boolean) => {
      const el = c.querySelector<HTMLElement>(selector);
      if (!el || el.offsetWidth === 0) {
        delete t.dataset.on;
        last.current = '';
        return el;
      }
      const at = `${el.offsetLeft},${el.offsetTop},${el.offsetWidth},${el.offsetHeight}`;
      // The observer also fires once on observe and on unrelated resizes: leave a thumb that is already right alone,
      // so a slide in flight is not cut short.
      if (at === last.current) return el;
      const instant = !animate || last.current === '';
      if (instant) t.dataset.instant = '';
      t.style.transform = `translate(${el.offsetLeft}px, ${el.offsetTop}px)`;
      t.style.width = `${el.offsetWidth}px`;
      t.style.height = `${el.offsetHeight}px`;
      t.dataset.on = '';
      if (instant) {
        void t.offsetWidth;
        delete t.dataset.instant;
      }
      last.current = at;
      return el;
    };
    const el = place(true);
    const ro = new ResizeObserver(() => place(false));
    ro.observe(c);
    if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [key, selector]);
  return [box, thumb];
}
