package parser

import (
	"sync"
	"testing"
)

// BenchmarkInstrumentCacheLookup measures the performance of cache lookups
func BenchmarkInstrumentCacheLookup(b *testing.B) {
	// Pre-populate cache with test instruments
	testInstruments := []string{
		"BTC-25OCT25-106000-C",
		"BTC-25OCT25-106000-P",
		"ETH-25OCT25-4000-C",
		"ETH-25OCT25-4000-P",
	}

	if err := PrePopulateCache(testInstruments); err != nil {
		b.Fatal(err)
	}

	b.Run("Sequential", func(b *testing.B) {
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			// Lookup existing instrument (cache hit)
			_, err := GetParsedInstrument("BTC-25OCT25-106000-C")
			if err != nil {
				b.Fatal(err)
			}
		}
	})

	b.Run("Parallel", func(b *testing.B) {
		b.RunParallel(func(pb *testing.PB) {
			for pb.Next() {
				// Lookup existing instrument (cache hit)
				_, err := GetParsedInstrument("BTC-25OCT25-106000-C")
				if err != nil {
					b.Fatal(err)
				}
			}
		})
	})
}

// BenchmarkCacheMiss measures the performance of cache misses (parsing + caching)
func BenchmarkCacheMiss(b *testing.B) {
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		// Use unique instrument name to force cache miss
		instrumentName := "BTC-25OCT25-106000-C"
		_, err := parseAndCache(instrumentName)
		if err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkPrePopulateCache measures the performance of cache initialization
func BenchmarkPrePopulateCache(b *testing.B) {
	// Generate 1000 test instruments
	instruments := make([]string, 1000)
	for i := 0; i < 1000; i++ {
		strike := 100000 + i*1000
		instruments[i] = "BTC-25OCT25-" + string(rune(strike)) + "-C"
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		// Clear cache before each iteration
		instrumentCache = sync.Map{}

		if err := PrePopulateCache(instruments); err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkConcurrentReads simulates high-concurrency read scenario
func BenchmarkConcurrentReads(b *testing.B) {
	// Pre-populate cache
	testInstruments := []string{
		"BTC-25OCT25-106000-C",
		"BTC-25OCT25-107000-C",
		"BTC-25OCT25-108000-C",
		"BTC-25OCT25-109000-C",
	}

	if err := PrePopulateCache(testInstruments); err != nil {
		b.Fatal(err)
	}

	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		i := 0
		for pb.Next() {
			// Rotate through instruments to simulate real workload
			instrument := testInstruments[i%len(testInstruments)]
			_, err := GetParsedInstrument(instrument)
			if err != nil {
				b.Fatal(err)
			}
			i++
		}
	})
}
