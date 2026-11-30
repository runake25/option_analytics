import type { ReactNode } from 'react';
import { cx } from './util';

/* Motion components; the helpers and hooks they pair with are in ./motion.ts. */

/** Expand and collapse to the content's natural height. Closed content is inert (no focus, no screen reader). */
export function Collapse({ open, id, children, className }: { open: boolean; id?: string; children: ReactNode; className?: string }) {
  return (
    <div id={id} className={cx('od-collapse', className)} data-open={open || undefined} inert={!open}>
      <div>{children}</div>
    </div>
  );
}
