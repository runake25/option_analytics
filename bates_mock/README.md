# Bates Model Research Module

Standalone numerical-validation module for the Bates (Heston + Merton jumps) option pricer,
priced with the Fourier-Cosine (COS) method.

This is separate from the main Go module on purpose: it holds the research implementation that is
still being validated, while the production server runs a fast Black-Scholes hot path.

## Layout

- `internal/pricing/` — characteristic function, Heston/Bates dynamics, COS pricer, numerical tests
- `internal/fetcher/` — Deribit ticker/portfolio parsing
- `internal/models/` — parameter and portfolio types

## Run the numerical validation suite

```bash
cd bates_mock
go test ./internal/pricing/   # ~34 s of numerical validation (Bates/Heston/COS)
```

The `internal/pricing` suite validates the pricer numerically. The `internal/fetcher`
tests are integration tests that query the live Deribit API and depend on instrument
availability, so they are not part of the validation run.
