import { Command } from 'cmdk';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLive } from '../data/hooks';
import { dte, expiryLabel, int, pct, price } from '../lib/format';
import { askUsd, bidUsd, parseQuery, searchOptions, shownIv } from '../lib/options';
import { useUi } from '../store/ui';
import { useWorkspace } from '../store/workspace';
import { modShortcut } from '../ui/platform';
import { Kbd, Pill } from '../ui/primitives';

interface Cmd {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

const MAX_RESULTS = 14;

/** Jump to any contract ("btc 70k call dec") or run a command. */
export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setPalette = useUi((s) => s.setPalette);
  const setShortcuts = useUi((s) => s.setShortcuts);
  const navigate = useNavigate();
  const { options } = useLive();
  const [q, setQ] = useState('');

  const close = () => {
    setPalette(false);
    setQ('');
  };

  const commands = useMemo<Cmd[]>(() => {
    const ws = useWorkspace.getState;
    return [
      { id: 'go-markets', label: 'Go to Markets', hint: 'g m', run: () => navigate('/') },
      { id: 'go-vol', label: 'Go to Volatility', hint: 'g v', run: () => navigate('/vol') },
      { id: 'go-builder', label: 'Go to Builder', hint: 'g b', run: () => navigate('/builder') },
      { id: 'go-desk', label: 'Go to all books: every book, position and the combined risk', hint: 'g d', run: () => navigate('/builder?view=books') },
      { id: 'go-system', label: 'Go to System status', run: () => navigate('/system') },
      { id: 'go-settings', label: 'Open settings: theme, units, pricing, trade size, backup', hint: 'g s', run: () => navigate('/settings') },
      { id: 'guide', label: 'Open guide: how to use the site and how the numbers are made', run: () => navigate('/guide') },
      { id: 'guide-start', label: 'Guide: your first two minutes', run: () => navigate('/guide#start') },
      { id: 'guide-smile', label: 'Guide: how the volatility smile is derived (SVI)', run: () => navigate('/guide#smile') },
      { id: 'guide-bates', label: 'Guide: how the Bates model is calibrated', run: () => navigate('/guide#bates') },
      { id: 'guide-greeks', label: 'Guide: Black-76 prices, Greeks and their units', run: () => navigate('/guide#black76') },
      { id: 'guide-data', label: 'Guide: where the data comes from and how often it updates', run: () => navigate('/guide#data') },
      { id: 'btc', label: 'Switch to BTC', hint: '1', run: () => ws().setPref('underlying', 'BTC') },
      { id: 'eth', label: 'Switch to ETH', hint: '2', run: () => ws().setPref('underlying', 'ETH') },
      { id: 'usd', label: 'Show premiums in USD', run: () => ws().setPref('unit', 'usd') },
      { id: 'coin', label: 'Show premiums in coin (BTC / ETH)', run: () => ws().setPref('unit', 'coin') },
      { id: 'theme', label: 'Toggle light / dark theme', run: () => ws().setPref('theme', ws().prefs.theme === 'dark' ? 'light' : 'dark') },
      { id: 'new-book', label: 'New book', run: () => { ws().createBook(); navigate('/builder'); } },
      { id: 'undo', label: 'Undo last builder change', hint: modShortcut('Z'), run: () => ws().undo() },
      { id: 'shortcuts', label: 'Keyboard shortcuts', hint: '?', run: () => setShortcuts(true) },
    ];
  }, [navigate, setShortcuts]);

  const term = q.trim().toLowerCase();
  const shownCommands = term ? commands.filter((c) => c.label.toLowerCase().includes(term)) : commands;
  const contracts = useMemo(() => {
    if (!term) return [];
    return searchOptions(options, parseQuery(term)).slice(0, MAX_RESULTS);
  }, [options, term]);

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(v) => (v ? setPalette(true) : close())}
      label="Search contracts or run a command"
      shouldFilter={false}
      overlayClassName="fixed inset-0 z-50 bg-black/50"
      contentClassName="fixed top-[12vh] left-1/2 z-50 w-[min(640px,calc(100vw-24px))] -translate-x-1/2 overflow-hidden rounded-lg border border-line-strong bg-panel text-fg shadow-pop"
    >
      <div className="flex items-center gap-2 border-b border-line px-3">
        <Command.Input
          value={q}
          onValueChange={setQ}
          autoFocus
          placeholder="Search contracts (btc 70k call dec, eth atm puts) or type a command"
          className="h-11 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
        />
        <Kbd>Esc</Kbd>
      </div>
      <Command.List className="py-1">
        <Command.Empty className="px-3 py-6 text-center text-[13px] text-muted">
          No match. Try fewer words, for example “btc dec” or “eth 3000 put”.
        </Command.Empty>
        {contracts.length > 0 && (
          <Command.Group heading="Contracts, most liquid first">
            {contracts.map((o) => {
              const b = bidUsd(o);
              const a = askUsd(o);
              const iv = shownIv(o);
              return (
                <Command.Item
                  key={o.instrument_name}
                  value={o.instrument_name}
                  onSelect={() => {
                    useWorkspace.getState().select(o.instrument_name);
                    navigate(`/option/${encodeURIComponent(o.instrument_name)}`);
                    close();
                  }}
                  className="flex cursor-pointer items-center gap-3 px-3 py-1.5 text-[13px]"
                >
                  <Pill tone={o.option_type === 'call' ? 'call' : 'put'} className="w-9 justify-center">
                    {o.option_type === 'call' ? 'Call' : 'Put'}
                  </Pill>
                  <span className="w-[13ch] shrink-0 whitespace-nowrap font-medium">
                    {o.underlying} <span className="num">{int(o.strike)}</span>
                  </span>
                  <span className="shrink-0 whitespace-nowrap text-muted sm:w-[16ch]">
                    {expiryLabel(o.expiration)} <span className="num text-faint">{dte(o.days_to_expiry)}</span>
                  </span>
                  <span className="num ml-auto hidden whitespace-nowrap text-muted sm:inline">
                    {price(b, o.underlying)} / {price(a, o.underlying)}
                  </span>
                  <span className="num ml-auto w-[7ch] shrink-0 text-right sm:ml-0">{iv === null ? '—' : pct(iv)}</span>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}
        {shownCommands.length > 0 && (
          <Command.Group heading="Commands">
            {shownCommands.map((c) => (
              <Command.Item
                key={c.id}
                value={c.id}
                onSelect={() => {
                  c.run();
                  close();
                }}
                className="flex cursor-pointer items-center px-3 py-1.5 text-[13px]"
              >
                {c.label}
                {c.hint && <Kbd className="ml-auto">{c.hint}</Kbd>}
              </Command.Item>
            ))}
          </Command.Group>
        )}
      </Command.List>
    </Command.Dialog>
  );
}
