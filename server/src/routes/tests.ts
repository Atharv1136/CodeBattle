import { Router } from 'express';
import multer from 'multer';
import { and, asc, desc, eq } from 'drizzle-orm';
import {
  MAX_IMPORT_FILE_BYTES,
  ImportModeSchema,
  TestSettingsSchema,
  UpdateTestSchema,
  QuestionInputSchema,
  TryCodeSchema,
} from '@codebattle/shared';
import { z } from 'zod';
import { db } from '../db/index.js';
import { tests, questions, sessions } from '../db/schema.js';
import { asyncHandler, AppError } from '../middleware/error.js';
import { requireTrainer } from '../middleware/auth.js';
import { generateTemplateWorkbook, parseQuestionWorkbook } from '../services/excel.js';
import { generateTxtTemplate, parseTxtTemplate } from '../services/txtTemplate.js';
import { buildSessionSnapshot } from '../services/session.js';
import { generateJoinCode } from '../lib/sanitize.js';
import { grade } from '../grader/index.js';
import { warmDb } from '../db/index.js';

export const testsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_FILE_BYTES },
  fileFilter: (_req, file, cb) => {
    const lower = file.originalname.toLowerCase();
    const ok =
      lower.endsWith('.xlsx') ||
      lower.endsWith('.txt') ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      file.mimetype === 'text/plain';
    if (!ok) {
      cb(new AppError(400, 'INVALID_FILE_TYPE', 'Only .xlsx Excel or .txt template files are supported.'));
      return;
    }
    cb(null, true);
  },
});

const CreateTestSchema = TestSettingsSchema.extend({
  topicsDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  topicsNotDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  questions: z.array(QuestionInputSchema).max(100).optional().default([]),
});

function parseImportMode(raw: unknown) {
  const res = ImportModeSchema.safeParse(String(raw || 'mixed').toLowerCase());
  return res.success ? res.data : 'mixed';
}

async function parseIncomingImport(req: import('express').Request) {
  const mode = parseImportMode(req.body?.mode ?? req.query?.mode);
  if (req.file) {
    const lower = req.file.originalname.toLowerCase();
    if (lower.endsWith('.txt') || req.file.mimetype === 'text/plain') {
      return parseTxtTemplate(req.file.buffer.toString('utf8'), { mode, checkReferenceSolutions: true });
    }
    return parseQuestionWorkbook(req.file.buffer, { mode, checkReferenceSolutions: true });
  }
  if (typeof req.body?.text === 'string' && req.body.text.trim().length > 0) {
    return parseTxtTemplate(req.body.text, { mode, checkReferenceSolutions: true });
  }
  throw new AppError(400, 'MISSING_FILE', 'Upload an .xlsx/.txt file or paste template text to import.');
}

testsRouter.get(
  '/template',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const mode = parseImportMode(req.query.type ?? req.query.mode);
    const format = String(req.query.format || 'xlsx').toLowerCase();
    const suffix = mode === 'mixed' ? 'question' : mode;

    if (format === 'txt') {
      const txt = generateTxtTemplate(mode);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="codebattle-${suffix}-template.txt"`);
      res.send(txt);
      return;
    }

    const buf = await generateTemplateWorkbook(mode);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="codebattle-${suffix}-template.xlsx"`);
    res.send(buf);
  }),
);

testsRouter.post(
  '/tests/import/preview',
  requireTrainer,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const parsed = await parseIncomingImport(req);
    if (!parsed.ok) {
      res.json({
        ok: false,
        errors: parsed.errors,
        verification: parsed.data?.verification || [],
        settings: parsed.data?.settings || null,
        questionCount: parsed.data?.questions?.length || 0,
      });
      return;
    }
    res.json({
      ok: true,
      errors: [],
      verification: parsed.data.verification,
      settings: parsed.data.settings,
      questionCount: parsed.data.questions.length,
    });
  }),
);

testsRouter.post(
  '/tests/import',
  requireTrainer,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const parsed = await parseIncomingImport(req);
    if (!parsed.ok) {
      res.status(400).json({
        error: {
          code: 'IMPORT_VALIDATION_FAILED',
          message: `Found ${parsed.errors.length} issue${parsed.errors.length === 1 ? '' : 's'} in the template. Fix them and try again.`,
          details: parsed.errors,
        },
        verification: parsed.data?.verification || [],
      });
      return;
    }

    const { settings, questions: parsedQuestions, verification } = parsed.data;
    const result = await db.transaction(async (tx) => {
      const [test] = await tx
        .insert(tests)
        .values({
          trainerId: req.trainer!.id,
          title: settings.title,
          description: settings.description ?? null,
          durationMinutes: settings.durationMinutes ?? null,
          shuffleQuestions: settings.shuffleQuestions,
          maxViolations: settings.maxViolations,
          blockPaste: settings.blockPaste,
        })
        .returning();

      const insertedQuestions = await tx
        .insert(questions)
        .values(
          parsedQuestions.map((q, idx) => ({
            testId: test.id,
            position: idx + 1,
            type: q.type,
            title: q.title,
            body: q.body,
            points: q.points,
            config: q.config as unknown as Record<string, unknown>,
          })),
        )
        .returning();

      return { test, questions: insertedQuestions };
    });

    res.status(201).json({
      test: result.test,
      questions: result.questions,
      verification,
    });
  }),
);

testsRouter.post(
  '/tests/try-code',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const body = TryCodeSchema.parse(req.body);
    const result = await grade({
      code: body.code,
      functionName: body.functionName,
      cases: body.cases,
      timeLimitMs: body.timeLimitMs,
    });
    res.json({ result });
  }),
);

testsRouter.get(
  '/tests',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const trainerTests = await db
      .select()
      .from(tests)
      .where(eq(tests.trainerId, req.trainer!.id))
      .orderBy(desc(tests.updatedAt));

    const out = await Promise.all(
      trainerTests.map(async (t) => {
        const qRows = await db
          .select({ id: questions.id, type: questions.type, points: questions.points })
          .from(questions)
          .where(eq(questions.testId, t.id));
        const sRows = await db
          .select({ id: sessions.id, status: sessions.status, joinCode: sessions.joinCode, createdAt: sessions.createdAt })
          .from(sessions)
          .where(eq(sessions.testId, t.id))
          .orderBy(desc(sessions.createdAt))
          .limit(3);
        return {
          ...t,
          questionCount: qRows.length,
          mcqCount: qRows.filter((q) => q.type === 'mcq').length,
          codingCount: qRows.filter((q) => q.type === 'coding').length,
          totalPoints: qRows.reduce((acc, q) => acc + q.points, 0),
          recentSessions: sRows,
        };
      }),
    );

    res.json({ tests: out });
  }),
);

testsRouter.post(
  '/tests',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const body = CreateTestSchema.parse(req.body);
    const result = await db.transaction(async (tx) => {
      const [test] = await tx
        .insert(tests)
        .values({
          trainerId: req.trainer!.id,
          title: body.title,
          description: body.description ?? null,
          durationMinutes: body.durationMinutes ?? null,
          shuffleQuestions: body.shuffleQuestions,
          maxViolations: body.maxViolations,
          blockPaste: body.blockPaste,
          topicsDone: body.topicsDone,
          topicsNotDone: body.topicsNotDone,
        })
        .returning();

      let insertedQuestions: (typeof questions.$inferSelect)[] = [];
      if (body.questions.length > 0) {
        insertedQuestions = await tx
          .insert(questions)
          .values(
            body.questions.map((q, idx) => ({
              testId: test.id,
              position: idx + 1,
              type: q.type,
              title: q.title,
              body: q.body,
              points: q.points,
              config: q.config as unknown as Record<string, unknown>,
            })),
          )
          .returning();
      }
      return { test, questions: insertedQuestions };
    });

    res.status(201).json(result);
  }),
);

testsRouter.get(
  '/tests/:id',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const testId = String(req.params.id);
    const [test] = await db
      .select()
      .from(tests)
      .where(and(eq(tests.id, testId), eq(tests.trainerId, req.trainer!.id)))
      .limit(1);
    if (!test) {
      throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    }
    const qRows = await db
      .select()
      .from(questions)
      .where(eq(questions.testId, test.id))
      .orderBy(asc(questions.position));
    res.json({ test, questions: qRows });
  }),
);

testsRouter.patch(
  '/tests/:id',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const testId = String(req.params.id);
    const body = UpdateTestSchema.parse(req.body);
    const [existing] = await db
      .select()
      .from(tests)
      .where(and(eq(tests.id, testId), eq(tests.trainerId, req.trainer!.id)))
      .limit(1);
    if (!existing) {
      throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    }

    const result = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(tests)
        .set({
          title: body.title ?? existing.title,
          description: body.description !== undefined ? body.description : existing.description,
          durationMinutes:
            body.durationMinutes !== undefined ? body.durationMinutes : existing.durationMinutes,
          shuffleQuestions: body.shuffleQuestions ?? existing.shuffleQuestions,
          maxViolations: body.maxViolations ?? existing.maxViolations,
          blockPaste: body.blockPaste ?? existing.blockPaste,
          updatedAt: new Date(),
        })
        .where(eq(tests.id, existing.id))
        .returning();

      let currentQuestions: (typeof questions.$inferSelect)[];
      if (body.questions !== undefined) {
        await tx.delete(questions).where(eq(questions.testId, existing.id));
        if (body.questions.length > 0) {
          currentQuestions = await tx
            .insert(questions)
            .values(
              body.questions.map((q, idx) => ({
                testId: existing.id,
                position: idx + 1,
                type: q.type,
                title: q.title,
                body: q.body,
                points: q.points,
                config: q.config as unknown as Record<string, unknown>,
              })),
            )
            .returning();
        } else {
          currentQuestions = [];
        }
      } else {
        currentQuestions = await tx
          .select()
          .from(questions)
          .where(eq(questions.testId, existing.id))
          .orderBy(asc(questions.position));
      }

      return { test: updated, questions: currentQuestions };
    });

    res.json(result);
  }),
);

testsRouter.post(
  '/tests/:id/duplicate',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const testId = String(req.params.id);
    const [existing] = await db
      .select()
      .from(tests)
      .where(and(eq(tests.id, testId), eq(tests.trainerId, req.trainer!.id)))
      .limit(1);
    if (!existing) {
      throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    }
    const existingQs = await db
      .select()
      .from(questions)
      .where(eq(questions.testId, existing.id))
      .orderBy(asc(questions.position));

    const result = await db.transaction(async (tx) => {
      const [copy] = await tx
        .insert(tests)
        .values({
          trainerId: req.trainer!.id,
          title: `${existing.title} (Copy)`,
          description: existing.description,
          durationMinutes: existing.durationMinutes,
          shuffleQuestions: existing.shuffleQuestions,
          maxViolations: existing.maxViolations,
          blockPaste: existing.blockPaste,
        })
        .returning();

      let copiedQs: (typeof questions.$inferSelect)[] = [];
      if (existingQs.length > 0) {
        copiedQs = await tx
          .insert(questions)
          .values(
            existingQs.map((q) => ({
              testId: copy.id,
              position: q.position,
              type: q.type,
              title: q.title,
              body: q.body,
              points: q.points,
              config: q.config,
            })),
          )
          .returning();
      }
      return { test: copy, questions: copiedQs };
    });

    res.status(201).json(result);
  }),
);

testsRouter.delete(
  '/tests/:id',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const testId = String(req.params.id);
    const deleted = await db
      .delete(tests)
      .where(and(eq(tests.id, testId), eq(tests.trainerId, req.trainer!.id)))
      .returning({ id: tests.id });
    if (deleted.length === 0) {
      throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    }
    res.json({ ok: true });
  }),
);

testsRouter.post(
  '/tests/:id/sessions',
  requireTrainer,
  asyncHandler(async (req, res) => {
    const testId = String(req.params.id);
    const [test] = await db
      .select()
      .from(tests)
      .where(and(eq(tests.id, testId), eq(tests.trainerId, req.trainer!.id)))
      .limit(1);
    if (!test) {
      throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    }

    const snapshot = await buildSessionSnapshot(test.id);
    if (!snapshot || snapshot.questions.length === 0) {
      throw new AppError(400, 'EMPTY_TEST', 'Add at least 1 question before hosting a room.');
    }

    void warmDb();

    // Retry rare join code collision for open rooms
    let created: typeof sessions.$inferSelect | null = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateJoinCode();
      try {
        const [session] = await db
          .insert(sessions)
          .values({
            testId: test.id,
            joinCode: code,
            status: 'lobby',
            snapshot,
            allowLateJoin: true,
            boardRevealed: false,
          })
          .returning();
        created = session;
        break;
      } catch (err) {
        const pgCode = (err as { code?: string; cause?: { code?: string } })?.code
          || (err as { cause?: { code?: string } })?.cause?.code;
        if (pgCode !== '23505') throw err;
      }
    }
    if (!created) {
      throw new AppError(500, 'CODE_GENERATION_FAILED', 'Could not generate a unique room code. Try again.');
    }

    res.status(201).json({ session: created });
  }),
);
