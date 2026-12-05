package api

// Edge-case and error-path tests for the history handler, the JSON error helpers and CORS.

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/mux"
	"github.com/jackc/pgx/v5/pgxpool"

	"crypto-options-analytics/internal/types"
)

const historyWindow = "?start_time=2026-12-01T00:00:00Z&end_time=2026-12-01T12:00:00Z&timeframe=1h"

func historyRouter(pool *pgxpool.Pool) *mux.Router {
	r := mux.NewRouter()
	r.HandleFunc("/api/history/{instrument_name}", GetHistoricalDataHandler(pool, nil)).Methods("GET")
	return r
}

func getHistory(pool *pgxpool.Pool, instrument, query string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	historyRouter(pool).ServeHTTP(rec, httptest.NewRequest("GET", "/api/history/"+instrument+query, nil))
	return rec
}

// a validation error echoes the caller's input into a hand-built JSON string.
func TestValidationErrorBodyIsValidJSON(t *testing.T) {
	q := "?start_time=" + url.QueryEscape(`a"b`) + "&end_time=2026-12-01T12:00:00Z"
	rec := getHistory(nil, "BTC-25OCT25-100000-C", q)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("400 body is not valid JSON: %q", rec.Body.String())
	}
}

// a well-sized but unparseable instrument name is only rejected after the DB query ran.
func TestHistoryRejectsInvalidInstrumentBeforeQueryingDB(t *testing.T) {
	f, pool := newFakePG(t, func(string) fakePGResult { return fakePGResult{cols: historyColumns()} })
	rec := getHistory(pool, "NOT-AN-INSTRUMENT", historyWindow)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", rec.Code)
	}
	if n := len(f.Queries()); n != 0 {
		t.Errorf("database was queried %d time(s) for a name that can never parse", n)
	}
}

// a DB failure is returned as hand-built, text/plain "JSON" that embeds the driver message.
func TestHistoryDatabaseErrorIsJSONAndDoesNotLeak(t *testing.T) {
	const internal = `relation "option_ticks" does not exist`
	_, pool := newFakePG(t, func(string) fakePGResult { return fakePGResult{error: internal} })
	rec := getHistory(pool, "BTC-25OCT25-100000-C", historyWindow)
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", rec.Code)
	}
	if !json.Valid(rec.Body.Bytes()) {
		t.Errorf("500 body is not valid JSON: %q", rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}
	if strings.Contains(rec.Body.String(), "option_ticks") {
		t.Errorf("response leaks the database error: %q", rec.Body.String())
	}
}

// history's theoretical price uses a 365.25-day year; the live store, Greeks and model use 365
// (Deribit's convention), so the same option is priced differently on the chart and in the chain.
func TestHistoryTheoreticalPriceUses365DayYear(t *testing.T) {
	const (
		S, K, ivPct = 100000.0, 100000.0, 50.0
		days        = 30.0
	)
	// expiry 31DEC26 08:00 UTC; bucket time exactly 30 days earlier.
	_, pool := newFakePG(t, func(string) fakePGResult {
		return fakePGResult{cols: historyColumns(), rows: [][][]byte{historyRow("2026-12-01 08:00:00+00",
			s("5000"), s("100000"), s("50"), nil, nil, nil, nil, nil, nil, nil, nil, nil, nil)}}
	})
	rec := getHistory(pool, "BTC-31DEC26-100000-C", historyWindow)
	if rec.Code != 200 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Data []struct {
			TheoreticalPrice float64 `json:"theoretical_price"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || len(body.Data) != 1 {
		t.Fatalf("bad body: %v %s", err, rec.Body.String())
	}
	T := days / 365.0
	sig := ivPct / 100
	d1 := (math.Log(S/K) + 0.5*sig*sig*T) / (sig * math.Sqrt(T))
	d2 := d1 - sig*math.Sqrt(T)
	N := func(x float64) float64 { return 0.5 * (1 + math.Erf(x/math.Sqrt2)) }
	want := S*N(d1) - K*N(d2)
	got := body.Data[0].TheoreticalPrice
	if math.Abs(got-want) > 0.25 {
		t.Fatalf("theoretical price = %.4f, want %.4f (T = 30/365) within 0.25 USD", got, want)
	}
}

// a NaN from the database (REAL can hold NaN, and AVG propagates it) turns the whole
// window into a 500 because the response cannot be JSON-encoded.
func TestHistoryNaNFromDatabaseDoesNotFailTheWholeResponse(t *testing.T) {
	_, pool := newFakePG(t, func(string) fakePGResult {
		return fakePGResult{cols: historyColumns(), rows: [][][]byte{
			historyRow("2026-12-01 08:00:00+00", s("5000"), s("100000"), s("50"), s("NaN"), nil, nil, nil, nil, nil, nil, nil, nil, nil),
			historyRow("2026-12-01 08:01:00+00", s("5001"), s("100001"), s("50"), s("0.5"), nil, nil, nil, nil, nil, nil, nil, nil, nil),
		}}
	})
	rec := getHistory(pool, "BTC-31DEC26-100000-C", historyWindow)
	if rec.Code != 200 {
		t.Fatalf("status = %d (%s), want 200 with the NaN field dropped", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "NaN") || !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("body must be valid JSON without NaN: %s", rec.Body.String())
	}
}

// omitempty on float64 drops a legitimate 0 (z-score exactly 0, open interest 0).
func TestHistoryKeepsLegitimateZeroValues(t *testing.T) {
	_, pool := newFakePG(t, func(string) fakePGResult {
		return fakePGResult{cols: historyColumns(), rows: [][][]byte{historyRow("2026-12-01 08:00:00+00",
			s("5000"), s("100000"), s("50"), nil, nil, nil, nil, s("0"), nil, s("0"), nil, nil, nil)}}
	})
	rec := getHistory(pool, "BTC-31DEC26-100000-C", historyWindow)
	var body struct {
		Data []map[string]any `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || len(body.Data) != 1 {
		t.Fatalf("bad body: %v %s", err, rec.Body.String())
	}
	for _, k := range []string{"mark_price_z", "open_interest"} {
		if v, ok := body.Data[0][k]; !ok || v.(float64) != 0 {
			t.Errorf("%s: present=%v value=%v, want an explicit 0 (the DB returned 0, not NULL)", k, ok, v)
		}
	}
}

// the response cache middleware and the CORS middleware are installed with router.Use in
// cmd/server/main.go, which only runs for matched routes. Every route is .Methods("GET"), so the
// preflight OPTIONS never reaches CORSMiddleware and gets 405 with no CORS headers.
func TestCORSPreflightIsAnsweredWhenWrappedAroundRouter(t *testing.T) {
	r := mux.NewRouter()
	r.HandleFunc("/api/options", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("[]")) }).Methods("GET")
	r.Use(CacheMiddleware(NewResponseCache(time.Second)))
	handler := CORSMiddleware(r) // main wraps the whole router: Use only runs for matched routes
	req := httptest.NewRequest("OPTIONS", "/api/options", nil)
	req.Header.Set("Origin", "https://example.com")
	req.Header.Set("Access-Control-Request-Method", "GET")
	req.Header.Set("Access-Control-Request-Headers", "authorization")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("preflight: status %d, ACAO %q; want 200 and *", rec.Code, rec.Header().Get("Access-Control-Allow-Origin"))
	}
}

type emptyOptions struct{}

func (emptyOptions) GetOptions(context.Context, string, string) ([]*types.OptionState, error) {
	return nil, nil
}

// JSON error bodies are written with http.Error, so they are served as text/plain.
func TestErrorBodiesAreServedAsJSON(t *testing.T) {
	rec := httptest.NewRecorder()
	GetOptionsHandler(emptyOptions{}).ServeHTTP(rec, httptest.NewRequest("GET", "/api/options?underlying=BTC", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q for a JSON error body, want application/json", ct)
	}
}
