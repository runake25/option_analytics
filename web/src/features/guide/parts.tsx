import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Kbd } from '../../ui/primitives';
import { cx } from '../../ui/util';
import { titleOf } from './toc';

/*
 * Building blocks for the guide's prose. Everything uses the colour tokens so both themes work.
 */

/** A page of the site a tutorial section is about, with its "g then key" shortcut. */
export interface GuidePage {
  to: string;
  label: string;
  /** The key after g (see shell/useHotkeys GO_KEYS). */
  go?: string;
}

/**
 * One guide section: prose on the left (at most 75 characters a line), a rail on the right from xl up and after
 * the text below it. The rail holds, in order: the live values (`aside`), a box tying the section to the site
 * (the page it describes, where the method shows up, the methods behind a page) and, for developers, one
 * collapsed line with the source files.
 */
export function Section({
  id,
  children,
  aside,
  lead,
  page,
  where,
  methods,
  source,
}: {
  id: string;
  children: ReactNode;
  aside?: ReactNode;
  lead?: ReactNode;
  page?: GuidePage;
  /** Places on the site this method feeds: a label and, when it has one, the page path. */
  where?: Array<[ReactNode, string?]>;
  /** Guide anchors of the methods behind a page. */
  methods?: string[];
  source?: string[];
}) {
  const related = !!(page || where?.length || methods?.length);
  const rail = !!(aside || related || source?.length);
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-14 border-t border-line pt-6 pb-2 lg:scroll-mt-4">
      <div className={cx('grid gap-x-10 gap-y-4', rail && 'xl:grid-cols-[minmax(0,75ch)_minmax(280px,480px)]')}>
        <div className="min-w-0 max-w-[75ch]">
          <h3 id={`${id}-h`} className="text-[18px] font-semibold text-fg">
            <a href={`#${id}`} className="group hover:underline decoration-line-strong underline-offset-4">
              {titleOf(id)}
              <span className="ml-2 text-[13px] font-normal text-faint opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true">
                #
              </span>
            </a>
          </h3>
          {lead && <p className="mt-1 text-[14px] leading-relaxed text-muted">{lead}</p>}
          <div className="guide-prose mt-3 flex flex-col gap-3 text-[14px] leading-[1.65] text-fg">{children}</div>
        </div>
        {rail && (
          <aside aria-label={`${titleOf(id)}: related`} className="flex min-w-0 max-w-[75ch] flex-col gap-3 xl:sticky xl:top-4 xl:self-start">
            {aside}
            {related && <Related page={page} where={where} methods={methods} />}
            {!!source?.length && <ForDevelopers files={source} />}
          </aside>
        )}
      </div>
    </section>
  );
}

const RAIL_HEAD = 'mb-1 text-[11px] font-semibold tracking-wide text-faint uppercase';

function Related({ page, where, methods }: { page?: GuidePage; where?: Array<[ReactNode, string?]>; methods?: string[] }) {
  return (
    <div className="divide-y divide-line rounded-md border border-line bg-panel text-[13px]">
      {page && (
        <div className="flex min-h-9 items-center gap-2 px-3 py-1.5">
          <Link to={page.to} className="font-medium text-accent hover:underline">
            Open {page.label} →
          </Link>
          {page.go && (
            <span className="ml-auto flex items-center gap-1 text-[12px] text-muted">
              or press <Kbd>g</Kbd>
              <Kbd>{page.go}</Kbd>
            </span>
          )}
        </div>
      )}
      {!!where?.length && (
        <div className="px-3 py-2">
          <div className={RAIL_HEAD}>Where you see it</div>
          <ul className="flex flex-col gap-1">
            {where.map(([label, to], i) => (
              <li key={i} className="leading-snug text-muted">
                {to ? (
                  <Link to={to} className="text-fg hover:text-accent hover:underline">
                    {label}
                  </Link>
                ) : (
                  label
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!methods?.length && (
        <div className="px-3 py-2">
          <div className={RAIL_HEAD}>How its numbers are made</div>
          <ul className="flex flex-col gap-1">
            {methods.map((m) => (
              <li key={m}>
                <a href={`#${m}`} className="text-fg hover:text-accent hover:underline">
                  {titleOf(m)}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Where in the repository a method lives, folded away: traders do not need it, a reviewer can check every claim. */
function ForDevelopers({ files }: { files: string[] }) {
  return (
    <details className="group px-1 text-[12px] text-faint">
      <summary className="cursor-pointer list-none select-none hover:text-muted [&::-webkit-details-marker]:hidden">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90" aria-hidden="true">
          ›
        </span>
        For developers: source files
      </summary>
      <ul className="mt-1 flex flex-col gap-0.5 pl-3">
        {files.map((f) => (
          <li key={f}>
            <code className="num break-all text-muted">{f}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** A labelled sub-topic inside a section. */
export function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="mt-1 text-[14px] font-semibold text-fg">{title}</h4>
      {children}
    </div>
  );
}

/** Term and explanation pairs. */
export function Terms({ items }: { items: Array<[ReactNode, ReactNode]> }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(110px,auto)_1fr]">
      {items.map(([t, d], i) => (
        <div key={i} className="contents">
          <dt className="font-medium text-fg">{t}</dt>
          <dd className="text-muted max-sm:mb-1">{d}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Three short labelled paragraphs used by every method: why it matters, how it is computed, limits. */
export function Why({ children }: { children: ReactNode }) {
  return (
    <p>
      <span className="font-semibold text-fg">Why it matters. </span>
      <span className="text-muted">{children}</span>
    </p>
  );
}

export function Limits({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-md border border-warn/30 bg-warn/[0.06] px-3 py-2 text-[13px] leading-relaxed">
      <span className="font-semibold text-warn">Limits. </span>
      <span className="text-fg/90">{children}</span>
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <div className="rounded-md border border-line bg-panel px-3 py-2 text-[13px] leading-relaxed text-muted">{children}</div>;
}

/** A display formula: MathML on a scrollable line, so a long equation never widens the page on phones. */
export function Formula({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div className="guide-formula -mx-1 overflow-x-auto rounded-md bg-raised/60 px-3 py-2.5" role="group" aria-label={label}>
      <math display="block">{children}</math>
    </div>
  );
}

/** Inline math inside a sentence. */
export function Inline({ children }: { children: ReactNode }) {
  return <math className="guide-math">{children}</math>;
}

export const Frac = ({ n, d }: { n: ReactNode; d: ReactNode }) => (
  <mfrac>
    <mrow>{n}</mrow>
    <mrow>{d}</mrow>
  </mfrac>
);

export const Sqrt = ({ children }: { children: ReactNode }) => (
  <msqrt>
    <mrow>{children}</mrow>
  </msqrt>
);

export const Sup = ({ b, p }: { b: ReactNode; p: ReactNode }) => (
  <msup>
    <mrow>{b}</mrow>
    <mrow>{p}</mrow>
  </msup>
);

/** Subscript. */
export const Sb = ({ b, s }: { b: ReactNode; s: ReactNode }) => (
  <msub>
    <mrow>{b}</mrow>
    <mrow>{s}</mrow>
  </msub>
);

/** Upright multi-letter name such as "ln" or "max". */
export const Fn = ({ children }: { children: string }) => <mi mathvariant="normal">{children}</mi>;

/** Thin gap in a formula. */
export const Gap = ({ w = '0.6em' }: { w?: string }) => <mspace width={w} />;

/** Box of live values next to a section. */
export function LiveBox({ title, children, actions }: { title: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="rounded-md border border-line bg-panel text-[13px]">
      <div className="flex min-h-8 flex-wrap items-center gap-2 border-b border-line px-3 py-1">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-fg">
          <span className="size-1.5 rounded-full bg-pos" aria-hidden="true" />
          {title}
        </span>
        {actions && <span className="ml-auto">{actions}</span>}
      </div>
      <div className="px-3 py-2">{children}</div>
    </div>
  );
}

/** Label / value rows inside a LiveBox. */
export function KV({ rows }: { rows: Array<[ReactNode, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="num text-right text-fg">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
