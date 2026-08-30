package websocket

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"sync"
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
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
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
	ctx         context.Context    // Server context for coordinating shutdown
	cancel      context.CancelFunc // Cancels ctx when Stop() is called
}

// OptionCacheReader interface for reading from Redis
type OptionCacheReader interface {
	GetOptions(ctx context.Context, underlying, optionType string) ([]*types.OptionState, error)
}

// WSClient represents a connected WebSocket client
type WSClient struct {
	conn       *websocket.Conn
	send       chan []byte
	server     *WSServer
	closeOnce  sync.Once
	closedChan chan struct{}
	ctx        context.Context    // Client context, derived from server context
	cancel     context.CancelFunc // Cancels ctx when client disconnects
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
		broadcast:   make(chan []byte, 10000), // Buffered for 26s @ 384 msg/sec
		register:    make(chan *WSClient),
		unregister:  make(chan *WSClient),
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
			s.clientsMu.Unlock()
			log.Printf("[WSServer] Client connected (total: %d)", len(s.clients))

		case client := <-s.unregister:
			s.clientsMu.Lock()
			if _, ok := s.clients[client]; ok {
				delete(s.clients, client)
				// Close the send channel safely using sync.Once
				client.closeOnce.Do(func() {
					close(client.send)
					close(client.closedChan)
				})
			}
			clientCount := len(s.clients)
			s.clientsMu.Unlock()
			log.Printf("[WSServer] Client disconnected (total: %d)", clientCount)

		case message := <-s.broadcast:
			// Snapshot clients under read lock to avoid holding lock during iteration
			s.clientsMu.RLock()
			clients := make([]*WSClient, 0, len(s.clients))
			for client := range s.clients {
				clients = append(clients, client)
			}
			s.clientsMu.RUnlock()

			// Broadcast to all clients without holding any lock
			var slowClients []*WSClient
			for _, client := range clients {
				select {
				case client.send <- message:
					// Successfully sent
				default:
					// Client's send buffer is full, mark for removal
					slowClients = append(slowClients, client)
				}
			}

			// Remove slow clients under write lock
			if len(slowClients) > 0 {
				s.clientsMu.Lock()
				for _, client := range slowClients {
					if _, ok := s.clients[client]; ok {
						delete(s.clients, client)
						// Close channels safely using sync.Once
						client.closeOnce.Do(func() {
							close(client.send)
							close(client.closedChan)
						})
					}
				}
				s.clientsMu.Unlock()
				log.Printf("[WSServer] Removed %d slow clients", len(slowClients))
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
		send:       make(chan []byte, 1000), // Buffered for 2.6s @ 384 msg/sec per client
		server:     s,
		closedChan: make(chan struct{}),
		ctx:        ctx,
		cancel:     cancel,
	}

	// Register client synchronously to avoid race condition
	s.clientsMu.Lock()
	s.clients[client] = true
	clientCount := len(s.clients)
	s.clientsMu.Unlock()
	log.Printf("[WSServer] Client connected (total: %d)", clientCount)

	// Send initial snapshot of all options (now safe since client is registered)
	go s.sendInitialSnapshot(client)

	// Start client goroutines
	go client.writePump()

	// readPump blocks until disconnect, then triggers cleanup
	client.readPump()
}

// sendInitialSnapshot sends current state of all options to newly connected client
func (s *WSServer) sendInitialSnapshot(client *WSClient) {
	// Get all options from Redis (primary source)
	var options []*types.OptionState
	var err error

	if s.optionCache != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		options, err = s.optionCache.GetOptions(ctx, "", "") // Get all options
		if err != nil {
			log.Printf("[WSServer] Failed to get options from Redis: %v", err)
		}
	}

	// Fallback to in-memory store if Redis fails
	if len(options) == 0 {
		log.Println("[WSServer] WARNING: No options available for initial snapshot - client will see empty table!")
		return
	}

	// Create snapshot message
	snapshot := map[string]interface{}{
		"type":    "snapshot",
		"count":   len(options),
		"options": options,
	}

	data, err := sonic.Marshal(snapshot)
	if err != nil {
		log.Printf("[WSServer] Failed to marshal snapshot: %v", err)
		return
	}

	// Snapshot prepared (logging removed for production)

	// Check if client is still registered before sending
	s.clientsMu.RLock()
	_, exists := s.clients[client]
	s.clientsMu.RUnlock()

	if !exists {
		log.Println("[WSServer] Client disconnected before snapshot could be sent")
		return
	}

	// Send to client with timeout, checking if client is closed
	select {
	case client.send <- data:
		log.Printf("[WSServer] ✓ Sent initial snapshot (%d options, %d bytes) to client", len(options), len(data))
	case <-client.closedChan:
		log.Println("[WSServer] Client closed before snapshot could be sent")
	case <-time.After(5 * time.Second):
		log.Println("[WSServer] Timeout sending initial snapshot")
	case <-s.ctx.Done():
		log.Println("[WSServer] Server shutting down, skipping snapshot")
	}
}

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
		// Unregister client (will close channels)
		c.server.unregister <- c
		// Close connection
		c.conn.Close()
	}()

	c.conn.SetReadLimit(maxMessageSize)
	c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		c.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})

	for {
		_, _, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("[WSClient] Unexpected close: %v", err)
			}
			break
		}
		// We don't expect messages from clients, just keep connection alive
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

		case message, ok := <-c.send:
			c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				// Channel closed
				c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}

			w, err := c.conn.NextWriter(websocket.TextMessage)
			if err != nil {
				return
			}
			w.Write(message)

			// Add queued messages to current message
			n := len(c.send)
			for i := 0; i < n; i++ {
				w.Write([]byte{'\n'})
				w.Write(<-c.send)
			}

			if err := w.Close(); err != nil {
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

// PublishOptionUpdate publishes an option update to Redis Pub/Sub
func PublishOptionUpdate(ctx context.Context, redisClient *cache.RedisClient, instrumentName string, option *types.OptionState) error {
	if redisClient == nil {
		return nil // Redis not available, skip
	}

	// Create update message
	update := map[string]interface{}{
		"type":            "update",
		"instrument_name": instrumentName,
		"option":          option,
		"timestamp":       time.Now().Unix(),
	}

	data, err := sonic.Marshal(update)
	if err != nil {
		return fmt.Errorf("failed to marshal option update: %w", err)
	}

	// Publish to Redis
	err = redisClient.GetClient().Publish(ctx, OptionUpdatesChannel, string(data)).Err()
	if err != nil {
		log.Printf("[PublishOptionUpdate] Failed to publish %s: %v", instrumentName, err)
	}
	return err
}
