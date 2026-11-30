import { useRef, useState } from 'react';
import { useLive } from '../../data/hooks';
import { MIME_CSV } from '../../lib/csv';
import { download } from '../vol/logic';
import { useShallow } from 'zustand/react/shallow';
import { usePrefs, useWorkspace } from '../../store/workspace';
import { Button, Dialog, Panel } from '../../ui/primitives';
import { SettingRow } from './SettingRow';
import { chainCsv, today } from '../desk/logic';

/** Backup and export of everything the site keeps for you (it never leaves this browser). */
export function DataSection({ className }: { className?: string }) {
  const { importWorkspace, exportWorkspace } = useWorkspace(useShallow((s) => ({ importWorkspace: s.importWorkspace, exportWorkspace: s.exportWorkspace })));
  const u = usePrefs().underlying;
  const { options } = useLive();
  const file = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ name: string; json: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      setPending({ name: f.name, json: await f.text() });
      setMsg(null);
    } catch {
      setMsg({ ok: false, text: 'Could not read that file.' });
    }
    if (file.current) file.current.value = '';
  };
  const confirm = () => {
    if (!pending) return;
    const r = importWorkspace(pending.json);
    setMsg(r.ok ? { ok: true, text: `Imported ${pending.name}. Your workspace was replaced.` } : { ok: false, text: r.error });
    setPending(null);
  };
  const chain = options.filter((o) => o.underlying === u);

  return (
    <Panel id="data" title="Data" className={className}>
      <SettingRow label="Backup (JSON)" hint="A complete copy of your books, watchlist and settings, to restore later or move to another browser. Importing replaces this workspace.">
        <div className="flex gap-1.5">
          <Button onClick={() => download(`options-desk-workspace-${today()}.json`, exportWorkspace(), 'application/json')}>Export backup</Button>
          <Button onClick={() => file.current?.click()}>Import backup</Button>
        </div>
        <input ref={file} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-label="Workspace backup file to import" onChange={(e) => void onFile(e.target.files?.[0])} />
      </SettingRow>
      <SettingRow label="Market data" hint={`Every field of every live ${u} contract, as CSV.`}>
        <Button disabled={!chain.length} onClick={() => download(`${u}-chain-${today()}.csv`, chainCsv(chain), MIME_CSV)}>
          {u} chain CSV
        </Button>
      </SettingRow>
      {msg && (
        <p role="status" className={msg.ok ? 'px-3 pb-2 text-[13px] text-pos' : 'px-3 pb-2 text-[13px] text-neg'}>
          {msg.text}
        </p>
      )}
      <p className="border-t border-line/60 px-3 py-2.5 text-[12px] leading-snug text-muted">
        Spreadsheets of your trades: <span className="text-fg">Download CSV</span> in the Builder’s All books view: the Positions panel (one row per leg) or the Books panel (one row per book). Your workspace stays in this browser; nothing is uploaded.
      </p>
      <Dialog open={!!pending} onClose={() => setPending(null)} title="Replace your workspace?">
        <p className="mb-3 text-[13px] text-muted">Importing {pending?.name} replaces all your books, watchlist and settings in this browser. Export a backup first if you want to keep them.</p>
        <div className="flex justify-end gap-2">
          <Button onClick={() => setPending(null)}>Cancel</Button>
          <Button variant="primary" onClick={confirm}>Replace workspace</Button>
        </div>
      </Dialog>
    </Panel>
  );
}
