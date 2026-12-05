import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { MIN_QTY } from '../../lib/options';
import { normalizeQty, usePrefs, useWorkspace } from '../../store/workspace';
import { Panel, Segmented } from '../../ui/primitives';
import { DataSection } from './DataSection';
import { SettingRow } from './SettingRow';

/** Size of each simulated trade; snapped per underlying (BTC 0.1, ETH 1) the same way the ticket does. */
function TradeSize() {
  const size = useWorkspace((s) => s.prefs.clickSize);
  const underlying = usePrefs().underlying;
  const setPref = useWorkspace((s) => s.setPref);
  const [draft, setDraft] = useState<string | null>(null);
  const step = MIN_QTY[underlying] ?? 1;
  const commit = () => {
    if (draft === null) return;
    const n = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(n) && n > 0) setPref('clickSize', normalizeQty(underlying, n));
    setDraft(null);
  };
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        inputMode="decimal"
        min={step}
        step={step}
        aria-label="Simulated trade size"
        value={draft ?? String(size)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(null);
        }}
        className="num h-7 w-20 rounded-[5px] border border-line bg-bg px-2 text-right text-[13px] outline-none focus:border-accent coarse:h-10"
      />
      <span className="text-[12px] text-muted">{underlying} contracts</span>
    </div>
  );
}

/**
 * The preferences that have no control on the page they affect: theme, how legs are priced, the simulated trade size and
 * the backup. Everything else (BTC / ETH, USD / Coin, bid and ask cells, strike window) lives in the toolbar of the page
 * it changes. All of it is saved in this browser. /settings#pricing scrolls to the pricing section (the Builder links
 * there).
 */
export default function SettingsPage() {
  useDocumentTitle('Settings');
  const p = usePrefs();
  const set = useWorkspace((s) => s.setPref);
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash]);
  return (
    <div className="h-full overflow-y-auto p-1.5">
      <div className="mx-auto flex max-w-[880px] flex-col gap-1.5 py-1.5">
        <header className="px-1">
          <h1 className="text-[15px] font-semibold">Settings</h1>
          <p className="text-[12px] text-muted">Saved in this browser. The underlying (BTC / ETH), premium unit and chain options are set on the pages they affect.</p>
        </header>

        <Panel id="general" title="Appearance" className="scroll-mt-1.5">
          <SettingRow label="Theme" hint="Dark suits a trading screen; light suits daytime and print. The top bar's switch changes the same setting.">
            <Segmented label="Theme" value={p.theme} onChange={(v) => set('theme', v)} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} />
          </SettingRow>
        </Panel>

        <Panel id="pricing" title="Simulated trading" className="scroll-mt-1.5">
          <SettingRow
            label="Price legs at"
            hint="Bid/Ask buys at the ask and sells at the bid, like a market order; Mark values every leg at the exchange mark. Affects the Builder, book P&L in All books and the CSV exports."
          >
            <Segmented
              label="Price legs at"
              value={p.priceMode}
              onChange={(v) => set('priceMode', v)}
              options={[
                { value: 'market', label: 'Bid/Ask', title: 'Buy at the ask, sell at the bid' },
                { value: 'mark', label: 'Mark', title: 'Value every leg at the exchange mark' },
              ]}
            />
          </SettingRow>
          <SettingRow
            label="Simulated trade size"
            hint="How much each click on a bid or ask, each buy / sell button and the b / s keys adds to the book. Snapped to the exchange step (BTC 0.1, ETH 1). The size box on the Markets page changes the same setting."
          >
            <TradeSize />
          </SettingRow>
        </Panel>

        <DataSection className="scroll-mt-1.5" />
      </div>
    </div>
  );
}
