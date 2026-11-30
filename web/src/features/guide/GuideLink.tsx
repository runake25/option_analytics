import { Link } from 'react-router-dom';
import { cx } from '../../ui/util';

/**
 * Small "How is this computed?" link to a guide section, for panel headers and footers.
 * Below the sm breakpoint only the question-mark glyph shows, so it fits crowded headers on phones.
 */
export function GuideLink({ anchor, label = 'How is this computed?', className, always = false }: { anchor: string; label?: string; className?: string; always?: boolean }) {
  return (
    <Link
      to={`/guide#${anchor}`}
      title={`${label} Opens the guide.`}
      aria-label={`${label} Opens the guide.`}
      className={cx('inline-flex shrink-0 items-center gap-1 rounded text-[12px] whitespace-nowrap text-muted hover:text-fg hover:underline underline-offset-2', className)}
    >
      <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {/* Circled question mark: a book outline read as an empty checkbox at this size. */}
        <circle cx="12" cy="12" r="10" />
        <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5" />
        <path d="M12 18h.01" />
      </svg>
      <span className={always ? undefined : 'max-sm:hidden'}>{label}</span>
    </Link>
  );
}
