package main

import (
	"math"
	"sort"
)

// staleAfterMs: a client counts as degraded while it has received no changed row for longer
// than this (client clock, so no exchange-clock skew and no one-second timestamp rounding).
// The steady-state maximum is well under it; the System page calls data age Watch at 3 s.
const staleAfterMs = 5000

func dist(xs []float64) map[string]float64 {
	if len(xs) == 0 {
		return map[string]float64{"n": 0}
	}
	s := append([]float64(nil), xs...)
	sort.Float64s(s)
	q := func(p float64) float64 { return s[int(math.Ceil(p*float64(len(s))))-1] }
	return map[string]float64{"n": float64(len(s)), "p50": q(0.5), "p95": q(0.95), "p99": q(0.99), "p999": q(0.999), "max": s[len(s)-1]}
}

type clientWin struct {
	Recovery      int64 // ms from fault start until the client was last degraded; -1 = still degraded at window end
	RecoveryClear int64 // same, from the moment the fault was cleared
	Degraded      bool
	FirstBad      int64
	MaxAge        int64
	MaxSilent     int
	Connects      int
	ConnectFails  int
	Closes        int
	Snapshots     int
	SnapBytes     int
	Gaps          int
	Resyncs       int
	Ignored       int
	Polls         int
	PollBytes     int
	Wire          int64
	FirstConnect  int64 // ms after start, -1 if none
	SnapAfterConn int64 // ms from that reconnect to its snapshot
	FirstValid    int64 // ms after start of the first comparable (consistent) book, -1 if none
	Lags          []float64
	Exch          []float64
}

// window walks one client's events through [s, e]. "Degraded" means disconnected, or the
// book is not known-consistent (between a snapshot/gap and the next in-order batch), or the
// newest exchange mark on screen is older than staleAfterMs.
func window(evs []Event, s, clear, e int64) clientWin {
	w := clientWin{FirstConnect: -1, FirstValid: -1, FirstBad: -1, SnapAfterConn: -1}
	connected, valid := false, false
	var newest int64
	var wireAtStart int64
	var lastWire int64
	i := 0
	for ; i < len(evs) && evs[i].T < s; i++ {
		applyState(&evs[i], &connected, &valid)
		newest, lastWire = evs[i].Newest, evs[i].Wire
	}
	wireAtStart = lastWire
	prev := s
	var lastBad int64 = -1
	bad := func(upTo int64) {
		// Is the interval (prev, upTo] degraded?
		if !connected || !valid {
			lastBad = upTo
			if w.FirstBad < 0 {
				w.FirstBad = prev - s
			}
			return
		}
		if newest > 0 && upTo-newest > staleAfterMs {
			lastBad = upTo
			if w.FirstBad < 0 {
				w.FirstBad = max(prev, newest+staleAfterMs) - s
			}
		}
	}
	var connAt int64 = -1
	for ; i < len(evs) && evs[i].T <= e; i++ {
		ev := &evs[i]
		bad(ev.T)
		if newest > 0 && ev.T-newest > w.MaxAge {
			w.MaxAge = ev.T - newest
		}
		switch ev.Kind {
		case KConnect:
			w.Connects++
			if w.FirstConnect < 0 {
				w.FirstConnect = ev.T - s
				connAt = ev.T
			}
		case KConnectFail:
			w.ConnectFails++
		case KClose:
			w.Closes++
		case KSnapshot:
			w.Snapshots++
			w.SnapBytes += ev.Bytes
			if connAt > 0 && w.SnapAfterConn < 0 {
				w.SnapAfterConn = ev.T - connAt
			}
		case KBatch:
			if ev.Gap {
				w.Gaps++
			}
			if ev.Lag >= 0 {
				w.Lags = append(w.Lags, float64(ev.Lag))
			}
			if ev.Exch >= 0 {
				w.Exch = append(w.Exch, float64(ev.Exch))
			}
			if ev.Valid && w.FirstValid < 0 {
				w.FirstValid = ev.T - s
			}
		case KSample:
			w.MaxSilent = max(w.MaxSilent, ev.Silent)
		case KIgnore:
			w.Ignored++
		case KResyncSent:
			w.Resyncs++
		case KPoll:
			w.Polls++
			w.PollBytes += ev.Bytes
		}
		applyState(ev, &connected, &valid)
		if ev.Newest > 0 {
			newest = ev.Newest
		}
		lastWire = ev.Wire
		prev = ev.T
	}
	bad(e)
	if newest > 0 && e-newest > w.MaxAge {
		w.MaxAge = e - newest
	}
	w.Wire = lastWire - wireAtStart
	switch {
	case lastBad == e:
		w.Recovery, w.RecoveryClear, w.Degraded = -1, -1, true
	case lastBad < 0:
		w.Recovery, w.RecoveryClear = 0, 0
	default:
		w.Degraded = true
		w.Recovery = lastBad - s
		w.RecoveryClear = max(0, lastBad-clear)
	}
	return w
}

func applyState(ev *Event, connected, valid *bool) {
	switch ev.Kind {
	case KConnect:
		*connected, *valid = true, false
	case KClose, KConnectFail:
		*connected, *valid = false, false
	case KSnapshot:
		*valid = false
	case KBatch:
		*valid = ev.Valid
	}
}

// consistency compares every comparable client book with the majority at the same
// (epoch, seq), and with the probes (fresh connections: snapshot + next batch).
func consistency(all [][]Event, probes []ProbeResult, s, e int64) map[string]any {
	type key struct {
		epoch int64
		seq   uint64
	}
	votes := map[key]map[uint64]int{}
	for _, evs := range all {
		for i := range evs {
			ev := &evs[i]
			if ev.Kind != KBatch || !ev.Valid || ev.T < s || ev.T > e {
				continue
			}
			k := key{ev.Epoch, ev.Seq}
			if votes[k] == nil {
				votes[k] = map[uint64]int{}
			}
			votes[k][ev.Hash]++
		}
	}
	books, minority, splitSeqs := 0, 0, 0
	for _, v := range votes {
		best, total := 0, 0
		for _, c := range v {
			total += c
			best = max(best, c)
		}
		books += total
		minority += total - best
		if len(v) > 1 {
			splitSeqs++
		}
	}
	pm, px, pn := 0, 0, 0
	for _, p := range probes {
		if p.T < s || p.T > e+15000 {
			continue
		}
		v := votes[key{p.Epoch, p.Seq}]
		if v == nil {
			pn++
			continue
		}
		for h, c := range v {
			if h == p.Hash {
				pm += c
			} else {
				px += c
			}
		}
	}
	return map[string]any{
		"positions": len(votes), "client_books_compared": books, "books_off_majority": minority, "positions_split": splitSeqs,
		"probe_books_matched": pm, "probe_books_mismatched": px, "probes_without_overlap": pn,
	}
}

type alert struct {
	Check   string `json:"check"`
	Tier    string `json:"tier"`
	FiredMs int64  `json:"fired_ms"` // after fault start
	ClearMs int64  `json:"clear_ms"` // after fault start; -1 if still firing at window end
}

// serverView turns the once-a-second samples into the checks the System page and the probes
// would have shown, with when each fired and cleared.
func serverView(samples []Sample, s, e int64) (map[string]any, []alert) {
	var win []Sample
	for _, x := range samples {
		if x.T >= s-2000 && x.T <= e {
			win = append(win, x)
		}
	}
	var alerts []alert
	noMetrics := 0
	for _, x := range win {
		if x.T >= s && !x.MetricsOK {
			noMetrics++
		}
	}
	track := func(name, tier string, on func(Sample) bool) {
		var a *alert
		for _, x := range win {
			if x.T < s {
				continue
			}
			if on(x) {
				if a == nil {
					alerts = append(alerts, alert{Check: name, Tier: tier, FiredMs: x.T - s, ClearMs: -1})
					a = &alerts[len(alerts)-1]
				}
			} else if a != nil && a.ClearMs < 0 {
				a.ClearMs = x.T - s
			}
		}
	}
	track("/health (liveness)", "down", func(x Sample) bool { return x.Health != 200 })
	track("/health/ready (readiness)", "down", func(x Sample) bool { return x.Ready != 200 })
	track("Metrics endpoint", "degraded", func(x Sample) bool { return !x.MetricsOK })
	track("Deribit stream (not every shard delivering)", "down", func(x Sample) bool { return x.MetricsOK && !x.FeedConnected })
	track("Data age ≥ 3 s", "watch", func(x Sample) bool { return x.MetricsOK && x.DataAge >= 3 })
	track("Data age ≥ 10 s", "degraded", func(x Sample) bool { return x.MetricsOK && x.DataAge >= 10 })
	track("Data age ≥ 30 s", "down", func(x Sample) bool { return x.MetricsOK && x.DataAge >= 30 })

	// Publisher: Down when no batch in 10 s. Feed: reconnect counter and shard count.
	var lastBatchT int64
	var lastBatches float64 = -1
	var lastEpoch float64
	pubStall := int64(0)
	rcStart, rcEnd, bStart, bEnd := -1.0, 0.0, -1.0, 0.0
	minShards, minChannels := math.Inf(1), math.Inf(1)
	var pubAlert *alert
	maxHeap, maxG, minClients, maxClients := 0.0, 0.0, math.Inf(1), 0.0
	for _, x := range win {
		if !x.MetricsOK {
			continue
		}
		if x.Epoch != lastEpoch {
			lastBatches, lastEpoch = -1, x.Epoch
		}
		if x.Batches != lastBatches {
			lastBatchT, lastBatches = x.T, x.Batches
		}
		if x.T >= s {
			if gap := x.T - lastBatchT; gap > pubStall {
				pubStall = gap
			}
			if x.T-lastBatchT >= 10000 && pubAlert == nil {
				alerts = append(alerts, alert{Check: "Publisher (no batch in 10 s)", Tier: "down", FiredMs: x.T - s, ClearMs: -1})
				pubAlert = &alerts[len(alerts)-1]
			} else if pubAlert != nil && pubAlert.ClearMs < 0 && x.T-lastBatchT < 10000 {
				pubAlert.ClearMs = x.T - s
			}
			if rcStart < 0 {
				rcStart, bStart = x.Reconnects, x.Batches
			}
			rcEnd, bEnd = x.Reconnects, x.Batches
			minShards, minChannels = min(minShards, x.Shards), min(minChannels, x.Channels)
			maxHeap, maxG = max(maxHeap, x.HeapMB), max(maxG, x.Goroutines)
			minClients, maxClients = min(minClients, x.Clients), max(maxClients, x.Clients)
		}
	}
	if math.IsInf(minShards, 1) {
		minShards, minChannels = 0, 0
	}
	if math.IsInf(minClients, 1) {
		minClients = 0
	}
	sort.Slice(alerts, func(i, j int) bool { return alerts[i].FiredMs < alerts[j].FiredMs })
	return map[string]any{
		"longest_publisher_silence_ms": pubStall,
		"feed_reconnects":              rcEnd - rcStart,
		"min_shards_running":           minShards,
		"min_channels_acked":           minChannels,
		"samples_without_metrics":      noMetrics,
		"batches":                      bEnd - bStart,
		"max_heap_mb":                  maxHeap,
		"max_goroutines":               maxG,
		"clients_min":                  minClients,
		"clients_max":                  maxClients,
	}, alerts
}

func Analyse(marks []Mark, clients []*Client, stuck *Client, probes []ProbeResult, samples []Sample) map[string]any {
	evs := make([][]Event, len(clients))
	for i, c := range clients {
		evs[i] = c.Events()
		sort.SliceStable(evs[i], func(a, b int) bool { return evs[i][a].T < evs[i][b].T })
	}
	out := map[string]any{"stale_after_ms": staleAfterMs, "clients": len(clients)}
	var scen []map[string]any
	for _, m := range marks {
		var steadyAge, steadySilent, steadyLag, maxSilent []float64
		var rec, recClear, maxAge, firstConn, snapLat, firstValid, wire, lags, exch []float64
		tot := map[string]int{}
		degraded, unrecovered := 0, 0
		var wireSum int64
		for _, ce := range evs {
			sw := window(ce, m.Before, m.Start, m.Start)
			steadyAge = append(steadyAge, float64(sw.MaxAge))
			steadySilent = append(steadySilent, float64(sw.MaxSilent))
			steadyLag = append(steadyLag, sw.Lags...)
			w := window(ce, m.Start, m.Clear, m.End)
			maxSilent = append(maxSilent, float64(w.MaxSilent))
			if w.Degraded {
				degraded++
			}
			if w.Recovery < 0 {
				unrecovered++
			} else {
				rec = append(rec, float64(w.Recovery))
				recClear = append(recClear, float64(w.RecoveryClear))
			}
			maxAge = append(maxAge, float64(w.MaxAge))
			if w.FirstConnect >= 0 {
				firstConn = append(firstConn, float64(w.FirstConnect))
			}
			if w.SnapAfterConn >= 0 {
				snapLat = append(snapLat, float64(w.SnapAfterConn))
			}
			if w.FirstValid >= 0 {
				firstValid = append(firstValid, float64(w.FirstValid))
			}
			wire = append(wire, float64(w.Wire))
			wireSum += w.Wire
			lags = append(lags, w.Lags...)
			exch = append(exch, w.Exch...)
			tot["connects"] += w.Connects
			tot["connect_fails"] += w.ConnectFails
			tot["closes"] += w.Closes
			tot["snapshots"] += w.Snapshots
			tot["snapshot_bytes_decoded"] += w.SnapBytes
			tot["gaps"] += w.Gaps
			tot["resyncs_sent"] += w.Resyncs
			tot["duplicates_ignored"] += w.Ignored
			tot["polls"] += w.Polls
			tot["poll_bytes_decoded"] += w.PollBytes
		}
		server, alerts := serverView(samples, m.Start, m.End)
		r := map[string]any{
			"name": m.Name, "note": m.Note, "start": m.Start, "clear_ms": m.Clear - m.Start, "window_ms": m.End - m.Start,
			"clients_degraded": degraded, "clients_unrecovered": unrecovered,
			"recovery_from_fault_ms": dist(rec), "recovery_from_clear_ms": dist(recClear),
			"max_screen_age_ms":      dist(maxAge),
			"max_silent_instruments": dist(maxSilent),
			"steady": map[string]any{
				"max_screen_age_ms": dist(steadyAge), "max_silent_instruments": dist(steadySilent),
				"publish_to_client_ms": dist(steadyLag), "window_ms": m.Start - m.Before,
			},
			"health_timeline":      healthTimeline(samples, m.Before, m.Start, m.End),
			"publish_to_client_ms": dist(lags), "exchange_to_client_ms": dist(exch),
			"reconnect_after_fault_ms": dist(firstConn), "snapshot_after_connect_ms": dist(snapLat),
			"first_consistent_book_ms": dist(firstValid),
			"wire_bytes_total":         wireSum, "wire_bytes_per_client": dist(wire),
			"counts": tot, "server": server, "alerts": alerts,
			"consistency": consistency(evs, probes, m.Start, m.End),
		}
		if m.Name == "stuck" {
			var before, during []float64
			for _, ce := range evs {
				before = append(before, window(ce, m.Before, m.Start, m.Start).Lags...)
				during = append(during, window(ce, m.Start, m.Clear, m.Clear).Lags...)
			}
			r["healthy_publish_to_client_before_ms"] = dist(before)
			r["healthy_publish_to_client_during_ms"] = dist(during)
			if stuck != nil {
				se := stuck.Events()
				w := window(se, m.Clear, m.Clear, m.End)
				var closedAt int64 = -1
				for _, ev := range se {
					if ev.Kind == KClose && ev.T >= m.Start {
						closedAt = ev.T - m.Start
						break
					}
				}
				// When did the server let go of the stuck client? First sample at N clients.
				var droppedAt int64 = -1
				for _, x := range samples {
					if x.T > m.Start && x.MetricsOK && int(x.Clients) <= len(clients) {
						droppedAt = x.T - m.Start
						break
					}
				}
				r["stuck_client"] = map[string]any{
					"server_dropped_ms": droppedAt, "client_saw_close_ms": closedAt,
					"after_resume": map[string]any{"recovery_ms": w.Recovery, "gaps": w.Gaps, "resyncs": w.Resyncs, "reconnects": w.Connects, "snapshots": w.Snapshots, "first_consistent_ms": w.FirstValid, "wire_bytes": w.Wire},
				}
			}
		}
		scen = append(scen, r)
	}
	out["scenarios"] = scen
	out["consistency_whole_run"] = consistency(evs, probes, 0, math.MaxInt64/2)
	return out
}

// healthTimeline lists every change of (/health, /health/ready) status, in ms after the fault
// start (negative = during the steady window), starting with the state at the window start.
func healthTimeline(samples []Sample, before, start, end int64) []map[string]any {
	var out []map[string]any
	prevH, prevR, first := -1, -1, true
	for _, x := range samples {
		if x.T < before || x.T > end {
			continue
		}
		if first || x.Health != prevH || x.Ready != prevR {
			out = append(out, map[string]any{"t_ms": x.T - start, "health": x.Health, "ready": x.Ready})
			prevH, prevR, first = x.Health, x.Ready, false
		}
	}
	return out
}
