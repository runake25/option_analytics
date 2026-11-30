import { useId, type ReactNode } from 'react';
import { InfoTip } from '../../ui/primitives';

/** One setting: what it is and why it matters on the left, the control on the right; stacks on phones. */
export function SettingRow({ label, hint, tip, children }: { label: string; hint: ReactNode; tip?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line/60 px-3 py-2.5 first:border-0">
      <div className="min-w-0 flex-1 basis-[240px]">
        <div id={id} className="flex items-center text-[13px] font-medium text-fg">
          {label}
          {tip && <InfoTip text={tip} label={`About ${label}`} />}
        </div>
        <p className="text-[12px] leading-snug text-muted">{hint}</p>
      </div>
      <div role="group" aria-labelledby={id} className="shrink-0">
        {children}
      </div>
    </div>
  );
}
