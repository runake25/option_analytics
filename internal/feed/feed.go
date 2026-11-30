// Package feed ingests Deribit market data into the in-memory state store.
//
// Instead of one ticker channel per contract (~1,300 channels, hundreds of
// messages per second), it uses two sources per currency:
//
//   - WebSocket: markprice.options.{ccy}_usd (mark price + IV for every option
//     that changed, batched ~1/s) and deribit_price_index.{ccy}_usd (spot index).
//   - REST: public/get_book_summary_by_currency every PollInterval for bid/ask,
//     open interest, volume and the forward of each expiry.
//
// Greeks and bid/ask IV are derived locally with Black-76 (see compute.Black76Greeks).
package feed

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"go.uber.org/zap"

	"crypto-options-analytics/internal/deribit"
	"crypto-options-analytics/internal/logger"
	"crypto-options-analytics/internal/metrics"
	"crypto-options-analytics/internal/parser"
	"crypto-options-analytics/internal/state"
)

const DeribitWSURL = "wss://www.deribit.com/ws/api/v2"

type Config struct {
	Currencies        []string      // e.g. BTC, ETH
	ExpiryMonths      int           // track expiries up to this many months out
	MaxStrikeDistance float64       // keep strikes within this fraction of spot
	PollInterval      time.Duration // REST book-summary cadence
	UniverseRefresh   time.Duration // how often to re-list instruments
}

type Feed struct {
	cfg       Config
	store     *state.Store
	latency   *metrics.LatencyTracker
	freshness *metrics.FreshnessTracker

	connected  atomic.Bool
	messages   atomic.Uint64
	reconnects atomic.Uint64
	channels   atomic.Int64
	lastPollMs atomic.Int64 // wall time of the last REST poll, including network
}

func New(cfg Config, store *state.Store, latency *metrics.LatencyTracker, freshness *metrics.FreshnessTracker) *Feed {
	return &Feed{cfg: cfg, store: store, latency: latency, freshness: freshness}
}

// LoadUniverse lists instruments and applies an initial book snapshot. It must
// succeed once before Run so the store knows what to track.
func (f *Feed) LoadUniverse() error {
	var names []string
	var books []deribit.BookSummary
	for _, ccy := range f.cfg.Currencies {
		spot, err := deribit.GetIndexPrice(ccy)
		if err != nil {
			return fmt.Errorf("%s index price: %w", ccy, err)
		}
		instruments, summaries, err := deribit.FetchInstrumentsWithVolume(ccy, "option")
		if err != nil {
			return fmt.Errorf("%s instruments: %w", ccy, err)
		}
		filtered := deribit.FilterByExpiration(instruments, f.cfg.ExpiryMonths)
		filtered = deribit.FilterByStrikeDistance(filtered, spot, f.cfg.MaxStrikeDistance)
		names = append(names, deribit.GetInstrumentNames(filtered)...)
		books = append(books, summaries...)
		f.store.ApplyIndex(ccy, spot, time.Now().UnixMilli())
	}
	if len(names) == 0 {
		return fmt.Errorf("no instruments match the configured filters")
	}
	if err := parser.PrePopulateCache(names); err != nil {
		logger.Log.Warn("Some instrument names failed to parse", zap.Error(err))
	}
	f.store.SetUniverse(names)
	f.store.ApplyBookSummary(books)
	tracked, priced, _ := f.store.Stats()
	logger.Log.Info("Instrument universe loaded", zap.Int("tracked", tracked), zap.Int("priced", priced))
	return nil
}

// Run blocks until ctx is cancelled, keeping the stream, poller and universe fresh.
func (f *Feed) Run(ctx context.Context) {
	go f.every(ctx, f.cfg.PollInterval, f.pollBooks)
	go f.every(ctx, f.cfg.UniverseRefresh, func(context.Context) {
		if err := f.LoadUniverse(); err != nil {
			logger.Log.Warn("Universe refresh failed", zap.Error(err))
		}
	})
	f.streamForever(ctx)
}

func (f *Feed) every(ctx context.Context, d time.Duration, fn func(context.Context)) {
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			fn(ctx)
		}
	}
}

func (f *Feed) pollBooks(context.Context) {
	for _, ccy := range f.cfg.Currencies {
		start := time.Now()
		rows, err := deribit.GetBookSummaryByCurrency(ccy, "option")
		if err != nil {
			logger.Log.Warn("Book summary poll failed", zap.String("currency", ccy), zap.Error(err))
			continue
		}
		f.store.ApplyBookSummary(rows)
		f.lastPollMs.Store(time.Since(start).Milliseconds())
	}
	f.store.PruneExpired()
}

func (f *Feed) streamForever(ctx context.Context) {
	const maxBackoff = 60 * time.Second
	backoff := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := f.stream(ctx)
		f.connected.Store(false)
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) > time.Minute {
			backoff = time.Second // the connection was healthy; reconnect quickly
		}
		f.reconnects.Add(1)
		logger.Log.Warn("Deribit stream disconnected", zap.Error(err), zap.Duration("retry_in", backoff))
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, maxBackoff)
	}
}

type rpcMessage struct {
	ID     *int   `json:"id"`
	Method string `json:"method"`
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

func (f *Feed) stream(ctx context.Context) error {
	dialer := websocket.Dialer{HandshakeTimeout: 10 * time.Second, EnableCompression: true}
	conn, _, err := dialer.DialContext(ctx, DeribitWSURL, nil)
	if err != nil {
		return fmt.Errorf("dial: %w", err)
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	var channels []string
	for _, ccy := range f.cfg.Currencies {
		idx := strings.ToLower(ccy) + "_usd"
		channels = append(channels, "markprice.options."+idx, "deribit_price_index."+idx)
	}
	// Deribit sends a test_request every interval; answering it keeps the session open.
	if err := send(conn, 1, "public/set_heartbeat", map[string]any{"interval": 15}); err != nil {
		return err
	}
	if err := send(conn, 2, "public/subscribe", map[string]any{"channels": channels}); err != nil {
		return err
	}
	f.channels.Store(int64(len(channels)))
	logger.Log.Info("Subscribed to Deribit", zap.Strings("channels", channels))

	for {
		conn.SetReadDeadline(time.Now().Add(45 * time.Second))
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return fmt.Errorf("read: %w", err)
		}
		start := time.Now()
		var m rpcMessage
		if err := json.Unmarshal(raw, &m); err != nil {
			continue
		}
		switch {
		case m.Error != nil:
			return fmt.Errorf("deribit error %d: %s", m.Error.Code, m.Error.Message)
		case m.Method == "heartbeat" && m.Params.Type == "test_request":
			if err := send(conn, 3, "public/test", map[string]any{}); err != nil {
				return err
			}
		case m.Method == "subscription":
			f.connected.Store(true)
			f.messages.Add(1)
			f.handle(m.Params.Channel, m.Params.Data)
			f.latency.Record(time.Since(start))
		}
	}
}

func (f *Feed) handle(channel string, data json.RawMessage) {
	ccy := currencyOf(channel)
	switch {
	case strings.HasPrefix(channel, "markprice.options."):
		var items []state.MarkPrice
		if err := json.Unmarshal(data, &items); err != nil {
			return
		}
		f.store.ApplyMarkPrices(ccy, items)
		if len(items) > 0 {
			f.freshness.Record(items[0].Timestamp)
		}
	case strings.HasPrefix(channel, "deribit_price_index."):
		var d indexData
		if err := json.Unmarshal(data, &d); err != nil {
			return
		}
		f.store.ApplyIndex(ccy, d.Price, d.Timestamp)
	}
}

// currencyOf maps "markprice.options.btc_usd" to "BTC".
func currencyOf(channel string) string {
	idx := channel[strings.LastIndexByte(channel, '.')+1:]
	ccy, _, _ := strings.Cut(idx, "_")
	return strings.ToUpper(ccy)
}

func send(conn *websocket.Conn, id int, method string, params any) error {
	conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
}

// Connected reports whether the stream has delivered data on the current connection.
func (f *Feed) Connected() bool { return f.connected.Load() }

// Status is exposed on /api/metrics and /health/ready.
func (f *Feed) Status() map[string]any {
	tracked, priced, last := f.store.Stats()
	age := -1.0
	if !last.IsZero() {
		age = time.Since(last).Seconds()
	}
	return map[string]any{
		"connected":        f.Connected(),
		"channels":         f.channels.Load(),
		"messages":         f.messages.Load(),
		"reconnects":       f.reconnects.Load(),
		"tracked":          tracked,
		"priced":           priced,
		"data_age_seconds": age,
		"poll_interval_s":  f.cfg.PollInterval.Seconds(),
		"last_poll_ms":     f.lastPollMs.Load(),
	}
}

// GetWorkerPoolMonitor satisfies api.WebSocketClient; there is no worker pool anymore.
func (f *Feed) GetWorkerPoolMonitor() *metrics.WorkerPoolMonitor { return nil }

// GetFreshnessTracker satisfies api.WebSocketClient.
func (f *Feed) GetFreshnessTracker() *metrics.FreshnessTracker { return f.freshness }
