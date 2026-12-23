import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import { eq } from 'drizzle-orm';
import { env, getAllowedOrigins } from '../config.js';
import { db } from '../db/index.js';
import { trainers, participants, sessions } from '../db/schema.js';
import { AppError } from './error.js';

export const TRAINER_COOKIE = 'cb_trainer';
export const PARTICIPANT_COOKIE = 'cb_participant';

export interface TrainerTokenPayload {
  role: 'trainer';
  sub: string;
}

export interface ParticipantTokenPayload {
  role: 'participant';
  sub: string;
  sessionId: string;
  jti: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      trainer?: { id: string; name: string; email: string; createdAt: Date };
      participant?: {
        id: string;
        sessionId: string;
        name: string;
        rollNo: string | null;
        status: 'waiting' | 'active' | 'submitted' | 'locked' | 'removed';
        violationCount: number;
        joinedAt: Date;
        finishedAt: Date | null;
      };
    }
  }
}

export function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function getCookieOptions(maxAgeMs: number) {
  const crossOrigin = env.CORS_ORIGINS.length > 0 && env.IS_PROD;
  return {
    httpOnly: true,
    secure: env.IS_PROD,
    sameSite: (crossOrigin ? 'none' : 'lax') as 'lax' | 'none',
    maxAge: maxAgeMs,
    path: '/',
  };
}

export function signTrainerCookie(res: Response, trainerId: string) {
  const token = jwt.sign({ role: 'trainer', sub: trainerId } satisfies TrainerTokenPayload, env.JWT_SECRET, {
    expiresIn: '7d',
  });
  res.cookie(TRAINER_COOKIE, token, getCookieOptions(7 * 24 * 60 * 60 * 1000));
}

export function clearTrainerCookie(res: Response) {
  res.clearCookie(TRAINER_COOKIE, { ...getCookieOptions(0), maxAge: undefined });
}

export function signParticipantCookie(res: Response, participantId: string, sessionId: string) {
  const jti = crypto.randomBytes(24).toString('hex');
  const token = jwt.sign(
    { role: 'participant', sub: participantId, sessionId, jti } satisfies ParticipantTokenPayload,
    env.JWT_SECRET,
    { expiresIn: '24h' },
  );
  res.cookie(PARTICIPANT_COOKIE, token, getCookieOptions(24 * 60 * 60 * 1000));
  return hashToken(jti);
}

export function clearParticipantCookie(res: Response) {
  res.clearCookie(PARTICIPANT_COOKIE, { ...getCookieOptions(0), maxAge: undefined });
}

export function verifyTrainerToken(token: string | undefined): TrainerTokenPayload | null {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as TrainerTokenPayload;
    return decoded.role === 'trainer' && decoded.sub ? decoded : null;
  } catch {
    return null;
  }
}

export function verifyParticipantToken(token: string | undefined): ParticipantTokenPayload | null {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as ParticipantTokenPayload;
    return decoded.role === 'participant' && decoded.sub && decoded.sessionId && decoded.jti ? decoded : null;
  } catch {
    return null;
  }
}

export async function requireTrainer(req: Request, _res: Response, next: NextFunction) {
  try {
    const payload = verifyTrainerToken(req.cookies?.[TRAINER_COOKIE]);
    if (!payload) {
      throw new AppError(401, 'UNAUTHORIZED', 'Please log in as a trainer to continue.');
    }
    const [trainer] = await db
      .select({
        id: trainers.id,
        name: trainers.name,
        email: trainers.email,
        createdAt: trainers.createdAt,
      })
      .from(trainers)
      .where(eq(trainers.id, payload.sub))
      .limit(1);
    if (!trainer) {
      throw new AppError(401, 'UNAUTHORIZED', 'Trainer session is no longer valid.');
    }
    req.trainer = trainer;
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireParticipant(req: Request, _res: Response, next: NextFunction) {
  try {
    const payload = verifyParticipantToken(req.cookies?.[PARTICIPANT_COOKIE]);
    if (!payload) {
      throw new AppError(401, 'UNAUTHORIZED', 'Join a room first to access the test.');
    }
    const [participant] = await db
      .select()
      .from(participants)
      .where(eq(participants.id, payload.sub))
      .limit(1);
    if (!participant || participant.sessionId !== payload.sessionId) {
      throw new AppError(401, 'UNAUTHORIZED', 'Your room session expired. Please rejoin.');
    }
    if (participant.tokenHash !== hashToken(payload.jti)) {
      throw new AppError(401, 'SESSION_REPLACED', 'This entry was opened elsewhere or reset.');
    }
    if (participant.status === 'removed') {
      throw new AppError(403, 'REMOVED', 'You were removed from this room by the trainer.');
    }
    req.participant = {
      id: participant.id,
      sessionId: participant.sessionId,
      name: participant.name,
      rollNo: participant.rollNo,
      status: participant.status,
      violationCount: participant.violationCount,
      joinedAt: participant.joinedAt,
      finishedAt: participant.finishedAt,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export async function verifySessionOwner(sessionId: string, trainerId: string) {
  const rows = await db
    .select({
      session: sessions,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (!rows[0]) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Room not found.');
  }
  const { tests } = await import('../db/schema.js');
  const [test] = await db
    .select({ id: tests.id, trainerId: tests.trainerId })
    .from(tests)
    .where(eq(tests.id, rows[0].session.testId))
    .limit(1);
  if (!test || test.trainerId !== trainerId) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Room not found.');
  }
  return rows[0].session;
}

export function csrfOriginCheck(req: Request, _res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  const origin = req.headers.origin;
  if (!origin) return next(); // Same-origin fetch / curl / sendBeacon without Origin
  const allowed = getAllowedOrigins();
  const normalized = origin.replace(/\/+$/, '');
  if (allowed.includes(normalized)) {
    return next();
  }
  // Allow same host origin even when accessed through a reverse proxy / container port
  const host = req.get('host');
  if (host) {
    try {
      const originHost = new URL(normalized).host;
      if (originHost === host) return next();
    } catch {
      // fall through
    }
  }
  next(new AppError(403, 'CSRF_BLOCKED', 'Request origin is not allowed.'));
}
