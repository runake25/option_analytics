import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { cx } from '../../ui/util';
import { ALIASES, ANCHORS, TOC, titleOf } from './toc';
import {
  BuilderSection,
  ContractSection,
  DeskSection,
  MarketsSection,
  ShortcutsSection,
  StartSection,
  SystemSection,
  VolatilitySection,
} from './TutorialSections';
import {
  BatesSection,
  Black76Section,
  DataSection,
  DistributionSection,
  ExpiryStatsSection,
  FeesSection,
  HedgesSection,
  IvSection,
  ScenariosSection,
  SmileSection,
  SurfaceSection,
  TermSection,
} from './MethodsSections';

/** Math styling the shared stylesheet does not carry: a math font where one exists, sized to the prose. */
const MATH_CSS = `
.guide-root math { font-family: 'STIX Two Math', 'Cambria Math', 'Latin Modern Math', 'Noto Sans Math', math; font-size: 1.08em; color: var(--fg); }
.guide-root .guide-formula math { font-size: 1.15em; }
.guide-root mtext { font-family: var(--font-sans); }
.guide-root .gi { font-style: italic; }
`;

const QUICK = ['start', 'smile', 'bates', 'black76', 'shortcuts'];

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function TocList({ active, onPick }: { active: string; onPick: (id: string) => void }) {
  return (
    <nav aria-label="Guide contents">
      {TOC.map((part, i) => (
        <div key={part.id} className={cx(i > 0 && 'mt-4')}>
          <a
            href={`#${part.id}`}
            onClick={(e) => {
              e.preventDefault();
              onPick(part.id);
            }}
            className="block px-2 pb-1 text-[11px] font-semibold tracking-wide text-faint uppercase hover:text-fg"
          >
            {i + 1}. {part.title}
          </a>
          <ul className="flex flex-col">
            {part.entries.map((e) => {
              const on = e.id === active;
              return (
                <li key={e.id}>
                  <a
                    href={`#${e.id}`}
                    aria-current={on ? 'location' : undefined}
                    onClick={(ev) => {
                      ev.preventDefault();
                      onPick(e.id);
                    }}
                    className={cx(
                      'relative block rounded-[4px] px-2 py-[3px] text-[13px] leading-snug',
                      on ? 'bg-raised text-fg' : 'text-muted hover:bg-raised/60 hover:text-fg',
                    )}
                  >
                    {on && <span className="absolute top-1 bottom-1 left-0 w-[2px] rounded bg-accent" aria-hidden="true" />}
                    {e.title}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export default function GuidePage() {
  useDocumentTitle('Guide');
  const { hash } = useLocation();
  const navigate = useNavigate();
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState('start');
  const [menuOpen, setMenuOpen] = useState(false);
  // Set when the user scrolls by hand, so late layout shifts never yank them back to an anchor.
  const userMoved = useRef(false);
  const skipHashScroll = useRef(false);

  const scrollTo = useCallback((id: string, smooth: boolean) => {
    const el = document.getElementById(ALIASES[id] ?? id);
    if (!el) return false;
    el.scrollIntoView({ block: 'start', behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
    return true;
  }, []);

  // Deep links: /guide#bates. Re-applied once after live boxes have had time to fill in.
  useLayoutEffect(() => {
    const id = decodeURIComponent(hash.slice(1));
    if (!id) return;
    if (skipHashScroll.current) {
      skipHashScroll.current = false;
      return;
    }
    userMoved.current = false;
    scrollTo(id, false);
    const t = window.setTimeout(() => {
      if (!userMoved.current) scrollTo(id, false);
    }, 700);
    return () => window.clearTimeout(t);
  }, [hash, scrollTo]);

  const pick = useCallback(
    (id: string) => {
      // Close the phone contents first and scroll on the next frame, once the layout above the target has settled.
      setMenuOpen(false);
      userMoved.current = true;
      requestAnimationFrame(() => scrollTo(id, true));
      skipHashScroll.current = `#${id}` !== hash;
      if (`#${id}` !== hash) navigate({ hash: id }, { replace: true });
    },
    [hash, navigate, scrollTo],
  );

  // In-page links inside the prose (<a href="#smile">) go through the same path as the contents.
  const onArticleClick = (e: MouseEvent) => {
    const a = (e.target as Element).closest?.('a[href^="#"]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const id = a.getAttribute('href')!.slice(1);
    if (!id) return;
    e.preventDefault();
    pick(id);
  };

  // Scroll spy: the last section whose top has passed the top of the scroller.
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = box.getBoundingClientRect().top + 80;
      let cur = ANCHORS[0];
      for (const id of ANCHORS) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= top) cur = id;
      }
      // A part heading counts as its first entry.
      const part = TOC.find((p) => p.id === cur);
      setActive(part ? part.entries[0].id : cur);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const manual = () => {
      userMoved.current = true;
    };
    update();
    box.addEventListener('scroll', onScroll, { passive: true });
    box.addEventListener('wheel', manual, { passive: true });
    box.addEventListener('touchmove', manual, { passive: true });
    box.addEventListener('keydown', manual);
    return () => {
      cancelAnimationFrame(raf);
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('wheel', manual);
      box.removeEventListener('touchmove', manual);
      box.removeEventListener('keydown', manual);
    };
  }, []);

  return (
    <div ref={scroller} className="guide-root h-full overflow-y-auto" tabIndex={-1}>
      <style>{MATH_CSS}</style>

      {/* Phones and tablets: a slim sticky bar with the current section and the contents on demand. */}
      <div className="sticky top-0 z-20 border-b border-line bg-bg/95 backdrop-blur lg:hidden">
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls="guide-mobile-toc"
          onClick={() => setMenuOpen((v) => !v)}
          className="flex h-10 w-full items-center gap-2 px-4 text-left text-[13px]"
        >
          <span className="font-semibold text-fg">Contents</span>
          <span className="min-w-0 flex-1 truncate text-muted">· {titleOf(active)}</span>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className={cx('shrink-0 text-muted transition-transform', menuOpen && 'rotate-180')}>
            <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
        {menuOpen && (
          <div id="guide-mobile-toc" className="max-h-[60dvh] overflow-y-auto border-t border-line px-2 pt-2 pb-3 shadow-pop">
            <TocList active={active} onPick={pick} />
          </div>
        )}
      </div>

      <div className="mx-auto grid max-w-[1440px] gap-8 px-4 pt-5 pb-16 lg:grid-cols-[210px_minmax(0,1fr)] lg:px-6 2xl:gap-12">
        <div className="max-lg:hidden">
          <div className="sticky top-5 max-h-[calc(100dvh-130px)] overflow-y-auto pr-1">
            <TocList active={active} onPick={pick} />
          </div>
        </div>

        <article className="min-w-0" onClick={onArticleClick}>
          <header className="max-w-[75ch] pb-6">
            <h1 className="text-[22px] font-semibold text-fg">Guide</h1>
            <p className="mt-1.5 text-[15px] leading-relaxed text-muted">
              How to use Options Desk, and how every number on it is made. Part 1 is a tour of the pages. Part 2 explains the methods behind the charts, from Black-76 and the
              volatility smile to the Bates model, with the formulas the code uses and live values beside them.
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {QUICK.map((id) => (
                <a
                  key={id}
                  href={`#${id}`}
                  className="inline-flex h-7 items-center rounded-[5px] border border-line bg-panel px-2.5 text-[13px] text-fg hover:border-line-strong"
                >
                  {titleOf(id)}
                </a>
              ))}
            </div>
            <p className="mt-3 text-[12px] text-faint">
              Data from Deribit. Positions are simulated; nothing is sent to an exchange, and nothing here is investment advice. Back to <Link to="/" className="text-accent hover:underline">Markets</Link>.
            </p>
          </header>

          <section id="using" aria-labelledby="using-h" className="scroll-mt-14 lg:scroll-mt-4">
            <p className="text-[11px] font-semibold tracking-wide text-faint uppercase">Part 1</p>
            <h2 id="using-h" className="mb-2 text-[20px] font-semibold">
              Using the site
            </h2>
          </section>
          <StartSection />
          <MarketsSection />
          <ContractSection />
          <VolatilitySection />
          <BuilderSection />
          <DeskSection />
          <SystemSection />
          <ShortcutsSection />

          <section id="methods" aria-labelledby="methods-h" className="mt-10 scroll-mt-14 lg:scroll-mt-4">
            <p className="text-[11px] font-semibold tracking-wide text-faint uppercase">Part 2</p>
            <h2 id="methods-h" className="text-[20px] font-semibold">
              How the numbers are made
            </h2>
            <p className="mt-1 mb-2 max-w-[75ch] text-[14px] leading-relaxed text-muted">
              For each method: what it is, why a trader cares, exactly how this site computes it, and where it stops being reliable. Beside each one: live values where they help,
              and where on the site you see the result.
            </p>
          </section>
          <DataSection />
          <Black76Section />
          <IvSection />
          <SmileSection />
          <SurfaceSection />
          <TermSection />
          <BatesSection />
          <ExpiryStatsSection />
          <DistributionSection />
          <FeesSection />
          <ScenariosSection />
          <HedgesSection />
        </article>
      </div>
    </div>
  );
}
