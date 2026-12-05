package feed

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"go.uber.org/zap"

	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/state"
)

const (
	// Deribit accepts at least this many channels per public/subscribe request.
	subscribeChunk = 200
	// maxBackoff bounds how long the feed stays dark after Deribit comes back.
	// Four connections retrying every 10 s is still gentle on a public endpoint.
	maxBackoff = 10 * time.Second

	// JSON-RPC ids: subscribe requests count up from idSubscribe.
	idHeartbeat = 1
	idTest      = 2
	idSubscribe = 100
)

// Channel types, for the per-type message counters.
const (
	kindTicker = iota
	kindQuote
	kindIndex
	numKinds
)

// initialBackoff is the first reconnect delay of a shard; a variable so tests can shorten it.
var initialBackoff = time.Second

// streamSilence is how long a shard may go without market data before its
// connection is treated as dead. A shard carries ~550 ticker channels that each
// update every 100 ms, so seconds of silence mean the path is gone even if the
// socket is open and Deribit still answers heartbeats. Only subscription
// messages move the deadline. A variable so tests can shorten it.
var streamSilence = 5 * time.Second

// runShard keeps one connection carrying channels alive until ctx is cancelled.
func (f *Feed) runShard(ctx context.Context, id int, r *shardRun) {
	backoff := initialBackoff
	for ctx.Err() == nil {
		delivered, err := f.stream(ctx, r)
		if ctx.Err() != nil {
			return
		}
		if delivered {
			backoff = initialBackoff // the path worked, so this is a new failure: retry quickly
		}
		f.reconnects.Add(1)
		logger.Log.Warn("Deribit stream disconnected", zap.Int("shard", id), zap.Error(err), zap.Duration("retry_in", backoff))
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, maxBackoff)
	}
}

type rpcMessage struct {
	ID     *int            `json:"id"`
	Method string          `json:"method"`
	Result json.RawMessage `json:"result"`
	Params struct {
		Channel string          `json:"channel"`
		Type    string          `json:"type"`
		Data    json.RawMessage `json:"data"`
	} `json:"params"`
	Error *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type indexData struct {
	Price     float64 `json:"price"`
	Timestamp int64   `json:"timestamp"`
}

// stream runs one connection: heartbeat, chunked subscribe, then the read loop.
// It reports whether the connection delivered market data before it ended.
// Only this goroutine writes to conn, so no write lock is needed.
func (f *Feed) stream(ctx context.Context, r *shardRun) (delivered bool, err error) {
	channels := r.channels
	dialer := websocket.Dialer{HandshakeTimeout: 10 * time.Second, EnableCompression: true}
	conn, _, err := dialer.DialContext(ctx, f.cfg.WSURL, nil)
	if err != nil {
		return false, fmt.Errorf("dial: %w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	// Deribit sends a test_request every interval; answering it keeps the session open.
	if err := send(conn, idHeartbeat, "public/set_heartbeat", map[string]any{"interval": 15}); err != nil {
		return false, err
	}
	for i, chunk := range slices.Collect(slices.Chunk(channels, subscribeChunk)) {
		if err := send(conn, idSubscribe+i, "public/subscribe", map[string]any{"channels": chunk}); err != nil {
			return false, err
		}
	}

	acked, up := 0, false
	defer func() {
		f.channels.Add(-int64(acked))
		if up {
			f.shardsUp.Add(-1)
		}
	}()

	lastData := time.Now()
	for {
		conn.SetReadDeadline(lastData.Add(streamSilence))
		_, raw, err := conn.ReadMessage()
		if err != nil {
			if time.Since(lastData) >= streamSilence {
				return up, fmt.Errorf("no market data for %v: %w", streamSilence, err)
			}
			return up, fmt.Errorf("read: %w", err)
		}
		start := time.Now()
		var m rpcMessage
		if err := json.Unmarshal(raw, &m); err != nil {
			continue
		}
		switch {
		case m.Error != nil:
			return up, fmt.Errorf("deribit error %d: %s", m.Error.Code, m.Error.Message)
		case m.ID != nil && *m.ID >= idSubscribe:
			var subscribed []string
			if json.Unmarshal(m.Result, &subscribed) == nil {
				acked += len(subscribed)
				f.channels.Add(int64(len(subscribed)))
			}
		case m.Method == "heartbeat" && m.Params.Type == "test_request":
			if err := send(conn, idTest, "public/test", map[string]any{}); err != nil {
				return up, err
			}
		case m.Method == "subscription":
			lastData = start
			r.lastData.Store(start.UnixNano())
			if !up {
				up = true
				f.shardsUp.Add(1)
			}
			f.messages.Add(1)
			f.handle(m.Params.Channel, m.Params.Data)
			f.latency.Record(time.Since(start))
		}
	}
}

func (f *Feed) handle(channel string, data json.RawMessage) {
	switch {
	case strings.HasPrefix(channel, "ticker."):
		f.byChannel[kindTicker].Add(1)
		var t state.Ticker
		if err := json.Unmarshal(data, &t); err != nil {
			return
		}
		f.store.ApplyTicker(&t)
		f.freshness.Record(t.Timestamp)
	case strings.HasPrefix(channel, "quote."):
		f.byChannel[kindQuote].Add(1)
		var q state.Quote
		if err := json.Unmarshal(data, &q); err != nil {
			return
		}
		f.store.ApplyQuote(&q)
		f.freshness.Record(q.Timestamp)
	case strings.HasPrefix(channel, "deribit_price_index."):
		f.byChannel[kindIndex].Add(1)
		var d indexData
		if err := json.Unmarshal(data, &d); err != nil {
			return
		}
		f.store.ApplyIndex(currencyOf(channel), d.Price, d.Timestamp)
	}
}

// currencyOf maps "deribit_price_index.btc_usd" to "BTC".
func currencyOf(channel string) string {
	idx := channel[strings.LastIndexByte(channel, '.')+1:]
	ccy, _, _ := strings.Cut(idx, "_")
	return strings.ToUpper(ccy)
}

func send(conn *websocket.Conn, id int, method string, params any) error {
	conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
}
