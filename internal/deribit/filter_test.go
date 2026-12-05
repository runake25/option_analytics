package deribit

import (
	"testing"
	"time"
)

func sampleInstruments() []Instrument {
	now := time.Now()
	at := func(months int) int64 { return now.AddDate(0, months, 0).UnixMilli() }
	return []Instrument{
		{InstrumentName: "near-atm", Strike: 100, ExpirationTime: at(1)},
		{InstrumentName: "far-strike", Strike: 300, ExpirationTime: at(1)},
		{InstrumentName: "far-expiry", Strike: 100, ExpirationTime: at(12)},
	}
}

func names(in []Instrument) []string { return GetInstrumentNames(in) }

func TestZeroLimitsKeepTheFullUniverse(t *testing.T) {
	all := sampleInstruments()
	if got := FilterByExpiration(all, 0); len(got) != 3 {
		t.Errorf("months=0 kept %v, want all 3", names(got))
	}
	if got := FilterByStrikeDistance(all, 100, 0); len(got) != 3 {
		t.Errorf("distance=0 kept %v, want all 3", names(got))
	}
}

func TestPositiveLimitsStillFilter(t *testing.T) {
	all := sampleInstruments()
	if got := FilterByExpiration(all, 6); len(got) != 2 {
		t.Errorf("6 months kept %v, want near-atm and far-strike", names(got))
	}
	if got := FilterByStrikeDistance(all, 100, 0.4); len(got) != 2 {
		t.Errorf("40%% kept %v, want near-atm and far-expiry", names(got))
	}
}
