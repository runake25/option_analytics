// Command feedbench measures how quickly the dashboard's browser stream shows
// Deribit's real quote changes.
//
// It subscribes to Deribit's quote.{instrument} channel as ground truth and to
// the dashboard's /ws stream as a browser would, on the same clock. Each true
// change of an instrument's best bid/ask is matched with the first moment the
// dashboard shows that exact pair. Changes the dashboard never shows before the
// next change are counted as missed.
//
//	go run ./tools/feedbench -ws wss://optiondashboard.site/ws -d 60s
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const deribitWS = "wss://www.deribit.com/ws/api/v2"

type quote struct{ bid, ask float64 }

type change struct {
	at   time.Time
	q    quote
	seen time.Duration // -1 until the dashboard shows q
}

type book struct {
	mu      sync.Mutex
	changes map[string][]*change // instrument -> true changes, in order
	shown   map[string]quote     // instrument -> last pair the dashboard showed

	samples int       // instrument-samples taken
	stale   []float64 // ms the displayed pair had been out of date, one per out-of-date sample
}

// sample checks every instrument the dashboard has shown: is its displayed pair
// the current true pair, and if not, how long ago did the truth move away from it?
func (b *book) sample(now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for name, shown := range b.shown {
		cs := b.changes[name]
		if len(cs) == 0 {
			continue
		}
		cur := cs[len(cs)-1]
		b.samples++
		if shown != cur.q {
			b.stale = append(b.stale, float64(now.Sub(cur.at).Microseconds())/1000)
		}
	}
}

func (b *book) truth(name string, q quote, at time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	cs := b.changes[name]
	if n := len(cs); n > 0 && cs[n-1].q == q {
		return
	}
	c := &change{at: at, q: q, seen: -1}
	if b.shown[name] == q {
		c.seen = 0
	}
	b.changes[name] = append(cs, c)
}

func (b *book) dashboard(name string, q quote, at time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.shown[name] = q
	cs := b.changes[name]
	for i := len(cs) - 1; i >= 0; i-- {
		if cs[i].q == q {
			if cs[i].seen < 0 {
				cs[i].seen = at.Sub(cs[i].at)
			}
			return
		}
	}
}

type stream struct {
	batches, options, bytes, decodeErrors int
	snapshot                              []string
}

func main() {
	wsURL := flag.String("ws", "wss://optiondashboard.site/ws", "dashboard browser stream")
	dur := flag.Duration("d", 60*time.Second, "measurement window")
	grace := flag.Duration("grace", 15*time.Second, "ignore true changes in this last part of the window")
	label := flag.String("label", "", "label printed with the result")
	flag.Parse()

	b := &book{changes: map[string][]*change{}, shown: map[string]quote{}}
	st := &stream{}
	ready := make(chan []string, 1)
	start := time.Now()
	end := start.Add(*dur)

	go readDashboard(*wsURL, end, b, st, ready)
	names := <-ready
	if len(names) == 0 {
		fmt.Fprintln(os.Stderr, "dashboard sent no snapshot")
		os.Exit(1)
	}
	truthConns := readTruth(names, end, b)
	warm, cutoff := start.Add(5*time.Second), end.Add(-*grace)
	for t := time.NewTicker(50 * time.Millisecond); time.Now().Before(end); {
		now := <-t.C
		if now.After(warm) && now.Before(cutoff) {
			b.sample(now)
		}
	}

	report(*label, b, st, len(names), truthConns, start, cutoff, time.Since(start))
}

func readDashboard(url string, end time.Time, b *book, st *stream, ready chan<- []string) {
	d := websocket.Dialer{EnableCompression: true, HandshakeTimeout: 10 * time.Second}
	conn, _, err := d.Dial(url, http.Header{"Origin": {"https://optiondashboard.site"}})
	if err != nil {
		fmt.Fprintln(os.Stderr, "dashboard dial:", err)
		ready <- nil
		return
	}
	defer conn.Close()
	sent := false
	for time.Now().Before(end) {
		conn.SetReadDeadline(end)
		_, raw, err := conn.ReadMessage()
		if err != nil {
			break
		}
		at := time.Now()
		var m struct {
			Type    string `json:"type"`
			Options []struct {
				Name string  `json:"instrument_name"`
				Bid  float64 `json:"bid_price"`
				Ask  float64 `json:"ask_price"`
			} `json:"options"`
		}
		if err := json.Unmarshal(raw, &m); err != nil {
			st.decodeErrors++
			if st.decodeErrors == 1 {
				fmt.Fprintln(os.Stderr, "dashboard decode:", err)
			}
			continue
		}
		for _, o := range m.Options {
			b.dashboard(o.Name, quote{o.Bid, o.Ask}, at)
		}
		switch {
		case m.Type == "batch":
			st.batches++
			st.options += len(m.Options)
			st.bytes += len(raw)
		case !sent && len(m.Options) > 0:
			names := make([]string, len(m.Options))
			for i, o := range m.Options {
				names[i] = o.Name
			}
			sent = true
			ready <- names
		}
	}
	if !sent {
		ready <- nil
	}
}

func readTruth(names []string, end time.Time, b *book) int {
	const perConn = 600
	conns := 0
	for lo := 0; lo < len(names); lo += perConn {
		chunk := names[lo:min(lo+perConn, len(names))]
		conns++
		go func() {
			conn, _, err := websocket.DefaultDialer.Dial(deribitWS, nil)
			if err != nil {
				fmt.Fprintln(os.Stderr, "deribit dial:", err)
				return
			}
			defer conn.Close()
			for i := 0; i < len(chunk); i += 200 {
				var chs []string
				for _, n := range chunk[i:min(i+200, len(chunk))] {
					chs = append(chs, "quote."+n)
				}
				conn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": i, "method": "public/subscribe", "params": map[string]any{"channels": chs}})
			}
			for time.Now().Before(end) {
				conn.SetReadDeadline(end)
				_, raw, err := conn.ReadMessage()
				if err != nil {
					return
				}
				at := time.Now()
				var m struct {
					Params struct {
						Channel string `json:"channel"`
						Data    struct {
							Name string   `json:"instrument_name"`
							Bid  *float64 `json:"best_bid_price"`
							Ask  *float64 `json:"best_ask_price"`
						} `json:"data"`
					} `json:"params"`
				}
				if json.Unmarshal(raw, &m) != nil || !strings.HasPrefix(m.Params.Channel, "quote.") {
					continue
				}
				d := m.Params.Data
				b.truth(d.Name, quote{deref(d.Bid), deref(d.Ask)}, at)
			}
		}()
	}
	return conns
}

func deref(p *float64) float64 {
	if p == nil {
		return 0
	}
	return *p
}

func report(label string, b *book, st *stream, tracked, conns int, start, cutoff time.Time, elapsed time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	var lat []float64
	total, missed, instant := 0, 0, 0
	for _, cs := range b.changes {
		// The first entry per instrument is its state at subscribe time, not a change.
		for _, c := range cs[min(1, len(cs)):] {
			if c.at.Before(start.Add(5*time.Second)) || c.at.After(cutoff) {
				continue
			}
			total++
			if c.seen < 0 {
				missed++
				continue
			}
			if c.seen == 0 {
				instant++
				continue
			}
			lat = append(lat, float64(c.seen.Microseconds())/1000)
		}
	}
	sort.Float64s(lat)
	sort.Float64s(b.stale)
	pctOf := func(xs []float64, q float64) float64 {
		if len(xs) == 0 {
			return 0
		}
		return xs[int(q*float64(len(xs)-1))]
	}
	pct := func(q float64) float64 { return pctOf(lat, q) }
	s := elapsed.Seconds()
	fmt.Printf("%s tracked=%d truth_conns=%d | WRONG_QUOTE_TIME=%.2f%% stale_ms p50=%.0f p95=%.0f (samples=%d) | changes=%d missed=%.1f%% already_shown=%d late latency_ms p50=%.0f p90=%.0f p99=%.0f max=%.0f | batches/s=%.2f options/s=%.0f json_KB/s=%.1f decode_errors=%d\n",
		label, tracked, conns, 100*float64(len(b.stale))/float64(max(b.samples, 1)), pctOf(b.stale, 0.5), pctOf(b.stale, 0.95), b.samples,
		total, 100*float64(missed)/float64(max(total, 1)), instant,
		pct(0.5), pct(0.9), pct(0.99), pct(1), float64(st.batches)/s, float64(st.options)/s, float64(st.bytes)/s/1024, st.decodeErrors)
}
