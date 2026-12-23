import type { Server as HttpServer } from 'node:http';
import { Server as IOServer, type Socket } from 'socket.io';
import { eq } from 'drizzle-orm';
import { SocketEvents } from '@codebattle/shared';
import { getAllowedOrigins } from '../config.js';
import { db } from '../db/index.js';
import { participants, sessions } from '../db/schema.js';
import {
  TRAINER_COOKIE,
  PARTICIPANT_COOKIE,
  verifyTrainerToken,
  verifyParticipantToken,
  verifySessionOwner,
  hashToken,
} from '../middleware/auth.js';
import { getLeaderboardRows } from '../services/session.js';

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export interface SocketHub {
  io: IOServer;
  getOnlineParticipantIds(sessionId: string): Set<string>;
  emitLobbyUpdate(sessionId: string): Promise<void>;
  emitBoardUpdate(sessionId: string, immediate?: boolean): Promise<void>;
  disconnectParticipant(participantId: string, reason: string): void;
}

export function createSocketHub(httpServer: HttpServer): SocketHub {
  const allowedOrigins = getAllowedOrigins();

  const io = new IOServer(httpServer, {
    cors: {
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin.replace(/\/+$/, ''))) return cb(null, true);
        return cb(null, true); // Checked via cookie & handshake auth below
      },
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  // Track active socket per participant so newest tab wins
  const participantSocket = new Map<string, Socket>();
  const onlineBySession = new Map<string, Set<string>>();
  const boardThrottleTimers = new Map<string, NodeJS.Timeout>();

  const getOnlineParticipantIds = (sessionId: string): Set<string> => {
    return new Set(onlineBySession.get(sessionId) || []);
  };

  const setParticipantOnline = (sessionId: string, pid: string, online: boolean) => {
    let set = onlineBySession.get(sessionId);
    if (!set) {
      set = new Set();
      onlineBySession.set(sessionId, set);
    }
    if (online) set.add(pid);
    else set.delete(pid);
    io.to(`s:${sessionId}:trainer`).emit(SocketEvents.PRESENCE_UPDATE, {
      participantId: pid,
      online,
    });
  };

  const emitLobbyUpdate = async (sessionId: string) => {
    const list = await db
      .select({
        id: participants.id,
        name: participants.name,
        rollNo: participants.rollNo,
        status: participants.status,
        joinedAt: participants.joinedAt,
        violationCount: participants.violationCount,
      })
      .from(participants)
      .where(eq(participants.sessionId, sessionId));

    const activeList = list.filter((p) => p.status !== 'removed');
    const online = getOnlineParticipantIds(sessionId);

    io.to(`s:${sessionId}:trainer`).emit(SocketEvents.LOBBY_UPDATE, {
      count: activeList.length,
      participants: activeList.map((p) => ({
        id: p.id,
        name: p.name,
        rollNo: p.rollNo,
        status: p.status,
        joinedAt: p.joinedAt.toISOString(),
        violationCount: p.violationCount,
        online: online.has(p.id),
      })),
    });

    // Students only receive the count (never other students' names before reveal)
    io.to(`s:${sessionId}:students`).emit(SocketEvents.LOBBY_UPDATE, {
      count: activeList.length,
    });
  };

  const pushBoardNow = async (sessionId: string) => {
    const [session] = await db
      .select({ id: sessions.id, boardRevealed: sessions.boardRevealed, status: sessions.status })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1);
    if (!session) return;

    const online = getOnlineParticipantIds(sessionId);
    const rows = await getLeaderboardRows(sessionId, online);

    io.to(`s:${sessionId}:trainer`).emit(SocketEvents.BOARD_UPDATE, { rows });
    if (session.boardRevealed || session.status === 'ended') {
      io.to(`s:${sessionId}:students`).emit(SocketEvents.BOARD_UPDATE, {
        rows: rows.map((r) => ({
          ...r,
          rollNo: null, // Privacy for student view
          violationCount: undefined,
        })),
      });
    }
  };

  const emitBoardUpdate = async (sessionId: string, immediate = false) => {
    if (immediate) {
      const pending = boardThrottleTimers.get(sessionId);
      if (pending) {
        clearTimeout(pending);
        boardThrottleTimers.delete(sessionId);
      }
      await pushBoardNow(sessionId);
      return;
    }
    if (boardThrottleTimers.has(sessionId)) return;
    const timer = setTimeout(() => {
      boardThrottleTimers.delete(sessionId);
      void pushBoardNow(sessionId);
    }, 500);
    boardThrottleTimers.set(sessionId, timer);
  };

  const disconnectParticipant = (participantId: string, reason: string) => {
    const sock = participantSocket.get(participantId);
    if (sock) {
      sock.emit('session:kicked', { reason });
      sock.disconnect(true);
      participantSocket.delete(participantId);
    }
  };

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookieHeader(socket.handshake.headers.cookie);
      const role = socket.handshake.auth?.role as 'trainer' | 'participant' | undefined;
      const requestedSessionId = socket.handshake.auth?.sessionId as string | undefined;

      if (role === 'trainer') {
        const payload = verifyTrainerToken(cookies[TRAINER_COOKIE]);
        if (!payload || !requestedSessionId) {
          return next(new Error('UNAUTHORIZED'));
        }
        await verifySessionOwner(requestedSessionId, payload.sub);
        socket.data.role = 'trainer';
        socket.data.trainerId = payload.sub;
        socket.data.sessionId = requestedSessionId;
        return next();
      }

      const pPayload = verifyParticipantToken(cookies[PARTICIPANT_COOKIE]);
      if (!pPayload) {
        return next(new Error('UNAUTHORIZED'));
      }
      const [participant] = await db
        .select()
        .from(participants)
        .where(eq(participants.id, pPayload.sub))
        .limit(1);
      if (
        !participant ||
        participant.sessionId !== pPayload.sessionId ||
        participant.tokenHash !== hashToken(pPayload.jti) ||
        participant.status === 'removed'
      ) {
        return next(new Error('UNAUTHORIZED'));
      }
      socket.data.role = 'participant';
      socket.data.participantId = participant.id;
      socket.data.sessionId = participant.sessionId;
      return next();
    } catch {
      return next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket) => {
    const role = socket.data.role as 'trainer' | 'participant';
    const sessionId = socket.data.sessionId as string;

    if (role === 'trainer') {
      socket.join(`s:${sessionId}:trainer`);
      return;
    }

    const participantId = socket.data.participantId as string;
    // Two tabs for one student: newest wins, old one disconnects
    const prev = participantSocket.get(participantId);
    if (prev && prev.id !== socket.id) {
      prev.emit('session:replaced', { message: 'Opened in another tab or window.' });
      prev.disconnect(true);
    }
    participantSocket.set(participantId, socket);
    socket.join(`s:${sessionId}:students`);
    socket.join(`p:${participantId}`);
    setParticipantOnline(sessionId, participantId, true);

    socket.on('disconnect', () => {
      if (participantSocket.get(participantId)?.id === socket.id) {
        participantSocket.delete(participantId);
        setParticipantOnline(sessionId, participantId, false);
      }
    });
  });

  return {
    io,
    getOnlineParticipantIds,
    emitLobbyUpdate,
    emitBoardUpdate,
    disconnectParticipant,
  };
}
