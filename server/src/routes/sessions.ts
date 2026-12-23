import { Router } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  ExtendSessionSchema,
  ToggleSessionSettingSchema,
  SocketEvents,
} from '@codebattle/shared';
import { db, pool } from '../db/index.js';
import { sessions, tests, participants, violations } from '../db/schema.js';
import { asyncHandler, AppError } from '../middleware/error.js';
import { requireTrainer, verifySessionOwner } from '../middleware/auth.js';
import { getLeaderboardRows, endSessionNow } from '../services/session.js';
import { generateExportCsv, generateExportXlsx } from '../services/excel.js';
import type { SocketHub } from '../sockets/index.js';

export function createSessionsRouter(hub: SocketHub) {
  const router = Router();
  router.use(requireTrainer);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const trainerTests = await db
        .select({ id: tests.id })
        .from(tests)
        .where(eq(tests.trainerId, req.trainer!.id));
      if (trainerTests.length === 0) {
        res.json({ sessions: [] });
        return;
      }
      const testIds = trainerTests.map((t) => t.id);
      const rows = await db
        .select({
          id: sessions.id,
          testId: sessions.testId,
          joinCode: sessions.joinCode,
          status: sessions.status,
          snapshot: sessions.snapshot,
          allowLateJoin: sessions.allowLateJoin,
          boardRevealed: sessions.boardRevealed,
          startedAt: sessions.startedAt,
          endsAt: sessions.endsAt,
          endedAt: sessions.endedAt,
          createdAt: sessions.createdAt,
        })
        .from(sessions)
        .where(inArray(sessions.testId, testIds))
        .orderBy(desc(sessions.createdAt))
        .limit(50);

      const enriched = await Promise.all(
        rows.map(async (s) => {
          const pRows = await db
            .select({ id: participants.id, status: participants.status })
            .from(participants)
            .where(eq(participants.sessionId, s.id));
          return {
            id: s.id,
            testId: s.testId,
            title: s.snapshot.title,
            joinCode: s.joinCode,
            status: s.status,
            questionCount: s.snapshot.questions.length,
            durationMinutes: s.snapshot.durationMinutes,
            allowLateJoin: s.allowLateJoin,
            boardRevealed: s.boardRevealed,
            participantCount: pRows.filter((p) => p.status !== 'removed').length,
            startedAt: s.startedAt?.toISOString() ?? null,
            endsAt: s.endsAt?.toISOString() ?? null,
            endedAt: s.endedAt?.toISOString() ?? null,
            createdAt: s.createdAt.toISOString(),
          };
        }),
      );

      res.json({ sessions: enriched });
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const session = await verifySessionOwner(sessionId, req.trainer!.id);
      const pRows = await db
        .select({
          id: participants.id,
          name: participants.name,
          rollNo: participants.rollNo,
          status: participants.status,
          violationCount: participants.violationCount,
          joinedAt: participants.joinedAt,
          finishedAt: participants.finishedAt,
        })
        .from(participants)
        .where(eq(participants.sessionId, session.id));

      const online = hub.getOnlineParticipantIds(session.id);
      const activeParticipants = pRows
        .filter((p) => p.status !== 'removed')
        .map((p) => ({
          ...p,
          joinedAt: p.joinedAt.toISOString(),
          finishedAt: p.finishedAt?.toISOString() ?? null,
          online: online.has(p.id),
        }));

      const pIds = activeParticipants.map((p) => p.id);
      let violationList: Array<{
        id: string;
        participantId: string;
        participantName: string;
        type: string;
        occurredAt: string;
        locked: boolean;
        decision: string | null;
        decidedAt: string | null;
      }> = [];

      if (pIds.length > 0) {
        const nameMap = new Map(activeParticipants.map((p) => [p.id, p.name]));
        const vRows = await db
          .select()
          .from(violations)
          .where(inArray(violations.participantId, pIds))
          .orderBy(desc(violations.occurredAt))
          .limit(200);
        violationList = vRows.map((v) => ({
          id: v.id,
          participantId: v.participantId,
          participantName: nameMap.get(v.participantId) || 'Student',
          type: v.type,
          occurredAt: v.occurredAt.toISOString(),
          locked: v.locked,
          decision: v.decision,
          decidedAt: v.decidedAt?.toISOString() ?? null,
        }));
      }

      const leaderboard = await getLeaderboardRows(session.id, online);

      res.json({
        session: {
          ...session,
          startedAt: session.startedAt?.toISOString() ?? null,
          endsAt: session.endsAt?.toISOString() ?? null,
          endedAt: session.endedAt?.toISOString() ?? null,
          createdAt: session.createdAt.toISOString(),
        },
        participants: activeParticipants,
        violations: violationList,
        leaderboard,
        serverNow: new Date().toISOString(),
      });
    }),
  );

  router.get(
    '/:id/leaderboard',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      await verifySessionOwner(sessionId, req.trainer!.id);
      const online = hub.getOnlineParticipantIds(sessionId);
      const rows = await getLeaderboardRows(sessionId, online);
      res.json({ rows, serverNow: new Date().toISOString() });
    }),
  );

  router.patch(
    '/:id/settings',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const session = await verifySessionOwner(sessionId, req.trainer!.id);
      const body = ToggleSessionSettingSchema.parse(req.body);

      const [updated] = await db
        .update(sessions)
        .set({
          allowLateJoin: body.allowLateJoin ?? session.allowLateJoin,
          boardRevealed: body.boardRevealed ?? session.boardRevealed,
        })
        .where(eq(sessions.id, session.id))
        .returning();

      if (body.boardRevealed !== undefined) {
        hub.io.to(`s:${session.id}:students`).emit(SocketEvents.BOARD_REVEALED, {
          revealed: updated.boardRevealed,
        });
        if (updated.boardRevealed) {
          await hub.emitBoardUpdate(session.id, true);
        }
      }

      res.json({ session: updated });
    }),
  );

  router.post(
    '/:id/start',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      await verifySessionOwner(sessionId, req.trainer!.id);
      const now = new Date();
      const client = await pool.connect();
      let updated: typeof sessions.$inferSelect | null = null;

      try {
        await client.query('BEGIN');
        const lockRes = await client.query('SELECT * FROM sessions WHERE id = $1 FOR UPDATE', [sessionId]);
        const raw = lockRes.rows[0];
        if (!raw) throw new AppError(404, 'SESSION_NOT_FOUND', 'Room not found.');
        if (raw.status !== 'lobby') {
          throw new AppError(400, 'INVALID_STATE', 'Room has already started or ended.');
        }

        const countRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM participants WHERE session_id = $1 AND status <> 'removed'`,
          [sessionId],
        );
        if (Number(countRes.rows[0]?.cnt || 0) === 0) {
          throw new AppError(400, 'NO_PARTICIPANTS', 'Wait for at least one student to join before starting.');
        }

        const durationMinutes = raw.snapshot?.durationMinutes as number | null;
        const endsAt =
          durationMinutes && durationMinutes > 0
            ? new Date(now.getTime() + durationMinutes * 60 * 1000)
            : null;

        await client.query(
          `UPDATE sessions SET status = 'live', started_at = $2, ends_at = $3 WHERE id = $1`,
          [sessionId, now, endsAt],
        );
        await client.query(
          `UPDATE participants SET status = 'active' WHERE session_id = $1 AND status = 'waiting'`,
          [sessionId],
        );
        await client.query('COMMIT');
        const [s] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
        updated = s ?? null;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      if (updated) {
        hub.io.to(`s:${sessionId}:students`).to(`s:${sessionId}:trainer`).emit(SocketEvents.SESSION_STARTED, {
          startedAt: updated.startedAt!.toISOString(),
          endsAt: updated.endsAt?.toISOString() ?? null,
          serverNow: new Date().toISOString(),
        });
        await hub.emitLobbyUpdate(sessionId);
        await hub.emitBoardUpdate(sessionId, true);
      }

      res.json({ session: updated, serverNow: new Date().toISOString() });
    }),
  );

  router.post(
    '/:id/extend',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const session = await verifySessionOwner(sessionId, req.trainer!.id);
      const { minutes } = ExtendSessionSchema.parse(req.body);
      if (session.status !== 'live') {
        throw new AppError(400, 'INVALID_STATE', 'Only live rooms can be extended.');
      }
      if (!session.endsAt) {
        throw new AppError(400, 'NO_TIMER', 'This room does not have a timer.');
      }
      const newEndsAt = new Date(session.endsAt.getTime() + minutes * 60 * 1000);
      const [updated] = await db
        .update(sessions)
        .set({ endsAt: newEndsAt })
        .where(eq(sessions.id, sessionId))
        .returning();

      hub.io.to(`s:${sessionId}:students`).to(`s:${sessionId}:trainer`).emit(SocketEvents.SESSION_TIME, {
        endsAt: newEndsAt.toISOString(),
        serverNow: new Date().toISOString(),
      });

      res.json({ endsAt: updated.endsAt?.toISOString() ?? null, serverNow: new Date().toISOString() });
    }),
  );

  router.post(
    '/:id/end',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      await verifySessionOwner(sessionId, req.trainer!.id);
      const updated = await endSessionNow(sessionId, hub);
      res.json({ session: updated });
    }),
  );

  router.post(
    '/:id/participants/:pid/remove',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const pid = String(req.params.pid);
      await verifySessionOwner(sessionId, req.trainer!.id);

      const [updated] = await db
        .update(participants)
        .set({ status: 'removed' })
        .where(and(eq(participants.id, pid), eq(participants.sessionId, sessionId)))
        .returning();
      if (!updated) {
        throw new AppError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
      }

      hub.io.to(`p:${pid}`).emit(SocketEvents.PLAYER_REMOVED, {
        message: 'You were removed from this room by the trainer.',
      });
      hub.disconnectParticipant(pid, 'removed');
      await hub.emitLobbyUpdate(sessionId);
      await hub.emitBoardUpdate(sessionId, true);

      res.json({ ok: true });
    }),
  );

  router.post(
    '/:id/participants/:pid/reinstate',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const pid = String(req.params.pid);
      await verifySessionOwner(sessionId, req.trainer!.id);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const sRes = await client.query('SELECT status FROM sessions WHERE id = $1 FOR UPDATE', [sessionId]);
        if (!sRes.rows[0] || sRes.rows[0].status !== 'live') {
          throw new AppError(400, 'SESSION_NOT_LIVE', 'Cannot reinstate after the session has ended.');
        }

        const pRes = await client.query(
          'SELECT * FROM participants WHERE id = $1 AND session_id = $2 FOR UPDATE',
          [pid, sessionId],
        );
        const participant = pRes.rows[0];
        if (!participant) {
          throw new AppError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
        }
        if (participant.status !== 'locked') {
          throw new AppError(400, 'NOT_LOCKED', 'This student is not currently locked.');
        }

        // Void auto_violation submissions (never hard-delete) — manual submissions remain!
        await client.query(
          `UPDATE submissions SET voided = true
           WHERE participant_id = $1 AND source = 'auto_violation' AND NOT voided`,
          [pid],
        );

        await client.query(
          `UPDATE participants SET status = 'active', violation_count = 0, finished_at = NULL
           WHERE id = $1`,
          [pid],
        );

        await client.query(
          `UPDATE violations SET decision = 'reinstated', decided_at = now()
           WHERE participant_id = $1 AND decision IS NULL`,
          [pid],
        );

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      hub.io.to(`p:${pid}`).emit(SocketEvents.PLAYER_REINSTATED, {
        message: 'Your trainer gave you another chance. Your drafts are restored.',
      });
      await hub.emitLobbyUpdate(sessionId);
      await hub.emitBoardUpdate(sessionId, true);

      res.json({ ok: true });
    }),
  );

  router.post(
    '/:id/participants/:pid/keep-locked',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const pid = String(req.params.pid);
      await verifySessionOwner(sessionId, req.trainer!.id);

      await db
        .update(violations)
        .set({ decision: 'kept_locked', decidedAt: new Date() })
        .where(eq(violations.participantId, pid));

      res.json({ ok: true });
    }),
  );

  router.get(
    '/:id/export',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      const session = await verifySessionOwner(sessionId, req.trainer!.id);
      const format = String(req.query.format || 'xlsx').toLowerCase();
      const rows = await getLeaderboardRows(sessionId);
      const exportRows = rows.map((r) => ({
        rank: r.rank,
        name: r.name,
        rollNo: r.rollNo,
        status: r.status,
        score: r.score,
        solvedCount: r.solvedCount,
        finishMs: r.finishMs,
        wrongCount: r.wrongCount,
        violationCount: r.violationCount ?? 0,
      }));

      const safeName = session.snapshot.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'results';

      if (format === 'csv') {
        const csv = generateExportCsv(exportRows);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="codebattle-${safeName}.csv"`);
        res.send(csv);
        return;
      }

      const buf = await generateExportXlsx(session.snapshot.title, exportRows);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="codebattle-${safeName}.xlsx"`);
      res.send(buf);
    }),
  );

  router.delete(
    '/:id',
    asyncHandler(async (req, res) => {
      const sessionId = String(req.params.id);
      await verifySessionOwner(sessionId, req.trainer!.id);
      await db.delete(sessions).where(eq(sessions.id, sessionId));
      res.json({ ok: true });
    }),
  );

  return router;
}
