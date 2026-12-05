// Command chaos runs one controlled failure-injection study against the real backend binary
// and the real-time pipeline (Deribit ticker + quote streams over FEED_SHARDS connections).
//
// It builds the backend, puts a relay between it and Deribit, connects a fleet of clients that
// follow the browser's reconnect, sequence and resync rules, then injects one failure at a
// time, each with a steady-state window before and a recovery window after:
//
//	reset         the relay closes every upstream connection once
//	stall         the relay keeps sockets open and forwards nothing for 30 s
//	blackout      the relay refuses new connections and closes existing ones for 60 s
//	shard         only one of the upstream connections is closed
//	restart       backend SIGTERM, new process at once, clients connected
//	stuck         one client stops reading for 60 s while the others run
//	cold-blackout the backend starts while Deribit (REST and WebSocket) is refused (60 s)
//
// Usage: go run ./tools/chaos -n 50 -out out/
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"

	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Mark struct {
	Name   string `json:"name"`
	Before int64  `json:"before"` // start of the steady-state window
	Start  int64  `json:"start"`  // fault injected
	Clear  int64  `json:"clear"`  // fault removed (or the backend answered again)
	End    int64  `json:"end"`    // end of the recovery window
	Note   string `json:"note"`
}

type ProbeResult struct {
	T     int64  `json:"t"`
	Epoch int64  `json:"epoch"`
	Seq   uint64 `json:"seq"`
	Hash  uint64 `json:"hash"`
}

func main() {
	serverBin := flag.String("server", "", "backend binary; built from ./cmd/server into -out when empty")
	n := flag.Int("n", 50, "healthy clients")
	out := flag.String("out", "out", "output directory")
	warm := flag.Duration("warm", 20*time.Second, "warm-up after the backend is ready, before the first steady window")
	steady := flag.Duration("steady", 20*time.Second, "steady-state window before each fault")
	recoverFor := flag.Duration("recover", 30*time.Second, "recovery window after each fault clears")
	only := flag.String("only", "reset,stall,blackout,shard,restart,stuck,cold-blackout", "scenarios, in order")
	cpus := flag.String("cpus", "0,1,2,3", "cores the backend is pinned to")
	port := flag.Int("port", 18090, "backend HTTP port (patched in at build time; the source hardcodes :8080)")
	flag.Parse()

	must(os.MkdirAll(*out, 0o755))
	host, _ := os.Hostname()
	logf := log.Printf

	bin := *serverBin
	listen := fmt.Sprintf(":%d", *port)
	if bin == "" {
		var err error
		bin, listen, err = buildServer(*out, *port)
		must(err)
	}
	logf("backend binary %s, listening on %s", bin, listen)

	relay, err := StartRelay()
	must(err)
	rest, err := StartRESTProxy(*port + 1)
	must(err)
	env := []string{
		"ENV=production", "LOG_LEVEL=WARN",
		"CURRENCIES=BTC,ETH", "EXPIRY_MONTHS=6", "MAX_STRIKE_DISTANCE=0.4",
		"FEED_SHARDS=4",
		"DERIBIT_WS_URL=ws://" + relay.Addr + "/ws/api/v2",
		"CHAOS_LISTEN=" + listen,
	}
	runs := 0
	newBackend := func() *Proc {
		runs++
		p, err := NewProc("backend", filepath.Join(*out, "backend.log"), env, "taskset", "-c", *cpus, bin)
		must(err)
		return p
	}
	backend := newBackend()
	base := fmt.Sprintf("http://127.0.0.1:%d", *port)
	wsURL := fmt.Sprintf("ws://127.0.0.1:%d/ws", *port)
	must(backend.Start())
	defer func() { backend.Stop(syscall.SIGTERM, 10*time.Second) }()
	startedAt := time.Now()
	must(waitHTTP(base+"/health/ready", 200, 120*time.Second))
	logf("backend ready after %s", time.Since(startedAt).Round(100*time.Millisecond))
	coldReady := time.Since(startedAt)

	ctx, cancel := context.WithCancel(context.Background())
	mon := &Monitor{base: base}
	go mon.Run(ctx)

	clients := make([]*Client, *n)
	var wg sync.WaitGroup
	for i := range clients {
		clients[i] = NewClient(i, wsURL, base)
		wg.Add(1)
		go func(c *Client) { defer wg.Done(); c.Run(ctx) }(clients[i])
		time.Sleep(20 * time.Millisecond)
	}

	var probesMu sync.Mutex
	var probes []ProbeResult
	go func() {
		t := time.NewTicker(15 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if e, s, h, ok := Probe(ctx, wsURL); ok {
					probesMu.Lock()
					probes = append(probes, ProbeResult{T: now(), Epoch: e, Seq: s, Hash: h})
					probesMu.Unlock()
				}
			}
		}
	}()

	logf("warming up %s with %d clients", *warm, *n)
	time.Sleep(*warm)

	var marks []Mark
	var stuck *Client
	var stuckCancel context.CancelFunc
	// settle waits until the backend has been ready for 5 s in a row, so every steady
	// window starts from a recovered system.
	settle := func() {
		ok := 0
		for i := 0; i < 90 && ok < 5; i++ {
			if code, _ := getStatus(base + "/health/ready"); code == 200 {
				ok++
			} else {
				ok = 0
			}
			time.Sleep(time.Second)
		}
	}
	for _, sc := range strings.Split(*only, ",") {
		logf("scenario %s: steady window", sc)
		settle()
		m := Mark{Name: sc, Before: now()}
		time.Sleep(*steady)
		m.Start = now()
		switch sc {
		case "reset":
			k := relay.Drop()
			m.Clear = now()
			m.Note = fmt.Sprintf("relay closed %d upstream connections at the TCP level", k)
		case "stall":
			k := relay.Blackhole()
			time.Sleep(30 * time.Second)
			relay.Heal()
			m.Clear = now()
			m.Note = fmt.Sprintf("relay forwarded nothing in either direction on %d open connections (and on every connection opened meanwhile) for 30 s; at the end it reset them", k)
		case "blackout":
			k := relay.Refuse()
			time.Sleep(60 * time.Second)
			must(relay.Unrefuse())
			m.Clear = now()
			m.Note = fmt.Sprintf("relay reset %d connections and refused new ones for 60 s", k)
		case "shard":
			k := relay.DropOne()
			m.Clear = now()
			m.Note = fmt.Sprintf("relay reset %d of the upstream connections", k)
		case "restart":
			backend.Stop(syscall.SIGTERM, 15*time.Second)
			stopped := now()
			backend = newBackend()
			must(backend.Start())
			_ = waitHTTP(base+"/health", 200, 90*time.Second)
			m.Clear = now()
			m.Note = fmt.Sprintf("SIGTERM, process gone after %d ms, new process started at once; clear = /health answers", stopped-m.Start)
		case "stuck":
			var sctx context.Context
			sctx, stuckCancel = context.WithCancel(ctx)
			stuck = NewClient(*n, wsURL, base)
			wg.Add(1)
			go func() { defer wg.Done(); stuck.Run(sctx) }()
			time.Sleep(5 * time.Second)
			m.Start = now() // the fault starts when the stuck client stops reading
			stuck.Pause()
			time.Sleep(60 * time.Second)
			m.Clear = now()
			stuck.Resume()
			m.Note = "one extra client stops reading (and answering pings) for 60 s, then resumes"
		case "cold-blackout":
			backend.Stop(syscall.SIGTERM, 15*time.Second)
			relay.Refuse()
			rest.Refuse()
			backend = newBackend()
			must(backend.Start())
			time.Sleep(60 * time.Second)
			must(relay.Unrefuse())
			must(rest.Unrefuse())
			m.Clear = now()
			m.Note = "backend SIGTERM; new process started with Deribit REST and WebSocket both refused; both healed 60 s later"
		default:
			log.Fatalf("unknown scenario %q", sc)
		}
		logf("scenario %s: fault done, recovery window", sc)
		time.Sleep(*recoverFor)
		m.End = now()
		if sc == "stuck" && stuckCancel != nil {
			stuckCancel()
		}
		marks = append(marks, m)
	}

	cancel()
	wg.Wait()

	raw := map[string]any{
		"host": host, "date": time.Now().UTC().Format(time.RFC3339), "clients": *n,
		"marks": marks, "probes": probes, "samples": mon.Samples(),
	}
	evs := map[string][]Event{}
	all := clients
	if stuck != nil {
		all = append(all, stuck)
	}
	for _, c := range all {
		evs[fmt.Sprint(c.ID)] = c.Events()
	}
	raw["events"] = evs
	writeJSON(filepath.Join(*out, "raw.json"), raw)

	res := Analyse(marks, clients, stuck, probes, mon.Samples())
	res["host"] = hostInfo(*cpus)
	res["date"] = time.Now().UTC().Format("2006-01-02")
	res["cold_start_to_ready_ms"] = coldReady.Milliseconds()
	writeJSON(filepath.Join(*out, "results.json"), res)
	logf("wrote %s", filepath.Join(*out, "results.json"))
}

// buildServer builds ./cmd/server into out/server. The source binds a fixed ":8080", which
// another process on this host holds, so the build swaps that one literal for the
// CHAOS_LISTEN environment variable through a build overlay. The repository is not changed.
func buildServer(out string, port int) (bin, listen string, err error) {
	restLit := `"https://www.deribit.com/api/v2"`
	restPatched := ""
	src, err := os.ReadFile("cmd/server/main.go")
	if err != nil {
		return "", "", err
	}
	const lit = `Addr: ":8080"`
	args := []string{"build", "-o", filepath.Join(out, "server")}
	listen = ":8080"
	if strings.Contains(string(src), lit) {
		patched := filepath.Join(out, "main_patched.go")
		if err := os.WriteFile(patched, []byte(strings.Replace(string(src), lit, `Addr: os.Getenv("CHAOS_LISTEN")`, 1)), 0o644); err != nil {
			return "", "", err
		}
		abs, _ := filepath.Abs("cmd/server/main.go")
		pabs, _ := filepath.Abs(patched)
		replace := map[string]string{abs: pabs}
		if rsrc, rerr := os.ReadFile("internal/deribit/instruments.go"); rerr == nil && strings.Contains(string(rsrc), restLit) {
			restPatched = filepath.Join(out, "instruments_patched.go")
			must(os.WriteFile(restPatched, []byte(strings.Replace(string(rsrc), restLit, fmt.Sprintf(`"http://127.0.0.1:%d/api/v2"`, port+1), 1)), 0o644))
			rabs, _ := filepath.Abs("internal/deribit/instruments.go")
			rpabs, _ := filepath.Abs(restPatched)
			replace[rabs] = rpabs
		}
		ov, _ := json.Marshal(map[string]any{"Replace": replace})
		ovPath := filepath.Join(out, "overlay.json")
		if err := os.WriteFile(ovPath, ov, 0o644); err != nil {
			return "", "", err
		}
		args = append(args, "-overlay", ovPath)
		listen = fmt.Sprintf(":%d", port)
	} else {
		log.Printf("warning: cmd/server/main.go no longer has the :8080 literal; the backend will bind :8080")
	}
	cmd := exec.Command("go", append(args, "./cmd/server")...)
	cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
	if err := cmd.Run(); err != nil {
		return "", "", err
	}
	abs, _ := filepath.Abs(filepath.Join(out, "server"))
	return abs, listen, nil
}

func hostInfo(cpus string) map[string]any {
	model := ""
	if b, err := os.ReadFile("/proc/cpuinfo"); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(l, "model name") {
				model = strings.TrimSpace(strings.SplitN(l, ":", 2)[1])
				break
			}
		}
	}
	kernel, _ := os.ReadFile("/proc/sys/kernel/osrelease")
	return map[string]any{"cpu": model, "kernel": strings.TrimSpace(string(kernel)), "backend_cores": cpus}
}

func getStatus(url string) (int, error) {
	hc := &http.Client{Timeout: time.Second}
	r, err := hc.Get(url)
	if err != nil {
		return 0, err
	}
	r.Body.Close()
	return r.StatusCode, nil
}

func waitHTTP(url string, code int, d time.Duration) error {
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if c, err := getStatus(url); err == nil && c == code {
			return nil
		}
		time.Sleep(25 * time.Millisecond)
	}
	return fmt.Errorf("%s did not return %d within %s", url, code, d)
}

func writeJSON(path string, v any) {
	f, err := os.Create(path)
	must(err)
	defer f.Close()
	enc := json.NewEncoder(f)
	enc.SetIndent("", " ")
	must(enc.Encode(v))
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
