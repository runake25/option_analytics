import { create } from 'zustand';

/** Transient UI state shared by the shell (not persisted). */
interface UiState {
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  setPalette: (open: boolean) => void;
  setShortcuts: (open: boolean) => void;
}

export const useUi = create<UiState>()((set) => ({
  paletteOpen: false,
  shortcutsOpen: false,
  setPalette: (open) => set({ paletteOpen: open }),
  setShortcuts: (open) => set({ shortcutsOpen: open }),
}));
