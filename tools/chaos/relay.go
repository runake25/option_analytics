package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

const deribitWS = "wss://www.deribit.com/ws/api/v2"

// Relay sits between the backend and Deribit (the backend dials it through DERIBIT_WS_URL)
// so the study can reset, silently stall or refuse the stream without touching the backend.
// The backend opens FEED_SHARDS connections, so a relay session is one shard.
type Relay struct {
	Addr string

	mu    sync.Mutex
	ln    net.Listener
	srv   *http.Server
	pairs map[*pair]bool
	hole  bool // new sessions are born holed
	conns atomic.Int64
}

type pair struct {
	down, up *websocket.Conn
	// holed: forward nothing in either direction and never close, like a path that silently
	// drops packets. The backend can only notice through its own read deadline.
	holed atomic.Bool
}

func StartRelay() (*Relay, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	r := &Relay{Addr: ln.Addr().String(), pairs: map[*pair]bool{}}
	r.serve(ln)
	return r, nil
}

func (r *Relay) serve(ln net.Listener) {
	up := websocket.Upgrader{EnableCompression: true, CheckOrigin: func(*http.Request) bool { return true }}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		down, err := up.Upgrade(w, req, nil)
		if err != nil {
			return
		}
		r.mu.Lock()
		holed := r.hole
		r.mu.Unlock()
		p := &pair{down: down}
		p.holed.Store(holed)
		if !holed {
			d := websocket.Dialer{EnableCompression: true, HandshakeTimeout: 10 * time.Second}
			upc, _, err := d.DialContext(context.Background(), deribitWS, nil)
			if err != nil {
				log.Printf("relay: upstream dial: %v", err)
				down.Close()
				return
			}
			p.up = upc
		}
		r.conns.Add(1)
		r.mu.Lock()
		r.pairs[p] = true
		r.mu.Unlock()
		done := make(chan struct{}, 2)
		pump := func(from, to *websocket.Conn) {
			defer func() { done <- struct{}{} }()
			for {
				t, b, err := from.ReadMessage()
				if err != nil {
					return
				}
				if p.holed.Load() || to == nil {
					continue
				}
				to.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if to.WriteMessage(t, b) != nil {
					return
				}
			}
		}
		if p.up != nil {
			go pump(p.up, down)
		} else {
			done <- struct{}{}
		}
		go pump(down, p.up)
		<-done
		down.Close()
		if p.up != nil {
			p.up.Close()
		}
		<-done
		r.mu.Lock()
		delete(r.pairs, p)
		r.mu.Unlock()
	})}
	r.mu.Lock()
	r.ln, r.srv = ln, srv
	r.mu.Unlock()
	go srv.Serve(ln)
}

func (p *pair) reset() {
	p.down.UnderlyingConn().Close()
	if p.up != nil {
		p.up.Close()
	}
}

// Drop closes every live session at the TCP level, as when the exchange or a middlebox
// resets the connection. It returns how many were closed.
func (r *Relay) Drop() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for p := range r.pairs {
		p.reset()
		n++
	}
	return n
}

// DropOne resets a single session (one shard) and leaves the rest alone.
func (r *Relay) DropOne() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	for p := range r.pairs {
		p.reset()
		return 1
	}
	return 0
}

// Sessions is the number of live relay sessions (shards currently connected).
func (r *Relay) Sessions() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.pairs)
}

// Blackhole stops forwarding on every live session, and on every session opened until
// Heal, but leaves the sockets open.
func (r *Relay) Blackhole() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.hole = true
	n := 0
	for p := range r.pairs {
		if p.holed.CompareAndSwap(false, true) {
			n++
		}
	}
	return n
}

// Heal ends a blackhole: holed sessions are reset (as a real path coming back resets the
// stuck TCP flows) and new sessions are relayed normally.
func (r *Relay) Heal() int {
	r.mu.Lock()
	r.hole = false
	r.mu.Unlock()
	return r.Drop()
}

// Refuse stops listening, so new connections get "connection refused", and resets every
// live session. Unrefuse listens again on the same address.
func (r *Relay) Refuse() int {
	r.mu.Lock()
	srv := r.srv
	r.mu.Unlock()
	srv.Close()
	return r.Drop()
}

func (r *Relay) Unrefuse() error {
	var ln net.Listener
	var err error
	for i := 0; i < 50; i++ {
		if ln, err = net.Listen("tcp", r.Addr); err == nil {
			r.serve(ln)
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return err
}

// RESTProxy forwards the backend's REST calls (instrument listing, index price) to Deribit and
// can refuse them. The backend reaches it because the build swaps the REST base URL (see
// buildServer).
type RESTProxy struct {
	addr string
	mu   sync.Mutex
	srv  *http.Server
}

func StartRESTProxy(port int) (*RESTProxy, error) {
	p := &RESTProxy{addr: fmt.Sprintf("127.0.0.1:%d", port)}
	return p, p.Unrefuse()
}

func (p *RESTProxy) Unrefuse() error {
	target, _ := url.Parse("https://www.deribit.com")
	rp := httputil.NewSingleHostReverseProxy(target)
	d := rp.Director
	rp.Director = func(r *http.Request) { d(r); r.Host = target.Host }
	var ln net.Listener
	var err error
	for i := 0; i < 50; i++ {
		if ln, err = net.Listen("tcp", p.addr); err == nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: rp}
	p.mu.Lock()
	p.srv = srv
	p.mu.Unlock()
	go srv.Serve(ln)
	return nil
}

// Refuse closes the listener, so the backend's REST calls fail with "connection refused".
func (p *RESTProxy) Refuse() {
	p.mu.Lock()
	srv := p.srv
	p.mu.Unlock()
	if srv != nil {
		srv.Close()
	}
}
