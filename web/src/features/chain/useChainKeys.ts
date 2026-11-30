import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ChainRow } from '../../lib/options';
import { useUi } from '../../store/ui';
import { normalizeQty, useWorkspace } from '../../store/workspace';
import type { OptionData } from '../../types';
import { isTyping } from '../../ui/util';
import { revealChainRow } from './columns';

export interface ChainKeyArgs {
  active: boolean;
  rows: ChainRow[];
  forward: number;
  selected: OptionData | null;
  select: (name: string) => void;
  stepExpiry: (dir: 1 | -1) => void;
}

/**
 * Chain keyboard model: arrows move the selected contract (up/down strikes, left/right call/put),
 * b / s add a simulated long / short of the click size (Shift+B / Shift+S take that much off), Enter opens the contract page, [ and ] change expiry.
 */
export function useChainKeys(args: ChainKeyArgs) {
  const ref = useRef(args);
  useEffect(() => {
    ref.current = args;
  });
  const navigate = useNavigate();
  // Keyboard-only selection marker: the root carries data-chain-kbd from a key press until the next pointer press,
  // so the chain marks the selected row for keyboard users and never after a mouse click.
  useEffect(() => {
    if (!args.active) return;
    const root = document.documentElement;
    const onKeyMark = (e: KeyboardEvent) => {
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || isTyping(e.target)) return;
      root.dataset.chainKbd = '';
    };
    const onPointer = () => {
      delete root.dataset.chainKbd;
    };
    window.addEventListener('keydown', onKeyMark, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKeyMark, true);
      window.removeEventListener('pointerdown', onPointer, true);
      delete root.dataset.chainKbd;
    };
  }, [args.active]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = ref.current;
      if (!a.active || e.metaKey || e.ctrlKey || e.altKey) return;
      const ui = useUi.getState();
      if (isTyping(e.target) || ui.paletteOpen || ui.shortcutsOpen) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (t?.closest('dialog, [role="dialog"], [role="separator"], [data-no-chain-keys]')) return;
      const sel = a.selected;
      const ws = useWorkspace.getState();
      // b / s and Shift+B / Shift+S trade the click size, like clicks on the ask and bid
      const size = sel ? normalizeQty(sel.underlying, ws.prefs.clickSize) : 1;
      const side: 'call' | 'put' = sel?.option_type === 'put' ? 'put' : 'call';
      const pick = (row: ChainRow | undefined, want: 'call' | 'put') => {
        const o = row?.[want] ?? row?.[want === 'call' ? 'put' : 'call'];
        if (o) a.select(o.instrument_name);
        return o;
      };
      const scrollTo = (o: OptionData | undefined) => o && revealChainRow(o.strike);
      switch (e.key) {
        case 'ArrowUp':
        case 'ArrowDown': {
          if (!a.rows.length) return;
          e.preventDefault();
          let i = sel ? a.rows.findIndex((r) => r.strike === sel.strike) : -1;
          if (i < 0) {
            i = 0;
            for (let k = 1; k < a.rows.length; k++) if (Math.abs(a.rows[k].strike - a.forward) < Math.abs(a.rows[i].strike - a.forward)) i = k;
          } else {
            i = Math.max(0, Math.min(a.rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
          }
          scrollTo(pick(a.rows[i], side));
          break;
        }
        case 'ArrowLeft':
        case 'ArrowRight': {
          if (!sel) return;
          e.preventDefault();
          pick(
            a.rows.find((r) => r.strike === sel.strike),
            e.key === 'ArrowLeft' ? 'call' : 'put',
          );
          break;
        }
        case 'b':
        case 's':
          if (e.repeat || !sel) return;
          ws.addLeg(sel, e.key === 'b' ? 1 : -1, size);
          break;
        case 'B':
        case 'S':
          // Shift+B / Shift+S: take one off the long / short, like right-clicking the ask / bid
          if (e.repeat || !sel) return;
          if (e.shiftKey) ws.reduceLeg(sel.instrument_name, e.key === 'B' ? 1 : -1, size);
          else {
            // Caps Lock, no Shift: same as b / s
            ws.addLeg(sel, e.key === 'B' ? 1 : -1, size);
          }
          break;
        case 'Enter':
          if (e.repeat || !sel || t?.closest('button, a, summary')) return;
          navigate(`/option/${encodeURIComponent(sel.instrument_name)}`);
          break;
        case '[':
          if (e.repeat) return;
          a.stepExpiry(-1);
          break;
        case ']':
          if (e.repeat) return;
          a.stepExpiry(1);
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);
}
