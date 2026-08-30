import { createContext, useContext, useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import type { OptionData } from '../types';

const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:8080/ws';
const INITIAL_RECONNECT_DELAY = 1000;
const MAX_RECONNECT_DELAY = 30000;
// Backend handles heartbeat (sends ping every 54s, expects pong within 60s)
// Browser automatically responds to ping with pong - no manual heartbeat needed
const THROTTLE_MS = 100;
const CLEANUP_INTERVAL_MS = 20000;
const MAX_OPTIONS = 1000;
const EXPIRATION_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours

interface WebSocketMessage {
  type: 'snapshot' | 'update' | 'pong' | 'index_price';
  instrument_name?: string;
  option?: OptionData;
  options?: OptionData[];
  count?: number;
  timestamp?: number;
  index_name?: string;
  price?: number;
}

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

interface IndexPrices {
  BTC: number;
  ETH: number;
}

interface WebSocketContextValue {
  options: OptionData[];
  indexPrices: IndexPrices;
  status: ConnectionStatus;
  error: string | null;
  reconnectAttempts: number;
  connect: () => void;
  disconnect: () => void;
}

const WebSocketContext = createContext<WebSocketContextValue | null>(null);

export function useWebSocketContext() {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useWebSocketContext must be used within WebSocketProvider');
  }
  return context;
}

interface WebSocketProviderProps {
  children: ReactNode;
  autoConnect?: boolean;
}

export function WebSocketProvider({ children, autoConnect = true }: WebSocketProviderProps) {
  const [optionsData, setOptionsData] = useState<OptionData[]>([]);
  const [indexPrices, setIndexPrices] = useState<IndexPrices>({ BTC: 0, ETH: 0 });
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [error, setError] = useState<string | null>(null);
  const [reconnectAttempts, setReconnectAttempts] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<number | null>(null);
  const heartbeatIntervalRef = useRef<number | null>(null);
  const cleanupIntervalRef = useRef<number | null>(null);
  const optionsMapRef = useRef<Map<string, OptionData>>(new Map());
  const reconnectDelayRef = useRef<number>(INITIAL_RECONNECT_DELAY);
  const reconnectAttemptsRef = useRef<number>(0);
  const isConnectingRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);

  const lastUpdateRef = useRef<number>(0);
  const pendingUpdateRef = useRef<boolean>(false);
  const throttleTimeoutRef = useRef<number | null>(null);
  const pendingUpdatesRef = useRef<Set<string>>(new Set());
  const lastCleanupRef = useRef<number>(Date.now());

  // Backend sends WebSocket PING frames, browser automatically responds with PONG
  // No manual heartbeat needed - this is handled at the protocol level
  const stopHeartbeat = useCallback(() => {
    // Kept for compatibility, but no-op since we don't manually send pings
    if (heartbeatIntervalRef.current) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
  }, []);

  const cleanupExpiredOptions = useCallback(() => {
    const now = Date.now();
    const expirationThreshold = now - EXPIRATION_THRESHOLD_MS;
    let removedCount = 0;
    const initialSize = optionsMapRef.current.size;

    // Remove expired options
    for (const [key, option] of optionsMapRef.current.entries()) {
      const expirationTime = new Date(option.expiration).getTime();
      if (expirationTime < expirationThreshold) {
        optionsMapRef.current.delete(key);
        removedCount++;
      }
    }

    // If still too large, remove oldest
    if (optionsMapRef.current.size > MAX_OPTIONS) {
      const sortedByTimestamp = Array.from(optionsMapRef.current.entries())
        .sort((a, b) => new Date(a[1].timestamp).getTime() - new Date(b[1].timestamp).getTime());

      const toRemove = optionsMapRef.current.size - MAX_OPTIONS;
      for (let i = 0; i < toRemove; i++) {
        optionsMapRef.current.delete(sortedByTimestamp[i][0]);
        removedCount++;
      }
    }

    if (removedCount > 0 && isMountedRef.current) {
      console.log(`[WebSocket] Cleaned up ${removedCount} options (${initialSize} → ${optionsMapRef.current.size})`);
      setOptionsData(Array.from(optionsMapRef.current.values()));
    }

    lastCleanupRef.current = now;
  }, []);

  const connect = useCallback(() => {
    if (isConnectingRef.current || wsRef.current?.readyState === WebSocket.OPEN) {
      return;
    }

    isConnectingRef.current = true;

    // Cleanup existing connection
    if (wsRef.current) {
      wsRef.current.onopen = null;
      wsRef.current.onmessage = null;
      wsRef.current.onerror = null;
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }

    stopHeartbeat();

    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }

    // Attempt to reuse pre-connected socket with atomic claim
    const preConnectState = (window as any).__WS_PRECONNECT_STATE__;
    let ws: WebSocket;

    if (preConnectState && preConnectState.socket && !preConnectState.isClaimed) {
      // Atomic claim: mark as claimed immediately to prevent double-use
      preConnectState.isClaimed = true;
      
      const preWs = preConnectState.socket;
      
      // Only reuse if OPEN (not CONNECTING - avoid race condition)
      if (preWs.readyState === WebSocket.OPEN && preConnectState.isReady) {
        console.log('[WebSocket] Claiming pre-connected socket (OPEN)');
        ws = preWs;
        wsRef.current = ws;
        
        // Already connected, skip to connected state
        setStatus('connected');
        setError(null);
        reconnectAttemptsRef.current = 0;
        reconnectDelayRef.current = INITIAL_RECONNECT_DELAY;
        setReconnectAttempts(0);
        isConnectingRef.current = false;
      } else {
        // Socket not ready or in bad state, create new one
        console.log('[WebSocket] Pre-connect not ready (state:', preWs.readyState, '), creating new connection');
        preWs.close(); // Clean up
        preConnectState.socket = null;
        
        setStatus('connecting');
        setError(null);
        
        try {
          ws = new WebSocket(WS_URL);
          wsRef.current = ws;
        } catch (err) {
          console.error('[WebSocket] Failed to create connection:', err);
          setStatus('error');
          setError(err instanceof Error ? err.message : 'Failed to create WebSocket');
          isConnectingRef.current = false;
          return;
        }
      }
    } else {
      console.log('[WebSocket] Connecting to', WS_URL, `(attempt ${reconnectAttemptsRef.current + 1})`);
      setStatus('connecting');
      setError(null);

      try {
        ws = new WebSocket(WS_URL);
        wsRef.current = ws;
      } catch (err) {
        console.error('[WebSocket] Failed to create connection:', err);
        setStatus('error');
        setError(err instanceof Error ? err.message : 'Failed to create WebSocket');
        isConnectingRef.current = false;
        return;
      }
    }

    // Setup event handlers
    ws.onopen = () => {
      console.log('[WebSocket] Connected');
      setStatus('connected');
      setError(null);
      reconnectAttemptsRef.current = 0;
      reconnectDelayRef.current = INITIAL_RECONNECT_DELAY;
      setReconnectAttempts(0);
      isConnectingRef.current = false;
    };

    ws.onmessage = (event) => {
      if (!isMountedRef.current) return;

      try {
        const messages = event.data.split('\n').filter((line: string) => line.trim());
        let hasUpdates = false;

        const now = Date.now();
        if (now - lastCleanupRef.current > CLEANUP_INTERVAL_MS) {
          cleanupExpiredOptions();
        }

        messages.forEach((messageStr: string) => {
          try {
            const message: WebSocketMessage = JSON.parse(messageStr);

            if (message.type === 'snapshot' && message.options && isMountedRef.current) {
              optionsMapRef.current.clear();
              pendingUpdatesRef.current.clear();

              const now = Date.now();
              message.options.forEach((option) => {
                const expirationTime = new Date(option.expiration).getTime();
                if (expirationTime > now - EXPIRATION_THRESHOLD_MS) {
                  optionsMapRef.current.set(option.instrument_name, option);
                }
              });

              hasUpdates = true;
              lastUpdateRef.current = now;
              pendingUpdateRef.current = false;
              setOptionsData(Array.from(optionsMapRef.current.values()));
            } else if (message.type === 'update' && message.option && message.instrument_name) {
              const expirationTime = new Date(message.option.expiration).getTime();
              const now = Date.now();

              if (expirationTime > now - EXPIRATION_THRESHOLD_MS) {
                optionsMapRef.current.set(message.instrument_name, message.option);
                pendingUpdatesRef.current.add(message.instrument_name);
                hasUpdates = true;
              } else {
                optionsMapRef.current.delete(message.instrument_name);
              }
            } else if (message.type === 'index_price' && message.index_name && message.price !== undefined && isMountedRef.current) {
              const key = message.index_name === 'btc_usdt' ? 'BTC' : 'ETH';
              setIndexPrices(prev => (prev[key] === message.price ? prev : { ...prev, [key]: message.price! }));
            }
          } catch (err) {
            if (import.meta.env.DEV) {
              console.warn('[WebSocket] Malformed message:', messageStr.substring(0, 100));
            }
          }
        });

        if (hasUpdates && pendingUpdatesRef.current.size > 0 && isMountedRef.current) {
          const now = Date.now();
          if (now - lastUpdateRef.current >= THROTTLE_MS) {
            lastUpdateRef.current = now;
            pendingUpdateRef.current = false;
            pendingUpdatesRef.current.clear();
            setOptionsData(Array.from(optionsMapRef.current.values()));
          } else if (!pendingUpdateRef.current) {
            pendingUpdateRef.current = true;
            if (throttleTimeoutRef.current) {
              clearTimeout(throttleTimeoutRef.current);
            }
            throttleTimeoutRef.current = setTimeout(() => {
              if (isMountedRef.current && wsRef.current) {
                pendingUpdateRef.current = false;
                lastUpdateRef.current = Date.now();
                throttleTimeoutRef.current = null;
                pendingUpdatesRef.current.clear();
                setOptionsData(Array.from(optionsMapRef.current.values()));
              }
            }, THROTTLE_MS - (now - lastUpdateRef.current));
          }
        }
      } catch (err) {
        console.error('[WebSocket] Failed to process messages:', err);
      }
    };

    ws.onerror = () => {
      console.error('[WebSocket] Error');
      setStatus('error');
      setError('WebSocket connection error');
      isConnectingRef.current = false;
    };

    ws.onclose = (event) => {
      console.log('[WebSocket] Closed:', event.code, event.reason);
      setStatus('disconnected');
      wsRef.current = null;
      isConnectingRef.current = false;
      stopHeartbeat();

      if (event.code !== 1000) {
        reconnectAttemptsRef.current += 1;
        setReconnectAttempts(reconnectAttemptsRef.current);

        const delay = reconnectDelayRef.current;
        console.log(`[WebSocket] Reconnecting in ${delay}ms (attempt ${reconnectAttemptsRef.current})`);

        reconnectTimeoutRef.current = setTimeout(() => {
          connect();
        }, delay);

        reconnectDelayRef.current = Math.min(delay * 2, MAX_RECONNECT_DELAY);
      }
    };
  }, [stopHeartbeat, cleanupExpiredOptions]);

  const disconnect = useCallback(() => {
    console.log('[WebSocket] Disconnecting');

    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }

    stopHeartbeat();

    if (wsRef.current) {
      wsRef.current.close(1000, 'User disconnected');
      wsRef.current = null;
    }

    setIndexPrices({ BTC: 0, ETH: 0 });
    optionsMapRef.current.clear();
    setOptionsData([]);
    setStatus('disconnected');
    reconnectAttemptsRef.current = 0;
    reconnectDelayRef.current = INITIAL_RECONNECT_DELAY;
    setReconnectAttempts(0);
  }, [stopHeartbeat]);

  useEffect(() => {
    isMountedRef.current = true;

    if (autoConnect) {
      connect();
    }

    // ✅ Fixed: Only run cleanup when connected
    cleanupIntervalRef.current = setInterval(() => {
      if (isMountedRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
        cleanupExpiredOptions();
      }
    }, CLEANUP_INTERVAL_MS);

    return () => {
      isMountedRef.current = false;

      if (cleanupIntervalRef.current) {
        clearInterval(cleanupIntervalRef.current);
        cleanupIntervalRef.current = null;
      }
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      if (heartbeatIntervalRef.current) {
        clearInterval(heartbeatIntervalRef.current);
        heartbeatIntervalRef.current = null;
      }
      if (throttleTimeoutRef.current) {
        clearTimeout(throttleTimeoutRef.current);
        throttleTimeoutRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        wsRef.current.close(1000, 'Component unmounting');
        wsRef.current = null;
      }
      optionsMapRef.current.clear();
      pendingUpdatesRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoConnect]);

  const value: WebSocketContextValue = {
    options: optionsData,
    indexPrices,
    status,
    error,
    reconnectAttempts,
    connect,
    disconnect,
  };

  return (
    <WebSocketContext.Provider value={value}>
      {children}
    </WebSocketContext.Provider>
  );
}
