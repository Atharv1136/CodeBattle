import ExcelJS from 'exceljs';
import {
  JS_IDENTIFIER_REGEX,
  MAX_QUESTIONS_PER_TEST,
  type ImportError,
  type ImportMode,
  type ImportQuestionVerification,
  type QuestionInput,
  type TestSettings,
  type TestCase,
  type McqOption,
} from '@codebattle/shared';
import { grade } from '../grader/index.js';
import { escapeSpreadsheetCell } from '../lib/sanitize.js';
import { buildVerification } from './txtTemplate.js';

const EXPECTED_HEADERS = {
  Test: ['setting', 'value'],
  MCQ: ['id', 'title', 'question', 'code_snippet', 'option_a', 'option_b', 'option_c', 'option_d', 'correct', 'points'],
  Coding: ['id', 'title', 'description', 'function_name', 'starter_code', 'points', 'time_limit_ms', 'reference_solution'],
  TestCases: ['question_id', 'args_json', 'expected_json', 'hidden'],
} as const;

function cellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text).join('').trim();
    }
    if ('text' in val && val.text !== undefined) return String(val.text).trim();
    if ('result' in val && val.result !== undefined) return String(val.result).trim();
    return String(val).trim();
  }
  return String(val).trim();
}

function cellToRawString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text).join('');
    }
    if ('text' in val && val.text !== undefined) return String(val.text);
    if ('result' in val && val.result !== undefined) return String(val.result);
    return String(val);
  }
  return String(val);
}

function parseYesNo(val: string): boolean | null {
  const norm = val.trim().toLowerCase();
  if (norm === 'yes' || norm === 'y' || norm === 'true' || norm === '1') return true;
  if (norm === 'no' || norm === 'n' || norm === 'false' || norm === '0') return false;
  return null;
}

function isRowEmpty(row: ExcelJS.Row, colCount: number): boolean {
  for (let c = 1; c <= colCount; c++) {
    if (cellToString(row.getCell(c).value) !== '') return false;
  }
  return true;
}

function checkHeaders(
  ws: ExcelJS.Worksheet,
  sheetName: keyof typeof EXPECTED_HEADERS,
  errors: ImportError[],
): boolean {
  const expected = EXPECTED_HEADERS[sheetName];
  const row = ws.getRow(1);
  let ok = true;
  for (let i = 0; i < expected.length; i++) {
    const actual = cellToString(row.getCell(i + 1).value);
    if (actual !== expected[i]) {
      ok = false;
      errors.push({
        sheet: sheetName,
        row: 1,
        column: String.fromCharCode(65 + i),
        message: `Expected header "${expected[i]}" but found "${actual || '(empty)'}".`,
      });
    }
  }
  return ok;
}

export interface ParsedImport {
  settings: TestSettings;
  questions: QuestionInput[];
  verification: ImportQuestionVerification[];
}

export async function parseQuestionWorkbook(
  buffer: Buffer,
  options: { checkReferenceSolutions?: boolean; mode?: ImportMode } = { checkReferenceSolutions: true },
): Promise<{ ok: true; data: ParsedImport } | { ok: false; errors: ImportError[]; data?: Partial<ParsedImport> }> {
  const errors: ImportError[] = [];
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    return {
      ok: false,
      errors: [{ sheet: 'File', row: 0, column: '-', message: 'Could not read .xlsx file. Make sure it is a valid Excel workbook.' }],
    };
  }

  const testWs = wb.getWorksheet('Test');
  const mcqWs = wb.getWorksheet('MCQ');
  const codingWs = wb.getWorksheet('Coding');
  const casesWs = wb.getWorksheet('TestCases');

  for (const [name, ws] of [
    ['Test', testWs],
    ['MCQ', mcqWs],
    ['Coding', codingWs],
    ['TestCases', casesWs],
  ] as const) {
    if (!ws) {
      errors.push({ sheet: name, row: 1, column: '-', message: `Missing required sheet "${name}".` });
    }
  }
  if (!testWs || !mcqWs || !codingWs || !casesWs) {
    return { ok: false, errors };
  }

  checkHeaders(testWs, 'Test', errors);
  checkHeaders(mcqWs, 'MCQ', errors);
  checkHeaders(codingWs, 'Coding', errors);
  checkHeaders(casesWs, 'TestCases', errors);

  // 1. Parse Test sheet
  const settingsMap = new Map<string, { value: string; row: number }>();
  testWs.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || isRowEmpty(row, 2)) return;
    const key = cellToString(row.getCell(1).value).toLowerCase();
    const val = cellToString(row.getCell(2).value);
    if (key) settingsMap.set(key, { value: val, row: rowNumber });
  });

  const titleEntry = settingsMap.get('title');
  const title = titleEntry?.value || '';
  if (!title || title.length < 2) {
    errors.push({
      sheet: 'Test',
      row: titleEntry?.row ?? 2,
      column: 'value',
      message: 'Test title is required (at least 2 characters).',
    });
  }

  const description = settingsMap.get('description')?.value || null;

  let durationMinutes: number | null = null;
  const durEntry = settingsMap.get('duration_minutes');
  if (durEntry && durEntry.value !== '') {
    const num = Number(durEntry.value);
    if (!Number.isInteger(num) || num < 1 || num > 600) {
      errors.push({
        sheet: 'Test',
        row: durEntry.row,
        column: 'value',
        message: 'duration_minutes must be blank (no timer) or a whole number between 1 and 600.',
      });
    } else {
      durationMinutes = num;
    }
  }

  let shuffleQuestions = false;
  const shufEntry = settingsMap.get('shuffle_questions');
  if (shufEntry && shufEntry.value !== '') {
    const parsed = parseYesNo(shufEntry.value);
    if (parsed === null) {
      errors.push({
        sheet: 'Test',
        row: shufEntry.row,
        column: 'value',
        message: 'shuffle_questions must be yes or no.',
      });
    } else {
      shuffleQuestions = parsed;
    }
  }

  let maxViolations = 0;
  const maxVEntry = settingsMap.get('max_violations');
  if (maxVEntry && maxVEntry.value !== '') {
    const num = Number(maxVEntry.value);
    if (!Number.isInteger(num) || num < 0 || num > 5) {
      errors.push({
        sheet: 'Test',
        row: maxVEntry.row,
        column: 'value',
        message: 'max_violations must be a whole number between 0 and 5.',
      });
    } else {
      maxViolations = num;
    }
  }

  let blockPaste = true;
  const bpEntry = settingsMap.get('block_paste');
  if (bpEntry && bpEntry.value !== '') {
    const parsed = parseYesNo(bpEntry.value);
    if (parsed === null) {
      errors.push({
        sheet: 'Test',
        row: bpEntry.row,
        column: 'value',
        message: 'block_paste must be yes or no.',
      });
    } else {
      blockPaste = parsed;
    }
  }

  const seenIds = new Map<string, string>();
  const questions: QuestionInput[] = [];

  // 2. Parse MCQ sheet
  mcqWs.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || isRowEmpty(row, 10)) return;
    const id = cellToString(row.getCell(1).value);
    const qTitle = cellToString(row.getCell(2).value);
    const prompt = cellToRawString(row.getCell(3).value).trim();
    const snippetRaw = cellToRawString(row.getCell(4).value);
    const codeSnippet = snippetRaw.trim().length > 0 ? snippetRaw : null;
    const optTexts = {
      A: cellToString(row.getCell(5).value),
      B: cellToString(row.getCell(6).value),
      C: cellToString(row.getCell(7).value),
      D: cellToString(row.getCell(8).value),
    };
    const correctRaw = cellToString(row.getCell(9).value);
    const pointsRaw = cellToString(row.getCell(10).value);

    if (!id) {
      errors.push({ sheet: 'MCQ', row: rowNumber, column: 'id', message: 'Question id is required.' });
    } else if (seenIds.has(id.toLowerCase())) {
      errors.push({
        sheet: 'MCQ',
        row: rowNumber,
        column: 'id',
        message: `Duplicate question id "${id}" (already used in ${seenIds.get(id.toLowerCase())}).`,
      });
    } else {
      seenIds.set(id.toLowerCase(), `MCQ row ${rowNumber}`);
    }

    if (!qTitle) errors.push({ sheet: 'MCQ', row: rowNumber, column: 'title', message: 'Title is required.' });
    if (!prompt) errors.push({ sheet: 'MCQ', row: rowNumber, column: 'question', message: 'Question text is required.' });

    const options: McqOption[] = [];
    for (const key of ['A', 'B', 'C', 'D'] as const) {
      if (optTexts[key]) options.push({ key, text: optTexts[key] });
    }
    if (!optTexts.A || !optTexts.B) {
      errors.push({ sheet: 'MCQ', row: rowNumber, column: 'option_a/option_b', message: 'Options A and B are required.' });
    }

    const correctKeys = correctRaw
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const validKeySet = new Set(options.map((o) => o.key));
    const uniqueCorrect = [...new Set(correctKeys)] as ('A' | 'B' | 'C' | 'D')[];
    if (uniqueCorrect.length === 0) {
      errors.push({ sheet: 'MCQ', row: rowNumber, column: 'correct', message: 'Specify at least one correct option letter (e.g. B or A,C).' });
    } else {
      for (const k of uniqueCorrect) {
        if (!['A', 'B', 'C', 'D'].includes(k) || !validKeySet.has(k)) {
          errors.push({
            sheet: 'MCQ',
            row: rowNumber,
            column: 'correct',
            message: `Correct option "${k}" does not match a filled option (${[...validKeySet].join(', ')}).`,
          });
        }
      }
    }

    const points = Number(pointsRaw);
    if (!Number.isInteger(points) || points <= 0) {
      errors.push({ sheet: 'MCQ', row: rowNumber, column: 'points', message: 'Points must be a positive whole number.' });
    }

    questions.push({
      type: 'mcq',
      title: qTitle || id || 'Untitled MCQ',
      body: prompt || '',
      points: Number.isInteger(points) && points > 0 ? points : 1,
      config: {
        code: codeSnippet,
        options,
        correct: uniqueCorrect.filter((k) => validKeySet.has(k)),
      },
    });
  });

  // 3. Parse Coding sheet + collect TestCases
  interface CodingDraft {
    id: string;
    row: number;
    title: string;
    body: string;
    functionName: string;
    starterCode: string;
    points: number;
    timeLimitMs: number;
    referenceSolution: string | null;
    cases: TestCase[];
  }
  const codingDrafts: CodingDraft[] = [];
  const codingById = new Map<string, CodingDraft>();

  codingWs.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || isRowEmpty(row, 8)) return;
    const id = cellToString(row.getCell(1).value);
    const qTitle = cellToString(row.getCell(2).value);
    const body = cellToRawString(row.getCell(3).value).trim();
    const functionName = cellToString(row.getCell(4).value);
    const starterCode = cellToRawString(row.getCell(5).value);
    const pointsRaw = cellToString(row.getCell(6).value);
    const timeLimitRaw = cellToString(row.getCell(7).value);
    const refRaw = cellToRawString(row.getCell(8).value);
    const referenceSolution = refRaw.trim().length > 0 ? refRaw : null;

    if (!id) {
      errors.push({ sheet: 'Coding', row: rowNumber, column: 'id', message: 'Question id is required.' });
    } else if (seenIds.has(id.toLowerCase())) {
      errors.push({
        sheet: 'Coding',
        row: rowNumber,
        column: 'id',
        message: `Duplicate question id "${id}" (already used in ${seenIds.get(id.toLowerCase())}).`,
      });
    } else {
      seenIds.set(id.toLowerCase(), `Coding row ${rowNumber}`);
    }

    if (!qTitle) errors.push({ sheet: 'Coding', row: rowNumber, column: 'title', message: 'Title is required.' });
    if (!body) errors.push({ sheet: 'Coding', row: rowNumber, column: 'description', message: 'Description is required.' });

    if (!JS_IDENTIFIER_REGEX.test(functionName)) {
      errors.push({
        sheet: 'Coding',
        row: rowNumber,
        column: 'function_name',
        message: `"${functionName}" is not a valid JavaScript identifier.`,
      });
    } else if (!starterCode.includes(functionName)) {
      errors.push({
        sheet: 'Coding',
        row: rowNumber,
        column: 'starter_code',
        message: `starter_code must define/contain "${functionName}".`,
      });
    }

    if (!starterCode.trim()) {
      errors.push({ sheet: 'Coding', row: rowNumber, column: 'starter_code', message: 'starter_code is required.' });
    }

    const points = Number(pointsRaw);
    if (!Number.isInteger(points) || points <= 0) {
      errors.push({ sheet: 'Coding', row: rowNumber, column: 'points', message: 'Points must be a positive whole number.' });
    }

    let timeLimitMs = 1000;
    if (timeLimitRaw !== '') {
      const t = Number(timeLimitRaw);
      if (!Number.isInteger(t) || t < 100 || t > 5000) {
        errors.push({
          sheet: 'Coding',
          row: rowNumber,
          column: 'time_limit_ms',
          message: 'time_limit_ms must be between 100 and 5000.',
        });
      } else {
        timeLimitMs = t;
      }
    }

    const draft: CodingDraft = {
      id,
      row: rowNumber,
      title: qTitle || id || 'Untitled Coding',
      body,
      functionName,
      starterCode,
      points: Number.isInteger(points) && points > 0 ? points : 1,
      timeLimitMs,
      referenceSolution,
      cases: [],
    };
    codingDrafts.push(draft);
    if (id && !codingById.has(id.toLowerCase())) {
      codingById.set(id.toLowerCase(), draft);
    }
  });

  // 4. Parse TestCases sheet
  casesWs.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || isRowEmpty(row, 4)) return;
    const qId = cellToString(row.getCell(1).value);
    const argsRaw = cellToRawString(row.getCell(2).value).trim();
    const expectedRaw = cellToRawString(row.getCell(3).value).trim();
    const hiddenRaw = cellToString(row.getCell(4).value);

    const target = codingById.get(qId.toLowerCase());
    if (!target) {
      errors.push({
        sheet: 'TestCases',
        row: rowNumber,
        column: 'question_id',
        message: `No Coding question found with id "${qId}".`,
      });
      return;
    }

    let args: unknown[] | null = null;
    try {
      const parsed = JSON.parse(argsRaw);
      if (!Array.isArray(parsed)) {
        errors.push({
          sheet: 'TestCases',
          row: rowNumber,
          column: 'args_json',
          message: 'args_json must parse to a JSON array (e.g. [2, 3] or [[1, 2]]).',
        });
      } else {
        args = parsed;
      }
    } catch {
      errors.push({
        sheet: 'TestCases',
        row: rowNumber,
        column: 'args_json',
        message: `Invalid JSON in args_json: ${argsRaw || '(empty)'}`,
      });
    }

    let expected: unknown = undefined;
    let expectedOk = false;
    try {
      expected = JSON.parse(expectedRaw);
      expectedOk = true;
    } catch {
      errors.push({
        sheet: 'TestCases',
        row: rowNumber,
        column: 'expected_json',
        message: `Invalid JSON in expected_json: ${expectedRaw || '(empty)'}`,
      });
    }

    const hidden = parseYesNo(hiddenRaw);
    if (hidden === null) {
      errors.push({
        sheet: 'TestCases',
        row: rowNumber,
        column: 'hidden',
        message: 'hidden must be yes or no.',
      });
    }

    if (args !== null && expectedOk && hidden !== null) {
      target.cases.push({ args, expected, hidden });
    }
  });

  // Verify visible + hidden counts & optional reference solution
  for (const draft of codingDrafts) {
    const visibleCount = draft.cases.filter((c) => !c.hidden).length;
    const hiddenCount = draft.cases.filter((c) => c.hidden).length;
    if (visibleCount < 1) {
      errors.push({
        sheet: 'TestCases',
        row: draft.row,
        column: 'hidden',
        message: `Coding question "${draft.id}" needs at least 1 visible test case (hidden = no).`,
      });
    }
    if (hiddenCount < 1) {
      errors.push({
        sheet: 'TestCases',
        row: draft.row,
        column: 'hidden',
        message: `Coding question "${draft.id}" needs at least 1 hidden test case (hidden = yes).`,
      });
    }
    questions.push({
      type: 'coding',
      title: draft.title,
      body: draft.body,
      points: draft.points,
      config: {
        functionName: draft.functionName,
        starterCode: draft.starterCode,
        timeLimitMs: draft.timeLimitMs,
        referenceSolution: draft.referenceSolution,
        cases: draft.cases,
      },
    });
  }

  if (questions.length < 1) {
    errors.push({ sheet: 'File', row: 0, column: '-', message: 'Add at least 1 question in MCQ or Coding.' });
  } else if (questions.length > MAX_QUESTIONS_PER_TEST) {
    errors.push({
      sheet: 'File',
      row: 0,
      column: '-',
      message: `Maximum ${MAX_QUESTIONS_PER_TEST} questions per test (found ${questions.length}).`,
    });
  }

  // Enforce mode if user explicitly selected MCQ Only or Coding Only
  if (options.mode === 'mcq' && questions.some((q) => q.type === 'coding')) {
    errors.push({
      sheet: 'Coding',
      row: 2,
      column: '-',
      message: 'Selected mode is "MCQ Only", but this workbook contains Coding questions.',
    });
  }
  if (options.mode === 'coding' && questions.some((q) => q.type === 'mcq')) {
    errors.push({
      sheet: 'MCQ',
      row: 2,
      column: '-',
      message: 'Selected mode is "Coding Only", but this workbook contains MCQ questions.',
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // Optional: validate supplied reference solutions against ALL cases and capture actual output
  let verification: ImportQuestionVerification[] = [];
  if (options.checkReferenceSolutions !== false) {
    const qIds = questions.map((q) => {
      if (q.type === 'coding') {
        const match = codingDrafts.find((d) => d.title === q.title && d.functionName === (q.config as { functionName: string }).functionName);
        return match?.id;
      }
      return undefined;
    });
    const built = await buildVerification(questions, qIds, grade);
    verification = built.verification;
    if (built.refErrors.length > 0) {
      return {
        ok: false,
        errors: built.refErrors,
        data: {
          settings: {
            title,
            description,
            durationMinutes,
            shuffleQuestions,
            maxViolations,
            blockPaste,
          },
          questions,
          verification,
        },
      };
    }
  }

  return {
    ok: true,
    data: {
      settings: {
        title,
        description,
        durationMinutes,
        shuffleQuestions,
        maxViolations,
        blockPaste,
      },
      questions,
      verification,
    },
  };
}

export async function generateTemplateWorkbook(mode: ImportMode = 'mixed'): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Code Battle';

  const headerStyle = (ws: ExcelJS.Worksheet) => {
    const row = ws.getRow(1);
    row.font = { bold: true, color: { argb: 'FFE8ECF8' } };
    row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF121A2F' } };
    row.alignment = { vertical: 'middle' };
    row.height = 24;
  };

  const defaultTitle =
    mode === 'mcq'
      ? 'JavaScript MCQ Quiz - Sample'
      : mode === 'coding'
        ? 'JavaScript Coding Test - Sample'
        : 'JavaScript Basics - Sample';

  const inst = wb.addWorksheet('Instructions');
  inst.columns = [{ width: 100 }];
  const lines = [
    `Code Battle question template (version 1 — ${mode.toUpperCase()})`,
    'Fill the Test, MCQ, Coding and TestCases sheets, then upload this file in the Code Battle trainer dashboard.',
    'Legend: dark header row = do not rename or reorder. Every cell below a header is yours to edit.',
    'The rows already filled in are examples showing the expected format. Delete or replace them before a real test.',
    'Do not rename sheets. Leave a sheet empty (header only) if you have no questions of that type.',
    'Every question id must be unique across MCQ and Coding (M1, M2 ... C1, C2 ...).',
    "MCQ: 'correct' is one letter (B) or several separated by commas (A,C). Options C and D are optional.",
    "Coding: the student writes a function. 'function_name' must match the name in starter_code.",
    "TestCases: 'args_json' is a JSON ARRAY of the arguments, e.g. [2,3] or [[1,2,3]] for a single array argument.",
    'TestCases: \'expected_json\' is JSON, e.g. 5, "olleh" (with quotes), true, [1,2].',
    'Each coding question needs at least 1 visible and 1 hidden test case. Hidden cases are never shown to students.',
    'duration_minutes: leave blank for no timer. max_violations: 0 means the first tab switch auto-submits.',
    'Coding points are awarded only when ALL test cases pass. reference_solution is optional; if given, it is verified on upload.',
  ];
  lines.forEach((line, idx) => {
    const r = inst.addRow([line]);
    if (idx === 0) r.font = { bold: true, size: 14, color: { argb: 'FF5B5BD6' } };
  });

  const testWs = wb.addWorksheet('Test');
  testWs.columns = [
    { header: 'setting', key: 'setting', width: 24 },
    { header: 'value', key: 'value', width: 52 },
  ];
  headerStyle(testWs);
  testWs.addRows([
    ['title', defaultTitle],
    ['description', 'Sample test. Replace with your own.'],
    ['duration_minutes', 30],
    ['shuffle_questions', 'no'],
    ['max_violations', 0],
    ['block_paste', 'yes'],
  ]);

  const mcqWs = wb.addWorksheet('MCQ');
  mcqWs.columns = [
    { header: 'id', width: 10 },
    { header: 'title', width: 24 },
    { header: 'question', width: 38 },
    { header: 'code_snippet', width: 32 },
    { header: 'option_a', width: 18 },
    { header: 'option_b', width: 18 },
    { header: 'option_c', width: 18 },
    { header: 'option_d', width: 18 },
    { header: 'correct', width: 12 },
    { header: 'points', width: 10 },
  ];
  headerStyle(mcqWs);
  if (mode === 'mcq' || mode === 'mixed') {
    mcqWs.addRows([
      ['M1', 'typeof null', 'What does this print?', 'console.log(typeof null);', 'null', 'object', 'undefined', 'number', 'B', 10],
      ['M2', 'Falsy values', 'Which of these values are falsy?', '', '0', '"0"', 'NaN', '[]', 'A,C', 10],
    ]);
  }

  const codingWs = wb.addWorksheet('Coding');
  codingWs.columns = [
    { header: 'id', width: 10 },
    { header: 'title', width: 22 },
    { header: 'description', width: 42 },
    { header: 'function_name', width: 18 },
    { header: 'starter_code', width: 34 },
    { header: 'points', width: 10 },
    { header: 'time_limit_ms', width: 14 },
    { header: 'reference_solution', width: 40 },
  ];
  headerStyle(codingWs);
  if (mode === 'coding' || mode === 'mixed') {
    codingWs.addRows([
      ['C1', 'Sum two numbers', 'Return the sum of a and b.', 'sum', 'function sum(a, b) {\n  // write your code\n}', 20, 1000, 'function sum(a, b) {\n  return a + b;\n}'],
      ['C2', 'Reverse a string', 'Return the string reversed.', 'reverse', 'function reverse(str) {\n  // write your code\n}', 30, 1000, 'function reverse(str) {\n  return [...str].reverse().join("");\n}'],
      ['C3', 'Second largest', 'Return the second largest distinct number, or null if there is none.', 'secondLargest', 'function secondLargest(nums) {\n  // write your code\n}', 50, 1000, 'function secondLargest(nums) {\n  const u = [...new Set(nums)].sort((a, b) => b - a);\n  return u.length > 1 ? u[1] : null;\n}'],
    ]);
  }

  const casesWs = wb.addWorksheet('TestCases');
  casesWs.columns = [
    { header: 'question_id', width: 14 },
    { header: 'args_json', width: 26 },
    { header: 'expected_json', width: 24 },
    { header: 'hidden', width: 10 },
  ];
  headerStyle(casesWs);
  if (mode === 'coding' || mode === 'mixed') {
    casesWs.addRows([
      ['C1', '[2,3]', '5', 'no'],
      ['C1', '[-1,1]', '0', 'yes'],
      ['C1', '[1000000,2000000]', '3000000', 'yes'],
      ['C2', '["hello"]', '"olleh"', 'no'],
      ['C2', '[""]', '""', 'yes'],
      ['C2', '["ab cd"]', '"dc ba"', 'yes'],
      ['C3', '[[1,5,3]]', '3', 'no'],
      ['C3', '[[7,7,7]]', 'null', 'yes'],
      ['C3', '[[-5,-2,-9]]', '-5', 'yes'],
    ]);
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

export interface ExportRow {
  rank: number;
  name: string;
  rollNo: string | null;
  status: string;
  score: number;
  solvedCount: number;
  finishMs: number | null;
  wrongCount: number;
  violationCount: number;
}

export async function generateExportXlsx(title: string, rows: ExportRow[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Code Battle';
  const ws = wb.addWorksheet('Results');
  ws.columns = [
    { header: 'Rank', width: 8 },
    { header: 'Name', width: 28 },
    { header: 'Roll No', width: 18 },
    { header: 'Status', width: 14 },
    { header: 'Score', width: 10 },
    { header: 'Solved', width: 10 },
    { header: 'Time (s)', width: 12 },
    { header: 'Wrong Tries', width: 12 },
    { header: 'Violations', width: 12 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    ws.addRow([
      r.rank,
      escapeSpreadsheetCell(r.name),
      escapeSpreadsheetCell(r.rollNo || ''),
      escapeSpreadsheetCell(r.status),
      r.score,
      r.solvedCount,
      r.finishMs !== null ? Number((r.finishMs / 1000).toFixed(1)) : '',
      r.wrongCount,
      r.violationCount,
    ]);
  }
  const summary = wb.addWorksheet('Info');
  summary.addRow(['Test', escapeSpreadsheetCell(title)]);
  summary.addRow(['Exported At', new Date().toISOString()]);
  summary.addRow(['Participants', rows.length]);
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

export function generateExportCsv(rows: ExportRow[]): string {
  const header = ['Rank', 'Name', 'Roll No', 'Status', 'Score', 'Solved', 'Time (s)', 'Wrong Tries', 'Violations'];
  const csvCell = (val: unknown) => {
    const escaped = String(escapeSpreadsheetCell(val));
    if (/[",\n\r]/.test(escaped)) {
      return `"${escaped.replace(/"/g, '""')}"`;
    }
    return escaped;
  };
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.rank,
        r.name,
        r.rollNo || '',
        r.status,
        r.score,
        r.solvedCount,
        r.finishMs !== null ? (r.finishMs / 1000).toFixed(1) : '',
        r.wrongCount,
        r.violationCount,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\r\n');
}
