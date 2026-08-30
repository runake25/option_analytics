import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';

export type DataMode = 'realtime' | 'polling';

interface Preferences {
    dataMode: DataMode;
    pollingInterval: number; // in milliseconds
}

interface PreferencesContextType {
    preferences: Preferences;
    setDataMode: (mode: DataMode) => void;
    setPollingInterval: (interval: number) => void;
}

// Detect mobile devices
const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

const defaultPreferences: Preferences = {
    dataMode: isMobile ? 'polling' : 'realtime', // Use polling on mobile by default
    pollingInterval: 10000, // 10 seconds
};

const PreferencesContext = createContext<PreferencesContextType | undefined>(undefined);

const STORAGE_KEY = 'crypto-options-preferences';

export function PreferencesProvider({ children }: { children: ReactNode }) {
    const [preferences, setPreferences] = useState<Preferences>(() => {
        // Load from localStorage on mount
        try {
            const stored = localStorage.getItem(STORAGE_KEY);
            if (stored) {
                const loaded = { ...defaultPreferences, ...JSON.parse(stored) };
                console.log('[Preferences] Loaded from storage:', loaded);
                return loaded;
            }
        } catch (error) {
            console.error('Failed to load preferences:', error);
        }
        console.log('[Preferences] Using defaults (mobile:', isMobile, '):', defaultPreferences);
        return defaultPreferences;
    });

    // Save to localStorage whenever preferences change
    useEffect(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
        } catch (error) {
            console.error('Failed to save preferences:', error);
        }
    }, [preferences]);

    const setDataMode = (mode: DataMode) => {
        setPreferences(prev => ({ ...prev, dataMode: mode }));
    };

    const setPollingInterval = (interval: number) => {
        setPreferences(prev => ({ ...prev, pollingInterval: interval }));
    };

    return (
        <PreferencesContext.Provider value={{ preferences, setDataMode, setPollingInterval }}>
            {children}
        </PreferencesContext.Provider>
    );
}

export function usePreferences() {
    const context = useContext(PreferencesContext);
    if (!context) {
        throw new Error('usePreferences must be used within PreferencesProvider');
    }
    return context;
}
