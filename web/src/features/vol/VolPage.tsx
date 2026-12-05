import { today } from '../desk/logic';
import { useMemo, useState } from 'react';
import { useModel } from '../../lib/useModel';
import { usePrefs } from '../../store/workspace';
import { RowMenu } from '../../ui/Menu';
import { useWorkspace } from '../../store/workspace';
import { Button, Pill } from '../../ui/primitives';
import { Heatmap } from './Heatmap';
import { FitByExpiry } from './FitByExpiry';
import { ModelPanel } from './ModelPanel';
import { Residuals } from './Residuals';
import { SmilePanel } from './SmilePanel';
import { TermStructure } from './TermStructure';
import { download, surfaceCsv, surfaceJson } from './logic';
import { useSlices } from './useSlices';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { useNow } from '../../lib/useNow';
import { utcTime } from '../../lib/time';
import { refsBySlice } from './fitQuality';

export default function VolPage() {
  const u = usePrefs().underlying;
  useDocumentTitle(`${u} volatility`);
  const { slices, at } = useSlices(u);
  const model = useModel(u);
  const now = useNow(1000);
  const [sel, setSel] = useState<string[] | null>(null);
  const [focus, setFocusRaw] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fitted = useMemo(() => slices.filter((s) => s.fit), [slices]);
  // Each expiry's model reference (Bates from min_days out, the expiry's own SVI fit below), from the slices above.
  const minuteNow = useNow(60_000);
  const refs = useMemo(() => {
    return refsBySlice(slices, model.data, minuteNow);
  }, [slices, model.data, minuteNow]);
  const defaults = useMemo(
    () =>
      [...fitted]
        .sort((a, b) => b.points.length - a.points.length)
        .slice(0, 3)
        .map((s) => s.expiry),
    [fitted],
  );
  const selected = (sel ?? defaults).filter((c) => fitted.some((s) => s.expiry === c));
  const focusCode = focus && selected.includes(focus) ? focus : selected[0] ?? null;
  const focusSlice = fitted.find((s) => s.expiry === focusCode);

  const toggle = (c: string) => {
    const base = sel ?? defaults;
    setSel(base.includes(c) ? base.filter((x) => x !== c) : [...base, c]);
  };
  const remove = (c: string) => setSel((sel ?? defaults).filter((x) => x !== c));
  const select = (c: string) => {
    if (!selected.includes(c)) setSel([...(sel ?? defaults), c]);
    setFocusRaw(c);
  };

  const copy = async (toastIt = false) => {
    try {
      await navigator.clipboard.writeText(surfaceJson(u, slices));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      // The phone menu closes on pick, so it cannot show "Copied" itself.
      if (toastIt) useWorkspace.setState({ toast: { id: Date.now(), text: 'Copied the surface as JSON', undo: false } });
    } catch {
      setCopied(false);
    }
  };
  const downloadCsv = () => download(`${u}-surface-${today()}.csv`, surfaceCsv(slices), 'text/csv');
  const age = Math.max(0, Math.round((now - at) / 1000));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-panel px-3 py-1.5">
        <h1 className="text-[14px] font-semibold">{u} volatility</h1>
        {/* On a phone the two exports fold into one menu beside the title, so the header stays short. */}
        <RowMenu
          label="Export the surface"
          className="ml-auto sm:hidden coarse:h-9 coarse:w-9"
          items={[
            { label: 'Download surface CSV', hint: 'The fitted surface as a spreadsheet', onSelect: downloadCsv, disabled: !fitted.length },
            { label: 'Copy surface JSON', hint: 'To paste into your own tools', onSelect: () => void copy(true), disabled: !fitted.length },
          ]}
        />
        <span className="text-[12px] text-muted max-sm:basis-full">
          SVI on {fitted.length} {fitted.length === 1 ? 'expiry' : 'expiries'}, refit {age < 2 ? 'just now' : `${age}s ago`}
        </span>
        {model.fittedAt && <Pill tone="muted">Bates fitted {utcTime(model.fittedAt)}</Pill>}
        <span className="ml-auto flex gap-1.5 max-sm:hidden">
          <Button disabled={!fitted.length} onClick={downloadCsv}>
            Download surface CSV
          </Button>
          <Button disabled={!fitted.length} onClick={() => copy()} aria-live="polite">
            {copied ? 'Copied' : 'Copy surface JSON'}
          </Button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {/*
          One two-column template for every row (main | --side-w), so the surface, the smile and the model panel share one
          left and right edge and the three side panels share another. Panels in a row stretch to the same height; the
          residuals, a strike list, scroll inside the smile's height.
        */}
        <div className="grid gap-1.5 lg:grid-cols-[minmax(0,1fr)_var(--side-w)]">
          <div className="flex min-w-0 [&>*]:flex-1">
            <Heatmap slices={slices} focus={focusCode} onSelect={select} u={u} />
          </div>
          <div className="flex min-w-0 [&>*]:flex-1">
            <TermStructure slices={slices} selected={selected} onToggle={toggle} />
          </div>
          <div className="flex min-w-0 [&>*]:flex-1">
            <SmilePanel all={slices} selected={selected} focus={focusCode} setFocus={select} remove={remove} model={model.data} refs={refs} />
          </div>
          <div className="relative min-w-0 max-lg:max-h-[460px] max-lg:[&>*]:max-h-[460px]">
            <Residuals className="lg:absolute lg:inset-0" slice={focusSlice} expRef={focusSlice ? refs.get(focusSlice.expiry) : undefined} />
          </div>
          <div className="flex min-w-0 [&>*]:flex-1">
            <ModelPanel state={model} underlying={u} />
          </div>
          <div className="relative min-w-0 max-lg:max-h-[420px] max-lg:[&>*]:max-h-[420px]">
            <FitByExpiry className="lg:absolute lg:inset-0" model={model.data} refs={refs} focus={focusCode} canFocus={(c) => fitted.some((s) => s.expiry === c)} onFocus={select} />
          </div>
        </div>
      </div>
    </div>
  );
}
