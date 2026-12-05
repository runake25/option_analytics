package feed

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"go.uber.org/zap"

	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/metrics"
	"crypto-options-analytics/internal/state"
	"crypto-options-analytics/internal/types"
)

func TestMain(m *testing.M) {
	logger.Log = zap.NewNop()
	os.Exit(m.Run())
}

const fixtureName = "BTC-25DEC26-80000-C"

// fakeDeribit is a WebSocket endpoint that speaks enough JSON-RPC to host shards:
// it acknowledges set_heartbeat and subscribe, records what each connection
// asked for, and lets a test push messages down a connection.
type fakeDeribit struct {
	srv *httptest.Server
	mu  sync.Mutex
	// conns are the connections in dial order.
	conns []*fakeConn
}

type fakeConn struct {
	ws        *websocket.Conn
	wmu       sync.Mutex
	mu        sync.Mutex
	heartbeat bool
	tests     int      // public/test requests received
	requests  []int    // channels per public/subscribe request
	channels  []string // everything subscribed
	closed    bool
}

func newFakeDeribit(t *testing.T) *fakeDeribit {
	t.Helper()
	d := &fakeDeribit{}
	up := websocket.Upgrader{}
	d.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		c := &fakeConn{ws: ws}
		d.mu.Lock()
		d.conns = append(d.conns, c)
		d.mu.Unlock()
		c.serve()
	}))
	t.Cleanup(d.srv.Close)
	return d
}

func (d *fakeDeribit) url() string { return "ws" + strings.TrimPrefix(d.srv.URL, "http") }

func (d *fakeDeribit) all() []*fakeConn {
	d.mu.Lock()
	defer d.mu.Unlock()
	return slices.Clone(d.conns)
}

// live returns the connections that have not been closed.
func (d *fakeDeribit) live() []*fakeConn {
	var out []*fakeConn
	for _, c := range d.all() {
		if !c.isClosed() {
			out = append(out, c)
		}
	}
	return out
}

func (c *fakeConn) serve() {
	defer func() {
		c.mu.Lock()
		c.closed = true
		c.mu.Unlock()
		c.ws.Close()
	}()
	for {
		_, raw, err := c.ws.ReadMessage()
		if err != nil {
			return
		}
		var req struct {
			ID     int    `json:"id"`
			Method string `json:"method"`
			Params struct {
				Channels []string `json:"channels"`
			} `json:"params"`
		}
		if json.Unmarshal(raw, &req) != nil {
			continue
		}
		result := any("ok")
		c.mu.Lock()
		switch req.Method {
		case "public/set_heartbeat":
			c.heartbeat = true
		case "public/test":
			c.tests++
			result = map[string]string{"version": "test"}
		case "public/subscribe":
			c.requests = append(c.requests, len(req.Params.Channels))
			c.channels = append(c.channels, req.Params.Channels...)
			result = req.Params.Channels
		}
		c.mu.Unlock()
		c.write(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
	}
}

func (c *fakeConn) write(v any) {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	c.ws.WriteJSON(v)
}

func (c *fakeConn) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

func (c *fakeConn) subscribed() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.channels)
}

func (c *fakeConn) testRequests() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.tests
}

func (c *fakeConn) push(channel string, data json.RawMessage) {
	c.write(map[string]any{"jsonrpc": "2.0", "method": "subscription",
		"params": map[string]any{"channel": channel, "data": data}})
}

// syntheticNames returns n valid, distinct option names.
func syntheticNames(n int) []string {
	names := []string{fixtureName}
	for i := 0; len(names) < n; i++ {
		names = append(names, fmt.Sprintf("BTC-25DEC26-%d-P", 1000+i*500))
	}
	return names
}

func channelSet(names, ccys []string) []string {
	var out []string
	for _, ch := range partition(names, ccys, 1) {
		out = append(out, ch...)
	}
	slices.Sort(out)
	return out
}

func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func startFeed(t *testing.T, d *fakeDeribit, shards int, names []string) (*Feed, *state.Store) {
	t.Helper()
	store := state.New()
	store.SetUniverse(names)
	f := New(Config{Currencies: []string{"BTC"}, Shards: shards, WSURL: d.url()}, store,
		metrics.NewLatencyTracker(100), metrics.NewFreshnessTracker(100))
	f.setInstruments(names)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { f.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return f, store
}

func subscribedUnion(conns []*fakeConn) []string {
	var out []string
	for _, c := range conns {
		out = append(out, c.subscribed()...)
	}
	slices.Sort(out)
	return out
}

func TestPartitionIsDeterministicBalancedAndKeepsIndexOnShardZero(t *testing.T) {
	names := syntheticNames(2200)
	shuffled := slices.Clone(names)
	slices.Reverse(shuffled)

	a := partition(names, []string{"BTC", "ETH"}, 4)
	b := partition(shuffled, []string{"BTC", "ETH"}, 4)
	total := 0
	for i := range a {
		x, y := slices.Clone(a[i]), slices.Clone(b[i])
		slices.Sort(x)
		slices.Sort(y)
		if !slices.Equal(x, y) {
			t.Fatalf("shard %d depends on input order", i)
		}
		total += len(a[i])
		if len(a[i]) < 1000 || len(a[i]) > 1200 {
			t.Errorf("shard %d has %d channels, want a balanced ~1100", i, len(a[i]))
		}
		for _, ch := range a[i] {
			if strings.HasPrefix(ch, "deribit_price_index.") && i != 0 {
				t.Errorf("index channel %s on shard %d, want shard 0", ch, i)
			}
		}
	}
	if total != 2*len(names)+2 {
		t.Errorf("%d channels across shards, want %d (ticker and quote per instrument plus 2 index channels)", total, 2*len(names)+2)
	}
}

func TestShardsSubscribeInChunksHeartbeatAndFeedTheStore(t *testing.T) {
	d := newFakeDeribit(t)
	names := syntheticNames(450)
	f, store := startFeed(t, d, 3, names)

	want := channelSet(names, []string{"BTC"})
	eventually(t, "all channels subscribed", func() bool { return len(subscribedUnion(d.all())) == len(want) })

	conns := d.all()
	if len(conns) != 3 {
		t.Fatalf("%d connections, want one per shard (3)", len(conns))
	}
	if got := subscribedUnion(conns); !slices.Equal(got, want) {
		t.Fatalf("subscribed channels differ from the universe: got %d, want %d", len(got), len(want))
	}
	var indexConns int
	for _, c := range conns {
		c.mu.Lock()
		hb, reqs := c.heartbeat, slices.Clone(c.requests)
		c.mu.Unlock()
		if !hb {
			t.Error("a shard did not set its heartbeat")
		}
		for _, n := range reqs {
			if n > subscribeChunk {
				t.Errorf("subscribe request carried %d channels, limit %d", n, subscribeChunk)
			}
		}
		if slices.Contains(c.subscribed(), "deribit_price_index.btc_usd") {
			indexConns++
		}
	}
	if indexConns != 1 {
		t.Errorf("index channel on %d connections, want exactly 1", indexConns)
	}

	// A ticker pushed on the connection that owns the instrument reaches the store.
	raw, err := os.ReadFile("testdata/ticker_btc_call.json")
	if err != nil {
		t.Fatal(err)
	}
	channel := "ticker." + fixtureName + ".100ms"
	for _, c := range conns {
		if slices.Contains(c.subscribed(), channel) {
			c.push(channel, raw)
			c.push("deribit_price_index.btc_usd", json.RawMessage(`{"price":44700.5,"timestamp":1796447970000}`))
			// The real-time quote channel is on the same connection and, being newer, wins.
			c.push("quote."+fixtureName, json.RawMessage(`{"timestamp":1796447970800,"instrument_name":"`+fixtureName+`","best_bid_price":0.0005,"best_bid_amount":12.0,"best_ask_price":null,"best_ask_amount":null}`))
			c.ws.WriteJSON(map[string]any{"jsonrpc": "2.0", "method": "heartbeat", "params": map[string]any{"type": "test_request"}})
			eventually(t, "test_request answered", func() bool { return c.testRequests() == 1 })
		}
	}
	var opts []*types.OptionState
	eventually(t, "ticker and newer quote applied", func() bool {
		opts, _ = store.GetOptions(context.Background(), "BTC", "call")
		return len(opts) == 1 && opts[0].BidSize == 12
	})
	if o := opts[0]; o.BidPrice != 0.0005 || o.AskSize != 0 || o.AskPrice != 0 || o.MarkPrice != 0.0009 {
		t.Fatalf("expected the ticker's mark with the newer quote (bid 0.0005 x 12, empty ask): %+v", o)
	}

	st := f.Status()
	if st["shards"] != int64(3) || st["channels"] != int64(len(want)) || st["messages"].(uint64) < 1 {
		t.Errorf("status shards/channels/messages = %v/%v/%v, want 3/%d/>=1", st["shards"], st["channels"], st["messages"], len(want))
	}
	by, _ := st["messages_by_channel"].(map[string]uint64)
	if by["ticker"] != 1 || by["quote"] != 1 || by["index"] != 1 {
		t.Errorf("messages by channel = %v, want one each", st["messages_by_channel"])
	}
	for _, key := range []string{"poll_interval_s", "last_poll_ms"} {
		if _, ok := st[key]; ok {
			t.Errorf("status still carries %q", key)
		}
	}
}

func TestUniverseChangeConvergesTheChannelSetAndSameSetDoesNothing(t *testing.T) {
	d := newFakeDeribit(t)
	names := syntheticNames(300)
	f, _ := startFeed(t, d, 2, names)
	eventually(t, "initial subscribe", func() bool { return len(subscribedUnion(d.live())) == len(channelSet(names, []string{"BTC"})) })
	before := len(d.all())

	if f.setInstruments(slices.Clone(names)) {
		t.Fatal("an unchanged set reported a change")
	}
	time.Sleep(50 * time.Millisecond)
	if got := len(d.all()); got != before {
		t.Fatalf("an unchanged set opened %d new connections", got-before)
	}

	next := append(slices.Clone(names[20:]), "BTC-26DEC26-5000-C", "BTC-26DEC26-6000-C")
	if !f.setInstruments(next) {
		t.Fatal("a changed set reported no change")
	}
	want := channelSet(next, []string{"BTC"})
	eventually(t, "streams converge on the new set", func() bool {
		live := d.live()
		return len(live) == 2 && slices.Equal(subscribedUnion(live), want)
	})
	eventually(t, "old connections closed", func() bool { return len(d.live()) == 2 })
	eventually(t, "channel count", func() bool { return f.Status()["channels"] == int64(len(want)) })
	if f.Status()["reconnects"] != uint64(0) {
		t.Errorf("a planned restart was counted as a reconnect: %v", f.Status()["reconnects"])
	}
}

func TestShardReconnectsAndResubscribesAfterDrop(t *testing.T) {
	old := initialBackoff
	initialBackoff = 10 * time.Millisecond
	t.Cleanup(func() { initialBackoff = old })

	d := newFakeDeribit(t)
	names := syntheticNames(60)
	f, _ := startFeed(t, d, 1, names)
	want := channelSet(names, []string{"BTC"})
	eventually(t, "subscribed", func() bool { return len(subscribedUnion(d.live())) == len(want) })

	d.all()[0].ws.Close() // the server drops the connection

	eventually(t, "resubscribed on a new connection", func() bool {
		live := d.live()
		return len(live) == 1 && slices.Equal(subscribedUnion(live), want)
	})
	if f.Status()["reconnects"] != uint64(1) {
		t.Errorf("reconnects = %v, want 1", f.Status()["reconnects"])
	}
}

func TestUniverseChangeRestartsOnlyTheShardsItTouches(t *testing.T) {
	d := newFakeDeribit(t)
	names := syntheticNames(200)
	f, _ := startFeed(t, d, 4, names)
	eventually(t, "initial subscribe", func() bool { return len(subscribedUnion(d.live())) == len(channelSet(names, []string{"BTC"})) })
	before := d.live()

	next := append(slices.Clone(names), "BTC-26DEC26-5000-C")
	if !f.setInstruments(next) {
		t.Fatal("a changed set reported no change")
	}
	want := channelSet(next, []string{"BTC"})
	eventually(t, "streams converge on the new set", func() bool {
		live := d.live()
		return len(live) == 4 && slices.Equal(subscribedUnion(live), want)
	})
	kept := 0
	for _, c := range before {
		if !c.isClosed() {
			kept++
		}
	}
	if kept != 3 || len(d.all()) != 5 {
		t.Errorf("adding one instrument kept %d of 4 connections and opened %d new ones, want 3 kept and 1 new", kept, len(d.all())-4)
	}
}

// A connection that stays open but stops delivering market data (heartbeats may
// still flow) is dead: the shard must reconnect within streamSilence, not wait
// for the socket to close.
func TestShardReconnectsWhenMarketDataStalls(t *testing.T) {
	oldSilence, oldBackoff := streamSilence, initialBackoff
	streamSilence, initialBackoff = 300*time.Millisecond, 10*time.Millisecond
	t.Cleanup(func() { streamSilence, initialBackoff = oldSilence, oldBackoff })

	d := newFakeDeribit(t)
	names := syntheticNames(10)
	f, _ := startFeed(t, d, 1, names)
	eventually(t, "subscribed", func() bool { return len(d.live()) == 1 && len(d.live()[0].subscribed()) > 0 })
	first := d.all()[0]
	// Heartbeats keep arriving, market data does not.
	stop := make(chan struct{})
	t.Cleanup(func() { close(stop) })
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(50 * time.Millisecond):
				first.write(map[string]any{"jsonrpc": "2.0", "method": "heartbeat", "params": map[string]any{"type": "heartbeat"}})
			}
		}
	}()
	start := time.Now()
	eventually(t, "a new connection after the stall", func() bool { return len(d.all()) >= 2 })
	if took := time.Since(start); took > 2*time.Second {
		t.Errorf("stall detected after %v, want about streamSilence (300ms)", took)
	}
	if f.Status()["reconnects"].(uint64) < 1 {
		t.Errorf("stall not counted as a reconnect")
	}
}

// If Deribit is unreachable when the service starts, Run keeps trying to list
// the instruments and starts streaming as soon as it can, instead of giving up.
func TestRunRetriesTheFirstUniverseLoadUntilDeribitAnswers(t *testing.T) {
	oldBackoff := initialBackoff
	initialBackoff = 10 * time.Millisecond
	t.Cleanup(func() { initialBackoff = oldBackoff })

	d := newFakeDeribit(t)
	store := state.New()
	f := New(Config{Currencies: []string{"BTC"}, Shards: 1, WSURL: d.url()}, store,
		metrics.NewLatencyTracker(100), metrics.NewFreshnessTracker(100))
	names := syntheticNames(5)
	var calls atomic.Int32
	f.load = func() error {
		if calls.Add(1) < 4 {
			return fmt.Errorf("deribit unreachable")
		}
		store.SetUniverse(names)
		f.setInstruments(names)
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go f.Run(ctx)
	eventually(t, "streams start after the listing succeeds", func() bool {
		return len(d.live()) == 1 && len(d.live()[0].subscribed()) == len(channelSet(names, []string{"BTC"}))
	})
	if n := calls.Load(); n != 4 {
		t.Errorf("listing attempted %d times, want 4 (3 failures then success)", n)
	}
}

// A connection that delivered market data was healthy, however briefly, so the
// next reconnect starts from the first backoff step instead of escalating. The
// chaos study caught the opposite: a flap followed by an outage left the shard
// waiting out a 60 s backoff after Deribit was back.
func TestBackoffResetsOnceAConnectionDeliversData(t *testing.T) {
	old := initialBackoff
	initialBackoff = 40 * time.Millisecond
	t.Cleanup(func() { initialBackoff = old })

	d := newFakeDeribit(t)
	startFeed(t, d, 1, syntheticNames(3))
	var gaps []time.Duration
	for round := 0; round < 5; round++ {
		eventually(t, "connected", func() bool { return len(d.all()) == round+1 && len(d.all()[round].subscribed()) > 0 })
		c := d.all()[round]
		c.push("ticker."+fixtureName+".100ms", json.RawMessage(`{"instrument_name":"`+fixtureName+`","timestamp":1,"mark_price":0.01}`))
		time.Sleep(20 * time.Millisecond)
		dropped := time.Now()
		c.ws.Close()
		eventually(t, "reconnected", func() bool { return len(d.all()) == round+2 })
		gaps = append(gaps, time.Since(dropped))
	}
	t.Logf("gaps %v", gaps)
	for i, g := range gaps {
		if g > 4*initialBackoff {
			t.Errorf("reconnect %d took %v after a connection that delivered data; want about %v (gaps %v)", i+1, g, initialBackoff, gaps)
		}
	}
}

func TestBackoffIsCappedForAMarketDataFeed(t *testing.T) {
	if maxBackoff > 10*time.Second {
		t.Errorf("maxBackoff = %v: after a long outage the feed would stay dark that long once Deribit is back", maxBackoff)
	}
}

// Readiness asks "is every part of the chain fresh?", not "is every connection
// up this instant": a one-shard blip shorter than the window keeps it ready, a
// shard silent for longer does not.
func TestConnectedToleratesABriefShardBlipButNotASilentShard(t *testing.T) {
	oldWin, oldBackoff := freshWindow, initialBackoff
	freshWindow, initialBackoff = 300*time.Millisecond, 10*time.Millisecond
	t.Cleanup(func() { freshWindow, initialBackoff = oldWin, oldBackoff })

	d := newFakeDeribit(t)
	names := syntheticNames(40)
	f, _ := startFeed(t, d, 2, names)
	eventually(t, "two shards subscribed", func() bool { return len(d.live()) == 2 })
	tick := json.RawMessage(`{"instrument_name":"` + fixtureName + `","timestamp":1,"mark_price":0.01}`)
	for _, c := range d.live() {
		c.push("ticker."+fixtureName+".100ms", tick)
	}
	eventually(t, "ready once both shards deliver", f.Connected)

	first := d.live()[0]
	first.ws.Close() // a blip: that shard reconnects, but delivers nothing yet
	eventually(t, "the shard reconnected", func() bool { return len(d.all()) == 3 })
	if !f.Connected() {
		t.Error("a blip shorter than the freshness window made the feed not ready")
	}
	time.Sleep(2 * freshWindow)
	for _, c := range d.live() {
		if c != d.all()[2] {
			c.push("ticker."+fixtureName+".100ms", tick) // only the untouched shard keeps delivering
		}
	}
	if f.Connected() {
		t.Error("a shard silent for longer than the window still counts as ready")
	}
}
