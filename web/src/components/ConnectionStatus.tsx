import { useWebSocketContext } from '../contexts/WebSocketContext';
import './ConnectionStatus.css';

export function ConnectionStatus() {
    const { status, reconnectAttempts, connect } = useWebSocketContext();

    if (status === 'connected') {
        return (
            <div className="connection-status connected">
                <div className="status-dot"></div>
                <span>Live</span>
            </div>
        );
    }

    if (status === 'connecting') {
        return (
            <div className="connection-status connecting">
                <div className="status-dot"></div>
                <span>Connecting...</span>
            </div>
        );
    }

    if (status === 'disconnected' || status === 'error') {
        return (
            <div className="connection-status disconnected">
                <div className="status-dot"></div>
                <span>
                    Disconnected
                    {reconnectAttempts > 0 && ` (attempt ${reconnectAttempts})`}
                </span>
                <button onClick={connect} className="reconnect-btn">
                    Retry
                </button>
            </div>
        );
    }

    return null;
}
