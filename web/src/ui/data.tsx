import { useId, useState, type ReactNode } from 'react';
import { InfoTip } from './primitives';
import { cx } from './util';

/*
 * Data read-outs: one alignment system for every panel that lists figures (the Markets ticket, the expiry facts
 * strip, and anything built like them). Follow it so numbers never float.
 *
 * 1. Sections. Every block of figures starts with <SectionHead>: 11px semibold uppercase muted title, then an
 *    optional muted note in normal case (a date, the section's unit), actions or one guide link on the right.
 *    Sections are separated by a hairline; gutter px-3, section padding py-2.
 * 2. Key–value lists. <KeyValueList> + <DataRow>: label left (12px muted), value right (13px tabular `num`),
 *    fixed 24px rows, never wrapping. One value per row. The primary value sits on the alignment edge (the right);
 *    at most one short secondary token (a distance, a verdict) is muted and sits on the inside of it, on the same
 *    baseline. Two sizes only: 12px for labels and secondary text, 13px for values. Secondary text takes the face
 *    of what it is: figures in `num`, words in the label face, so "below" never looks like a number.
 * 3. Several values per row is a table: real <th> column headers, numeric columns right-aligned, the row label
 *    left. A second unit goes on a muted line under the first inside the same cell, with a matching muted label.
 * 4. Stat strips (horizontal, e.g. expiry facts). <StatCell>: label (12px) over value, left-aligned, equal-width
 *    cells on one grid. Every value is the same size (14px); emphasis comes from order and grouping, never from
 *    size. Here the alignment edge is the left, so the primary value comes first and the secondary follows, muted.
 *    Every group of a strip has the same header shape: title plus a short note.
 * 5. Explanations. The label itself is the tooltip trigger (<Term>: dotted underline; hover, focus or tap),
 *    not an (i) after every label. At most one guide link per section, in its header.
 * 6. Units. Say a unit once, at the point of use, in words a newcomer reads ("vol pts", "std devs", "USD"):
 *    in a section's header note, a column header, or a cell's `unit` (muted, after its label). Never after
 *    every value, and never as a bare symbol ("vp", "σ") on its own.
 */

/** Muted secondary text: figures in the number face, words in the label face, one size. */
function Secondary({ children, tone }: { children: ReactNode; tone?: string }) {
  const figure = typeof children === 'number' || (typeof children === 'string' && /\d/.test(children));
  return <span className={cx('text-[12px]', figure && 'num', tone ?? 'text-muted')}>{children}</span>;
}

/** A label that explains itself: dotted underline, tooltip on hover, focus or tap. Plain text without `tip`. */
export function Term({ children, tip, className }: { children: ReactNode; tip?: ReactNode; className?: string }) {
  if (!tip) return <span className={cx('min-w-0 truncate', className)}>{children}</span>;
  return (
    <InfoTip text={tip} label={typeof children === 'string' ? children : undefined} className={className}>
      {children}
    </InfoTip>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width={10} height={10} viewBox="0 0 10 10" aria-hidden="true" className={cx('shrink-0 transition-transform', open ? 'rotate-90' : '')}>
      <path d="M3.5 2 L6.5 5 L3.5 8" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The one section-header style. With `onToggle` the title becomes a disclosure button. */
export function SectionHead({
  title,
  note,
  aside,
  open,
  onToggle,
  controls,
  id,
  className,
}: {
  title: string;
  note?: ReactNode;
  aside?: ReactNode;
  open?: boolean;
  onToggle?: () => void;
  controls?: string;
  id?: string;
  className?: string;
}) {
  const text = (
    <>
      <span className="shrink-0 font-semibold tracking-wide text-muted uppercase">{title}</span>
      {note && <span className="min-w-0 truncate text-muted">{note}</span>}
    </>
  );
  return (
    <div className={cx('flex h-6 min-w-0 items-center gap-2 text-[11px] whitespace-nowrap', className)}>
      <h3 id={id} className="flex min-w-0 items-center gap-2">
        {onToggle ? (
          <button type="button" aria-expanded={open} aria-controls={controls} onClick={onToggle} className="flex min-w-0 items-center gap-2 rounded text-muted hover:text-fg">
            {text}
            <Chevron open={!!open} />
          </button>
        ) : (
          text
        )}
      </h3>
      {aside && <div className="ml-auto flex shrink-0 items-center gap-2">{aside}</div>}
    </div>
  );
}

const OPEN_KEY = 'od.data.sections';

function readOpen(): Record<string, boolean> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** Open/closed state of a collapsible section, remembered per `key` in this browser. */
function useSectionOpen(key: string, fallback = true): [boolean, (v: boolean) => void] {
  const [open, setOpen] = useState(() => readOpen()[key] ?? fallback);
  const set = (v: boolean) => {
    setOpen(v);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify({ ...readOpen(), [key]: v }));
    } catch {
      /* storage blocked: the state still holds for this visit */
    }
  };
  return [open, set];
}

/**
 * A titled block of a data panel. `collapsible` sections remember whether they are open under `storeKey`
 * (closed until the user opens them when `defaultOpen` is false). `aside` (a guide link, a toggle) shows only
 * while the section is open.
 */
export function Section({
  title,
  note,
  aside,
  collapsible,
  storeKey,
  defaultOpen = true,
  children,
  className,
  bodyClassName,
}: {
  title: string;
  note?: ReactNode;
  aside?: ReactNode;
  collapsible?: boolean;
  storeKey?: string;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  const id = useId();
  const [open, setOpen] = useSectionOpen(storeKey ?? title, defaultOpen);
  const shown = !collapsible || open;
  return (
    <section aria-labelledby={`${id}-h`} className={cx('border-t border-line px-3 py-1.5', className)}>
      <SectionHead
        id={`${id}-h`}
        title={title}
        note={note}
        aside={shown ? aside : undefined}
        open={collapsible ? open : undefined}
        onToggle={collapsible ? () => setOpen(!open) : undefined}
        controls={`${id}-b`}
      />
      {shown && (
        <div id={`${id}-b`} className={cx('pb-0.5', bodyClassName)}>
          {children}
        </div>
      )}
    </section>
  );
}

/** Container for <DataRow>s. */
export function KeyValueList({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cx('flex flex-col', className)}>{children}</dl>;
}

/** One key–value row: label left, primary value on the right edge, optional muted secondary just inside it. */
export function DataRow({
  label,
  tip,
  value,
  sub,
  tone,
  subTone,
  className,
}: {
  label: ReactNode;
  tip?: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: string;
  subTone?: string;
  className?: string;
}) {
  return (
    <div className={cx('flex h-6 min-w-0 items-center gap-3', className)}>
      <dt className="flex min-w-0 text-[12px] text-muted">
        <Term tip={tip}>{label}</Term>
      </dt>
      <dd className="ml-auto flex shrink-0 items-baseline gap-2 whitespace-nowrap">
        {sub !== undefined && sub !== null && sub !== false && <Secondary tone={subTone}>{sub}</Secondary>}
        <span className={cx('num text-[13px] text-fg', tone)}>{value}</span>
      </dd>
    </div>
  );
}

/**
 * A cell of a horizontal stat strip: label over value, left-aligned; `unit` follows the label, faint; `sub`
 * follows the value, muted.
 */
export function StatCell({
  label,
  unit,
  tip,
  value,
  sub,
  tone,
  className,
}: {
  label: ReactNode;
  unit?: ReactNode;
  tip?: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  tone?: string;
  className?: string;
}) {
  return (
    <div className={cx('min-w-0', className)}>
      <div className="flex h-[18px] min-w-0 items-center gap-1 text-[12px] whitespace-nowrap text-muted">
        <Term tip={tip}>{label}</Term>
        {unit && <span className="shrink-0 text-faint">{unit}</span>}
      </div>
      <div className="flex h-5 items-baseline gap-1.5 whitespace-nowrap">
        <span className={cx('num text-[14px] text-fg', tone)}>{value}</span>
        {sub !== undefined && sub !== null && sub !== false && <Secondary>{sub}</Secondary>}
      </div>
    </div>
  );
}
