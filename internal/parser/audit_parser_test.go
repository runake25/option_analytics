package parser

// Audit tests for the parser seam. Each test is named after its finding in
// .audit/findings-api.md and asserts the correct behaviour, so it fails until the bug is fixed.

import (
	"fmt"
	"sync"
	"testing"
)

// parser-01: an expiry token that is not a date is accepted; ExpirationTime silently becomes the
// zero time, which downstream code treats as "expired long ago" (no theoretical price, T < 0).
func TestAudit_parser01_UnparseableExpiryIsAnError(t *testing.T) {
	for _, name := range []string{"BTC-NOTADATE-100000-C", "BTC-30FEB26-100000-C", "BTC-99XXX99-100000-P"} {
		t.Run(name, func(t *testing.T) {
			instrumentCache = sync.Map{}
			p, err := GetParsedInstrument(name)
			if err == nil {
				t.Fatalf("GetParsedInstrument(%q) = %+v, want an error (expiry %q is not a Deribit date)", name, p, p.Expiration)
			}
		})
	}
}

// parser-02: strconv.ParseFloat accepts NaN, Inf and zero, so degenerate strikes parse as valid.
func TestAudit_parser02_NonFiniteOrNonPositiveStrikeIsAnError(t *testing.T) {
	for _, strike := range []string{"NaN", "Inf", "infinity", "0", "0.0"} {
		name := "BTC-25OCT26-" + strike + "-C"
		t.Run(strike, func(t *testing.T) {
			instrumentCache = sync.Map{}
			if _, err := GetParsedInstrument(name); err == nil {
				t.Fatalf("GetParsedInstrument(%q) succeeded; a strike of %q is not a tradable strike", name, strike)
			}
		})
	}
}

// parser-03: GetParsedInstrument caches every distinct name it can parse, forever, and the history
// endpoint passes it a name straight from the URL. The cache is therefore an unbounded,
// attacker-fillable map. Deribit lists well under 10,000 BTC/ETH option instruments.
func TestAudit_parser03_InstrumentCacheIsBounded(t *testing.T) {
	instrumentCache = sync.Map{}
	t.Cleanup(func() { instrumentCache = sync.Map{} })
	const requests = 200_000
	for i := 0; i < requests; i++ {
		_, _ = GetParsedInstrument(fmt.Sprintf("BTC-25OCT26-%d-C", 1000+i))
	}
	n := 0
	instrumentCache.Range(func(_, _ any) bool { n++; return true })
	if n > 50_000 {
		t.Fatalf("cache holds %d entries after %d distinct URL-supplied names; it must be bounded", n, requests)
	}
}
