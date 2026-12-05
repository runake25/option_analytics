/* Self-check for the live store: merge immediately, commit to React once per animation frame. Run from web/:
 *   npx esbuild src/lib/liveStore.check.ts --bundle --platform=node --outfile=/tmp/livestorecheck.js && node /tmp/livestorecheck.js
 */
import { createLiveStore, type BatchMessage, type LiveData, type SnapshotMessage } from './liveStore';
import type { OptionData } from '../types';

let failures = 0;
let passes = 0;
function ok(cond: unknown, msg: string): void {
  if (cond) passes++;
  else {
    failures++;
    console.log(`FAIL  ${msg}`);
  }
}

/** A frame clock the test drives by hand. `tick()` is one animation frame (never called while "hidden"). */
function clock() {
  let next = 1;
  const queued = new Map<number, () => void>();
  return {
    request: (cb: () => void) => {
      const id = next++;
      queued.set(id, cb);
      return id;
    },
    cancel: (id: number) => void queued.delete(id),
    tick: () => {
      const cbs = [...queued.values()];
      queued.clear();
      for (const cb of cbs) cb();
    },
    pending: () => queued.size,
  };
}

function setup() {
  const frames = clock();
  const commits: LiveData[] = [];
  let t = 1_000;
  const store = createLiveStore((s) => commits.push(s), frames, () => (t += 10));
  return { frames, commits, store };
}

const opt = (name: string, bid: number, ask: number): OptionData =>
  ({ instrument_name: name, underlying: 'BTC', bid_price: bid, ask_price: ask, mark_price: (bid + ask) / 2 }) as OptionData;
const snapshot = (options: OptionData[], ts = 1, extra: Partial<SnapshotMessage> = {}): SnapshotMessage => ({ type: 'snapshot', ts, options, ...extra });
const batch = (options: OptionData[], ts: number, extra: Partial<BatchMessage> = {}): BatchMessage => ({ type: 'batch', ts, options, ...extra });

// ten messages inside one frame: one commit, every message merged, changes coalesced
{
  const { frames, commits, store } = setup();
  store.apply(snapshot([opt('A', 1, 2), opt('B', 1, 2), opt('C', 1, 2)], 1, { index: { BTC: 100, ETH: 10 } }), 'live');
  frames.tick();
  ok(commits.length === 1, 'snapshot commits once');
  ok(commits[0].options.length === 3, 'snapshot options published');
  ok(commits[0].changes.size === 0, 'snapshot onto an empty map flashes nothing');

  for (let i = 0; i < 10; i++) {
    const msgs: OptionData[] = [];
    if (i === 0) msgs.push(opt('A', 2, 3)); // up
    if (i === 3) msgs.push(opt('B', 0.5, 1)); // down
    if (i === 4) msgs.push(opt('A', 1, 2)); // down: undoes A's rise, last direction wins
    if (i === 5) msgs.push(opt('C', 1, 2)); // same quote: no flash
    if (i === 9) msgs.push(opt('B', 3, 4)); // up: overrides B's earlier fall
    store.apply(batch(msgs, 100 + i, { index: i === 7 ? { BTC: 105 } : undefined }), 'live');
  }
  ok(commits.length === 1, `10 messages in a frame: nothing committed before the frame (got ${commits.length})`);
  ok(frames.pending() === 1, 'exactly one frame requested for the 10 messages');
  frames.tick();
  ok(commits.length === 2, `10 messages in a frame: exactly one commit (got ${commits.length - 1})`);
  const c = commits[1];
  ok(c.changes.get('A') === -1, 'A: last direction wins (down)');
  ok(c.changes.get('B') === 1, 'B: last direction wins (up)');
  ok(!c.changes.has('C'), 'C: unchanged quote does not flash');
  ok(c.changes.size === 2, 'only A and B flash');
  ok(c.version === 11, `version counts every applied message (got ${c.version})`);
  ok(c.updatedAt === 109, 'updatedAt is the last message ts');
  ok(c.indexPrices.BTC === 105 && c.indexPrices.ETH === 10, 'index prices carried across messages');
  ok(c.options.length === 3, 'options array has every instrument once');
  ok(c.options.find((o) => o.instrument_name === 'B')?.bid_price === 3, 'options hold the latest quote');
  ok(c.status === 'live', 'status carried');
  ok(c.lastBookAt !== null && c.lastBookAt > 1_000, 'lastBookAt set by a real book move');

  // a quiet frame commits nothing; the next message after it clears the flashes
  frames.tick();
  ok(commits.length === 2, 'no message, no commit');
  store.apply(batch([opt('C', 1, 2)], 200), 'live');
  frames.tick();
  ok(commits.length === 3 && commits[2].changes.size === 0, 'the next commit clears the flashes');
  ok(commits[2].options.length === 3, 'options still complete');
}

// a batch that carries only index prices does not rebuild the options array
{
  const { frames, commits, store } = setup();
  store.apply(snapshot([opt('A', 1, 2)]), 'live');
  frames.tick();
  store.apply(batch([], 2, { index: { BTC: 7 } }), 'live');
  frames.tick();
  ok(commits.length === 2 && commits[1].options === commits[0].options, 'index-only batch reuses the options array');
  ok(commits[1].indexPrices.BTC === 7, 'index-only batch still publishes the new index');
}

// hidden tab: no frames while hidden; the map keeps merging, the first frame after it is visible commits once
{
  const { frames, commits, store } = setup();
  store.apply(snapshot([opt('A', 1, 2), opt('B', 1, 2)]), 'live');
  frames.tick();
  for (let i = 0; i < 600; i++) store.apply(batch([opt('A', 2 + i, 3 + i)], 10 + i, { seq: i + 2, epoch: 1 }), 'live');
  store.apply(batch([opt('NEW', 1, 2)], 700), 'live');
  store.apply({ type: 'batch', ts: 701, removed: ['B'] }, 'live');
  ok(commits.length === 1, 'hidden: no commits while no frame runs');
  ok(frames.pending() === 1, 'hidden: pending work is one frame callback, not 600');
  ok(store.size() === 2, 'hidden: the map still reflects every message (A, NEW; B removed)');
  frames.tick();
  ok(commits.length === 2, 'visible again: one commit');
  const names = commits[1].options.map((o) => o.instrument_name).sort().join(',');
  ok(names === 'A,NEW', `visible again: published set is current (got ${names})`);
  ok(commits[1].options.find((o) => o.instrument_name === 'A')?.bid_price === 601, 'visible again: latest quote published');
  ok(commits[1].changes.get('A') === 1 && commits[1].changes.size === 1, 'changes bounded to one entry per instrument');
}

// status, gaps and resyncs are exact and ride the same frame
{
  const { frames, commits, store } = setup();
  store.apply(snapshot([opt('A', 1, 2)]), 'polling');
  frames.tick();
  ok(commits[0].status === 'polling', 'status from the message');
  store.apply(batch([opt('A', 1, 2)], 5), 'live');
  store.count('gaps');
  store.count('gaps');
  store.count('resyncs');
  store.setStatus('connecting');
  ok(store.status() === 'connecting', 'status() reads the pending status');
  store.setStatus('offline');
  ok(commits.length === 1, 'counters and status wait for the frame');
  frames.tick();
  ok(commits.length === 2, 'counters and status: one commit');
  ok(commits[1].gaps === 2 && commits[1].resyncs === 1, 'gaps and resyncs exact');
  ok(commits[1].status === 'offline', 'last status wins');
  store.setStatus('offline');
  ok(frames.pending() === 0, 'setting the same status schedules nothing');
  store.count('gaps');
  frames.tick();
  ok(commits.length === 3 && commits[2].gaps === 3 && commits[2].options === commits[1].options, 'a counter alone commits without touching options');
}

// snapshot replaces the set, but flashes are still detected against the old quotes
{
  const { frames, commits, store } = setup();
  store.apply(snapshot([opt('A', 1, 2), opt('B', 1, 2)]), 'live');
  frames.tick();
  store.apply(snapshot([opt('A', 2, 3), opt('C', 1, 2)], 9), 'polling');
  frames.tick();
  const names = commits[1].options.map((o) => o.instrument_name).sort().join(',');
  ok(names === 'A,C', `snapshot drops instruments it does not list (got ${names})`);
  ok(commits[1].changes.get('A') === 1, 'snapshot still flashes a moved quote');
  ok(commits[1].status === 'polling', 'snapshot carries its status');
}

// dispose cancels the pending frame
{
  const { frames, commits, store } = setup();
  store.apply(snapshot([opt('A', 1, 2)]), 'live');
  store.dispose();
  frames.tick();
  ok(commits.length === 0, 'dispose: no commit after unmount');
}

console.log(`${passes} passed, ${failures} failed`);
if (failures) throw new Error(`${failures} liveStore checks failed`);
