import {
  JS_IDENTIFIER_REGEX,
  MAX_QUESTIONS_PER_TEST,
  type CodingConfig,
  type GradeResult,
  type ImportCaseCheck,
  type ImportError,
  type ImportMode,
  type ImportQuestionVerification,
  type McqConfig,
  type McqOption,
  type QuestionInput,
  type TestCase,
  type TestSettings,
} from '@codebattle/shared';
import { grade } from '../grader/index.js';

export type GradeFn = (req: {
  code: string;
  functionName: string;
  cases: TestCase[];
  timeLimitMs?: number;
}) => Promise<GradeResult>;

export function generateTxtTemplate(mode: ImportMode = 'mixed'): string {
  const modeLabel = mode === 'mcq' ? 'MCQ ONLY' : mode === 'coding' ? 'CODING ONLY' : 'MIXED (MCQ + CODING)';
  const defaultTitle =
    mode === 'mcq'
      ? 'JavaScript MCQ Quiz - Sample'
      : mode === 'coding'
        ? 'JavaScript Coding Test - Sample'
        : 'JavaScript Basics - Sample';

  const parts: string[] = [
    `# Code Battle Question Template (${modeLabel})`,
    `# Lines starting with # are comments. Keep the [TEST], ${mode === 'coding' ? '[CODING]' : mode === 'mcq' ? '[MCQ]' : '[MCQ], and [CODING]'} headers.`,
    `# Tip: You can edit this in Notepad, Notes, or paste it into Code Battle directly.`,
    ``,
    `[TEST]`,
    `title: ${defaultTitle}`,
    `description: Sample test. Replace with your own questions.`,
    `duration_minutes: 30`,
    `shuffle_questions: no`,
    `max_violations: 0`,
    `block_paste: yes`,
  ];

  if (mode === 'mcq' || mode === 'mixed') {
    parts.push(
      ``,
      `[MCQ]`,
      `id: M1`,
      `title: typeof null`,
      `question: What does this print?`,
      `code:`,
      `console.log(typeof null);`,
      `end_code`,
      `A: null`,
      `B: object`,
      `C: undefined`,
      `D: number`,
      `answer: B`,
      `points: 10`,
      ``,
      `[MCQ]`,
      `id: M2`,
      `title: Falsy values`,
      `question: Which of these values are falsy?`,
      `A: 0`,
      `B: "0"`,
      `C: NaN`,
      `D: []`,
      `answer: A,C`,
      `points: 10`,
    );
  }

  if (mode === 'coding' || mode === 'mixed') {
    parts.push(
      ``,
      `[CODING]`,
      `id: C1`,
      `title: Sum two numbers`,
      `description: Return the sum of a and b.`,
      `function_name: sum`,
      `points: 20`,
      `time_limit_ms: 1000`,
      `starter_code:`,
      `function sum(a, b) {`,
      `  // write your code`,
      `}`,
      `end_code`,
      `reference_solution:`,
      `function sum(a, b) {`,
      `  return a + b;`,
      `}`,
      `end_code`,
      `case: [2, 3] => 5 | visible`,
      `case: [-1, 1] => 0 | hidden`,
      `case: [1000000, 2000000] => 3000000 | hidden`,
      ``,
      `[CODING]`,
      `id: C2`,
      `title: Reverse a string`,
      `description: Return the string reversed.`,
      `function_name: reverse`,
      `points: 30`,
      `time_limit_ms: 1000`,
      `starter_code:`,
      `function reverse(str) {`,
      `  // write your code`,
      `}`,
      `end_code`,
      `reference_solution:`,
      `function reverse(str) {`,
      `  return [...str].reverse().join("");`,
      `}`,
      `end_code`,
      `case: ["hello"] => "olleh" | visible`,
      `case: [""] => "" | hidden`,
      `case: ["ab cd"] => "dc ba" | hidden`,
      ``,
      `[CODING]`,
      `id: C3`,
      `title: Second largest`,
      `description: Return the second largest distinct number, or null if there is none.`,
      `function_name: secondLargest`,
      `points: 50`,
      `time_limit_ms: 1000`,
      `starter_code:`,
      `function secondLargest(nums) {`,
      `  // write your code`,
      `}`,
      `end_code`,
      `reference_solution:`,
      `function secondLargest(nums) {`,
      `  const u = [...new Set(nums)].sort((a, b) => b - a);`,
      `  return u.length > 1 ? u[1] : null;`,
      `}`,
      `end_code`,
      `case: [[1, 5, 3]] => 3 | visible`,
      `case: [[7, 7, 7]] => null | hidden`,
      `case: [[-5, -2, -9]] => -5 | hidden`,
    );
  }

  parts.push('');
  return parts.join('\n');
}

function parseYesNo(val: string): boolean | null {
  const norm = val.trim().toLowerCase();
  if (norm === 'yes' || norm === 'y' || norm === 'true' || norm === '1') return true;
  if (norm === 'no' || norm === 'n' || norm === 'false' || norm === '0') return false;
  return null;
}

export interface ParsedTxtResult {
  settings: TestSettings;
  questions: QuestionInput[];
  verification: ImportQuestionVerification[];
  errors: ImportError[];
}

export async function buildVerification(
  questions: QuestionInput[],
  ids: (string | undefined)[],
  gradeFn: GradeFn,
): Promise<{ verification: ImportQuestionVerification[]; refErrors: ImportError[] }> {
  const verification: ImportQuestionVerification[] = [];
  const refErrors: ImportError[] = [];

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const id = ids[i];
    if (q.type === 'mcq') {
      const cfg = q.config as McqConfig;
      verification.push({
        questionIndex: i + 1,
        id,
        type: 'mcq',
        title: q.title,
        points: q.points,
        writtenAnswer: cfg.correct,
        options: cfg.options,
      });
    } else {
      const cfg = q.config as CodingConfig;
      if (cfg.referenceSolution && cfg.referenceSolution.trim().length > 0) {
        const res = await gradeFn({
          code: cfg.referenceSolution,
          functionName: cfg.functionName,
          cases: cfg.cases,
          timeLimitMs: cfg.timeLimitMs,
        });
        const cases: ImportCaseCheck[] = cfg.cases.map((c, ci) => {
          const r = res.results[ci];
          return {
            index: ci + 1,
            hidden: c.hidden,
            args: c.args,
            expected: c.expected,
            actual: r?.ok ? r.value : undefined,
            pass: !!r?.pass,
            ok: !!r?.ok,
            error: r?.error,
          };
        });
        verification.push({
          questionIndex: i + 1,
          id,
          type: 'coding',
          title: q.title,
          points: q.points,
          functionName: cfg.functionName,
          hasReferenceSolution: true,
          passed: res.passed,
          total: res.total,
          correct: res.correct,
          cases,
        });
        if (!res.correct) {
          refErrors.push({
            sheet: 'Coding',
            row: i + 1,
            column: 'reference_solution',
            message: `Reference solution for "${id || q.title}" passed ${res.passed}/${res.total} test cases.`,
          });
        }
      } else {
        verification.push({
          questionIndex: i + 1,
          id,
          type: 'coding',
          title: q.title,
          points: q.points,
          functionName: cfg.functionName,
          hasReferenceSolution: false,
          total: cfg.cases.length,
          cases: cfg.cases.map((c, ci) => ({
            index: ci + 1,
            hidden: c.hidden,
            args: c.args,
            expected: c.expected,
            pass: false,
            ok: false,
            error: 'No reference_solution provided',
          })),
        });
      }
    }
  }

  return { verification, refErrors };
}

export async function parseTxtTemplate(
  rawText: string,
  options: {
    mode?: ImportMode;
    checkReferenceSolutions?: boolean;
    gradeFn?: GradeFn;
  } = {},
): Promise<{ ok: true; data: ParsedTxtResult } | { ok: false; errors: ImportError[]; data?: Partial<ParsedTxtResult> }> {
  const mode: ImportMode = options.mode || 'mixed';
  const gradeFn = options.gradeFn || grade;
  const errors: ImportError[] = [];

  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');

  interface Block {
    kind: 'TEST' | 'MCQ' | 'CODING';
    startLine: number;
    lines: Array<{ num: number; text: string }>;
  }

  const blocks: Block[] = [];
  let current: Block | null = null;
  let inCodeBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (inCodeBlock) {
      if (trimmed.toLowerCase() === 'end_code') {
        inCodeBlock = false;
      }
      current?.lines.push({ num: lineNum, text: rawLine });
      continue;
    }

    if (!trimmed || trimmed.startsWith('#')) continue;

    const sectionMatch = trimmed.match(/^\[(TEST|MCQ|CODING)\]$/i);
    if (sectionMatch) {
      const kind = sectionMatch[1].toUpperCase() as 'TEST' | 'MCQ' | 'CODING';
      current = { kind, startLine: lineNum, lines: [] };
      blocks.push(current);
      continue;
    }

    if (!current) {
      errors.push({
        sheet: 'TXT',
        row: lineNum,
        column: 'section',
        message: `Expected [TEST], [MCQ], or [CODING] before "${trimmed.slice(0, 40)}".`,
      });
      continue;
    }

    const low = trimmed.toLowerCase();
    if (low === 'code:' || low === 'starter_code:' || low === 'reference_solution:') {
      inCodeBlock = true;
    }
    current.lines.push({ num: lineNum, text: rawLine });
  }

  if (inCodeBlock) {
    errors.push({
      sheet: 'TXT',
      row: lines.length,
      column: 'end_code',
      message: 'Unclosed code block — add "end_code" on its own line.',
    });
  }

  const testBlock = blocks.find((b) => b.kind === 'TEST');
  const testMap = new Map<string, { val: string; row: number }>();
  if (testBlock) {
    for (const l of testBlock.lines) {
      const idx = l.text.indexOf(':');
      if (idx === -1) continue;
      const k = l.text.slice(0, idx).trim().toLowerCase();
      const v = l.text.slice(idx + 1).trim();
      testMap.set(k, { val: v, row: l.num });
    }
  } else {
    errors.push({ sheet: 'TEST', row: 1, column: 'section', message: 'Missing [TEST] section with test settings.' });
  }

  const title = testMap.get('title')?.val || '';
  if (title.length < 2) {
    errors.push({
      sheet: 'TEST',
      row: testMap.get('title')?.row ?? 1,
      column: 'title',
      message: 'Test title is required (at least 2 characters).',
    });
  }
  const description = testMap.get('description')?.val || null;

  let durationMinutes: number | null = null;
  const durVal = testMap.get('duration_minutes')?.val ?? '';
  if (durVal !== '') {
    const n = Number(durVal);
    if (!Number.isInteger(n) || n < 1 || n > 600) {
      errors.push({
        sheet: 'TEST',
        row: testMap.get('duration_minutes')?.row ?? 1,
        column: 'duration_minutes',
        message: 'duration_minutes must be blank or 1–600.',
      });
    } else {
      durationMinutes = n;
    }
  }

  let shuffleQuestions = false;
  const shufVal = testMap.get('shuffle_questions')?.val ?? '';
  if (shufVal !== '') {
    const parsed = parseYesNo(shufVal);
    if (parsed === null) {
      errors.push({
        sheet: 'TEST',
        row: testMap.get('shuffle_questions')?.row ?? 1,
        column: 'shuffle_questions',
        message: 'shuffle_questions must be yes or no.',
      });
    } else shuffleQuestions = parsed;
  }

  let maxViolations = 0;
  const mvVal = testMap.get('max_violations')?.val ?? '';
  if (mvVal !== '') {
    const n = Number(mvVal);
    if (!Number.isInteger(n) || n < 0 || n > 5) {
      errors.push({
        sheet: 'TEST',
        row: testMap.get('max_violations')?.row ?? 1,
        column: 'max_violations',
        message: 'max_violations must be 0–5.',
      });
    } else maxViolations = n;
  }

  let blockPaste = true;
  const bpVal = testMap.get('block_paste')?.val ?? '';
  if (bpVal !== '') {
    const parsed = parseYesNo(bpVal);
    if (parsed === null) {
      errors.push({
        sheet: 'TEST',
        row: testMap.get('block_paste')?.row ?? 1,
        column: 'block_paste',
        message: 'block_paste must be yes or no.',
      });
    } else blockPaste = parsed;
  }

  const seenIds = new Map<string, string>();
  const questions: QuestionInput[] = [];
  const questionIds: (string | undefined)[] = [];

  for (const b of blocks) {
    if (b.kind === 'TEST') continue;

    if (mode === 'mcq' && b.kind === 'CODING') {
      errors.push({
        sheet: 'CODING',
        row: b.startLine,
        column: 'section',
        message: 'Selected mode is "MCQ Only", but found a [CODING] block. Switch mode to Mixed or remove it.',
      });
      continue;
    }
    if (mode === 'coding' && b.kind === 'MCQ') {
      errors.push({
        sheet: 'MCQ',
        row: b.startLine,
        column: 'section',
        message: 'Selected mode is "Coding Only", but found an [MCQ] block. Switch mode to Mixed or remove it.',
      });
      continue;
    }

    // Parse key/value fields and multiline code blocks
    const fields = new Map<string, { val: string; row: number }>();
    const rawCases: Array<{ val: string; row: number }> = [];
    for (let li = 0; li < b.lines.length; li++) {
      const l = b.lines[li];
      const trimmed = l.text.trim();
      const low = trimmed.toLowerCase();
      if (low === 'code:' || low === 'starter_code:' || low === 'reference_solution:') {
        const key = low.slice(0, -1);
        const buf: string[] = [];
        li++;
        while (li < b.lines.length && b.lines[li].text.trim().toLowerCase() !== 'end_code') {
          buf.push(b.lines[li].text);
          li++;
        }
        fields.set(key, { val: buf.join('\n'), row: l.num });
        continue;
      }
      const colonIdx = l.text.indexOf(':');
      if (colonIdx === -1) {
        errors.push({ sheet: b.kind, row: l.num, column: 'line', message: `Expected "key: value", got "${trimmed.slice(0, 40)}".` });
        continue;
      }
      const k = l.text.slice(0, colonIdx).trim().toLowerCase();
      const v = l.text.slice(colonIdx + 1).trim();
      if (k === 'case') rawCases.push({ val: v, row: l.num });
      else fields.set(k, { val: v, row: l.num });
    }

    const qId = fields.get('id')?.val || '';
    if (!qId) {
      errors.push({ sheet: b.kind, row: b.startLine, column: 'id', message: 'Question id is required.' });
    } else if (seenIds.has(qId.toLowerCase())) {
      errors.push({
        sheet: b.kind,
        row: fields.get('id')?.row ?? b.startLine,
        column: 'id',
        message: `Duplicate question id "${qId}" (already used at ${seenIds.get(qId.toLowerCase())}).`,
      });
    } else {
      seenIds.set(qId.toLowerCase(), `${b.kind} line ${b.startLine}`);
    }

    const qTitle = fields.get('title')?.val || '';
    if (!qTitle) errors.push({ sheet: b.kind, row: b.startLine, column: 'title', message: 'Title is required.' });
    const pointsNum = Number(fields.get('points')?.val ?? '');
    if (!Number.isInteger(pointsNum) || pointsNum <= 0) {
      errors.push({ sheet: b.kind, row: fields.get('points')?.row ?? b.startLine, column: 'points', message: 'Points must be a positive whole number.' });
    }

    if (b.kind === 'MCQ') {
      const prompt = fields.get('question')?.val || fields.get('description')?.val || '';
      if (!prompt) errors.push({ sheet: 'MCQ', row: b.startLine, column: 'question', message: 'question text is required.' });
      const options: McqOption[] = [];
      for (const key of ['A', 'B', 'C', 'D'] as const) {
        const txt = fields.get(key.toLowerCase())?.val || fields.get(`option_${key.toLowerCase()}`)?.val || '';
        if (txt) options.push({ key, text: txt });
      }
      if (!options.some((o) => o.key === 'A') || !options.some((o) => o.key === 'B')) {
        errors.push({ sheet: 'MCQ', row: b.startLine, column: 'A/B', message: 'Options A and B are required.' });
      }
      const ansRaw = fields.get('answer')?.val || fields.get('correct')?.val || '';
      const validSet = new Set(options.map((o) => o.key));
      const correctKeys = [...new Set(ansRaw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))] as ('A' | 'B' | 'C' | 'D')[];
      if (correctKeys.length === 0) {
        errors.push({ sheet: 'MCQ', row: fields.get('answer')?.row ?? b.startLine, column: 'answer', message: 'Specify written answer letter(s), e.g. "answer: B" or "answer: A,C".' });
      } else {
        for (const k of correctKeys) {
          if (!validSet.has(k)) {
            errors.push({
              sheet: 'MCQ',
              row: fields.get('answer')?.row ?? b.startLine,
              column: 'answer',
              message: `Written answer "${k}" does not match a filled option (${[...validSet].join(', ')}).`,
            });
          }
        }
      }
      questions.push({
        type: 'mcq',
        title: qTitle || qId || 'Untitled MCQ',
        body: prompt,
        points: Number.isInteger(pointsNum) && pointsNum > 0 ? pointsNum : 10,
        config: {
          code: fields.get('code')?.val || null,
          options,
          correct: correctKeys.filter((k) => validSet.has(k)),
        },
      });
      questionIds.push(qId || undefined);
    } else {
      const body = fields.get('description')?.val || fields.get('question')?.val || '';
      if (!body) errors.push({ sheet: 'CODING', row: b.startLine, column: 'description', message: 'description is required.' });
      const functionName = fields.get('function_name')?.val || '';
      const starterCode = fields.get('starter_code')?.val || '';
      const refRaw = fields.get('reference_solution')?.val || '';
      const referenceSolution = refRaw.trim().length > 0 ? refRaw : null;

      if (!JS_IDENTIFIER_REGEX.test(functionName)) {
        errors.push({ sheet: 'CODING', row: fields.get('function_name')?.row ?? b.startLine, column: 'function_name', message: `"${functionName}" is not a valid JS identifier.` });
      } else if (!starterCode.includes(functionName)) {
        errors.push({ sheet: 'CODING', row: fields.get('starter_code')?.row ?? b.startLine, column: 'starter_code', message: `starter_code must contain "${functionName}".` });
      }
      if (!starterCode.trim()) {
        errors.push({ sheet: 'CODING', row: b.startLine, column: 'starter_code', message: 'starter_code block is required.' });
      }

      let timeLimitMs = 1000;
      const tlVal = fields.get('time_limit_ms')?.val ?? '';
      if (tlVal !== '') {
        const t = Number(tlVal);
        if (!Number.isInteger(t) || t < 100 || t > 5000) {
          errors.push({ sheet: 'CODING', row: fields.get('time_limit_ms')?.row ?? b.startLine, column: 'time_limit_ms', message: 'time_limit_ms must be 100–5000.' });
        } else timeLimitMs = t;
      }

      const cases: TestCase[] = [];
      for (const rc of rawCases) {
        // Expected format: [2, 3] => 5 | visible   (or hidden)
        const parts = rc.val.split('|').map((s) => s.trim());
        const arrowIdx = parts[0].indexOf('=>');
        if (arrowIdx === -1) {
          errors.push({ sheet: 'CODING', row: rc.row, column: 'case', message: 'Use format: case: [args_json] => expected_json | visible/hidden' });
          continue;
        }
        const argsRaw = parts[0].slice(0, arrowIdx).trim();
        const expRaw = parts[0].slice(arrowIdx + 2).trim();
        const visRaw = (parts[1] || 'visible').toLowerCase();
        const hidden = visRaw === 'hidden' || visRaw === 'yes' || visRaw === 'true';

        let args: unknown[] | null = null;
        try {
          const parsedArgs = JSON.parse(argsRaw);
          if (!Array.isArray(parsedArgs)) {
            errors.push({ sheet: 'CODING', row: rc.row, column: 'case', message: 'Arguments before "=>" must be a JSON array, e.g. [2, 3].' });
          } else args = parsedArgs;
        } catch {
          errors.push({ sheet: 'CODING', row: rc.row, column: 'case', message: `Invalid args JSON: ${argsRaw}` });
        }

        let expected: unknown = undefined;
        let expOk = false;
        try {
          expected = JSON.parse(expRaw);
          expOk = true;
        } catch {
          errors.push({ sheet: 'CODING', row: rc.row, column: 'case', message: `Invalid expected JSON: ${expRaw}` });
        }

        if (args !== null && expOk) {
          cases.push({ args, expected, hidden });
        }
      }

      if (cases.filter((c) => !c.hidden).length < 1) {
        errors.push({ sheet: 'CODING', row: b.startLine, column: 'case', message: `Coding question "${qId || qTitle}" needs at least 1 visible test case.` });
      }
      if (cases.filter((c) => c.hidden).length < 1) {
        errors.push({ sheet: 'CODING', row: b.startLine, column: 'case', message: `Coding question "${qId || qTitle}" needs at least 1 hidden test case.` });
      }

      questions.push({
        type: 'coding',
        title: qTitle || qId || 'Untitled Coding',
        body,
        points: Number.isInteger(pointsNum) && pointsNum > 0 ? pointsNum : 20,
        config: {
          functionName,
          starterCode,
          timeLimitMs,
          referenceSolution,
          cases,
        },
      });
      questionIds.push(qId || undefined);
    }
  }

  if (questions.length < 1) {
    errors.push({ sheet: 'TXT', row: 0, column: '-', message: 'Add at least 1 question.' });
  } else if (questions.length > MAX_QUESTIONS_PER_TEST) {
    errors.push({ sheet: 'TXT', row: 0, column: '-', message: `Maximum ${MAX_QUESTIONS_PER_TEST} questions per test.` });
  }

  const settings: TestSettings = {
    title,
    description,
    durationMinutes,
    shuffleQuestions,
    maxViolations,
    blockPaste,
  };

  // Run reference solution verification so preview shows actual output for all cases even if something failed!
  const { verification, refErrors } =
    options.checkReferenceSolutions !== false && questions.length > 0 && errors.length === 0
      ? await buildVerification(questions, questionIds, gradeFn)
      : { verification: [], refErrors: [] };

  const allErrors = [...errors, ...refErrors];
  if (allErrors.length > 0) {
    return {
      ok: false,
      errors: allErrors,
      data: { settings, questions, verification, errors: allErrors },
    };
  }

  return {
    ok: true,
    data: { settings, questions, verification, errors: [] },
  };
}
