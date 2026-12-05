package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Proc is a child process the study starts, signals and restarts.
type Proc struct {
	name string
	argv []string
	env  []string
	log  *os.File

	mu  sync.Mutex
	cmd *exec.Cmd
}

func NewProc(name string, logPath string, env []string, argv ...string) (*Proc, error) {
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &Proc{name: name, argv: argv, env: env, log: f}, nil
}

func (p *Proc) Start() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	cmd := exec.Command(p.argv[0], p.argv[1:]...)
	for _, kv := range os.Environ() {
		if k, _, _ := strings.Cut(kv, "="); k != "REDIS_URL" && k != "TIMESCALEDB_URL" && k != "DERIBIT_WS_URL" {
			cmd.Env = append(cmd.Env, kv)
		}
	}
	cmd.Env = append(cmd.Env, p.env...)
	cmd.Stdout, cmd.Stderr = p.log, p.log
	fmt.Fprintf(p.log, "\n=== %s start %s ===\n", p.name, time.Now().Format(time.RFC3339Nano))
	if err := cmd.Start(); err != nil {
		return err
	}
	p.cmd = cmd
	go cmd.Wait()
	return nil
}

func (p *Proc) Signal(sig syscall.Signal) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.cmd == nil || p.cmd.Process == nil {
		return fmt.Errorf("%s not running", p.name)
	}
	return p.cmd.Process.Signal(sig)
}

// Stop sends sig and waits up to timeout for the process to exit.
func (p *Proc) Stop(sig syscall.Signal, timeout time.Duration) {
	p.mu.Lock()
	cmd := p.cmd
	p.mu.Unlock()
	if cmd == nil || cmd.Process == nil {
		return
	}
	cmd.Process.Signal(sig)
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cmd.Process.Signal(syscall.Signal(0)) != nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	cmd.Process.Kill()
	time.Sleep(100 * time.Millisecond)
}

// Sample is one reading of the backend's own health surfaces.
type Sample struct {
	T         int64 `json:"t"`
	Health    int   `json:"health"` // HTTP status of /health, 0 = no answer
	Ready     int   `json:"ready"`  // HTTP status of /health/ready
	MetricsOK bool  `json:"metrics_ok"`

	FeedConnected bool    `json:"feed_connected"`
	DataAge       float64 `json:"data_age_s"`
	Reconnects    float64 `json:"feed_reconnects"`
	Batches       float64 `json:"batches"`
	LastSeq       float64 `json:"last_seq"`
	Epoch         float64 `json:"epoch"`
	Shards        float64 `json:"shards"`
	Channels      float64 `json:"channels"`
	Priced        float64 `json:"priced"`
	Clients       float64 `json:"clients"`
	Resyncs       float64 `json:"ws_resyncs"`
	Uptime        float64 `json:"uptime_s"`
	HeapMB        float64 `json:"heap_mb"`
	Goroutines    float64 `json:"goroutines"`
}

// Monitor samples /health, /health/ready and /api/metrics once a second.
type Monitor struct {
	base string
	mu   sync.Mutex
	out  []Sample
}

func (m *Monitor) Samples() []Sample {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Sample(nil), m.out...)
}

func (m *Monitor) Run(ctx context.Context) {
	hc := &http.Client{Timeout: 2 * time.Second}
	status := func(path string) int {
		resp, err := hc.Get(m.base + path)
		if err != nil {
			return 0
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		s := Sample{T: now(), Health: status("/health"), Ready: status("/health/ready")}
		if resp, err := hc.Get(m.base + "/api/metrics"); err == nil {
			var d struct {
				Uptime   float64        `json:"uptime_seconds"`
				Runtime  map[string]any `json:"go_runtime"`
				Pipeline struct {
					Feed      map[string]any `json:"feed"`
					Publisher map[string]any `json:"publisher"`
					Clients   float64        `json:"clients"`
					Resyncs   float64        `json:"ws_resyncs"`
				} `json:"pipeline"`
			}
			if json.NewDecoder(resp.Body).Decode(&d) == nil && resp.StatusCode == 200 {
				f, p := d.Pipeline.Feed, d.Pipeline.Publisher
				s.MetricsOK = true
				s.FeedConnected, _ = f["connected"].(bool)
				s.DataAge = num(f["data_age_seconds"])
				s.Reconnects = num(f["reconnects"])
				s.Batches = num(p["batches"])
				s.LastSeq = num(p["last_seq"])
				s.Epoch = num(p["epoch"])
				s.Shards = num(f["shards"])
				s.Channels = num(f["channels"])
				s.Priced = num(f["priced"])
				s.Clients = d.Pipeline.Clients
				s.Resyncs = d.Pipeline.Resyncs
				s.Uptime = d.Uptime
				s.HeapMB = num(d.Runtime["heap_alloc"]) / 1e6
				s.Goroutines = num(d.Runtime["num_goroutine"])
			}
			resp.Body.Close()
		}
		m.mu.Lock()
		m.out = append(m.out, s)
		m.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func num(v any) float64 {
	f, _ := v.(float64)
	return f
}
