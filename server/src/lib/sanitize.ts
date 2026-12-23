import crypto from 'node:crypto';
import {
  JOIN_CODE_ALPHABET,
  type SnapshotQuestion,
  type StudentQuestion,
  type StudentQuestionOverview,
  type StudentResultOverview,
  type SubmissionSource,
  type McqConfig,
  type CodingConfig,
} from '@codebattle/shared';

export function generateJoinCode(): string {
  let code = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += JOIN_CODE_ALPHABET[bytes[i] % JOIN_CODE_ALPHABET.length];
  }
  return code;
}

/** Escape spreadsheet cells that could trigger formula injection in Excel/Sheets. */
export function escapeSpreadsheetCell(value: unknown): string | number {
  if (typeof value === 'number') return value;
  const s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

/** Deterministic per-participant ordering so refreshes never reorder questions. */
export function sortQuestionsForParticipant(
  questions: SnapshotQuestion[],
  participantId: string,
  shuffle: boolean,
): SnapshotQuestion[] {
  if (!shuffle) {
    return [...questions].sort((a, b) => a.position - b.position);
  }
  return [...questions].sort((a, b) => {
    const ha = crypto.createHash('sha256').update(`${participantId}:${a.id}`).digest('hex');
    const hb = crypto.createHash('sha256').update(`${participantId}:${b.id}`).digest('hex');
    return ha.localeCompare(hb);
  });
}

/**
 * STRICT ALLOW-LIST mapper for student-facing question payloads.
 * Never exposes `correct`, hidden `cases`, or `referenceSolution`.
 */
export function toStudentQuestion(q: SnapshotQuestion): StudentQuestion {
  if (q.type === 'mcq') {
    const cfg = q.config as McqConfig;
    return {
      id: q.id,
      position: q.position,
      type: 'mcq',
      title: q.title,
      body: q.body,
      points: q.points,
      code: cfg.code ?? null,
      options: cfg.options.map((o) => ({ key: o.key, text: o.text })),
      multiSelect: cfg.correct.length > 1,
    };
  }
  const cfg = q.config as CodingConfig;
  const visibleCases = cfg.cases
    .filter((c) => !c.hidden)
    .map((c) => ({ args: c.args, expected: c.expected }));
  const hiddenCaseCount = cfg.cases.filter((c) => c.hidden).length;
  return {
    id: q.id,
    position: q.position,
    type: 'coding',
    title: q.title,
    body: q.body,
    points: q.points,
    functionName: cfg.functionName,
    starterCode: cfg.starterCode,
    timeLimitMs: cfg.timeLimitMs,
    visibleCases,
    hiddenCaseCount,
  };
}

export function gradeMcqSelection(correctKeys: string[], selectedKeys: string[]): boolean {
  const expected = [...new Set(correctKeys.map((k) => k.toUpperCase()))].sort();
  const actual = [...new Set(selectedKeys.map((k) => k.toUpperCase()))].sort();
  if (expected.length === 0 || expected.length !== actual.length) return false;
  return expected.every((k, i) => k === actual[i]);
}

export interface SubmissionLite {
  questionId: string;
  source: SubmissionSource;
  code: string | null;
  selected: string[] | null;
  isCorrect: boolean;
  points: number;
  passedCases: number | null;
  totalCases: number | null;
  elapsedMs: number;
}

/**
 * Builds the detailed per-student result overview.
 * ONLY call and send this once `session.status === 'ended'`.
 */
export function buildStudentOverview(params: {
  orderedQuestions: SnapshotQuestion[];
  submissionsDesc: SubmissionLite[];
  rank: number | null;
  totalParticipants: number;
  violationCount: number;
}): StudentResultOverview {
  const { orderedQuestions, submissionsDesc, rank, totalParticipants, violationCount } = params;
  let totalObtained = 0;
  let totalPossible = 0;
  let solvedCount = 0;
  let attemptedCount = 0;
  let wrongAttempts = 0;
  let finishTimeMs: number | null = null;

  const breakdown: StudentQuestionOverview[] = orderedQuestions.map((q, idx) => {
    totalPossible += q.points;
    const qSubs = submissionsDesc.filter((s) => s.questionId === q.id);
    const attempts = qSubs.length;
    const latest = qSubs[0] || null;
    const firstCorrect = [...qSubs].reverse().find((s) => s.isCorrect) || null;

    if (attempts > 0) attemptedCount += 1;
    const pointsEarned = firstCorrect ? firstCorrect.points : 0;
    const status: 'correct' | 'incorrect' | 'skipped' = firstCorrect
      ? 'correct'
      : attempts > 0
        ? 'incorrect'
        : 'skipped';

    if (firstCorrect) {
      totalObtained += pointsEarned;
      solvedCount += 1;
      if (finishTimeMs === null || firstCorrect.elapsedMs > finishTimeMs) {
        finishTimeMs = firstCorrect.elapsedMs;
      }
      wrongAttempts += qSubs.filter(
        (s) => !s.isCorrect && s.source === 'manual' && s.elapsedMs < firstCorrect.elapsedMs,
      ).length;
    } else {
      wrongAttempts += qSubs.filter((s) => !s.isCorrect && s.source === 'manual').length;
    }

    if (q.type === 'mcq') {
      const cfg = q.config as McqConfig;
      return {
        questionId: q.id,
        index: idx + 1,
        type: 'mcq',
        title: q.title,
        maxPoints: q.points,
        pointsEarned,
        status,
        attempts,
        source: latest?.source ?? null,
        elapsedMs: firstCorrect?.elapsedMs ?? latest?.elapsedMs ?? null,
        selected: latest?.selected ?? [],
        correctOptions: cfg.correct,
        options: cfg.options,
      };
    }

    const cfg = q.config as CodingConfig;
    return {
      questionId: q.id,
      index: idx + 1,
      type: 'coding',
      title: q.title,
      maxPoints: q.points,
      pointsEarned,
      status,
      attempts,
      source: (firstCorrect ?? latest)?.source ?? null,
      elapsedMs: (firstCorrect ?? latest)?.elapsedMs ?? null,
      passedCases: (firstCorrect ?? latest)?.passedCases ?? 0,
      totalCases: (firstCorrect ?? latest)?.totalCases ?? cfg.cases.length,
      submittedCode: (firstCorrect ?? latest)?.code ?? null,
    };
  });

  const percentage = totalPossible > 0 ? Math.round((totalObtained / totalPossible) * 100) : 0;

  return {
    totalObtained,
    totalPossible,
    percentage,
    rank,
    totalParticipants,
    solvedCount,
    totalQuestions: orderedQuestions.length,
    attemptedCount,
    wrongAttempts,
    totalAttempts: submissionsDesc.length,
    finishTimeMs,
    violationCount,
    breakdown,
  };
}
