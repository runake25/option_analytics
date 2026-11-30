import type { SVGProps } from 'react';

/** 18px line icons for the rail and toolbars (stroke follows currentColor). */
function Svg(props: SVGProps<SVGSVGElement>) {
  return <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props} />;
}

/** Strike ladder: calls | strike | puts. */
export const IconChain = () => (
  <Svg>
    <path d="M4 5h6M4 9.5h6M4 14h6M4 18.5h6M14 5h6M14 9.5h6M14 14h6M14 18.5h6" />
    <path d="M12 3v18" strokeDasharray="1.5 2.5" />
  </Svg>
);
/** Volatility smile. */
export const IconVol = () => (
  <Svg>
    <path d="M3 6c3 9 6 12 9 12s6-3 9-12" />
    <path d="M3 21h18" opacity=".45" />
  </Svg>
);
/** Payoff hockey stick. */
export const IconBuilder = () => (
  <Svg>
    <path d="M3 16h7l4-9 7 0" />
    <path d="M3 12h18" opacity=".45" strokeDasharray="2 2.5" />
  </Svg>
);
export const IconPulse = () => (
  <Svg>
    <path d="M3 12h4l2-5 4 10 2-5h6" />
  </Svg>
);
export const IconSearch = () => (
  <Svg width={15} height={15}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-4.2-4.2" />
  </Svg>
);
export const IconSun = () => (
  <Svg width={16} height={16}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Svg>
);
export const IconMoon = () => (
  <Svg width={16} height={16}>
    <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" />
  </Svg>
);
export const IconStar = ({ filled = false }: { filled?: boolean }) => (
  <Svg width={15} height={15} fill={filled ? 'currentColor' : 'none'}>
    <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />
  </Svg>
);
export const IconColumns = () => (
  <Svg width={15} height={15}>
    <rect x="3" y="4" width="18" height="16" rx="1.5" />
    <path d="M9 4v16M15 4v16" />
  </Svg>
);

/** Brand mark: a volatility smile drawn in the IV heat ramp. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="od-brand" x1="0" x2="1">
          <stop offset="0" stopColor="var(--heat-0)" />
          <stop offset=".5" stopColor="var(--heat-2)" />
          <stop offset="1" stopColor="var(--heat-4)" />
        </linearGradient>
      </defs>
      <path d="M4 8c4.5 12 8.5 15 12 15s7.5-3 12-15" fill="none" stroke="url(#od-brand)" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}
/** System health: a gauge with a needle. */
export const IconSystem = () => (
  <Svg>
    <path d="M4.5 17a8.5 8.5 0 1 1 15 0" />
    <path d="m12 14 3.5-4.5" />
    <path d="M3 21h18" opacity=".45" />
  </Svg>
);
