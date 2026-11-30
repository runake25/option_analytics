package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"crypto-options-analytics/internal/model"

	"github.com/gorilla/mux"
)

type fakeModel struct{ res *model.Result }

func (f fakeModel) Latest(string) *model.Result { return f.res }

func TestGetModelHandlerJSON(t *testing.T) {
	res := &model.Result{
		Underlying: "BTC", MinDays: 7, RMSEVolPts: 0.5,
		Instruments: map[string]model.InstrumentFit{"X": {ModelIV: 50, InRange: true}, "Y": {ModelIV: 60}},
	}
	r := mux.NewRouter()
	r.HandleFunc("/api/model/{underlying}", GetModelHandler(fakeModel{res}))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/model/btc", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["min_days"] != float64(7) {
		t.Errorf("min_days = %v", got["min_days"])
	}
	ins := got["instruments"].(map[string]any)
	if ins["X"].(map[string]any)["in_range"] != true || ins["Y"].(map[string]any)["in_range"] != false {
		t.Errorf("in_range not serialised: %v", ins)
	}

	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest("GET", "/api/model/btc", nil))
	nilR := mux.NewRouter()
	nilR.HandleFunc("/api/model/{underlying}", GetModelHandler(fakeModel{nil}))
	rec = httptest.NewRecorder()
	nilR.ServeHTTP(rec, httptest.NewRequest("GET", "/api/model/BTC", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("want 503, got %d", rec.Code)
	}
}
