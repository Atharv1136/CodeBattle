import crypto from 'node:crypto';
import {
  JOIN_CODE_ALPHABET,
  type SnapshotQuestion,
  type StudentQuestion,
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
