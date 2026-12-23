import { io, type Socket } from 'socket.io-client';
import { API_BASE } from './api';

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
