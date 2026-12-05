package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"hash/fnv"
	"io"
	"math"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"crypto-options-analytics/internal/types"
)

// The browser client's timing rules (web/src/contexts/WebSocketContext.tsx), copied so the
// fleet reconnects, polls and resyncs exactly as real tabs do.
const (
	minReconnect = 1 * time.Second
	maxReconnect = 30 * time.Second
	staleSocket  = 60 * time.Second
	pollEvery    = 5 * time.Second
	stableSocket = 10 * time.Second
	resyncMin    = 2 * time.Second

	// silentAfterMs: an instrument counts as silent after this long without an update.
	silentAfterMs = 5000
)

type Kind uint8

const (
	KConnect Kind = iota + 1
	KConnectFail
	KClose
	KSnapshot
	KBatch
	KIgnore
	KResyncSent
	KPoll
	KSample
)

var kindName = map[Kind]string{KConnect: "connect", KConnectFail: "connect_fail", KClose: "close", KSnapshot: "snapshot", KBatch: "batch", KIgnore: "ignore", KResyncSent: "resync", KPoll: "poll", KSample: "sample"}

// Event is one thing a client saw. Times are unix ms on this host's clock.
type Event struct {
	T     int64
	Kind  Kind
	Seq   uint64
	Epoch int64
	// Lag is receive time minus the server's batch timestamp (same clock): publish to client.
	Lag int64
	// Exch is receive time minus the newest exchange mark time in this batch (Deribit clock,
	// one-second resolution because the wire timestamp has no milliseconds); -1 if none.
	Exch int64
	// Newest is when (client clock, unix ms) this client last received a batch that changed
	// at least one row. Screen age is now minus this; it needs no exchange clock.
	Newest int64
	// Silent, on a KSample event, is how many instruments in the book have had no update for
	// silentAfterMs (-1 on other events).
	Silent int
	// Hash is the book fingerprint after the event; Valid says it is comparable (see sequencer).
	Hash  uint64
	Valid bool
	Gap   bool
	// Wire is this client's cumulative bytes read off the socket (compressed, as on the network).
	Wire int64
	// Bytes is the decoded size of the message (snapshots) or poll body.
	Bytes int
}

type seqState struct {
	epoch   int64
	lastSeq uint64 // 0 = unknown
	synced  bool
}

type wireMsg struct {
	Type    string             `json:"type"`
	TS      int64              `json:"ts"`
	Seq     uint64             `json:"seq"`
	Epoch   int64              `json:"epoch"`
	Index   map[string]float64 `json:"index"`
	Options []types.WireOption `json:"options"`
	Removed []string           `json:"removed"`
}

type Client struct {
	ID   int
	url  string
	http string

	mu     sync.Mutex
	events []Event

	// pause, while non-nil and open, stops this client reading its socket (slow-consumer study).
	pauseMu sync.Mutex
	pause   chan struct{}

	wire atomic.Int64

	// book state, touched only by the run goroutine
	rows    map[string]uint64
	lastRx  map[string]int64 // instrument -> when this client last received a row for it
	index   map[string]float64
	rowXor  uint64
	newest  int64
	sampled int64
	seq     seqState
	clean   bool // a contiguous batch has been applied since the last snapshot
	lastRes time.Time
	resPend bool
}

func NewClient(id int, wsURL, httpURL string) *Client {
	return &Client{ID: id, url: wsURL, http: httpURL, rows: map[string]uint64{}, lastRx: map[string]int64{}, index: map[string]float64{}}
}

func (c *Client) Events() []Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]Event(nil), c.events...)
}

func (c *Client) record(e Event) {
	e.Wire = c.wire.Load()
	e.Newest = c.newest
	if e.Kind != KSample {
		e.Silent = -1
	}
	c.mu.Lock()
	c.events = append(c.events, e)
	c.mu.Unlock()
}

// Pause stops reading until Resume. A paused client also stops answering pings, like a
// process that is stuck rather than a tab that is merely slow.
func (c *Client) Pause() {
	c.pauseMu.Lock()
	c.pause = make(chan struct{})
	c.pauseMu.Unlock()
}

func (c *Client) Resume() {
	c.pauseMu.Lock()
	if c.pause != nil {
		close(c.pause)
		c.pause = nil
	}
	c.pauseMu.Unlock()
}

func (c *Client) waitIfPaused(ctx context.Context) {
	c.pauseMu.Lock()
	p := c.pause
	c.pauseMu.Unlock()
	if p == nil {
		return
	}
	select {
	case <-p:
	case <-ctx.Done():
	}
}

type countConn struct {
	net.Conn
	n *atomic.Int64
}

func (cc countConn) Read(b []byte) (int, error) {
	k, err := cc.Conn.Read(b)
	cc.n.Add(int64(k))
	return k, err
}

// Run connects and reconnects until ctx ends, following the browser's rules.
func (c *Client) Run(ctx context.Context) {
	d := websocket.Dialer{
		EnableCompression: true,
		HandshakeTimeout:  10 * time.Second,
		NetDialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			nc, err := (&net.Dialer{}).DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			return countConn{nc, &c.wire}, nil
		},
	}
	attempts := 0
	var pollStop context.CancelFunc
	startPolling := func() {
		if pollStop != nil {
			return
		}
		var pctx context.Context
		pctx, pollStop = context.WithCancel(ctx)
		go c.pollLoop(pctx)
	}
	stopPolling := func() {
		if pollStop != nil {
			pollStop()
			pollStop = nil
		}
	}
	defer stopPolling()
	backoff := func() bool {
		delay := min(minReconnect*time.Duration(1<<min(attempts, 10)), maxReconnect)
		attempts++
		select {
		case <-ctx.Done():
			return false
		case <-time.After(delay):
			return true
		}
	}

	for ctx.Err() == nil {
		conn, _, err := d.DialContext(ctx, c.url, nil)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			c.record(Event{T: now(), Kind: KConnectFail})
			startPolling()
			if !backoff() {
				return
			}
			continue
		}
		openedAt := time.Now()
		c.seq = seqState{}
		c.clean = false
		c.resPend = false
		stopPolling()
		c.record(Event{T: now(), Kind: KConnect})
		c.readLoop(ctx, conn)
		conn.Close()
		if ctx.Err() != nil {
			return
		}
		c.record(Event{T: now(), Kind: KClose})
		if time.Since(openedAt) >= stableSocket {
			attempts = 0
		}
		startPolling()
		if !backoff() {
			return
		}
	}
}

func (c *Client) readLoop(ctx context.Context, conn *websocket.Conn) {
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	var wmu sync.Mutex
	send := func() {
		wmu.Lock()
		defer wmu.Unlock()
		conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"resync"}`)) == nil {
			c.record(Event{T: now(), Kind: KResyncSent})
		}
	}
	// requestResync mirrors the browser: rate-limited, and a request inside the window is
	// deferred rather than forgotten.
	var rmu sync.Mutex
	var resync func()
	resync = func() {
		rmu.Lock()
		wait := time.Until(c.lastRes.Add(resyncMin))
		if wait > 0 {
			if !c.resPend {
				c.resPend = true
				time.AfterFunc(wait+50*time.Millisecond, func() {
					rmu.Lock()
					c.resPend = false
					rmu.Unlock()
					resync()
				})
			}
			rmu.Unlock()
			return
		}
		c.lastRes = time.Now()
		rmu.Unlock()
		send()
	}

	lastMsg := time.Now()
	for {
		c.waitIfPaused(ctx)
		conn.SetReadDeadline(lastMsg.Add(staleSocket))
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		lastMsg = time.Now()
		for _, line := range strings.Split(string(data), "\n") {
			if line == "" {
				continue
			}
			var m wireMsg
			if json.Unmarshal([]byte(line), &m) != nil {
				continue
			}
			if c.handle(&m, len(line)) {
				resync()
			}
		}
	}
}

// handle applies one message with the browser's sequencer (web/src/lib/sequencer.ts) and
// reports whether a resync is needed.
func (c *Client) handle(m *wireMsg, size int) bool {
	t := now()
	if m.Type == "snapshot" {
		clear(c.rows)
		clear(c.index)
		c.rowXor = 0
		c.applyRows(m, t, false)
		if m.Seq > 0 {
			c.seq = seqState{epoch: m.Epoch, lastSeq: m.Seq, synced: true}
		} else {
			c.seq = seqState{epoch: c.seq.epoch, synced: true}
		}
		c.clean = false
		c.record(Event{T: t, Kind: KSnapshot, Seq: m.Seq, Epoch: m.Epoch, Hash: c.hash(), Bytes: size, Exch: -1})
		return false
	}
	if m.Type != "batch" {
		return false
	}
	st := c.seq
	next := seqState{epoch: m.Epoch, lastSeq: m.Seq, synced: st.synced}
	action := "apply"
	switch {
	case m.Seq == 0:
	case !st.synced || m.Epoch != st.epoch:
		if st.synced && st.lastSeq == 0 {
			c.seq = next
		} else {
			action = "resync"
			c.seq = next
		}
	case st.lastSeq == 0:
		c.seq = next
	case m.Seq <= st.lastSeq:
		action = "ignore"
	case m.Seq > st.lastSeq+1:
		action = "resync"
		c.seq = next
	default:
		c.seq = next
	}
	if action == "ignore" {
		c.record(Event{T: t, Kind: KIgnore, Seq: m.Seq, Epoch: m.Epoch, Exch: -1})
		return false
	}
	exch := c.applyRows(m, t, true)
	gap := action == "resync"
	if gap {
		c.clean = false
	} else if c.seq.synced {
		c.clean = true
	}
	lag := int64(-1)
	if m.TS > 0 {
		lag = t - m.TS
	}
	ex := int64(-1)
	if exch > 0 {
		ex = t - exch
	}
	c.record(Event{T: t, Kind: KBatch, Seq: m.Seq, Epoch: m.Epoch, Lag: lag, Exch: ex, Hash: c.hash(), Valid: c.clean, Gap: gap, Bytes: size})
	if t-c.sampled >= 1000 {
		c.sampled = t
		silent := 0
		for _, rx := range c.lastRx {
			if t-rx > silentAfterMs {
				silent++
			}
		}
		c.record(Event{T: t, Kind: KSample, Silent: silent, Exch: -1})
	}
	return gap
}

// applyRows merges a message into the book and returns the newest exchange mark time in it.
// fromBatch marks rows as freshly received (screen age and per-instrument silence are
// measured from batches only; a snapshot carries current values but not freshness).
func (c *Client) applyRows(m *wireMsg, t int64, fromBatch bool) int64 {
	var newest int64
	for i := range m.Options {
		o := &m.Options[i]
		h := rowHash(o)
		if old, ok := c.rows[o.InstrumentName]; ok {
			c.rowXor ^= old
		}
		c.rows[o.InstrumentName] = h
		c.rowXor ^= h
		if fromBatch {
			c.lastRx[o.InstrumentName] = t
		} else if _, ok := c.lastRx[o.InstrumentName]; !ok {
			c.lastRx[o.InstrumentName] = t
		}
		if ts, err := time.Parse(time.RFC3339, o.Timestamp); err == nil {
			if ms := ts.UnixMilli(); ms > newest {
				newest = ms
			}
		}
	}
	for _, n := range m.Removed {
		if old, ok := c.rows[n]; ok {
			c.rowXor ^= old
			delete(c.rows, n)
			delete(c.lastRx, n)
		}
	}
	for k, v := range m.Index {
		c.index[k] = v
	}
	if fromBatch && len(m.Options) > 0 {
		c.newest = t
	} else if c.newest == 0 {
		c.newest = t
	}
	return newest
}

func (c *Client) hash() uint64 {
	keys := make([]string, 0, len(c.index))
	for k := range c.index {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	h := fnv.New64a()
	for _, k := range keys {
		h.Write([]byte(k))
		binary.Write(h, binary.LittleEndian, math.Float64bits(c.index[k]))
	}
	return c.rowXor ^ h.Sum64()*0x9e3779b97f4a7c15
}

// rowHash fingerprints every field of a row by value, so two encoders that print the same
// float differently still agree.
func rowHash(o *types.WireOption) uint64 {
	h := fnv.New64a()
	for _, s := range []string{o.InstrumentName, o.Underlying, o.Expiration, o.OptionType, o.Timestamp} {
		h.Write([]byte(s))
		h.Write([]byte{0})
	}
	for _, f := range []float64{o.Strike, o.DaysToExpiry, o.MarkPrice, o.MarkPriceUSD, o.UnderlyingPrice, o.MarkIV, o.BidPrice, o.AskPrice, o.BidSize, o.AskSize, o.BidIV, o.AskIV, o.OpenInterest, o.VolumeUSD, o.Delta, o.Gamma, o.Vega, o.Theta} {
		binary.Write(h, binary.LittleEndian, math.Float64bits(f))
	}
	return h.Sum64()
}

// pollLoop is the browser's HTTP fallback while the socket is down: /api/options and
// /api/index-prices at once, then every 10 s. Only the bytes and outcome are recorded.
func (c *Client) pollLoop(ctx context.Context) {
	hc := &http.Client{Timeout: 10 * time.Second}
	once := func() {
		total := 0
		for _, p := range []string{"/api/options", "/api/index-prices"} {
			req, _ := http.NewRequestWithContext(ctx, "GET", c.http+p, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			resp, err := hc.Do(req)
			if err != nil {
				return
			}
			n, _ := io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			if resp.StatusCode != 200 {
				return
			}
			total += int(n)
		}
		c.record(Event{T: now(), Kind: KPoll, Bytes: total, Exch: -1})
	}
	once()
	t := time.NewTicker(pollEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			once()
		}
	}
}

// Probe connects, takes the snapshot and the next in-order batch, and returns the book
// fingerprint at that batch: the server's truth for (epoch, seq) to compare clients against.
func Probe(ctx context.Context, wsURL string) (epoch int64, seq uint64, hash uint64, ok bool) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	d := websocket.Dialer{EnableCompression: true, HandshakeTimeout: 5 * time.Second}
	conn, _, err := d.DialContext(ctx, wsURL, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	c := NewClient(-1, wsURL, "")
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		for _, line := range strings.Split(string(data), "\n") {
			var m wireMsg
			if line == "" || json.Unmarshal([]byte(line), &m) != nil {
				continue
			}
			c.handle(&m, len(line))
			ev := c.events[len(c.events)-1]
			if ev.Kind == KBatch && ev.Valid {
				return ev.Epoch, ev.Seq, ev.Hash, true
			}
		}
	}
}

func now() int64 { return time.Now().UnixMilli() }
