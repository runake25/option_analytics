package websocket

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"crypto-options-analytics/internal/types"
)

func newTestClient(bufferSize int) *WSClient {
	return &WSClient{
		send:       make(chan *websocket.PreparedMessage, bufferSize),
		closedChan: make(chan struct{}),
	}
}

func prepared(t *testing.T, payload string) *websocket.PreparedMessage {
	t.Helper()
	pm, err := websocket.NewPreparedMessage(websocket.TextMessage, []byte(payload))
	if err != nil {
		t.Fatal(err)
	}
	return pm
}

// TestWSClientEnqueueKeepsNewest verifies the bounded queue drops the OLDEST
// message when it is full, so the freshest market data survives and the client
// is never disconnected for being slow.
func TestWSClientEnqueueKeepsNewest(t *testing.T) {
	client := newTestClient(2)
	a, b, c := prepared(t, "a"), prepared(t, "b"), prepared(t, "c")

	if !client.enqueue(a) {
		t.Fatal("expected first enqueue to succeed")
	}
	if !client.enqueue(b) {
		t.Fatal("expected second enqueue to succeed")
	}
	if !client.enqueue(c) {
		t.Fatal("expected enqueue to succeed by evicting the oldest message")
	}

	if got := <-client.send; got != b {
		t.Fatal("expected oldest message to be dropped, first queued message is not b")
	}
	if got := <-client.send; got != c {
		t.Fatal("expected newest message to be kept, second queued message is not c")
	}
	if client.droppedMessages != 1 {
		t.Fatalf("expected 1 dropped message, got %d", client.droppedMessages)
	}
}

// TestWSClientEnqueueAfterClose ensures a closed client is never written to.
func TestWSClientEnqueueAfterClose(t *testing.T) {
	client := newTestClient(1)
	close(client.closedChan)

	if client.enqueue(prepared(t, "a")) {
		t.Fatal("expected enqueue on a closed client to fail")
	}
	if len(client.send) != 0 {
		t.Fatalf("expected no queued messages, got %d", len(client.send))
	}
}

// TestWSClientEnqueueNeverBlocks ensures a full queue cannot stall the hub.
func TestWSClientEnqueueNeverBlocks(t *testing.T) {
	client := newTestClient(1)
	msg := prepared(t, "message")

	done := make(chan struct{})
	go func() {
		for i := 0; i < 100; i++ {
			if !client.enqueue(msg) {
				t.Errorf("enqueue %d unexpectedly failed", i)
			}
		}
		close(done)
	}()

	<-done

	if len(client.send) != 1 {
		t.Fatalf("expected bounded queue of 1, got %d", len(client.send))
	}
	if client.droppedMessages != 99 {
		t.Fatalf("expected 99 dropped messages, got %d", client.droppedMessages)
	}
}

type fakeOptionCache struct {
	options []*types.OptionState
}

func (f *fakeOptionCache) GetOptions(_ context.Context, _, _ string) ([]*types.OptionState, error) {
	return f.options, nil
}

func (f *fakeOptionCache) IndexPrices() map[string]float64 {
	return map[string]float64{"BTC": 100000}
}

// TestWSServerDeliversSnapshotAndUpdates exercises the real upgrade path, the
// initial snapshot, a broadcast, and disconnect handling.
func TestWSServerDeliversSnapshotAndUpdates(t *testing.T) {
	srv := NewWSServer()
	srv.SetOptionCache(&fakeOptionCache{options: []*types.OptionState{
		{InstrumentName: "BTC-01JAN26-100000-C"},
		{InstrumentName: "BTC-01JAN26-110000-P"},
	}})
	srv.Start()
	defer srv.Stop()

	httpSrv := httptest.NewServer(http.HandlerFunc(srv.HandleWebSocket))
	defer httpSrv.Close()

	url := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial failed: %v", err)
	}

	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, snapshot, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("failed to read snapshot: %v", err)
	}
	if !bytes.Contains(snapshot, []byte(`"snapshot"`)) || !bytes.Contains(snapshot, []byte(`"BTC":100000`)) {
		t.Fatalf("expected snapshot message, got %s", snapshot)
	}

	if !bytes.Contains(snapshot, []byte(`"instrument_name":"BTC-01JAN26-100000-C"`)) || bytes.Contains(snapshot, []byte(`"rho"`)) || bytes.Contains(snapshot, []byte(`"theoretical_price"`)) {
		t.Fatalf("snapshot should use the compact wire option, got %s", snapshot)
	}

	srv.Broadcast(1, 1, []byte(`{"type":"batch","index":{"BTC":12345}}`))

	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, update, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("failed to read broadcast: %v", err)
	}
	if !bytes.Contains(update, []byte(`"batch"`)) {
		t.Fatalf("expected batch message, got %s", update)
	}

	if got := srv.GetClientCount(); got != 1 {
		t.Fatalf("expected 1 connected client, got %d", got)
	}

	// Client goes away: the hub must unregister it without panicking on send.
	conn.Close()

	deadline := time.Now().Add(3 * time.Second)
	for srv.GetClientCount() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := srv.GetClientCount(); got != 0 {
		t.Fatalf("expected 0 connected clients after disconnect, got %d", got)
	}

	// Broadcasting with no clients must not block the hub.
	done := make(chan struct{})
	go func() {
		for i := 0; i < 100; i++ {
			srv.broadcast <- batchMsg{data: []byte(`{"type":"update"}`)}
		}
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("hub blocked while broadcasting with no clients")
	}
}

func dialTest(t *testing.T, srv *WSServer) (*websocket.Conn, func()) {
	t.Helper()
	httpSrv := httptest.NewServer(http.HandlerFunc(srv.HandleWebSocket))
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(httpSrv.URL, "http"), nil)
	if err != nil {
		httpSrv.Close()
		t.Fatalf("dial failed: %v", err)
	}
	return conn, func() { conn.Close(); httpSrv.Close() }
}

func readMsg(t *testing.T, conn *websocket.Conn, wait time.Duration) ([]byte, error) {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(wait))
	_, msg, err := conn.ReadMessage()
	return msg, err
}

func newSeqTestServer(t *testing.T) *WSServer {
	t.Helper()
	srv := NewWSServer()
	srv.SetOptionCache(&fakeOptionCache{options: []*types.OptionState{{InstrumentName: "BTC-01JAN26-100000-C"}}})
	srv.Start()
	t.Cleanup(srv.Stop)
	return srv
}

// TestWSSnapshotCarriesLastBatchSeq verifies a snapshot is stamped with the
// position of the last broadcast batch so clients can order later batches.
func TestWSSnapshotCarriesLastBatchSeq(t *testing.T) {
	srv := newSeqTestServer(t)

	first, closeFirst := dialTest(t, srv)
	defer closeFirst()
	snap, err := readMsg(t, first, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(snap, []byte(`"seq":0`)) || !bytes.Contains(snap, []byte(`"epoch":0`)) {
		t.Fatalf("snapshot before any batch should carry seq/epoch 0, got %s", snap)
	}

	srv.Broadcast(7, 1234, []byte(`{"type":"batch","seq":7,"epoch":1234,"index":{"BTC":1}}`))
	// Receiving the batch proves the hub has processed (and tracked) it.
	if _, err := readMsg(t, first, 5*time.Second); err != nil {
		t.Fatal(err)
	}

	second, closeSecond := dialTest(t, srv)
	defer closeSecond()
	snap, err = readMsg(t, second, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(snap, []byte(`"seq":7`)) || !bytes.Contains(snap, []byte(`"epoch":1234`)) {
		t.Fatalf("snapshot should carry seq 7 / epoch 1234, got %s", snap)
	}
}

// TestWSResyncReturnsFreshSnapshot checks that a resync request is answered
// with a snapshot at the current position and counted.
func TestWSResyncReturnsFreshSnapshot(t *testing.T) {
	srv := newSeqTestServer(t)
	conn, closeConn := dialTest(t, srv)
	defer closeConn()
	if _, err := readMsg(t, conn, 5*time.Second); err != nil {
		t.Fatal(err)
	}
	srv.Broadcast(3, 42, []byte(`{"type":"batch","seq":3,"epoch":42}`))
	if _, err := readMsg(t, conn, 5*time.Second); err != nil {
		t.Fatal(err)
	}

	if err := conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"resync"}`)); err != nil {
		t.Fatal(err)
	}
	snap, err := readMsg(t, conn, 5*time.Second)
	if err != nil {
		t.Fatalf("no snapshot after resync: %v", err)
	}
	if !bytes.Contains(snap, []byte(`"snapshot"`)) || !bytes.Contains(snap, []byte(`"seq":3`)) || !bytes.Contains(snap, []byte(`"epoch":42`)) {
		t.Fatalf("expected snapshot at seq 3, got %s", snap)
	}
	expectResyncs(t, srv, 1)
}

// TestWSResyncRateLimited verifies a client cannot force more than one
// snapshot per interval, and that unrelated messages are ignored.
func TestWSResyncRateLimited(t *testing.T) {
	srv := newSeqTestServer(t)
	conn, closeConn := dialTest(t, srv)
	defer closeConn()
	if _, err := readMsg(t, conn, 5*time.Second); err != nil {
		t.Fatal(err)
	}

	conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"hello"}`))
	conn.WriteMessage(websocket.TextMessage, []byte(`not json`))
	conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"resync"}`))
	conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"resync"}`))
	conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"resync"}`))

	if _, err := readMsg(t, conn, 5*time.Second); err != nil {
		t.Fatalf("expected one snapshot: %v", err)
	}
	if msg, err := readMsg(t, conn, 500*time.Millisecond); err == nil {
		t.Fatalf("resync was not rate limited, got extra message %s", msg)
	}
	expectResyncs(t, srv, 1)
}

// expectResyncs polls briefly: the hub bumps the counter just after queueing the
// snapshot, so the client can read it first.
func expectResyncs(t *testing.T, srv *WSServer, want uint64) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for srv.Resyncs() != want && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if got := srv.Resyncs(); got != want {
		t.Fatalf("expected %d resyncs served, got %d", want, got)
	}
}

// countingConn counts the bytes a client reads off the wire.
type countingConn struct {
	net.Conn
	n *atomic.Int64
}

func (c countingConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.n.Add(int64(n))
	return n, err
}

// TestWSBroadcastIsCompressedAndIdenticalForEveryClient sends one large, repetitive
// batch to several clients: each must read the exact payload, and a client that
// negotiated permessage-deflate must receive far fewer bytes than the payload.
func TestWSBroadcastIsCompressedAndIdenticalForEveryClient(t *testing.T) {
	srv := newSeqTestServer(t)
	httpSrv := httptest.NewServer(http.HandlerFunc(srv.HandleWebSocket))
	defer httpSrv.Close()
	url := "ws" + strings.TrimPrefix(httpSrv.URL, "http")

	type client struct {
		conn  *websocket.Conn
		wire  *atomic.Int64
		label string
	}
	var clients []client
	for _, compress := range []bool{true, true, false} {
		wire := new(atomic.Int64)
		d := websocket.Dialer{
			EnableCompression: compress,
			NetDial: func(network, addr string) (net.Conn, error) {
				c, err := net.Dial(network, addr)
				return countingConn{Conn: c, n: wire}, err
			},
		}
		conn, resp, err := d.Dial(url, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		if got := strings.Contains(resp.Header.Get("Sec-WebSocket-Extensions"), "permessage-deflate"); got != compress {
			t.Fatalf("permessage-deflate negotiated = %v, want %v", got, compress)
		}
		if _, err := readMsg(t, conn, 5*time.Second); err != nil { // snapshot
			t.Fatal(err)
		}
		clients = append(clients, client{conn, wire, map[bool]string{true: "deflate", false: "plain"}[compress]})
	}

	payload := `{"type":"batch","seq":1,"epoch":1,"options":[` + strings.Repeat(`{"instrument_name":"BTC-25DEC26-80000-C","mark_iv":104.04},`, 4000) + `{}]}`
	before := make([]int64, len(clients))
	for i, c := range clients {
		before[i] = c.wire.Load()
	}
	srv.Broadcast(1, 1, []byte(payload))

	for i, c := range clients {
		got, err := readMsg(t, c.conn, 5*time.Second)
		if err != nil {
			t.Fatalf("%s client: %v", c.label, err)
		}
		if string(got) != payload {
			t.Fatalf("%s client received a different payload (%d bytes, want %d)", c.label, len(got), len(payload))
		}
		wire := c.wire.Load() - before[i]
		switch c.label {
		case "deflate":
			if wire > int64(len(payload))/10 {
				t.Errorf("deflate client read %d wire bytes for a %d byte payload, want under a tenth", wire, len(payload))
			}
		default:
			if wire < int64(len(payload)) {
				t.Errorf("plain client read %d wire bytes for a %d byte payload", wire, len(payload))
			}
		}
	}
}

// TestWSEmptyStoreStillSendsSnapshot covers a client that connects while the
// store is empty (Deribit down at boot): it must get a snapshot carrying the
// current position, so batches that follow apply without a gap or resync.
func TestWSEmptyStoreStillSendsSnapshot(t *testing.T) {
	srv := NewWSServer()
	srv.SetOptionCache(&fakeOptionCache{})
	srv.Start()
	t.Cleanup(srv.Stop)

	conn, closeConn := dialTest(t, srv)
	defer closeConn()
	snap, err := readMsg(t, conn, 2*time.Second)
	if err != nil {
		t.Fatalf("expected a snapshot from an empty store, got %v", err)
	}
	if !bytes.Contains(snap, []byte(`"snapshot"`)) || !bytes.Contains(snap, []byte(`"count":0`)) || !bytes.Contains(snap, []byte(`"seq":0`)) {
		t.Fatalf("expected an empty snapshot at seq 0, got %s", snap)
	}
}
