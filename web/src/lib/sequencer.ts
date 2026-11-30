/* Ordering rules for the live feed, kept free of React/WebSocket so they can be
 * checked in isolation (see sequencer.check.ts).
 *
 * Batches are diffs of absolute option state: applying one twice is harmless but
 * missing one leaves rows stale. The server numbers batches (seq, within an
 * epoch) and stamps each snapshot with the seq of the last batch it contains, so
 * the client can tell "in order", "already seen" and "missed something".
 */

export interface SeqState {
  /** Publisher run id; a different epoch means seq restarted from 1. */
  epoch: number;
  /** Seq of the last applied batch/snapshot; null when unknown (server sends no seq). */
  lastSeq: number | null;
  /** True once a snapshot has been applied. */
  synced: boolean;
}

export interface SeqMessage {
  type: 'snapshot' | 'batch';
  seq?: number;
  epoch?: number;
}

export type SeqAction = 'apply' | 'ignore' | 'apply-and-resync';

export interface SeqResult {
  action: SeqAction;
  state: SeqState;
  /** True when action is apply-and-resync because a gap/epoch/ordering fault was seen. */
  gap: boolean;
}

export const INITIAL_SEQ_STATE: SeqState = { epoch: 0, lastSeq: null, synced: false };

const hasSeq = (m: SeqMessage): m is SeqMessage & { seq: number } => typeof m.seq === 'number' && m.seq > 0;

/**
 * Decide what to do with an incoming message.
 *
 * Snapshots always win: they replace all state and reset {epoch, lastSeq} to the
 * snapshot's own position, even if that is older than a batch already applied
 * (a resync snapshot can be built before a later batch reaches us). Batches with
 * seq <= snapshot.seq that arrive afterwards are then ignored as stale, and the
 * newer ones apply normally. Regressing is safe because the snapshot is a
 * consistent full state, and the batches after it are re-delivered in order.
 */
export function sequence(state: SeqState, msg: SeqMessage): SeqResult {
  if (msg.type === 'snapshot') {
    return {
      action: 'apply',
      gap: false,
      // No seq (old server, REST poll): synced, but the next batch becomes the baseline.
      state: hasSeq(msg) ? { epoch: msg.epoch ?? 0, lastSeq: msg.seq, synced: true } : { epoch: state.epoch, lastSeq: null, synced: true },
    };
  }

  // A batch without seq comes from an old server: nothing to order, just apply.
  if (!hasSeq(msg)) return { action: 'apply', gap: false, state };

  const epoch = msg.epoch ?? 0;
  const next: SeqState = { epoch, lastSeq: msg.seq, synced: state.synced };

  // Without a snapshot we have no base to apply the diff to, and a changed epoch
  // means the publisher restarted: both need a full resync. The values are
  // absolute, so applying the batch meanwhile is still better than nothing.
  if (!state.synced || epoch !== state.epoch) {
    // After a snapshot without seq the epoch is unknown: adopt the first one.
    if (state.synced && state.lastSeq === null) return { action: 'apply', gap: false, state: next };
    return { action: 'apply-and-resync', gap: true, state: next };
  }
  if (state.lastSeq === null) return { action: 'apply', gap: false, state: next };
  if (msg.seq <= state.lastSeq) return { action: 'ignore', gap: false, state };
  if (msg.seq > state.lastSeq + 1) return { action: 'apply-and-resync', gap: true, state: next };
  return { action: 'apply', gap: false, state: next };
}
