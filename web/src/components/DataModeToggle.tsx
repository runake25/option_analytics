import { usePreferences } from '../contexts/PreferencesContext';
import './DataModeToggle.css';

export function DataModeToggle() {
    const { preferences, setDataMode } = usePreferences();

    return (
        <div className="data-mode-toggle">
            <button
                className={`mode-button ${preferences.dataMode === 'realtime' ? 'active' : ''}`}
                onClick={() => setDataMode('realtime')}
                title="Real-time updates via WebSocket"
            >
                <span className="mode-icon">⚡</span>
                Real-time
            </button>
            <button
                className={`mode-button ${preferences.dataMode === 'polling' ? 'active' : ''}`}
                onClick={() => setDataMode('polling')}
                title="Polling mode (10s interval)"
            >
                <span className="mode-icon">🔄</span>
                Polling
            </button>
        </div>
    );
}
