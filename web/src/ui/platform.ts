const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

/** The modifier key as printed on this platform's keyboards. */
export const MOD_KEY_LABEL = IS_APPLE ? '⌘' : 'Ctrl';

/** A modifier shortcut as one string: "⌘K" on Apple platforms, "Ctrl K" elsewhere. */
export const modShortcut = (key: string) => (IS_APPLE ? `${MOD_KEY_LABEL}${key}` : `${MOD_KEY_LABEL} ${key}`);
