import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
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
        size === 'sm' ? 'h-6 px-2 text-[12px]' : 'h-7 px-2.5 text-[13px]',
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
            size === 'sm' ? 'h-5 text-[12px]' : 'h-6 text-[13px]',
            o.value === value ? 'text-fg' : 'text-muted hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A tiled window: title bar with optional actions, scrollable body. */
export function Panel({
  title,
  actions,
  children,
  className,
  bodyClassName,
  id,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cx('flex min-h-0 min-w-0 flex-col overflow-clip rounded-md border border-line bg-panel', className)}>
      {(title || actions) && (
        <header className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3">
          {title && <h2 className="truncate text-[13px] font-semibold text-fg">{title}</h2>}
          {actions && <div className="ml-auto flex items-center gap-1.5">{actions}</div>}
        </header>
      )}
      {/* The body scrolls unless the caller sets its own overflow (two overflow utilities would race on CSS order). */}
      <div className={cx('relative min-h-0 flex-1', !/(^|\s)overflow-/.test(bodyClassName ?? '') && 'overflow-auto', bodyClassName)}>{children}</div>
    </section>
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
 * Accessible explanation popover: hover, focus or tap the "i". Use instead of title= for anything a user
 * needs. Rendered at the document root on an opaque surface, so no panel, sticky header or table can clip it or
 * draw over it.
 * With `children`, the children are the trigger (a dotted-underlined term) instead of the "i" glyph; see ui/data.tsx.
 */
export function InfoTip({ text, label = 'More info', className, children }: { text: ReactNode; label?: string; className?: string; children?: ReactNode }) {
  const [at, setAt] = useState<{ left: number; top: number; below: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = at !== null;
  const show = () => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    const half = Math.min(150, window.innerWidth * 0.4);
    const below = r.top < 120;
    setAt({ left: Math.min(Math.max(r.left + r.width / 2, half + 8), window.innerWidth - half - 8), top: below ? r.bottom + 6 : r.top - 6, below });
  };
  const hide = () => setAt(null);
  useEffect(() => {
    if (!open) return;
    const away = () => setAt(null);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => {
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
    };
  }, [open]);
  return (
    <span className={cx('relative inline-flex', children ? 'min-w-0 align-baseline' : 'ml-1 align-middle', className)} onMouseEnter={show} onMouseLeave={hide}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-describedby={id}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          if (open) hide();
          else show();
        }}
        onFocus={show}
        onBlur={hide}
        onKeyDown={(e) => e.key === 'Escape' && hide()}
        className={
          children
            ? 'min-w-0 cursor-help truncate text-left underline decoration-line-strong decoration-dotted underline-offset-[3px] hover:text-fg hover:decoration-current'
            : 'grid size-[14px] place-items-center rounded-full border border-line-strong text-[9px] font-semibold text-muted italic hover:text-fg'
        }
      >
        {children ?? 'i'}
      </button>
      {/* Always in the DOM (hidden when closed) so aria-describedby resolves; moved to <body> to sit above everything. */}
      {createPortal(
        <span
          id={id}
          role="tooltip"
          style={at ? { left: at.left, top: at.top } : undefined}
          className={cx(
            'pointer-events-none fixed z-[60] w-max max-w-[min(300px,80vw)] -translate-x-1/2 rounded-md border border-line-strong bg-pop px-2.5 py-2 text-left text-[12px] leading-snug font-normal text-fg not-italic shadow-pop',
            at && !at.below && '-translate-y-full',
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
