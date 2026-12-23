import { io, type Socket } from 'socket.io-client';
import { API_BASE } from './api';

/**
 * Use REST polling automatically when hosted as a single Vercel app
 * (no persistent Socket.IO server), or when VITE_REALTIME_MODE=polling.
 */
export function isPollingMode(): boolean {
  if (import.meta.env.VITE_REALTIME_MODE === 'polling') return true;
  if (import.meta.env.VITE_REALTIME_MODE === 'socket') return false;
  if (typeof window !== 'undefined' && !API_BASE && window.location.hostname.endsWith('.vercel.app')) {
    return true;
  }
  return false;
}

export function createRoomSocket(auth: { role: 'trainer'; sessionId: string } | { role: 'participant' }): Socket {
  const url = API_BASE || window.location.origin;
  return io(url, {
    auth,
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 800,
    reconnectionDelayMax: 5000,
  });
}
