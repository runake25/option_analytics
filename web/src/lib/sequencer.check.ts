/* Self-check for the feed sequencer. Run:
 *   npx esbuild src/lib/sequencer.check.ts --bundle --platform=node --outfile=/tmp/seqcheck.js && node /tmp/seqcheck.js
 */
import { INITIAL_SEQ_STATE, sequence, type SeqMessage, type SeqState } from './sequencer';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}

const snap = (seq?: number, epoch?: number): SeqMessage => ({ type: 'snapshot', seq, epoch });
const batch = (seq?: number, epoch?: number): SeqMessage => ({ type: 'batch', seq, epoch });
const synced = (epoch: number, lastSeq: number | null): SeqState => ({ epoch, lastSeq, synced: true });

// in order
{
  const r = sequence(synced(1, 5), batch(6, 1));
  ok(r.action === 'apply' && !r.gap && r.state.lastSeq === 6, 'in-order batch applies and advances');
}
// duplicate
{
  const s = synced(1, 5);
  const r = sequence(s, batch(5, 1));
  ok(r.action === 'ignore' && !r.gap && r.state === s, 'duplicate batch ignored, state untouched');
}
// stale
{
  const r = sequence(synced(1, 9), batch(4, 1));
  ok(r.action === 'ignore' && r.state.lastSeq === 9, 'stale batch ignored, lastSeq not regressed');
}
// gap
{
  const r = sequence(synced(1, 5), batch(8, 1));
  ok(r.action === 'apply-and-resync' && r.gap && r.state.lastSeq === 8, 'gap applies, asks resync, keeps newest seq');
  const after = sequence(r.state, batch(9, 1));
  ok(after.action === 'apply' && !after.gap, 'batches after a gap keep applying until the snapshot lands');
}
// epoch change
{
  const r = sequence(synced(1, 50), batch(1, 2));
  ok(r.action === 'apply-and-resync' && r.gap && r.state.epoch === 2 && r.state.lastSeq === 1, 'epoch change resyncs even though seq went down');
}
// batch before snapshot
{
  const r = sequence(INITIAL_SEQ_STATE, batch(3, 1));
  ok(r.action === 'apply-and-resync' && r.gap && !r.state.synced, 'batch before any snapshot applies and resyncs, stays unsynced');
  const snapR = sequence(r.state, snap(3, 1));
  ok(snapR.action === 'apply' && snapR.state.synced && snapR.state.lastSeq === 3, 'snapshot then marks synced');
  ok(sequence(snapR.state, batch(3, 1)).action === 'ignore', 'batch covered by the snapshot is ignored');
  ok(sequence(snapR.state, batch(4, 1)).action === 'apply', 'next batch after the snapshot applies');
}
// snapshot without seq, then batch
{
  const s = sequence(INITIAL_SEQ_STATE, snap()).state;
  ok(s.synced && s.lastSeq === null, 'snapshot without seq is synced with unknown seq');
  const r = sequence(s, batch(120, 7));
  ok(r.action === 'apply' && !r.gap && r.state.lastSeq === 120 && r.state.epoch === 7, 'first batch after seq-less snapshot is the baseline');
  ok(sequence(r.state, batch(122, 7)).action === 'apply-and-resync', 'gap detected after the baseline');
  // REST poll snapshot in the middle of a stream drops back to "unknown" too.
  const mid = sequence(synced(7, 130), snap()).state;
  ok(mid.synced && mid.lastSeq === null, 'seq-less snapshot mid-stream resets lastSeq');
}
// old server: no seq at all
{
  const s = sequence(INITIAL_SEQ_STATE, snap()).state;
  const r = sequence(s, batch());
  ok(r.action === 'apply' && !r.gap, 'batch without seq just applies');
  ok(sequence(INITIAL_SEQ_STATE, batch()).action === 'apply', 'seq-less batch never triggers resync (old server)');
}
// resync snapshot older than an already-applied batch: snapshot wins and resets
{
  const s = synced(1, 12); // batch 12 applied while the resync was in flight
  const r = sequence(s, snap(10, 1));
  ok(r.action === 'apply' && r.state.lastSeq === 10, 'snapshot always applies and resets lastSeq, even backwards');
  ok(sequence(r.state, batch(11, 1)).action === 'apply', 'batches after the older snapshot re-apply from seq+1');
  ok(sequence(r.state, batch(10, 1)).action === 'ignore', 'batches at or below snapshot seq are ignored');
  ok(sequence(r.state, batch(12, 1)).action === 'apply-and-resync', 'a skipped batch after the older snapshot is a gap');
}
// snapshot adopts a new epoch
{
  const r = sequence(synced(1, 50), snap(2, 9));
  ok(r.state.epoch === 9 && r.state.lastSeq === 2 && r.action === 'apply', 'snapshot resets epoch');
  ok(sequence(r.state, batch(3, 9)).action === 'apply', 'batch follows the new epoch normally');
}

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} sequencer checks failed`);
