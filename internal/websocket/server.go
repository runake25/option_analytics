package websocket

import (
	"context"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/bytedance/sonic"
	"github.com/gorilla/websocket"

	"crypto-options-analytics/internal/cache"
	"crypto-options-analytics/internal/types"
)

const (
	// Redis Pub/Sub channel for option updates
	OptionUpdatesChannel = "option_updates"

	// WebSocket configuration
	writeWait      = 10 * time.Second
	pongWait       = 60 * time.Second
	pingPeriod     = (pongWait * 9) / 10
	maxMessageSize = 512 * 1024 // 512 KB

	// A client may ask for a fresh snapshot at most this often; a snapshot is
	// the largest message the hub produces, so this bounds the cost of a
	// misbehaving or looping client.
	resyncMinInterval = 2 * time.Second
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
	// permessage-deflate: batches are repetitive JSON and compress ~5-8x. Every
	// message goes out as a PreparedMessage, so it is compressed once for all clients.
	EnableCompression: true,
	CheckOrigin: func(r *http.Request) bool {
		// Allow all origins for development
		// TODO: Restrict in production
		return true
	},
}

// WSServer manages WebSocket connections and Redis Pub/Sub
type WSServer struct {
	redisClient *cache.RedisClient
	optionCache OptionCacheReader // Read from Redis for initial snapshot
	clients     map[*WSClient]bool
	clientsMu   sync.RWMutex
	broadcast   chan []byte
	register    chan *WSClient
	unregister  chan *WSClient
	resyncReq   chan *WSClient     // clients asking the hub for a fresh snapshot
	ctx         context.Context    // Server context for coordinating shutdown
	cancel      context.CancelFunc // Cancels ctx when Stop() is called

	// lastSeq/lastEpoch identify the newest batch the hub has broadcast. They and
	// snapCache are only touched by the run goroutine, which is what serializes
	// snapshots with broadcasts.
	lastSeq   uint64
	lastEpoch int64
	snapCache snapshotCache

	resyncs atomic.Uint64 // snapshots served on client request
}

// snapshotCache holds the prepared snapshot for one batch position so clients
// connecting within the same publish interval share a single marshal and a
// single compression.
type snapshotCache struct {
	seq   uint64
	epoch int64
	msg   *websocket.PreparedMessage
	size  int // uncompressed bytes
	count int
}

// OptionCacheReader interface for reading from Redis
type OptionCacheReader interface {
	GetOptions(ctx context.Context, underlying, optionType string) ([]*types.OptionState, error)
	IndexPrices() map[string]float64
}

// WSClient represents a connected WebSocket client
type WSClient struct {
	conn       *websocket.Conn
	send       chan *websocket.PreparedMessage
	server     *WSServer
	closeOnce  sync.Once
	closedChan chan struct{}
	ctx        context.Context    // Client context, derived from server context
	cancel     context.CancelFunc // Cancels ctx when client disconnects

	// droppedMessages counts messages discarded because the client could not keep
	// up. Dropping the oldest message keeps the queue bounded and the client live.
	droppedMessages uint64
}

// enqueue queues a message for this client without ever blocking the caller.
//
// Market data is state based: the newest message supersedes older ones, so when
// the bounded queue is full the OLDEST message is evicted instead of disconnecting
// the client ("Removed N slow clients"). This keeps slow browsers connected while
// guaranteeing the hub never blocks on a single slow consumer.
//
// The send channel is never closed, so a concurrent unregister cannot make this
// panic with "send on closed channel"; closedChan is the sole shutdown signal.
func (c *WSClient) enqueue(data *websocket.PreparedMessage) bool {
	select {
	case <-c.closedChan:
		return false
	default:
	}

	select {
	case c.send <- data:
		return true
	default:
	}

	// Queue full - drop the oldest queued message to make room for the fresh one.
	select {
	case <-c.send:
	default:
	}

	select {
	case c.send <- data:
		dropped := atomic.AddUint64(&c.droppedMessages, 1)
		// Rate limit the log so a persistently slow client cannot spam the output.
		if dropped == 1 || dropped%500 == 0 {
			log.Printf("[WSClient] Send queue full, dropped %d oldest message(s) (client stays connected)", dropped)
		}
		return true
	default:
		return false
	}
}

// NewWSServer creates a new WebSocket server
// The server context (s.ctx) is initialized here and used for:
// - Coordinating server shutdown via Stop()
// - Deriving client contexts so they observe server cancellation
// - Cancelling Redis pub/sub subscription
func NewWSServer(redisClient *cache.RedisClient) *WSServer {
	ctx, cancel := context.WithCancel(context.Background())

	return &WSServer{
		redisClient: redisClient,
		clients:     make(map[*WSClient]bool),
		broadcast:   make(chan []byte, 64),
		register:    make(chan *WSClient),
		unregister:  make(chan *WSClient),
		resyncReq:   make(chan *WSClient, 16),
		ctx:         ctx,
		cancel:      cancel,
	}
}

// SetOptionCache sets the Redis option cache for reading initial snapshots
func (s *WSServer) SetOptionCache(cache OptionCacheReader) {
	s.optionCache = cache
}

// Start starts the WebSocket server hub
func (s *WSServer) Start() {
	go s.run()
	go s.subscribeToRedis()
}

// Stop stops the WebSocket server and all connected clients
// Cancels s.ctx which propagates to:
// - All client contexts (derived from s.ctx)
// - Redis pub/sub subscription
// - Server run loop
func (s *WSServer) Stop() {
	s.cancel()
}

// run handles client registration/unregistration and broadcasting
func (s *WSServer) run() {
	for {
		select {
		case <-s.ctx.Done():
			return

		case client := <-s.register:
			s.clientsMu.Lock()
			s.clients[client] = true
			clientCount := len(s.clients)
			s.clientsMu.Unlock()
			log.Printf("[WSServer] Client connected (total: %d)", clientCount)
			// Registering and snapshotting in the same hub step means no batch can
			// reach this client's queue ahead of its snapshot.
			s.sendSnapshot(client)

		case client := <-s.resyncReq:
			if s.sendSnapshot(client) {
				s.resyncs.Add(1)
			}

		case client := <-s.unregister:
			s.clientsMu.Lock()
			if _, ok := s.clients[client]; ok {
				delete(s.clients, client)
				// Signal shutdown. Never close client.send: producers may still be
				// enqueueing, and sending on a closed channel panics.
				client.closeOnce.Do(func() {
					close(client.closedChan)
				})
				client.cancel()
			}
			clientCount := len(s.clients)
			s.clientsMu.Unlock()
			log.Printf("[WSServer] Client disconnected (total: %d)", clientCount)

		case message := <-s.broadcast:
			s.trackPosition(message)
			// Frame and compress the batch once; every client queues the same value.
			prepared, err := websocket.NewPreparedMessage(websocket.TextMessage, message)
			if err != nil {
				log.Printf("[WSServer] Failed to prepare broadcast: %v", err)
				continue
			}
			// Snapshot clients under read lock to avoid holding lock during iteration
			s.clientsMu.RLock()
			clients := make([]*WSClient, 0, len(s.clients))
			for client := range s.clients {
				clients = append(clients, client)
			}
			s.clientsMu.RUnlock()

			// Broadcast without holding any lock. enqueue never blocks: when a
			// client's queue is full the oldest message is dropped, so one slow
			// browser can neither stall the hub nor lose its connection.
			for _, client := range clients {
				client.enqueue(prepared)
			}
		}
	}
}

// subscribeToRedis subscribes to Redis Pub/Sub and forwards messages to WebSocket clients
// Automatically reconnects with exponential backoff on failures
func (s *WSServer) subscribeToRedis() {
	if s.redisClient == nil {
		log.Println("[WSServer] Redis not available, Pub/Sub disabled")
		return
	}

	const (
		initialDelay = 1 * time.Second
		maxDelay     = 30 * time.Second
	)

	delay := initialDelay
	attempt := 0

	for {
		attempt++
		log.Printf("[WSServer] Redis Pub/Sub connection attempt %d...", attempt)

		// Try to subscribe
		pubsub := s.redisClient.GetClient().Subscribe(s.ctx, OptionUpdatesChannel)

		// Wait for confirmation
		_, err := pubsub.Receive(s.ctx)
		if err != nil {
			pubsub.Close()
			log.Printf("[WSServer] Failed to subscribe to Redis (attempt %d): %v", attempt, err)

			// Check if context cancelled (server shutting down)
			select {
			case <-s.ctx.Done():
				return
			default:
			}

			// Wait with exponential backoff before retry
			log.Printf("[WSServer] Retrying Redis subscription in %v...", delay)
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(delay):
			}

			// Increase delay for next attempt
			delay *= 2
			if delay > maxDelay {
				delay = maxDelay
			}
			continue
		}

		// Successfully subscribed
		log.Printf("[WSServer] Successfully subscribed to Redis channel: %s", OptionUpdatesChannel)
		delay = initialDelay // Reset delay on success
		attempt = 0

		// Listen for messages
		ch := pubsub.Channel()
		disconnected := false
		messageCount := 0

		for !disconnected {
			select {
			case <-s.ctx.Done():
				pubsub.Close()
				return

			case msg := <-ch:
				if msg == nil {
					// Channel closed, need to reconnect
					log.Println("[WSServer] Redis Pub/Sub channel closed, reconnecting...")
					disconnected = true
					break
				}

				// Count messages (logging removed for production)
				messageCount++

				// Forward message to all connected WebSocket clients (non-blocking)
				select {
				case s.broadcast <- []byte(msg.Payload):
					// Message sent
				default:
					// Broadcast channel full, drop message
					log.Println("[WSServer] Broadcast channel full, dropping Redis message")
				}
			}
		}

		pubsub.Close()
		log.Println("[WSServer] Reconnecting to Redis Pub/Sub...")
	}
}

// HandleWebSocket handles WebSocket upgrade requests
func (s *WSServer) HandleWebSocket(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("[WSServer] WebSocket upgrade failed: %v", err)
		return
	}

	// Create context for coordinating goroutine shutdown
	// Derive from server context so client observes server cancellation
	ctx, cancel := context.WithCancel(s.ctx)

	client := &WSClient{
		conn:       conn,
		send:       make(chan *websocket.PreparedMessage, 512), // ~13s of batches at the 25ms floor
		server:     s,
		closedChan: make(chan struct{}),
		ctx:        ctx,
		cancel:     cancel,
	}

	go client.writePump()

	// The hub registers the client and queues its snapshot atomically.
	select {
	case s.register <- client:
	case <-s.ctx.Done():
		cancel()
		conn.Close()
		return
	}

	// readPump blocks until disconnect, then triggers cleanup
	client.readPump()
}

// trackPosition records the seq/epoch of a broadcast batch. Only those two
// fields are decoded; anything that is not a batch carrying a seq is ignored.
func (s *WSServer) trackPosition(message []byte) {
	var h struct {
		Type  string `json:"type"`
		Seq   uint64 `json:"seq"`
		Epoch int64  `json:"epoch"`
	}
	if err := sonic.Unmarshal(message, &h); err != nil || h.Type != "batch" || h.Seq == 0 {
		return
	}
	s.lastSeq, s.lastEpoch = h.Seq, h.Epoch
}

// buildSnapshot returns the prepared snapshot for the current batch position
// (ok is false when there is nothing to send). It runs on the hub goroutine.
//
// The store is always at or ahead of the last broadcast batch, so the snapshot
// reflects at least everything up to lastSeq and every batch queued after it
// has a higher seq: the client can apply the snapshot and then those batches.
func (s *WSServer) buildSnapshot() (snap snapshotCache, ok bool) {
	if s.lastSeq > 0 && s.snapCache.seq == s.lastSeq && s.snapCache.epoch == s.lastEpoch && s.snapCache.msg != nil {
		return s.snapCache, true
	}

	var options []*types.OptionState
	if s.optionCache != nil {
		ctx, cancel := context.WithTimeout(s.ctx, 2*time.Second)
		defer cancel()
		var err error
		options, err = s.optionCache.GetOptions(ctx, "", "") // Get all options
		if err != nil {
			log.Printf("[WSServer] Failed to get options from Redis: %v", err)
		}
	}
	if len(options) == 0 {
		log.Println("[WSServer] WARNING: No options available for snapshot - client will see empty table!")
		return snapshotCache{}, false
	}

	data, err := sonic.Marshal(map[string]interface{}{
		"type":    "snapshot",
		"ts":      time.Now().UnixMilli(),
		"seq":     s.lastSeq,
		"epoch":   s.lastEpoch,
		"count":   len(options),
		"options": types.ToWirePtrs(options),
		"index":   s.optionCache.IndexPrices(),
	})
	if err != nil {
		log.Printf("[WSServer] Failed to marshal snapshot: %v", err)
		return snapshotCache{}, false
	}
	msg, err := websocket.NewPreparedMessage(websocket.TextMessage, data)
	if err != nil {
		log.Printf("[WSServer] Failed to prepare snapshot: %v", err)
		return snapshotCache{}, false
	}
	snap = snapshotCache{seq: s.lastSeq, epoch: s.lastEpoch, msg: msg, size: len(data), count: len(options)}
	// Before the first batch there is no position to key on, and the store is
	// still filling, so don't reuse that snapshot.
	if s.lastSeq > 0 {
		s.snapCache = snap
	}
	return snap, true
}

// sendSnapshot queues a snapshot for one client and reports whether it was
// queued. Called from the hub goroutine only (initial connect and resync).
func (s *WSServer) sendSnapshot(client *WSClient) bool {
	s.clientsMu.RLock()
	_, exists := s.clients[client]
	s.clientsMu.RUnlock()
	if !exists {
		log.Println("[WSServer] Client disconnected before snapshot could be sent")
		return false
	}

	snap, ok := s.buildSnapshot()
	if !ok {
		return false
	}

	// enqueue is non-blocking and evicts the oldest queued message when needed,
	// so this only fails if the client has already gone away.
	if !client.enqueue(snap.msg) {
		log.Println("[WSServer] Client closed before snapshot could be sent")
		return false
	}
	log.Printf("[WSServer] Queued snapshot (%d options, %d bytes, seq %d) for client", snap.count, snap.size, s.lastSeq)
	return true
}

// Resyncs returns how many client-requested snapshots the hub has served.
func (s *WSServer) Resyncs() uint64 { return s.resyncs.Load() }

// GetClientCount returns the number of connected clients
func (s *WSServer) GetClientCount() int {
	s.clientsMu.RLock()
	defer s.clientsMu.RUnlock()
	return len(s.clients)
}

// readPump reads messages from the WebSocket connection
func (c *WSClient) readPump() {
	defer func() {
		// Cancel context to signal writePump to stop
		c.cancel()
		// Unregister client, but never block forever if the whole server is
		// shutting down (the hub goroutine has already exited).
		select {
		case c.server.unregister <- c:
		case <-c.server.ctx.Done():
		}
		// Close connection
		c.conn.Close()
	}()

	c.conn.SetReadLimit(maxMessageSize)
	c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		c.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})

	var lastResync time.Time
	for {
		msgType, data, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("[WSClient] Unexpected close: %v", err)
			}
			break
		}
		// The only client message is a resync request; everything else is ignored.
		if msgType != websocket.TextMessage {
			continue
		}
		var req struct {
			Type string `json:"type"`
		}
		if sonic.Unmarshal(data, &req) != nil || req.Type != "resync" {
			continue
		}
		if !lastResync.IsZero() && time.Since(lastResync) < resyncMinInterval {
			continue
		}
		lastResync = time.Now()
		select {
		case c.server.resyncReq <- c:
		case <-c.ctx.Done():
		case <-c.server.ctx.Done():
		}
	}
}

// writePump writes messages to the WebSocket connection
func (c *WSClient) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		c.conn.Close()
	}()

	for {
		select {
		case <-c.ctx.Done():
			// Context cancelled, client disconnecting
			return

		case message := <-c.send:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WritePreparedMessage(message); err != nil {
				return
			}

		case <-ticker.C:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

// Broadcast hands a message to every connected client without going through
// Redis. Used when Redis is not configured or a publish fails.
func (s *WSServer) Broadcast(message []byte) {
	select {
	case s.broadcast <- message:
	case <-s.ctx.Done():
	default:
		log.Println("[WSServer] Broadcast channel full, dropping local message")
	}
}
