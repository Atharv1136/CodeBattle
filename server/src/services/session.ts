import { and, eq, asc, isNull } from 'drizzle-orm';
import {
  TIMER_GRACE_MS,
  SocketEvents,
  type SessionSnapshot,
  type LeaderboardRow,
  type McqConfig,
  type CodingConfig,
  type SnapshotQuestion,
} from '@codebattle/shared';
import { db, pool } from '../db/index.js';
import {
  tests,
  questions,
  sessions,
  participants,
  drafts,
  submissions,
} from '../db/schema.js';
import { grade } from '../grader/index.js';
import { gradeMcqSelection } from '../lib/sanitize.js';
import type { SocketHub } from '../sockets/index.js';

export async function buildSessionSnapshot(testId: string): Promise<SessionSnapshot | null> {
  const [test] = await db.select().from(tests).where(eq(tests.id, testId)).limit(1);
  if (!test) return null;
  const qRows = await db
    .select()
    .from(questions)
    .where(eq(questions.testId, testId))
    .orderBy(asc(questions.position));

  return {
    testId: test.id,
    title: test.title,
    description: test.description,
    durationMinutes: test.durationMinutes,
    shuffleQuestions: test.shuffleQuestions,
    maxViolations: test.maxViolations,
    blockPaste: test.blockPaste,
    questions: qRows.map((q) => ({
      id: q.id,
      position: q.position,
      type: q.type,
      title: q.title,
      body: q.body,
      points: q.points,
      config: q.config as unknown as McqConfig | CodingConfig,
    })),
  };
}

export async function getLeaderboardRows(
  sessionId: string,
  onlineIds?: Set<string>,
): Promise<LeaderboardRow[]> {
  const lbResult = await pool.query(
    `SELECT lb.session_id, lb.participant_id, lb.name, lb.roll_no, lb.status,
            lb.score, lb.solved_count, lb.finish_ms, lb.wrong_count, lb.rank,
            p.violation_count
     FROM leaderboard lb
     JOIN participants p ON p.id = lb.participant_id
     WHERE lb.session_id = $1
     ORDER BY lb.rank ASC, lb.score DESC, lb.finish_ms ASC NULLS LAST, lb.wrong_count ASC`,
    [sessionId],
  );

  // Earliest non-voided correct solve per question in the session ("first solve" mark)
  const firstSolveResult = await pool.query(
    `SELECT DISTINCT ON (s.question_id) s.question_id, s.participant_id
     FROM submissions s
     JOIN participants p ON p.id = s.participant_id
     WHERE s.session_id = $1 AND s.is_correct AND NOT s.voided AND p.status <> 'removed'
     ORDER BY s.question_id, s.elapsed_ms ASC, s.created_at ASC`,
    [sessionId],
  );

  const firstSolvesByParticipant = new Map<string, string[]>();
  for (const row of firstSolveResult.rows) {
    const pid = String(row.participant_id);
    const list = firstSolvesByParticipant.get(pid) || [];
    list.push(String(row.question_id));
    firstSolvesByParticipant.set(pid, list);
  }

  return lbResult.rows.map((r) => {
    const pid = String(r.participant_id);
    return {
      sessionId: String(r.session_id),
      participantId: pid,
      name: String(r.name),
      rollNo: r.roll_no ? String(r.roll_no) : null,
      status: r.status,
      score: Number(r.score),
      solvedCount: Number(r.solved_count),
      finishMs: r.finish_ms !== null ? Number(r.finish_ms) : null,
      wrongCount: Number(r.wrong_count),
      rank: Number(r.rank),
      online: onlineIds ? onlineIds.has(pid) : undefined,
      violationCount: Number(r.violation_count),
      firstSolvedQuestionIds: firstSolvesByParticipant.get(pid) || [],
    };
  });
}

export async function gradeAndRecordAutoSubmissions(
  session: typeof sessions.$inferSelect,
  participantId: string,
  source: 'auto_violation' | 'auto_end' | 'auto_finish',
  elapsedMs: number,
  extraDrafts?: Array<{ questionId: string; code?: string | null; selected?: string[] | null }>,
): Promise<number> {
  // Save any flushed drafts sent with the request first
  if (extraDrafts && extraDrafts.length > 0) {
    const validIds = new Set(session.snapshot.questions.map((q) => q.id));
    for (const d of extraDrafts) {
      if (!validIds.has(d.questionId)) continue;
      await db
        .insert(drafts)
        .values({
          participantId,
          questionId: d.questionId,
          code: d.code ?? null,
          selected: d.selected ?? null,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [drafts.participantId, drafts.questionId],
          set: {
            code: d.code ?? null,
            selected: d.selected ?? null,
            updatedAt: new Date(),
          },
        });
    }
  }

  const pDrafts = await db
    .select()
    .from(drafts)
    .where(eq(drafts.participantId, participantId));

  const existingSubs = await db
    .select()
    .from(submissions)
    .where(
      and(
        eq(submissions.participantId, participantId),
        eq(submissions.voided, false),
      ),
    );

  const solvedQIds = new Set(existingSubs.filter((s) => s.isCorrect).map((s) => s.questionId));
  const mcqSubmittedQIds = new Set(
    existingSubs
      .filter((s) => {
        const q = session.snapshot.questions.find((sq) => sq.id === s.questionId);
        return q?.type === 'mcq';
      })
      .map((s) => s.questionId),
  );

  const qMap = new Map<string, SnapshotQuestion>(session.snapshot.questions.map((q) => [q.id, q]));
  let insertedCount = 0;

  for (const d of pDrafts) {
    const q = qMap.get(d.questionId);
    if (!q) continue;

    if (q.type === 'mcq') {
      if (mcqSubmittedQIds.has(q.id)) continue;
      if (!d.selected || d.selected.length === 0) continue;
      const cfg = q.config as McqConfig;
      const isCorrect = gradeMcqSelection(cfg.correct, d.selected);
      await db.insert(submissions).values({
        sessionId: session.id,
        participantId,
        questionId: q.id,
        source,
        selected: d.selected,
        isCorrect,
        points: isCorrect ? q.points : 0,
        passedCases: isCorrect ? 1 : 0,
        totalCases: 1,
        elapsedMs,
      });
      insertedCount++;
    } else {
      if (solvedQIds.has(q.id)) continue;
      const code = d.code ?? '';
      if (!code.trim()) continue;
      const cfg = q.config as CodingConfig;
      // Skip if identical to starter code untouched
      if (code.trim() === cfg.starterCode.trim()) continue;
      const res = await grade({
        code,
        functionName: cfg.functionName,
        cases: cfg.cases,
        timeLimitMs: cfg.timeLimitMs,
      });
      await db.insert(submissions).values({
        sessionId: session.id,
        participantId,
        questionId: q.id,
        source,
        code,
        isCorrect: res.correct,
        points: res.correct ? q.points : 0,
        passedCases: res.passed,
        totalCases: res.total,
        elapsedMs,
      });
      insertedCount++;
    }
  }

  return insertedCount;
}

export async function endSessionNow(sessionId: string, hub: SocketHub | null): Promise<typeof sessions.$inferSelect | null> {
  const now = new Date();
  const client = await pool.connect();
  let sessionRow: typeof sessions.$inferSelect | null = null;
  let activeParticipantIds: string[] = [];

  try {
    await client.query('BEGIN');
    const lockRes = await client.query(
      `SELECT * FROM sessions WHERE id = $1 FOR UPDATE`,
      [sessionId],
    );
    if (!lockRes.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }
    const raw = lockRes.rows[0];
    if (raw.status === 'ended') {
      await client.query('COMMIT');
      const [existing] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
      return existing ?? null;
    }

    await client.query(
      `UPDATE sessions SET status = 'ended', ended_at = $2 WHERE id = $1`,
      [sessionId, now],
    );

    const activeRes = await client.query(
      `UPDATE participants
       SET status = CASE WHEN status IN ('active','waiting') THEN 'submitted' ELSE status END,
           finished_at = COALESCE(finished_at, $2)
       WHERE session_id = $1 AND status IN ('active','waiting')
       RETURNING id`,
      [sessionId, now],
    );
    activeParticipantIds = activeRes.rows.map((r) => String(r.id));
    await client.query('COMMIT');

    const [updated] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    sessionRow = updated ?? null;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (sessionRow) {
    const startedMs = sessionRow.startedAt ? sessionRow.startedAt.getTime() : now.getTime();
    const elapsedMs = Math.max(0, now.getTime() - startedMs);

    // Grade any pending drafts for active participants in the background (with concurrency capped by grader pool)
    await Promise.all(
      activeParticipantIds.map((pid) =>
        gradeAndRecordAutoSubmissions(sessionRow!, pid, 'auto_end', elapsedMs).catch(() => {}),
      ),
    );

    if (hub) {
      hub.io.to(`s:${sessionId}:trainer`).to(`s:${sessionId}:students`).emit(SocketEvents.SESSION_ENDED, {
        sessionId,
        endedAt: now.toISOString(),
      });
      await hub.emitBoardUpdate(sessionId, true);
    }
  }

  return sessionRow;
}

export function startSessionTimerSweep(hub: SocketHub) {
  const checkOverdue = async () => {
    try {
      const overdueThreshold = new Date(Date.now() - TIMER_GRACE_MS);
      const res = await pool.query(
        `SELECT id FROM sessions
         WHERE status = 'live' AND ends_at IS NOT NULL AND ends_at <= $1`,
        [overdueThreshold],
      );
      for (const row of res.rows) {
        await endSessionNow(String(row.id), hub);
      }
    } catch (err) {
      console.error('Timer sweep error:', err instanceof Error ? err.message : err);
    }
  };

  // Run immediately on boot to recover any overdue sessions after restart
  void checkOverdue();
  const handle = setInterval(checkOverdue, 2000);
  handle.unref?.();
  return () => clearInterval(handle);
}

export async function getActiveParticipantIds(sessionId: string) {
  const rows = await db
    .select({ id: participants.id })
    .from(participants)
    .where(and(eq(participants.sessionId, sessionId), isNull(participants.finishedAt)));
  return rows.map((r) => r.id);
}
