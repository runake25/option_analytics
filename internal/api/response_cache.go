package api

import (
	"bufio"
	"bytes"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// ResponseCache provides simple in-memory caching for API responses
// OPTIMIZATION: Cache entire JSON responses to eliminate Redis calls
type ResponseCache struct {
	mu      sync.RWMutex
	entries map[string]*cacheEntry
	ttl     time.Duration
}

type cacheEntry struct {
	data       []byte
	statusCode int
	headers    http.Header
	timestamp  time.Time
}

// NewResponseCache creates a new response cache with specified TTL
func NewResponseCache(ttl time.Duration) *ResponseCache {
	cache := &ResponseCache{
		entries: make(map[string]*cacheEntry),
		ttl:     ttl,
	}

	// Start cleanup goroutine
	go cache.cleanup()

	return cache
}

// cleanup removes expired entries every 10 seconds
func (c *ResponseCache) cleanup() {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()

	for range ticker.C {
		c.mu.Lock()
		now := time.Now()
		for key, entry := range c.entries {
			if now.Sub(entry.timestamp) > c.ttl {
				delete(c.entries, key)
			}
		}
		c.mu.Unlock()
	}
}

// Get retrieves a cached response if it exists and is not expired
func (c *ResponseCache) Get(key string) ([]byte, int, http.Header, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()

	entry, exists := c.entries[key]
	if !exists {
		return nil, 0, nil, false
	}

	// Check if expired
	if time.Since(entry.timestamp) > c.ttl {
		return nil, 0, nil, false
	}

	return entry.data, entry.statusCode, entry.headers, true
}

// Set stores a response in the cache
func (c *ResponseCache) Set(key string, data []byte, statusCode int, headers http.Header) {
	c.mu.Lock()
	defer c.mu.Unlock()

	// Clone headers to avoid mutation
	headersCopy := make(http.Header)
	for k, v := range headers {
		headersCopy[k] = v
	}

	c.entries[key] = &cacheEntry{
		data:       data,
		statusCode: statusCode,
		headers:    headersCopy,
		timestamp:  time.Now(),
	}
}

// responseWriter wraps http.ResponseWriter to capture response data
type responseWriter struct {
	http.ResponseWriter
	statusCode int
	body       *bytes.Buffer
}

// Ensure the wrapper keeps the optional interfaces the standard library's
// ResponseWriter provides. Without these, wrapping a request silently strips
// capabilities from the handler underneath — which is what previously broke the
// /ws endpoint with "response does not implement http.Hijacker".
var (
	_ http.Hijacker = (*responseWriter)(nil)
	_ http.Flusher  = (*responseWriter)(nil)
)

func newResponseWriter(w http.ResponseWriter) *responseWriter {
	return &responseWriter{
		ResponseWriter: w,
		statusCode:     http.StatusOK,
		body:           &bytes.Buffer{},
	}
}

func (rw *responseWriter) WriteHeader(statusCode int) {
	rw.statusCode = statusCode
	rw.ResponseWriter.WriteHeader(statusCode)
}

func (rw *responseWriter) Write(data []byte) (int, error) {
	rw.body.Write(data)
	return rw.ResponseWriter.Write(data)
}

// Hijack forwards to the underlying ResponseWriter so protocol upgrades
// (WebSocket) can take over the TCP connection.
func (rw *responseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := rw.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, fmt.Errorf("api: underlying %T does not implement http.Hijacker", rw.ResponseWriter)
	}
	return hijacker.Hijack()
}

// Flush forwards to the underlying ResponseWriter so streaming responses are
// not held up by this wrapper.
func (rw *responseWriter) Flush() {
	if flusher, ok := rw.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// CacheMiddleware creates a middleware that caches responses
func CacheMiddleware(cache *ResponseCache) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// Never intercept protocol upgrades (e.g. the /ws endpoint). These
			// hijack the connection and stream for the lifetime of the client,
			// so they must reach the handler with the original ResponseWriter
			// and must never be buffered or cached.
			if websocket.IsWebSocketUpgrade(r) {
				next.ServeHTTP(w, r)
				return
			}

			// Only cache GET requests
			if r.Method != http.MethodGet {
				next.ServeHTTP(w, r)
				return
			}

			// Build cache key from URL and query params
			cacheKey := r.URL.Path + "?" + r.URL.RawQuery

			// Try to get from cache
			if data, statusCode, headers, found := cache.Get(cacheKey); found {
				// Cache hit! Return cached response
				for k, v := range headers {
					w.Header()[k] = v
				}
				w.Header().Set("X-Cache", "HIT")
				w.WriteHeader(statusCode)
				w.Write(data)
				return
			}

			// Cache miss - capture response.
			// NOTE: X-Cache must be set before the handler runs; once the
			// handler writes the header the response is already on the wire and
			// any later Header().Set is silently dropped.
			w.Header().Set("X-Cache", "MISS")

			rw := newResponseWriter(w)
			next.ServeHTTP(rw, r)

			// Only cache successful responses
			if rw.statusCode == http.StatusOK {
				cache.Set(cacheKey, rw.body.Bytes(), rw.statusCode, rw.Header())
			}
		})
	}
}
