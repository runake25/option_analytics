const env = import.meta.env;

/** Backend origin without a trailing slash. Same-origin unless VITE_API_URL is set (dev proxies /api, see vite.config.ts). */
export const API_URL: string = (env.VITE_API_URL || window.location.origin).replace(/\/$/, '');

export const WS_URL: string =
  env.VITE_WS_URL || `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`;
