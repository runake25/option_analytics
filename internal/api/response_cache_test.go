package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"
)

func TestResponseCache(t *testing.T) {
	cache := NewResponseCache(100 * time.Millisecond)

	// Test cache miss
	data, statusCode, headers, found := cache.Get("test-key")
	require.False(t, found)
	require.Nil(t, data)
	require.Equal(t, 0, statusCode)
	require.Nil(t, headers)

	// Set cache entry
	testData := []byte(`{"test": "data"}`)
	testHeaders := http.Header{"Content-Type": []string{"application/json"}}
	cache.Set("test-key", testData, http.StatusOK, testHeaders)

	// Test cache hit
	data, statusCode, headers, found = cache.Get("test-key")
	require.True(t, found)
	require.Equal(t, testData, data)
	require.Equal(t, http.StatusOK, statusCode)
	require.Equal(t, "application/json", headers.Get("Content-Type"))

	// Test expiration
	time.Sleep(150 * time.Millisecond)
	data, statusCode, headers, found = cache.Get("test-key")
	require.False(t, found)
}

func TestCacheMiddleware(t *testing.T) {
	cache := NewResponseCache(100 * time.Millisecond)
	callCount := 0

	// Create test handler that counts calls
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		callCount++
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(`{"count": ` + string(rune(callCount+'0')) + `}`))
	})

	// Wrap with cache middleware
	cachedHandler := CacheMiddleware(cache)(handler)

	// First request - should call handler
	req1 := httptest.NewRequest("GET", "/api/test?param=1", nil)
	rec1 := httptest.NewRecorder()
	cachedHandler.ServeHTTP(rec1, req1)

	require.Equal(t, http.StatusOK, rec1.Code)
	require.Equal(t, "MISS", rec1.Header().Get("X-Cache"))
	require.Equal(t, 1, callCount)

	// Second request (same URL) - should use cache
	req2 := httptest.NewRequest("GET", "/api/test?param=1", nil)
	rec2 := httptest.NewRecorder()
	cachedHandler.ServeHTTP(rec2, req2)

	require.Equal(t, http.StatusOK, rec2.Code)
	require.Equal(t, "HIT", rec2.Header().Get("X-Cache"))
	require.Equal(t, 1, callCount) // Handler not called again

	// Third request (different URL) - should call handler
	req3 := httptest.NewRequest("GET", "/api/test?param=2", nil)
	rec3 := httptest.NewRecorder()
	cachedHandler.ServeHTTP(rec3, req3)

	require.Equal(t, http.StatusOK, rec3.Code)
	require.Equal(t, "MISS", rec3.Header().Get("X-Cache"))
	require.Equal(t, 2, callCount) // Handler called for new URL

	// POST request - should not cache
	req4 := httptest.NewRequest("POST", "/api/test?param=1", nil)
	rec4 := httptest.NewRecorder()
	cachedHandler.ServeHTTP(rec4, req4)

	require.Equal(t, http.StatusOK, rec4.Code)
	require.Equal(t, "", rec4.Header().Get("X-Cache")) // No cache header
	require.Equal(t, 3, callCount)                     // Handler called
}

// TestCacheMiddlewareAllowsWebSocketUpgrade is a regression test for the /ws
// endpoint returning 500 "response does not implement http.Hijacker".
//
// The middleware is registered globally via router.Use(), so it also wraps /ws.
// It must let the upgrade through untouched. This uses a real httptest.Server
// (not a ResponseRecorder) because only a real connection supports hijacking.
func TestCacheMiddlewareAllowsWebSocketUpgrade(t *testing.T) {
	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			// Upgrade() already wrote an error response.
			return
		}
		defer conn.Close()
		_ = conn.WriteMessage(websocket.TextMessage, []byte("hello"))
	})

	cache := NewResponseCache(100 * time.Millisecond)
	srv := httptest.NewServer(CacheMiddleware(cache)(handler))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	require.NoError(t, err, "WebSocket upgrade must succeed through CacheMiddleware")
	defer conn.Close()
	require.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode)

	// The connection must actually carry frames, not just complete the handshake.
	_, msg, err := conn.ReadMessage()
	require.NoError(t, err)
	require.Equal(t, "hello", string(msg))
}

// TestResponseWriterImplementsHijackerAndFlusher guards the root cause: the
// wrapper must not strip optional interfaces from the ResponseWriter it wraps.
func TestResponseWriterImplementsHijackerAndFlusher(t *testing.T) {
	var w http.ResponseWriter = newResponseWriter(httptest.NewRecorder())

	_, ok := w.(http.Hijacker)
	require.True(t, ok, "responseWriter must implement http.Hijacker or WebSocket upgrades break")

	_, ok = w.(http.Flusher)
	require.True(t, ok, "responseWriter must implement http.Flusher or streaming responses stall")
}

// TestResponseWriterHijackUnsupported verifies we return a descriptive error
// rather than panicking when the underlying writer cannot be hijacked.
func TestResponseWriterHijackUnsupported(t *testing.T) {
	// httptest.ResponseRecorder is not an http.Hijacker.
	rw := newResponseWriter(httptest.NewRecorder())

	conn, buf, err := rw.Hijack()
	require.Error(t, err)
	require.Nil(t, conn)
	require.Nil(t, buf)
	require.Contains(t, err.Error(), "http.Hijacker")
}

// TestCacheMiddlewareDoesNotCacheUpgradeRequests ensures an upgrade request is
// never stored, so a later plain GET to the same path is not served a stale
// handshake response.
func TestCacheMiddlewareDoesNotCacheUpgradeRequests(t *testing.T) {
	cache := NewResponseCache(1 * time.Second)
	callCount := 0

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		callCount++
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("upgrade-path"))
	})
	cachedHandler := CacheMiddleware(cache)(handler)

	req := httptest.NewRequest("GET", "/ws", nil)
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	rec := httptest.NewRecorder()
	cachedHandler.ServeHTTP(rec, req)

	require.Equal(t, 1, callCount)
	require.Equal(t, "", rec.Header().Get("X-Cache"), "upgrade requests must bypass the cache entirely")

	// Nothing should have been stored for this path.
	_, _, _, found := cache.Get("/ws?")
	require.False(t, found, "upgrade responses must never be cached")
}

func BenchmarkCacheHit(b *testing.B) {
	cache := NewResponseCache(1 * time.Second)
	testData := []byte(`{"test": "data"}`)
	testHeaders := http.Header{"Content-Type": []string{"application/json"}}
	cache.Set("test-key", testData, http.StatusOK, testHeaders)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		cache.Get("test-key")
	}
}

func BenchmarkCacheMiss(b *testing.B) {
	cache := NewResponseCache(1 * time.Second)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		cache.Get("non-existent-key")
	}
}
