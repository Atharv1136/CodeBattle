import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import {
  JOIN_CODE_REGEX,
  MIN_SUBMIT_COOLDOWN_MS,
  JoinSessionSchema,
  DraftSchema,
  SubmitSchema,
  ViolationSchema,
  SocketEvents,
  type McqConfig,
  type CodingConfig,
} from '@codebattle/shared';
import { db, pool, warmDb } from '../db/index.js';
import { sessions, participants, drafts, submissions } from '../db/schema.js';
import { asyncHandler, AppError } from '../middleware/error.js';
import {
  requireParticipant,
  signParticipantCookie,
  hashToken,
} from '../middleware/auth.js';
import {
  sortQuestionsForParticipant,
  toStudentQuestion,
  gradeMcqSelection,
  buildStudentOverview,
} from '../lib/sanitize.js';
import { grade } from '../grader/index.js';
import { getLeaderboardRows, gradeAndRecordAutoSubmissions } from '../services/session.js';
import type { SocketHub } from '../sockets/index.js';

export function createPlayRouter(hub: SocketHub) {
  const router = Router();

  // Rate-limit join per room code (NOT per IP alone, since a whole class shares one Wi-Fi)
  const joinLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 200,
    keyGenerator: (req) => `join:${String(req.params.code || '').toUpperCase()}`,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many students joining at once. Retry in a few seconds.' } },
  });

  // Public room preview (title & status only — never questions)
  router.get(
    '/join/:code',
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '').toUpperCase().trim();
      if (!JOIN_CODE_REGEX.test(code)) {
        throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
      }

      const [openSession] = await db
        .select({
          id: sessions.id,
          joinCode: sessions.joinCode,
          status: sessions.status,
          snapshot: sessions.snapshot,
          allowLateJoin: sessions.allowLateJoin,
        })
        .from(sessions)
        .where(and(eq(sessions.joinCode, code), ne(sessions.status, 'ended')))
        .limit(1);

      if (!openSession) {
        const [endedSession] = await db
          .select({ id: sessions.id, status: sessions.status })
          .from(sessions)
          .where(eq(sessions.joinCode, code))
          .orderBy(desc(sessions.createdAt))
          .limit(1);
        if (endedSession) {
          throw new AppError(410, 'ROOM_ENDED', 'This test session has already ended.');
        }
        throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
      }

      if (openSession.status === 'live' && !openSession.allowLateJoin) {
        throw new AppError(403, 'LATE_JOIN_DISABLED', 'Late joining is turned off for this room.');
      }

      res.json({
        room: {
          code: openSession.joinCode,
          title: openSession.snapshot.title,
          description: openSession.snapshot.description,
          status: openSession.status,
          durationMinutes: openSession.snapshot.durationMinutes,
          questionCount: openSession.snapshot.questions.length,
          maxViolations: openSession.snapshot.maxViolations,
          blockPaste: openSession.snapshot.blockPaste,
        },
      });
    }),
  );

  router.post(
    '/join/:code',
    joinLimiter,
    asyncHandler(async (req, res) => {
      const code = String(req.params.code || '').toUpperCase().trim();
      if (!JOIN_CODE_REGEX.test(code)) {
        throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
      }
      const data = JoinSessionSchema.parse(req.body);
      void warmDb();

      const [session] = await db
        .select()
        .from(sessions)
        .where(and(eq(sessions.joinCode, code), ne(sessions.status, 'ended')))
        .limit(1);

      if (!session) {
        throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
      }
      if (session.status === 'live' && !session.allowLateJoin) {
        throw new AppError(403, 'LATE_JOIN_DISABLED', 'Late joining is turned off for this room.');
      }

      const duplicate = await db
        .select({ id: participants.id })
        .from(participants)
        .where(
          and(
            eq(participants.sessionId, session.id),
            ne(participants.status, 'removed'),
            sql`lower(${participants.name}) = ${data.name.toLowerCase()}`,
          ),
        )
        .limit(1);

      if (duplicate.length > 0) {
        throw new AppError(
          409,
          'NAME_TAKEN',
          'That name is already taken in this room. Add your last initial or roll number.',
        );
      }

      const placeholderHash = hashToken(crypto.randomBytes(24).toString('hex'));
      const [participant] = await db
        .insert(participants)
        .values({
          sessionId: session.id,
          name: data.name,
          rollNo: data.rollNo,
          tokenHash: placeholderHash,
          status: session.status === 'live' ? 'active' : 'waiting',
        })
        .returning();

      const tokenHash = signParticipantCookie(res, participant.id, session.id);
      await db
        .update(participants)
        .set({ tokenHash })
        .where(eq(participants.id, participant.id));

      await hub.emitLobbyUpdate(session.id);

      res.status(201).json({
        participant: {
          id: participant.id,
          name: participant.name,
          rollNo: participant.rollNo,
          status: participant.status,
          sessionId: session.id,
        },
        session: {
          id: session.id,
          joinCode: session.joinCode,
          status: session.status,
          title: session.snapshot.title,
          maxViolations: session.snapshot.maxViolations,
          blockPaste: session.snapshot.blockPaste,
        },
      });
    }),
  );

  // Student play state — strictly allow-listed payload
  router.get(
    '/play/state',
    requireParticipant,
    asyncHandler(async (req, res) => {
      const p = req.participant!;
      const [session] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, p.sessionId))
        .limit(1);
      if (!session) {
        throw new AppError(404, 'SESSION_NOT_FOUND', 'Room no longer exists.');
      }

      const pCountRows = await db
        .select({ id: participants.id, status: participants.status })
        .from(participants)
        .where(eq(participants.sessionId, session.id));
      const lobbyCount = pCountRows.filter((row) => row.status !== 'removed').length;

      // Never send questions before Start!
      const isEnded = session.status === 'ended';
      const showQuestions = session.status === 'live' || isEnded;
      const orderedRaw = showQuestions
        ? sortQuestionsForParticipant(session.snapshot.questions, p.id, session.snapshot.shuffleQuestions)
        : [];
      const orderedQuestions = orderedRaw.map(toStudentQuestion);

      const pDrafts = await db
        .select()
        .from(drafts)
        .where(eq(drafts.participantId, p.id));

      const pSubs = await db
        .select()
        .from(submissions)
        .where(and(eq(submissions.participantId, p.id), eq(submissions.voided, false)))
        .orderBy(desc(submissions.createdAt));

      const qTypeMap = new Map(session.snapshot.questions.map((q) => [q.id, q.type]));
      const statusByQ: Record<
        string,
        {
          attempts: number;
          solved: boolean;
          locked: boolean;
          passedCases: number | null;
          totalCases: number | null;
          points: number | null;
          lastSubmittedAt: string | null;
        }
      > = {};

      for (const s of pSubs) {
        const qType = qTypeMap.get(s.questionId);
        const cur = statusByQ[s.questionId] || {
          attempts: 0,
          solved: false,
          locked: false,
          passedCases: null,
          totalCases: null,
          points: null,
          lastSubmittedAt: null,
        };
        cur.attempts += 1;
        if (!cur.lastSubmittedAt) {
          cur.lastSubmittedAt = s.createdAt.toISOString();
          cur.passedCases = s.passedCases;
          cur.totalCases = s.totalCases;
        }
        if (qType === 'mcq') {
          cur.locked = true;
          // Show MCQ result only once session ends (or trainer reveals)
          if (isEnded) {
            if (s.isCorrect) cur.solved = true;
            cur.points = s.points;
          }
        } else {
          if (s.isCorrect) {
            cur.solved = true;
            cur.points = s.points;
          }
        }
        statusByQ[s.questionId] = cur;
      }

      const showBoard = session.boardRevealed || isEnded;
      let leaderboard: Awaited<ReturnType<typeof getLeaderboardRows>> | null = null;
      let myRank: number | null = null;
      let myScore = 0;
      let overview = null;

      if (showBoard || session.status === 'live') {
        const rows = await getLeaderboardRows(session.id);
        const me = rows.find((r) => r.participantId === p.id);
        if (me) {
          myScore = me.score;
          if (showBoard) myRank = me.rank;
        }
        if (showBoard) {
          leaderboard = rows.map((r) => ({ ...r, rollNo: null, violationCount: undefined }));
        }
        if (isEnded) {
          overview = buildStudentOverview({
            orderedQuestions: orderedRaw,
            submissionsDesc: pSubs.map((s) => ({
              questionId: s.questionId,
              source: s.source,
              code: s.code,
              selected: s.selected,
              isCorrect: s.isCorrect,
              points: s.points,
              passedCases: s.passedCases,
              totalCases: s.totalCases,
              elapsedMs: s.elapsedMs,
            })),
            rank: myRank,
            totalParticipants: rows.length,
            violationCount: p.violationCount,
          });
        }
      }

      res.json({
        participant: {
          id: p.id,
          name: p.name,
          rollNo: p.rollNo,
          status: p.status,
          violationCount: p.violationCount,
        },
        session: {
          id: session.id,
          joinCode: session.joinCode,
          status: session.status,
          title: session.snapshot.title,
          description: session.snapshot.description,
          durationMinutes: session.snapshot.durationMinutes,
          maxViolations: session.snapshot.maxViolations,
          blockPaste: session.snapshot.blockPaste,
          boardRevealed: session.boardRevealed,
          startedAt: session.startedAt?.toISOString() ?? null,
          endsAt: session.endsAt?.toISOString() ?? null,
          endedAt: session.endedAt?.toISOString() ?? null,
          lobbyCount,
        },
        questions: orderedQuestions,
        drafts: pDrafts.map((d) => ({
          questionId: d.questionId,
          code: d.code,
          selected: d.selected,
          updatedAt: d.updatedAt.toISOString(),
        })),
        questionStatus: statusByQ,
        leaderboard,
        myRank,
        myScore,
        overview,
        serverNow: new Date().toISOString(),
      });
    }),
  );

  // Autosave draft
  router.put(
    '/play/drafts/:qid',
    requireParticipant,
    asyncHandler(async (req, res) => {
      const p = req.participant!;
      const qid = String(req.params.qid);
      const data = DraftSchema.parse(req.body);

      const [session] = await db.select().from(sessions).where(eq(sessions.id, p.sessionId)).limit(1);
      if (!session || session.status !== 'live') {
        throw new AppError(400, 'SESSION_NOT_LIVE', 'Cannot save draft outside a live test.');
      }
      if (p.status !== 'active') {
        throw new AppError(403, 'NOT_ACTIVE', 'You cannot edit answers right now.');
      }
      if (!session.snapshot.questions.some((q) => q.id === qid)) {
        throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
      }

      const now = new Date();
      await db
        .insert(drafts)
        .values({
          participantId: p.id,
          questionId: qid,
          code: data.code ?? null,
          selected: data.selected ?? null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [drafts.participantId, drafts.questionId],
          set: {
            code: data.code ?? null,
            selected: data.selected ?? null,
            updatedAt: now,
          },
        });

      res.json({ ok: true, savedAt: now.toISOString() });
    }),
  );

  // Submit a question (coding or MCQ) — server arrival timestamp determines elapsed_ms
  router.post(
    '/play/submit/:qid',
    requireParticipant,
    asyncHandler(async (req, res) => {
      const arrivalMs = Date.now();
      const p = req.participant!;
      const qid = String(req.params.qid);
      const body = SubmitSchema.parse(req.body);

      const client = await pool.connect();
      let sessionRow: typeof sessions.$inferSelect | null = null;
      let question: (typeof sessions.$inferSelect)['snapshot']['questions'][number] | null = null;
      let elapsedMs = 0;

      try {
        await client.query('BEGIN');
        const pRes = await client.query('SELECT * FROM participants WHERE id = $1 FOR UPDATE', [p.id]);
        const pRow = pRes.rows[0];
        if (!pRow || pRow.status !== 'active') {
          throw new AppError(
            403,
            pRow?.status === 'locked' ? 'LOCKED' : 'NOT_ACTIVE',
            pRow?.status === 'locked'
              ? 'Your test is locked. Wait for your trainer to decide.'
              : 'You cannot submit right now.',
          );
        }

        const [s] = await db.select().from(sessions).where(eq(sessions.id, p.sessionId)).limit(1);
        if (!s || s.status !== 'live') {
          throw new AppError(400, 'ROOM_ENDED', 'This test session is not live.');
        }
        if (s.endsAt && arrivalMs > s.endsAt.getTime() + 3000) {
          throw new AppError(400, 'TIME_UP', 'Time is up for this test.');
        }
        sessionRow = s;
        question = s.snapshot.questions.find((sq) => sq.id === qid) || null;
        if (!question) {
          throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
        }
        const startedMs = s.startedAt ? s.startedAt.getTime() : arrivalMs;
        elapsedMs = Math.max(0, arrivalMs - startedMs);

        if (question.type === 'mcq') {
          const already = await client.query(
            `SELECT id FROM submissions WHERE participant_id = $1 AND question_id = $2 AND NOT voided LIMIT 1`,
            [p.id, qid],
          );
          if (already.rows.length > 0) {
            throw new AppError(409, 'MCQ_LOCKED', 'MCQ answer is already submitted and locked.');
          }
          const selected = body.selected || [];
          if (selected.length === 0) {
            throw new AppError(400, 'EMPTY_SELECTION', 'Pick at least one option before submitting.');
          }
          const cfg = question.config as McqConfig;
          const isCorrect = gradeMcqSelection(cfg.correct, selected);

          await client.query(
            `INSERT INTO drafts (participant_id, question_id, selected, updated_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (participant_id, question_id) DO UPDATE SET selected = EXCLUDED.selected, updated_at = now()`,
            [p.id, qid, selected],
          );

          await client.query(
            `INSERT INTO submissions
              (session_id, participant_id, question_id, source, selected, is_correct, points, passed_cases, total_cases, elapsed_ms)
             VALUES ($1, $2, $3, 'manual', $4, $5, $6, $7, 1, $8)`,
            [s.id, p.id, qid, selected, isCorrect, isCorrect ? question.points : 0, isCorrect ? 1 : 0, elapsedMs],
          );
          await client.query('COMMIT');
        } else {
          // Coding cooldown check (5 s per participant per question)
          const lastSub = await client.query(
            `SELECT created_at FROM submissions
             WHERE participant_id = $1 AND question_id = $2 AND source = 'manual' AND NOT voided
             ORDER BY created_at DESC LIMIT 1`,
            [p.id, qid],
          );
          if (lastSub.rows[0]) {
            const elapsedSinceLast = arrivalMs - new Date(lastSub.rows[0].created_at).getTime();
            if (elapsedSinceLast < MIN_SUBMIT_COOLDOWN_MS) {
              const waitSec = Math.ceil((MIN_SUBMIT_COOLDOWN_MS - elapsedSinceLast) / 1000);
              throw new AppError(
                429,
                'SUBMIT_COOLDOWN',
                `Please wait ${waitSec}s before submitting again.`,
                { retryAfterMs: MIN_SUBMIT_COOLDOWN_MS - elapsedSinceLast },
              );
            }
          }
          await client.query('COMMIT');
        }
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      if (question!.type === 'mcq') {
        await hub.emitBoardUpdate(sessionRow!.id);
        // Never leak MCQ correctness while live (PRD F12)
        res.json({
          type: 'mcq',
          locked: true,
          message: 'Answer saved and locked. Result will be shown after the session ends.',
        });
        return;
      }

      // Coding grading happens OUTSIDE the DB lock so other students aren't blocked
      const code = body.code ?? '';
      if (!code.trim()) {
        throw new AppError(400, 'EMPTY_CODE', 'Write some code before submitting.');
      }
      const cfg = question!.config as CodingConfig;

      await db
        .insert(drafts)
        .values({
          participantId: p.id,
          questionId: qid,
          code,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [drafts.participantId, drafts.questionId],
          set: { code, updatedAt: new Date() },
        });

      const gradeRes = await grade({
        code,
        functionName: cfg.functionName,
        cases: cfg.cases,
        timeLimitMs: cfg.timeLimitMs,
      });

      // Re-check participant is still active in a transaction before recording submission
      const recordClient = await pool.connect();
      try {
        await recordClient.query('BEGIN');
        const pRes = await recordClient.query('SELECT status FROM participants WHERE id = $1 FOR UPDATE', [p.id]);
        if (!pRes.rows[0] || pRes.rows[0].status !== 'active') {
          await recordClient.query('ROLLBACK');
          throw new AppError(403, 'LOCKED', 'Your test was locked while grading.');
        }

        await recordClient.query(
          `INSERT INTO submissions
            (session_id, participant_id, question_id, source, code, is_correct, points, passed_cases, total_cases, elapsed_ms)
           VALUES ($1, $2, $3, 'manual', $4, $5, $6, $7, $8, $9)`,
          [
            sessionRow!.id,
            p.id,
            qid,
            code,
            gradeRes.correct,
            gradeRes.correct ? question!.points : 0,
            gradeRes.passed,
            gradeRes.total,
            elapsedMs,
          ],
        );
        await recordClient.query('COMMIT');
      } catch (err) {
        await recordClient.query('ROLLBACK');
        throw err;
      } finally {
        recordClient.release();
      }

      await hub.emitBoardUpdate(sessionRow!.id);

      // Strict allow-list: NEVER reveal hidden case inputs, outputs, or values!
      const publicResults = gradeRes.results.map((r, i) => ({
        index: i + 1,
        hidden: r.hidden,
        pass: r.pass,
        error: r.hidden ? (r.ok ? undefined : r.pass ? undefined : r.error) : r.error,
        value: r.hidden ? undefined : r.value,
      }));

      res.json({
        type: 'coding',
        passed: gradeRes.passed,
        total: gradeRes.total,
        correct: gradeRes.correct,
        points: gradeRes.correct ? question!.points : 0,
        results: publicResults,
      });
    }),
  );

  // Finish test manually
  router.post(
    '/play/finish',
    requireParticipant,
    asyncHandler(async (req, res) => {
      const arrivalMs = Date.now();
      const p = req.participant!;
      const client = await pool.connect();
      let sessionRow: typeof sessions.$inferSelect | null = null;
      let elapsedMs = 0;

      try {
        await client.query('BEGIN');
        const pRes = await client.query('SELECT status FROM participants WHERE id = $1 FOR UPDATE', [p.id]);
        if (!pRes.rows[0] || pRes.rows[0].status !== 'active') {
          throw new AppError(400, 'NOT_ACTIVE', 'Your test is already finished or locked.');
        }
        const [s] = await db.select().from(sessions).where(eq(sessions.id, p.sessionId)).limit(1);
        if (!s || s.status !== 'live') {
          throw new AppError(400, 'ROOM_ENDED', 'Session is not live.');
        }
        sessionRow = s;
        elapsedMs = Math.max(0, arrivalMs - (s.startedAt ? s.startedAt.getTime() : arrivalMs));

        await client.query(
          `UPDATE participants SET status = 'submitted', finished_at = now() WHERE id = $1`,
          [p.id],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      if (sessionRow) {
        await gradeAndRecordAutoSubmissions(sessionRow, p.id, 'auto_finish', elapsedMs);
        await hub.emitLobbyUpdate(sessionRow.id);
        await hub.emitBoardUpdate(sessionRow.id, true);
      }

      res.json({ ok: true, status: 'submitted' });
    }),
  );

  // Focus lock violation endpoint (also supports navigator.sendBeacon!)
  router.post(
    '/play/violation',
    requireParticipant,
    asyncHandler(async (req, res) => {
      const arrivalMs = Date.now();
      const p = req.participant!;
      const rawBody = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      const data = ViolationSchema.parse(rawBody);

      const client = await pool.connect();
      let sessionRow: typeof sessions.$inferSelect | null = null;
      let locked = false;
      let newCount = 0;
      let elapsedMs = 0;

      try {
        await client.query('BEGIN');
        const [s] = await db.select().from(sessions).where(eq(sessions.id, p.sessionId)).limit(1);
        if (!s || s.status !== 'live') {
          await client.query('COMMIT');
          res.json({ ok: true, ignored: true });
          return;
        }
        sessionRow = s;
        elapsedMs = Math.max(0, arrivalMs - (s.startedAt ? s.startedAt.getTime() : arrivalMs));

        const pRes = await client.query('SELECT * FROM participants WHERE id = $1 FOR UPDATE', [p.id]);
        const pRow = pRes.rows[0];
        if (!pRow || pRow.status !== 'active') {
          await client.query('COMMIT');
          res.json({ ok: true, locked: pRow?.status === 'locked', ignored: true });
          return;
        }

        newCount = Number(pRow.violation_count) + 1;
        const maxAllowed = Number(s.snapshot.maxViolations ?? 0);
        locked = newCount > maxAllowed;

        await client.query(
          `INSERT INTO violations (participant_id, type, locked) VALUES ($1, $2, $3)`,
          [p.id, data.type, locked],
        );

        await client.query(
          `UPDATE participants
           SET violation_count = $2,
               status = CASE WHEN $3 THEN 'locked' ELSE status END,
               finished_at = CASE WHEN $3 THEN now() ELSE finished_at END
           WHERE id = $1`,
          [p.id, newCount, locked],
        );
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      if (locked && sessionRow) {
        await gradeAndRecordAutoSubmissions(sessionRow, p.id, 'auto_violation', elapsedMs, data.drafts);
        hub.io.to(`p:${p.id}`).emit(SocketEvents.PLAYER_LOCKED, {
          type: data.type,
          message: 'You left the test page, so your answers were submitted. Your trainer can give you another chance.',
        });
      }

      if (sessionRow) {
        hub.io.to(`s:${sessionRow.id}:trainer`).emit(SocketEvents.VIOLATION_NEW, {
          participantId: p.id,
          participantName: p.name,
          type: data.type,
          violationCount: newCount,
          locked,
          at: new Date().toISOString(),
        });
        await hub.emitLobbyUpdate(sessionRow.id);
        await hub.emitBoardUpdate(sessionRow.id, true);
      }

      res.json({
        ok: true,
        violationCount: newCount,
        maxViolations: sessionRow?.snapshot.maxViolations ?? 0,
        locked,
      });
    }),
  );

  return router;
}
