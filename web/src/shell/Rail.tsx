import { NavLink } from 'react-router-dom';
import type { ReactNode } from 'react';
import { IconBuilder, IconChain, IconSystem, IconVol } from '../ui/icons';
import { cx } from '../ui/util';

/** Open book: the guide. Same 18px line style as ui/icons. */
const IconGuide = () => (
  <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 6.5C10.3 5.2 7.6 4.6 4 4.8v13c3.6-.2 6.3.4 8 1.7 1.7-1.3 4.4-1.9 8-1.7v-13c-3.6-.2-6.3.4-8 1.7Z" />
    <path d="M12 6.5v13" />
  </svg>
);

/** Sliders: settings. */
const IconSettings = () => (
  <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx={15} cy={7} r={2} />
    <circle cx={9} cy={17} r={2} />
  </svg>
);

const ITEMS: Array<{ to: string; label: string; icon: ReactNode; end?: boolean; className?: string }> = [
  { to: '/', label: 'Markets', icon: <IconChain />, end: true },
  { to: '/vol', label: 'Volatility', icon: <IconVol /> },
  { to: '/builder', label: 'Builder', icon: <IconBuilder /> },
  { to: '/guide', label: 'Guide', icon: <IconGuide />, className: 'md:mt-auto' },
  { to: '/system', label: 'System', icon: <IconSystem /> },
  { to: '/settings', label: 'Settings', icon: <IconSettings /> },
];

/** Left navigation rail on desktop; a bottom tab bar on phones. */
export function Rail() {
  return (
    <nav aria-label="Main" className="flex shrink-0 gap-1 border-line bg-panel md:w-[68px] md:flex-col md:py-2 md:border-r max-md:order-last max-md:h-14 max-md:border-t max-md:px-1">
      {ITEMS.map((it) => (
        <NavLink
          key={it.to}
          to={it.to}
          end={it.end}
          className={({ isActive }) =>
            cx(
              'relative flex flex-col items-center justify-center gap-0.5 rounded-md py-1.5 text-[11px] max-md:flex-1 md:mx-1.5',
              it.className,
              isActive ? 'bg-raised text-fg md:before:absolute md:before:top-2 md:before:bottom-2 md:before:-left-1.5 md:before:w-[3px] md:before:rounded-r md:before:bg-accent' : 'text-muted hover:bg-raised/50 hover:text-fg',
            )
          }
        >
          {it.icon}
          <span>{it.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
