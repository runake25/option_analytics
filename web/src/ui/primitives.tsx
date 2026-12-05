import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useIndicator } from './motion';
import { cx } from './util';

/*
 * Shared building blocks. Pages compose these instead of styling raw elements, so the whole
 * app keeps one visual language. All take a `className` for layout tweaks.
 */

type ButtonVariant = 'default' | 'primary' | 'ghost' | 'buy' | 'sell' | 'danger';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  default: 'bg-raised border-line text-fg hover:border-line-strong',
  primary: 'bg-accent border-accent text-accent-fg hover:brightness-110',
  ghost: 'bg-transparent border-transparent text-muted hover:text-fg hover:bg-raised',
  buy: 'bg-call/12 border-call/40 text-call hover:bg-call/20',
  sell: 'bg-put/12 border-put/40 text-put hover:bg-put/20',
  danger: 'bg-transparent border-neg/40 text-neg hover:bg-neg/10',
};

/**
 * On a touch screen, grows the tap area of a small control to at least 40px square with an invisible ::before centred on
 * it, so the control keeps its desktop size and the rows around it do not move. (Rem is 13px here: sizes are in px.)
 */
export const HIT_40 =
  "coarse:relative coarse:before:absolute coarse:before:top-1/2 coarse:before:left-1/2 coarse:before:h-[max(100%,40px)] coarse:before:w-[max(100%,40px)] coarse:before:-translate-x-1/2 coarse:before:-translate-y-1/2 coarse:before:content-['']";
/**
 * Lifts a control's visible content above every HIT_40 area on a touch screen. Neighbouring areas overlap (stacked rows,
 * an (i) beside a guide link), and the later one in the page would otherwise take taps aimed at the earlier control's
 * own icon or text. Put it on the visible child, not on the control.
 */
export const HIT_TOP = 'coarse:relative coarse:z-[1]';

export function Button({
  variant = 'default',
  size = 'md',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: 'sm' | 'md' }) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-[5px] border font-medium whitespace-nowrap transition-colors disabled:opacity-40',
        size === 'sm' ? cx('h-6 px-2 text-[12px] coarse:min-h-[24px] coarse:min-w-[24px]', HIT_40) : 'h-7 px-2.5 text-[13px] coarse:min-h-[44px] coarse:min-w-[44px]',
        BUTTON_VARIANTS[variant],
        className,
      )}
      {...rest}
    />
  );
}

/** Mutually exclusive choice (BTC | ETH, Price | IV ...). Uses aria-pressed buttons in a group; a thumb slides to the choice. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = 'md',
  className,
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; title?: string }>;
  onChange: (v: T) => void;
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const [box, thumb] = useIndicator<HTMLDivElement>(value);
  return (
    <div ref={box} role="group" aria-label={label} className={cx('relative inline-flex rounded-[5px] border border-line bg-bg p-0.5', className)}>
      <span ref={thumb} aria-hidden="true" className="od-ind rounded-[3px] bg-raised shadow-[inset_0_0_0_1px_var(--line-strong)]" />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx(
            'relative rounded-[3px] px-2 font-medium transition-colors duration-200',
            HIT_40,
            size === 'sm' ? 'h-5 text-[12px] coarse:min-h-[24px]' : 'h-6 text-[13px] coarse:min-h-[40px]',
            o.value === value ? 'text-fg' : 'text-muted hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A series or expiry chip in a chart's chip row (mark the row with data-chip-row): click adds or focuses it; the ×,
 * Delete, Backspace or a right-click removes it, and keyboard focus moves to a neighbouring chip.
 */
export function Chip({
  id,
  on,
  focused,
  title,
  removeLabel,
  onClick,
  onRemove,
  className,
  children,
}: {
  /** Unique in its row. */
  id: string;
  on: boolean;
  focused: boolean;
  title: string;
  removeLabel: string;
  onClick: () => void;
  onRemove: () => void;
  className?: string;
  children: ReactNode;
}) {
  const remove = (el: HTMLElement) => {
    const row = el.closest('[data-chip-row]');
    const chips = row ? Array.from(row.querySelectorAll<HTMLButtonElement>('button[data-chip]')) : [];
    const i = chips.findIndex((b) => b.dataset.chip === id);
    onRemove();
    if (document.activeElement === el) (chips[i + 1] ?? chips[i - 1])?.focus();
  };
  return (
    <span className={cx('inline-flex h-6 items-center rounded-[5px] border coarse:h-[28px]', on ? (focused ? 'border-accent bg-raised text-fg' : 'border-line-strong bg-raised text-fg') : 'border-line text-muted hover:text-fg')}>
      <button
        type="button"
        data-chip={id}
        aria-pressed={on}
        aria-current={focused || undefined}
        aria-keyshortcuts={on ? 'Delete Backspace' : undefined}
        title={title}
        onClick={onClick}
        onContextMenu={(e) => {
          e.preventDefault();
          if (on) remove(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (on && (e.key === 'Delete' || e.key === 'Backspace')) {
            e.preventDefault();
            remove(e.currentTarget);
          }
        }}
        className={cx('inline-flex h-full items-center gap-1.5 px-2 text-[12px]', HIT_40, on && 'pr-1', className)}
      >
        {children}
      </button>
      {on && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={removeLabel}
          title={removeLabel}
          onClick={onRemove}
          onContextMenu={(e) => {
            e.preventDefault();
            onRemove();
          }}
          className={cx('flex h-full items-center pr-1.5 pl-0.5 text-[13px] leading-none text-muted hover:text-fg coarse:min-w-[24px] coarse:justify-center coarse:px-1', HIT_40)}
        >
          ×
        </button>
      )}
    </span>
  );
}

/** A tiled window: title bar with optional actions, scrollable body. */
export function Panel({
  title,
  actions,
  children,
  className,
  bodyClassName,
  bodyRef,
  id,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  bodyRef?: Ref<HTMLDivElement>;
  id?: string;
}) {
  return (
    <section id={id} className={cx('flex min-h-0 min-w-0 flex-col overflow-clip rounded-md border border-line bg-panel', className)}>
      {/* Vertical padding only below md, where the actions wrap under the title: a desktop header keeps its one 26px line. */}
      {(title || actions) && (
        <header className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 max-md:py-1">
          {title && <h2 className="truncate text-[13px] font-semibold text-fg">{title}</h2>}
          {actions && <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">{actions}</div>}
        </header>
      )}
      {/* The body scrolls unless the caller sets its own overflow (two overflow utilities would race on CSS order). */}
      <div ref={bodyRef} className={cx('relative min-h-0 flex-1', !/(^|\s)overflow-/.test(bodyClassName ?? '') && 'overflow-auto', bodyClassName)}>
        {children}
      </div>
    </section>
  );
}

const TIP_GAP = 10;

/**
 * A chart's reading, floating in the chart's box beside the read x: on its right, or on its left when it would overflow,
 * then clamped to [min, width] by its own measured width. `interactive` lets it hold a control (a touch reading's action).
 */
export function ChartTip({ x, width, min = 0, top = 4, interactive = false, children }: { x: number; width: number; min?: number; top?: number; interactive?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const left = x + TIP_GAP + w <= width ? x + TIP_GAP : x - TIP_GAP - w;
    el.style.left = `${Math.max(min, Math.min(left, width - w))}px`;
  });
  return (
    <div
      ref={ref}
      style={{ top }}
      // A tap on its control is not a tap away from the chart, which would drop the reading it acts on.
      onPointerDown={interactive ? (e) => e.stopPropagation() : undefined}
      className={cx('absolute z-10 w-max max-w-full rounded-md border border-line-strong bg-pop px-2 py-1.5 text-[12px] shadow-pop', !interactive && 'pointer-events-none')}
    >
      {children}
    </div>
  );
}

/** Label over a value, for stat strips. `tone` colours the value. */
export function Stat({ label, value, tone, hint, className }: { label: ReactNode; value: ReactNode; tone?: string; hint?: ReactNode; className?: string }) {
  return (
    <div className={cx('min-w-0', className)}>
      <div className="flex items-center text-[11px] text-muted">
        {label}
        {hint && <InfoTip text={hint} />}
      </div>
      {/* Never truncate a number: wrap at spaces (e.g. a % suffix drops to the next line) rather than hide digits. */}
      <div className={cx('num break-words text-[14px] leading-tight', tone)}>{value}</div>
    </div>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd className={cx('num inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[3px] border border-line-strong bg-bg px-1 text-[11px] text-muted', className)}>
      {children}
    </kbd>
  );
}

/** Small coloured tag: call / put / simulated ... */
export function Pill({ tone = 'muted', children, className, title }: { tone?: 'call' | 'put' | 'pos' | 'neg' | 'accent' | 'warn' | 'muted'; children: ReactNode; className?: string; title?: string }) {
  const tones: Record<string, string> = {
    call: 'text-call bg-call/12 border-call/30',
    put: 'text-put bg-put/12 border-put/30',
    pos: 'text-pos bg-pos/12 border-pos/30',
    neg: 'text-neg bg-neg/12 border-neg/30',
    accent: 'text-accent bg-accent/12 border-accent/30',
    warn: 'text-warn bg-warn/12 border-warn/30',
    muted: 'text-muted bg-raised border-line',
  };
  return (
    <span title={title} className={cx('inline-flex h-[18px] items-center rounded-[3px] border px-1.5 text-[11px] font-medium leading-none whitespace-nowrap', tones[tone], className)}>
      {children}
    </span>
  );
}

/**
 * Accessible explanation popover. Mouse hover, keyboard focus or a tap on the trigger opens it. A tap (or Enter) pins
 * it open until a tap elsewhere, Escape or a scroll; hover and focus close it again when they leave. Use instead of
 * title= for anything a user needs. Rendered at the document root on an opaque surface, so no panel, sticky header or
 * table can clip it or draw over it, and kept inside the viewport (a 390px phone included).
 * With `children`, the children are the trigger (a dotted-underlined term) instead of the "i" glyph; see ui/data.tsx.
 * On a touch screen the trigger's tap area grows to 40px (HIT_40) without moving anything around it.
 */
export function InfoTip({ text, label = 'More info', className, children }: { text: ReactNode; label?: string; className?: string; children?: ReactNode }) {
  /** Where the trigger is, and how it was opened: `pinned` stays until dismissed, otherwise it follows hover and focus. */
  const [at, setAt] = useState<{ rect: DOMRect; pinned: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const id = useId();
  const open = at !== null;
  const pinned = at?.pinned ?? false;
  const show = (pin: boolean) => {
    const rect = button.current?.getBoundingClientRect();
    if (rect) setAt((cur) => ({ rect, pinned: pin || (cur?.pinned ?? false) }));
  };
  const hide = () => setAt(null);
  // Position from the measured size: centred on the trigger, inside the viewport, above it unless there is no room.
  useLayoutEffect(() => {
    const el = tip.current;
    if (!el || !at) return;
    const { rect } = at;
    const vw = document.documentElement.clientWidth;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const edge = 8;
    el.style.left = `${Math.max(edge, Math.min(rect.left + rect.width / 2 - w / 2, vw - w - edge))}px`;
    const above = rect.top - 6 - h;
    el.style.top = `${above >= edge || rect.bottom + 6 + h > window.innerHeight - edge ? Math.max(edge, above) : rect.bottom + 6}px`;
  }, [at, text]);
  useEffect(() => {
    if (!open) return;
    const away = () => setAt(null);
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!button.current?.contains(t) && !tip.current?.contains(t)) setAt(null);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setAt(null);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <span
      className={cx('relative inline-flex', children ? 'min-w-0 align-baseline' : 'ml-1 align-middle', className)}
      // Touch also sends compatibility mouse events: only a real mouse hovers, a tap goes through onClick.
      onPointerEnter={(e) => e.pointerType === 'mouse' && show(false)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && !pinned && hide()}
    >
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-describedby={id}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          if (pinned) hide();
          else show(true);
        }}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && show(false)}
        onBlur={() => !pinned && hide()}
        onKeyDown={(e) => e.key === 'Tab' && hide()}
        className={cx(
          HIT_40,
          children
            ? 'min-w-0 cursor-help text-left underline decoration-line-strong decoration-dotted underline-offset-[3px] hover:text-fg hover:decoration-current'
            : 'grid size-[14px] place-items-center text-[9px] font-semibold text-muted italic hover:text-fg',
        )}
      >
        {/* The truncation lives on an inner box: overflow on the button itself would clip its tap area. */}
        {children ? <span className={cx('block truncate', HIT_TOP)}>{children}</span> : <span className={cx('grid size-[14px] place-items-center rounded-full border border-line-strong', HIT_TOP)}>i</span>}
      </button>
      {/* Always in the DOM (hidden when closed) so aria-describedby resolves; moved to <body> to sit above everything. */}
      {createPortal(
        <span
          ref={tip}
          id={id}
          role="tooltip"
          className={cx(
            'fixed z-[60] w-max max-w-[min(300px,calc(100vw-16px))] rounded-md border border-line-strong bg-pop px-2.5 py-2 text-left text-[12px] leading-snug font-normal text-fg not-italic shadow-pop',
            pinned ? 'pointer-events-auto' : 'pointer-events-none',
            !open && 'invisible',
          )}
        >
          {text}
        </span>,
        document.body,
      )}
    </span>
  );
}

/** Button that opens a floating panel below it; closes on outside click or Escape. */
export function Popover({
  trigger,
  children,
  align = 'start',
  label,
  buttonClassName,
  panelClassName,
}: {
  trigger: ReactNode;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: 'start' | 'end';
  label: string;
  buttonClassName?: string;
  panelClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div ref={ref} className="relative inline-flex">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className={cx('inline-flex h-7 items-center gap-1.5 rounded-[5px] border border-line bg-raised px-2.5 text-[13px] text-fg hover:border-line-strong', buttonClassName)}
      >
        {trigger}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={label}
          className={cx(
            'absolute top-[calc(100%+4px)] z-50 isolate min-w-[200px] rounded-md border border-line-strong bg-pop p-2 shadow-pop',
            align === 'end' ? 'right-0' : 'left-0',
            panelClassName,
          )}
        >
          {typeof children === 'function' ? children(close) : children}
        </div>
      )}
    </div>
  );
}

/** Modal dialog on top of the native <dialog> element (focus trap and Escape for free). */
export function Dialog({ open, onClose, title, children, className }: { open: boolean; onClose: () => void; title: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-label={title}
      className={cx(
        'm-auto w-[min(560px,calc(100vw-32px))] rounded-lg border border-line-strong bg-pop p-0 text-fg shadow-pop backdrop:bg-black/50',
        className,
      )}
    >
      {open && (
        <div>
          <header className="flex items-center border-b border-line px-4 py-2.5">
            <h2 className="text-[14px] font-semibold">{title}</h2>
            <Button variant="ghost" size="sm" className="ml-auto" onClick={onClose} aria-label="Close">
              Esc
            </Button>
          </header>
          <div className="p-4">{children}</div>
        </div>
      )}
    </dialog>
  );
}

/** Empty or waiting state that tells the user what to do next. */
export function Empty({ title, children, className }: { title: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex h-full min-h-[120px] flex-col items-center justify-center gap-1 p-6 text-center', className)}>
      <div className="text-[14px] font-medium text-fg">{title}</div>
      {children && <div className="max-w-[46ch] text-[13px] text-muted">{children}</div>}
    </div>
  );
}

/** Placeholder rows with a slow sheen while the first snapshot arrives. */
export function SkeletonRows({ rows = 10, className }: { rows?: number; className?: string }) {
  return (
    <div className={cx('flex flex-col gap-1.5 p-3', className)} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="od-skeleton h-5 rounded" style={{ opacity: 1 - i / (rows + 4) }} />
      ))}
    </div>
  );
}
