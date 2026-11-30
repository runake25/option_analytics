import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from './util';

export interface MenuItem {
  label: ReactNode;
  /** One muted line under the label saying what the item does. */
  hint?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
}

/**
 * A "⋯" button with a small action menu. The menu is positioned against the viewport, so it is never clipped by a
 * scrolling table or panel. Arrow keys move, Enter picks, Escape or a click elsewhere closes.
 */
export function RowMenu({ label, items, className }: { label: string; items: MenuItem[]; className?: string }) {
  const [at, setAt] = useState<{ top: number; right: number; up: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const open = at !== null;

  const show = () => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    const up = r.bottom + 200 > window.innerHeight && r.top > 200;
    setAt({ top: up ? r.top - 4 : r.bottom + 4, right: Math.max(8, window.innerWidth - r.right), up });
  };
  const close = (refocus = true) => {
    setAt(null);
    if (refocus) button.current?.focus();
  };

  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setAt(null);
    };
    const away = () => setAt(null);
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('resize', away);
    window.addEventListener('scroll', away, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('resize', away);
      window.removeEventListener('scroll', away, true);
    };
  }, [open]);

  const onKey = (e: KeyboardEvent) => {
    const els = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = els.length;
      if (n) els[(i + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n].focus();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : show())}
        className={cx(
          'inline-flex h-6 w-7 items-center justify-center rounded-[5px] border text-[14px] leading-none text-muted hover:border-line-strong hover:text-fg',
          open ? 'border-line-strong bg-raised text-fg' : 'border-line bg-raised',
          className,
        )}
      >
        <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true">
          <circle cx="3" cy="7" r="1.2" fill="currentColor" />
          <circle cx="7" cy="7" r="1.2" fill="currentColor" />
          <circle cx="11" cy="7" r="1.2" fill="currentColor" />
        </svg>
      </button>
      {at && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onKey}
          style={{ top: at.top, right: at.right }}
          className={cx('fixed z-50 flex min-w-[220px] flex-col rounded-md border border-line-strong bg-panel p-1 shadow-pop', at.up && '-translate-y-full')}
        >
          {items.map((it, i) => (
            <button
              key={i}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                close();
                it.onSelect();
              }}
              className={cx(
                'flex flex-col items-start rounded-[4px] px-2 py-1 text-left text-[13px] whitespace-nowrap focus:bg-raised focus:outline-none disabled:opacity-40 enabled:hover:bg-raised',
                it.danger ? 'text-neg' : 'text-fg',
              )}
            >
              {it.label}
              {it.hint && <span className="text-[11px] text-muted">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
