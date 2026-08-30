package main

import (
	"bates_mock/internal/api"
	"fmt"
	"log"
	"net/http"

	"github.com/gorilla/mux"
)

func main() {
	r := mux.NewRouter()

	// Health check endpoint
	r.HandleFunc("/playground/health", healthHandler).Methods("GET")

	// Data fetching endpoint
	r.HandleFunc("/playground/fetch-options", api.FetchOptionsHandler).Methods("GET")

	// Option pricing endpoint
	r.HandleFunc("/playground/price-option", api.PriceOptionHandler).Methods("POST")

	port := ":8081"
	fmt.Printf("Bates Playground starting on http://localhost%s\n", port)
	fmt.Printf("Endpoints:\n")
	fmt.Printf("  GET  /playground/health\n")
	fmt.Printf("  GET  /playground/fetch-options?underlying=BTC&days_min=7&days_max=90\n")
	fmt.Printf("  POST /playground/price-option (body: {strike, spot, expiry, option_type, v0, theta, kappa, sigma, rho})\n")
	log.Fatal(http.ListenAndServe(port, r))
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	w.Write([]byte(`{"status":"OK","service":"bates-playground"}`))
}
