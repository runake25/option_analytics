package api

// Audit tests for the api seam. Each test is named after its finding in
// .audit/findings-api.md and asserts the correct behaviour, so it fails until the bug is fixed.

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

	"crypto-options-analytics/internal/compute"
	"crypto-options-analytics/internal/types"
)

const auditWindow = "?start_time=2026-12-01T00:00:00Z&end_time=2026-12-01T12:00:00Z&timeframe=1h"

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

// api-01: a validation error echoes the caller's input into a hand-built JSON string.
func TestAudit_api01_ValidationErrorBodyIsValidJSON(t *testing.T) {
	q := "?start_time=" + url.QueryEscape(`a"b`) + "&end_time=2026-12-01T12:00:00Z"
	rec := getHistory(nil, "BTC-25OCT25-100000-C", q)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
	if !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("400 body is not valid JSON: %q", rec.Body.String())
	}
}

// api-02: X-Max-Rows is built with string(rune(n)), a single Unicode character, not the number.
func TestAudit_api02_TruncationHeaderCarriesDecimalRowCount(t *testing.T) {
	rec := httptest.NewRecorder()
	if !AddTruncationHeaders(rec, 1000, 1000) {
		t.Fatal("expected truncation to be reported")
	}
	if got := rec.Header().Get("X-Max-Rows"); got != "1000" {
		t.Fatalf("X-Max-Rows = %q, want %q", got, "1000")
	}
}

// api-03: a well-sized but unparseable instrument name is only rejected after the DB query ran.
func TestAudit_api03_InvalidInstrumentRejectedBeforeQueryingDB(t *testing.T) {
	f, pool := newFakePG(t, func(string) fakePGResult { return fakePGResult{cols: historyColumns()} })
	rec := getHistory(pool, "NOT-AN-INSTRUMENT", auditWindow)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("status = %d, want 400", rec.Code)
	}
	if n := len(f.Queries()); n != 0 {
		t.Errorf("database was queried %d time(s) for a name that can never parse", n)
	}
}

// api-04: a DB failure is returned as hand-built, text/plain "JSON" that embeds the driver message.
func TestAudit_api04_DatabaseErrorBodyIsValidJSONAndDoesNotLeak(t *testing.T) {
	const internal = `relation "option_ticks" does not exist`
	_, pool := newFakePG(t, func(string) fakePGResult { return fakePGResult{error: internal} })
	rec := getHistory(pool, "BTC-25OCT25-100000-C", auditWindow)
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

// api-05: history's theoretical price uses a 365.25-day year; the live store, Greeks and model use 365
// (Deribit's convention), so the same option is priced differently on the chart and in the chain.
func TestAudit_api05_HistoryTheoreticalPriceUses365DayYear(t *testing.T) {
	const (
		S, K, ivPct = 100000.0, 100000.0, 50.0
		days        = 30.0
	)
	// expiry 31DEC26 08:00 UTC; bucket time exactly 30 days earlier.
	_, pool := newFakePG(t, func(string) fakePGResult {
		return fakePGResult{cols: historyColumns(), rows: [][][]byte{historyRow("2026-12-01 08:00:00+00",
			s("5000"), s("100000"), s("50"), nil, nil, nil, nil, nil, nil, nil, nil, nil, nil)}}
	})
	rec := getHistory(pool, "BTC-31DEC26-100000-C", auditWindow)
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

// api-06: a NaN from the database (REAL can hold NaN, and AVG propagates it) turns the whole
// window into a 500 because the response cannot be JSON-encoded.
func TestAudit_api06_NaNFromDatabaseDoesNotFailTheWholeResponse(t *testing.T) {
	_, pool := newFakePG(t, func(string) fakePGResult {
		return fakePGResult{cols: historyColumns(), rows: [][][]byte{
			historyRow("2026-12-01 08:00:00+00", s("5000"), s("100000"), s("50"), s("NaN"), nil, nil, nil, nil, nil, nil, nil, nil, nil),
			historyRow("2026-12-01 08:01:00+00", s("5001"), s("100001"), s("50"), s("0.5"), nil, nil, nil, nil, nil, nil, nil, nil, nil),
		}}
	})
	rec := getHistory(pool, "BTC-31DEC26-100000-C", auditWindow)
	if rec.Code != 200 {
		t.Fatalf("status = %d (%s), want 200 with the NaN field dropped", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "NaN") || !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("body must be valid JSON without NaN: %s", rec.Body.String())
	}
}

// api-07: omitempty on float64 drops a legitimate 0 (z-score exactly 0, open interest 0).
func TestAudit_api07_ZeroValuesAreNotDroppedFromHistoryPoints(t *testing.T) {
	_, pool := newFakePG(t, func(string) fakePGResult {
		return fakePGResult{cols: historyColumns(), rows: [][][]byte{historyRow("2026-12-01 08:00:00+00",
			s("5000"), s("100000"), s("50"), nil, nil, nil, nil, s("0"), nil, s("0"), nil, nil, nil)}}
	})
	rec := getHistory(pool, "BTC-31DEC26-100000-C", auditWindow)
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

// api-08: the response cache middleware and the CORS middleware are installed with router.Use in
// cmd/server/main.go, which only runs for matched routes. Every route is .Methods("GET"), so the
// preflight OPTIONS never reaches CORSMiddleware and gets 405 with no CORS headers.
func TestAudit_api08_CORSPreflightIsAnsweredWhenWiredLikeMain(t *testing.T) {
	r := mux.NewRouter()
	r.HandleFunc("/api/options", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("[]")) }).Methods("GET")
	r.Use(CacheMiddleware(NewResponseCache(time.Second)))
	r.Use(CORSMiddleware)
	req := httptest.NewRequest("OPTIONS", "/api/options", nil)
	req.Header.Set("Origin", "https://example.com")
	req.Header.Set("Access-Control-Request-Method", "GET")
	req.Header.Set("Access-Control-Request-Headers", "authorization")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("preflight: status %d, ACAO %q; want 200 and *", rec.Code, rec.Header().Get("Access-Control-Allow-Origin"))
	}
}

type emptyOptions struct{}

func (emptyOptions) GetOptions(context.Context, string, string) ([]*types.OptionState, error) {
	return nil, nil
}

// api-09: JSON error bodies are written with http.Error, so they are served as text/plain.
func TestAudit_api09_ErrorBodiesAreServedAsJSON(t *testing.T) {
	rec := httptest.NewRecorder()
	GetOptionsHandler(emptyOptions{}).ServeHTTP(rec, httptest.NewRequest("GET", "/api/options?underlying=BTC", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type = %q for a JSON error body, want application/json", ct)
	}
}

// api-10: getFloatParam range-checks with v < min || v > max, which is false for NaN, so
// ?min_moneyness=NaN is accepted and reaches the IV-surface grid code as NaN.
func TestAudit_api10_FloatParamRejectsNaN(t *testing.T) {
	req := httptest.NewRequest("GET", "/x?min_moneyness=NaN", nil)
	got := getFloatParam(req, "min_moneyness", 0.7, 0.1, 2.0)
	if math.IsNaN(got) || got != 0.7 {
		t.Fatalf("getFloatParam(NaN) = %v, want the default 0.7", got)
	}
}

type fixedOptions []*types.OptionState

func (o fixedOptions) GetOptions(context.Context, string, string) ([]*types.OptionState, error) {
	return o, nil
}

func ivSurfaceSpot(t *testing.T, opts []*types.OptionState) float64 {
	t.Helper()
	r := mux.NewRouter()
	r.HandleFunc("/api/iv-surface/{underlying}", GetIVSurfaceHandler(compute.NewIVSurfaceManager(), fixedOptions(opts))).Methods("GET")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/iv-surface/BTC", nil))
	var body struct {
		SpotPrice float64 `json:"spot_price"`
	}
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	return body.SpotPrice
}

// api-11: the IV-surface spot price is whatever UnderlyingPrice the last option in the slice carries.
// For Deribit that is the forward of an arbitrary expiry, so the surface's moneyness axis (K/S)
// changes with the order the store happens to list instruments.
func TestAudit_api11_IVSurfaceSpotDoesNotDependOnOptionOrder(t *testing.T) {
	near := &types.OptionState{Underlying: "BTC", OptionType: "call", Strike: 100000, UnderlyingPrice: 100000, MarkIV: 50,
		ExpirationTime: time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC)}
	far := &types.OptionState{Underlying: "BTC", OptionType: "call", Strike: 100000, UnderlyingPrice: 104000, MarkIV: 50,
		ExpirationTime: time.Date(2027, 6, 25, 8, 0, 0, 0, time.UTC)}
	a := ivSurfaceSpot(t, []*types.OptionState{near, far})
	b := ivSurfaceSpot(t, []*types.OptionState{far, near})
	if a != b {
		t.Fatalf("spot_price depends on option order: %v vs %v", a, b)
	}
}

// api-12: max_moneyness defaults to 1.3 even when the caller's (valid, <= 2.0) min_moneyness is
// larger, so the handler runs the grid over the inverted range [1.5, 1.3] and returns 200 with
// empty calls and puts. getFloatParam only range-checks a value that was supplied.
func TestAudit_api12_MinMoneynessAboveDefaultMaxIsNotAnEmptyGrid(t *testing.T) {
	base := time.Now().Truncate(time.Hour)
	var opts []*types.OptionState
	for _, k := range []float64{100000, 150000, 170000, 190000} {
		for _, d := range []int{10, 30, 90} {
			for _, ot := range []string{"call", "put"} {
				opts = append(opts, &types.OptionState{Underlying: "BTC", OptionType: ot, Strike: k, UnderlyingPrice: 100000,
					MarkIV: 60, ExpirationTime: base.Add(time.Duration(d) * 24 * time.Hour)})
			}
		}
	}
	r := mux.NewRouter()
	r.HandleFunc("/api/iv-surface/{underlying}", GetIVSurfaceHandler(compute.NewIVSurfaceManager(), fixedOptions(opts))).Methods("GET")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/iv-surface/BTC?interpolate=true&min_moneyness=1.5&min_days=0", nil))
	if rec.Code == http.StatusBadRequest {
		return // rejecting the inverted range is also acceptable
	}
	var body struct {
		Calls []map[string]any `json:"calls"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || len(body.Calls) == 0 {
		t.Fatalf("status %d with %d call points; min_moneyness=1.5 with strikes at 1.5/1.7/1.9 x spot must return them or a 400", rec.Code, len(body.Calls))
	}
}
