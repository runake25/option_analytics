import { useUi } from '../store/ui';
import { Dialog, Kbd } from '../ui/primitives';
import { MOD_KEY_LABEL } from '../ui/platform';
import { GO_KEYS } from './useHotkeys';

const ROWS: Array<{ keys: string[]; label: string }> = [
  { keys: [MOD_KEY_LABEL, 'K'], label: 'Search contracts or run a command (also /)' },
  { keys: ['?'], label: 'Show this list' },
  ...GO_KEYS.map((g) => ({ keys: ['g', g.key], label: `Go to ${g.label}` })),
  { keys: ['1'], label: 'Switch to BTC' },
  { keys: ['2'], label: 'Switch to ETH' },
  { keys: [MOD_KEY_LABEL, 'Z'], label: 'Undo the last builder change' },
  { keys: ['↑', '↓'], label: 'Chain: move between strikes' },
  { keys: ['←', '→'], label: 'Chain: switch between call and put' },
  { keys: ['b'], label: 'Chain: buy the focused contract (adds a simulated leg)' },
  { keys: ['s'], label: 'Chain: sell the focused contract (adds a simulated leg)' },
  { keys: ['Shift', 'B'], label: 'Chain: take one off your long in the focused contract (same as right-clicking the ask)' },
  { keys: ['Shift', 'S'], label: 'Chain: take one off your short in the focused contract (same as right-clicking the bid)' },
  { keys: ['Enter'], label: 'Chain: open the focused contract' },
  { keys: ['[', ']'], label: 'Chain: previous / next expiry' },
];

export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen);
  const setShortcuts = useUi((s) => s.setShortcuts);
  return (
    <Dialog open={open} onClose={() => setShortcuts(false)} title="Keyboard shortcuts">
      <ul className="grid gap-1.5">
        {ROWS.map((r) => (
          <li key={r.label} className="flex items-center gap-3 text-[13px]">
            <span className="flex w-24 shrink-0 gap-1">
              {r.keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </span>
            <span className="text-muted">{r.label}</span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
