export const API_BASE = (import.meta.env.VITE_API_BASE || '/api').replace(/\/+$/, '');
const wsEnv = import.meta.env.VITE_WS_URL as string | undefined;
export const WS_BASE = wsEnv && wsEnv.length > 0
  ? wsEnv.replace(/\/+$/, '')
  : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
