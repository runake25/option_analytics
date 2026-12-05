import { Link } from 'react-router-dom';
import { HIT_40, HIT_TOP } from '../../ui/primitives';
import { cx } from '../../ui/util';

/**
 * A small circled "?" linking to the guide section that explains a panel; the label is its tooltip, never shown as
 * text. Distinct from InfoTip's "i", which explains in place.
 */
export function GuideLink({ anchor, label = 'How this is computed', className }: { anchor: string; label?: string; className?: string }) {
  return (
    <Link
      to={`/guide#${anchor}`}
      title={`${label} (guide)`}
      aria-label={`${label}, in the guide`}
      className={cx('inline-flex size-4 shrink-0 items-center justify-center rounded text-faint hover:bg-raised hover:text-fg', HIT_40, className)}
    >
      <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={HIT_TOP}>
        <circle cx="12" cy="12" r="10" />
        <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5" />
        <path d="M12 18h.01" />
      </svg>
    </Link>
  );
}
