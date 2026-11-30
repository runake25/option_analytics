package api

import (
	"net/http"
	"strings"

	"crypto-options-analytics/internal/model"

	"github.com/gorilla/mux"
)

// ModelProvider returns the latest published calibration for an underlying, or
// nil if none exists yet.
type ModelProvider interface {
	Latest(underlying string) *model.Result
}

// GetModelHandler serves GET /api/model/{underlying} (BTC or ETH).
func GetModelHandler(p ModelProvider) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := strings.ToUpper(mux.Vars(r)["underlying"])
		if u != "BTC" && u != "ETH" {
			_ = WriteJSONResponse(w, http.StatusBadRequest, map[string]string{"error": "underlying must be BTC or ETH"})
			return
		}
		res := p.Latest(u)
		if res == nil {
			w.Header().Set("Retry-After", "10")
			_ = WriteJSONResponse(w, http.StatusServiceUnavailable, map[string]string{
				"error": "model for " + u + " has not been calibrated yet; retry shortly",
			})
			return
		}
		_ = WriteJSONResponse(w, http.StatusOK, res)
	}
}
