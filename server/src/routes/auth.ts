import { Router } from 'express';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { sql } from 'drizzle-orm';
import { SignupSchema, LoginSchema } from '@codebattle/shared';
import { db } from '../db/index.js';
import { trainers } from '../db/schema.js';
import { asyncHandler, AppError } from '../middleware/error.js';
import { signTrainerCookie, clearTrainerCookie, requireTrainer } from '../middleware/auth.js';

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait a few minutes.' } },
});

authRouter.post(
  '/signup',
  authLimiter,
  asyncHandler(async (req, res) => {
    const data = SignupSchema.parse(req.body);
    const normalizedEmail = data.email.toLowerCase();

    const existing = await db
      .select({ id: trainers.id })
      .from(trainers)
      .where(sql`lower(${trainers.email}) = ${normalizedEmail}`)
      .limit(1);
    if (existing.length > 0) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }

    const passwordHash = await argon2.hash(data.password, { type: argon2.argon2id });
    const [trainer] = await db
      .insert(trainers)
      .values({
        name: data.name,
        email: normalizedEmail,
        passwordHash,
      })
      .returning({
        id: trainers.id,
        name: trainers.name,
        email: trainers.email,
        createdAt: trainers.createdAt,
      });

    signTrainerCookie(res, trainer.id);
    res.status(201).json({
      trainer: {
        id: trainer.id,
        name: trainer.name,
        email: trainer.email,
        createdAt: trainer.createdAt.toISOString(),
      },
    });
  }),
);

authRouter.post(
  '/login',
  authLimiter,
  asyncHandler(async (req, res) => {
    const data = LoginSchema.parse(req.body);
    const normalizedEmail = data.email.toLowerCase();

    const [trainer] = await db
      .select()
      .from(trainers)
      .where(sql`lower(${trainers.email}) = ${normalizedEmail}`)
      .limit(1);
    if (!trainer) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
    }

    const ok = await argon2.verify(trainer.passwordHash, data.password);
    if (!ok) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
    }

    signTrainerCookie(res, trainer.id);
    res.json({
      trainer: {
        id: trainer.id,
        name: trainer.name,
        email: trainer.email,
        createdAt: trainer.createdAt.toISOString(),
      },
    });
  }),
);

authRouter.post('/logout', (_req, res) => {
  clearTrainerCookie(res);
  res.json({ ok: true });
});

authRouter.get(
  '/me',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const t = req.trainer!;
    res.json({
      trainer: {
        id: t.id,
        name: t.name,
        email: t.email,
        createdAt: t.createdAt.toISOString(),
      },
    });
  }),
);
