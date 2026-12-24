import crypto from 'node:crypto';
import type {
  AiDifficulty,
  AiGeneratedCard,
  AiGenerateResponse,
  ImportQuestionVerification,
  QuestionInput,
} from '@codebattle/shared';
import { parseTxtTemplate, type GradeFn } from './txtTemplate.js';
import {
  AI_PROMPT_SYSTEM,
  buildBlindCheckPrompt,
  buildGeneratePrompt,
  buildRepairPrompt,
  buildSyllabusCheckPrompt,
} from './aiPrompts.js';
import {
  AiProviderError,
  type AiHttpClient,
  type AiProviderConfig,
} from './aiProvider.js';

export interface GeneratePipelineInput {
  title?: string;
  durationMinutes?: number | null;
  topicsDone: string[];
  topicsNotDone: string[];
  mcqCount: number;
  codingCount: number;
  difficulty: AiDifficulty;
  savedInstructions: string;
  avoidTitles?: string[];
  config: AiProviderConfig;
  client: AiHttpClient;
  gradeFn: GradeFn;
  signal?: AbortSignal;
}

export function buildDefaultTitle(topicsDone: string[]): string {
  const clean = topicsDone.map((t) => t.trim()).filter(Boolean);
  if (clean.length === 0) return 'AI Generated JavaScript Test';
  const head = clean.slice(0, 3).join(', ');
  const raw = clean.length > 3 ? `${head} & more Quiz` : `${head} Quiz`;
  return raw.slice(0, 120);
}

/**
 * Strips markdown code fences and any conversational preamble before the first [MCQ] or [CODING].
 */
export function cleanModelOutput(raw: string): string {
  let text = raw.replace(/\r\n/g, '\n').trim();
  // Remove outer/inline markdown fences such as ```txt, ```markdown, ```
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*\n?/gm, '').replace(/^```\s*$/gm, '');
  const mcqIdx = text.search(/^\[MCQ\]\s*$/im);
  const codingIdx = text.search(/^\[CODING\]\s*$/im);
  let start = -1;
  if (mcqIdx !== -1 && codingIdx !== -1) start = Math.min(mcqIdx, codingIdx);
  else if (mcqIdx !== -1) start = mcqIdx;
  else if (codingIdx !== -1) start = codingIdx;
  if (start === -1) return '';
  return text.slice(start).trim();
}

/**
 * Splits cleaned model output into individual [MCQ] / [CODING] raw blocks.
 */
export function splitQuestionBlocks(cleaned: string): Array<{ type: 'mcq' | 'coding'; raw: string }> {
  const lines = cleaned.replace(/\r\n/g, '\n').split('\n');
  const blocks: Array<{ type: 'mcq' | 'coding'; lines: string[] }> = [];
  let current: { type: 'mcq' | 'coding'; lines: string[] } | null = null;

  for (const line of lines) {
    const trimmed = line.trim().toUpperCase();
    if (trimmed === '[MCQ]') {
      if (current) blocks.push(current);
      current = { type: 'mcq', lines: ['[MCQ]'] };
      continue;
    }
    if (trimmed === '[CODING]') {
      if (current) blocks.push(current);
      current = { type: 'coding', lines: ['[CODING]'] };
      continue;
    }
    if (trimmed === '[TEST]') {
      // Ignore any model-emitted [TEST] block; the app writes it.
      if (current) blocks.push(current);
      current = null;
      continue;
    }
    if (current) {
      current.lines.push(line);
    }
  }
  if (current) blocks.push(current);

  return blocks.map((b) => ({
    type: b.type,
    raw: b.lines.join('\n').trim(),
  }));
}

function buildAppTestHeader(title: string, durationMinutes: number | null): string {
  const lines = ['[TEST]', `title: ${title.replace(/\r?\n/g, ' ').trim()}`];
  lines.push(`duration_minutes: ${durationMinutes ?? ''}`);
  lines.push('shuffle_questions: no');
  lines.push('max_violations: 0');
  lines.push('block_paste: yes');
  return lines.join('\n');
}

function renumberBlock(raw: string, id: string): string {
  if (/^id:\s*.*$/im.test(raw)) {
    return raw.replace(/^id:\s*.*$/im, `id: ${id}`);
  }
  const lines = raw.split('\n');
  lines.splice(1, 0, `id: ${id}`);
  return lines.join('\n');
}

export function formatQuestionAsTxtBlock(q: QuestionInput, id: string): string {
  if (q.type === 'mcq') {
    const lines = [
      '[MCQ]',
      `id: ${id}`,
      `title: ${q.title.replace(/\r?\n/g, ' ').trim()}`,
      `question: ${q.body.replace(/\r?\n/g, ' ').trim()}`,
    ];
    if (q.config.code && q.config.code.trim()) {
      lines.push('code:');
      lines.push(q.config.code.trimEnd());
      lines.push('end_code');
    }
    for (const opt of q.config.options) {
      lines.push(`${opt.key}: ${opt.text.replace(/\r?\n/g, ' ').trim()}`);
    }
    lines.push(`answer: ${q.config.correct.join(',')}`);
    lines.push(`points: ${q.points}`);
    return lines.join('\n');
  }

  const lines = [
    '[CODING]',
    `id: ${id}`,
    `title: ${q.title.replace(/\r?\n/g, ' ').trim()}`,
    `description: ${q.body.replace(/\r?\n/g, ' ').trim()}`,
    `function_name: ${q.config.functionName}`,
    `points: ${q.points}`,
    `time_limit_ms: ${q.config.timeLimitMs || 1000}`,
    'starter_code:',
    q.config.starterCode.trimEnd(),
    'end_code',
  ];
  if (q.config.referenceSolution && q.config.referenceSolution.trim()) {
    lines.push('reference_solution:');
    lines.push(q.config.referenceSolution.trimEnd());
    lines.push('end_code');
  }
  for (const c of q.config.cases) {
    lines.push(`case: ${JSON.stringify(c.args)} => ${JSON.stringify(c.expected)} | ${c.hidden ? 'hidden' : 'visible'}`);
  }
  return lines.join('\n');
}

function formatMcqWithoutAnswer(q: Extract<QuestionInput, { type: 'mcq' }>): string {
  const lines = [q.body.trim()];
  if (q.config.code && q.config.code.trim()) {
    lines.push('');
    lines.push(q.config.code.trimEnd());
  }
  lines.push('');
  for (const opt of q.config.options) {
    lines.push(`${opt.key}: ${opt.text}`);
  }
  return lines.join('\n');
}

function normalizeAnswerLetters(raw: string): string[] {
  const matches = raw.toUpperCase().match(/[A-D]/g) || [];
  return Array.from(new Set(matches)).sort();
}

function parseSyllabusCheckResponse(raw: string): { pass: boolean; concept?: string } {
  const firstLine = (raw.split(/\r?\n/).find((l) => l.trim().length > 0) || '').trim();
  if (/^FAIL\b/i.test(firstLine)) {
    const idx = firstLine.indexOf(':');
    const concept = idx !== -1 ? firstLine.slice(idx + 1).trim() : firstLine.replace(/^FAIL\s*/i, '').trim();
    return { pass: false, concept: concept || 'untaught concept' };
  }
  return { pass: true };
}

function hasFunctionName(code: string, fnName: string): boolean {
  const escaped = fnName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${escaped}\\b`).test(code);
}

interface VerifiedBlockOutcome {
  card: AiGeneratedCard | null;
  parseOrCodeError?: string;
  syllabusFailedConcept?: string;
}

async function verifySingleBlock(
  rawBlock: string,
  expectedId: string,
  title: string,
  durationMinutes: number | null,
  input: Pick<GeneratePipelineInput, 'topicsDone' | 'topicsNotDone' | 'config' | 'client' | 'gradeFn' | 'signal'>,
): Promise<VerifiedBlockOutcome> {
  const normalizedBlock = renumberBlock(rawBlock, expectedId);
  const fullTxt = `${buildAppTestHeader(title, durationMinutes)}\n\n${normalizedBlock}`;

  // Parse with the existing template parser & validator (runs reference_solution in sandbox grader)
  const parsed = await parseTxtTemplate(fullTxt, {
    mode: 'mixed',
    checkReferenceSolutions: true,
    gradeFn: input.gradeFn,
  });

  if (!parsed.ok || parsed.data.questions.length !== 1) {
    const errMsg = parsed.ok
      ? 'Expected exactly one valid question block.'
      : parsed.errors.map((e) => `${e.column}: ${e.message}`).join('; ');
    return { card: null, parseOrCodeError: errMsg || 'Invalid question format.' };
  }

  const question = parsed.data.questions[0];
  const verification: ImportQuestionVerification | undefined = parsed.data.verification[0];
  const reasons: string[] = [];
  let status: AiGeneratedCard['status'] = question.type === 'mcq' ? 'check_answer' : 'verified';
  let blindAnswer: string | undefined;
  let syllabusConcept: string | undefined;

  if (question.type === 'coding') {
    const fnName = question.config.functionName;
    if (!hasFunctionName(question.config.starterCode, fnName)) {
      return { card: null, parseOrCodeError: `starter_code does not define function "${fnName}".` };
    }
    if (!question.config.referenceSolution || !hasFunctionName(question.config.referenceSolution, fnName)) {
      return { card: null, parseOrCodeError: `reference_solution is missing or does not define function "${fnName}".` };
    }
    // Check starter_code fails at least one test case
    try {
      const starterRes = await input.gradeFn({
        code: question.config.starterCode,
        functionName: fnName,
        cases: question.config.cases,
        timeLimitMs: question.config.timeLimitMs || 1000,
      });
      if (starterRes.correct) {
        return { card: null, parseOrCodeError: 'starter_code already passes all test cases. Provide an empty stub.' };
      }
    } catch {
      // Failing to execute starter_code is acceptable (it is a stub)
    }
  }

  // Syllabus check (when topicsNotDone is not empty)
  if (input.topicsNotDone.length > 0) {
    try {
      const sylRaw = await input.client.chat(
        input.config,
        [
          {
            role: 'user',
            content: buildSyllabusCheckPrompt({
              topicsDone: input.topicsDone,
              topicsNotDone: input.topicsNotDone,
              questionBlock: normalizedBlock,
            }),
          },
        ],
        input.signal,
      );
      const syl = parseSyllabusCheckResponse(sylRaw);
      if (!syl.pass) {
        syllabusConcept = syl.concept || 'untaught concept';
        status = 'needs_review';
        reasons.push(`Uses untaught concept: ${syllabusConcept}`);
      }
    } catch (err) {
      if (input.signal?.aborted) throw err;
      // Do not discard a valid question if syllabus check network call flakes
      status = 'needs_review';
      reasons.push('Syllabus check could not be completed. Review before saving.');
    }
  }

  // Blind check for MCQ (no system message; answer removed)
  if (question.type === 'mcq' && !syllabusConcept) {
    try {
      const blindRaw = await input.client.chat(
        input.config,
        [{ role: 'user', content: buildBlindCheckPrompt(formatMcqWithoutAnswer(question)) }],
        input.signal,
      );
      const blindLetters = normalizeAnswerLetters(blindRaw);
      const statedLetters = [...question.config.correct].map((s) => s.toUpperCase()).sort();
      blindAnswer = blindLetters.join(',');
      if (blindLetters.length === 0 || blindLetters.join(',') !== statedLetters.join(',')) {
        status = 'needs_review';
        reasons.push(
          blindLetters.length > 0
            ? `Answer check disagreed (AI chose ${blindLetters.join(',')}, question says ${statedLetters.join(',')}).`
            : 'Answer check returned an unreadable answer. Verify manually.',
        );
      }
    } catch (err) {
      if (input.signal?.aborted) throw err;
      status = 'needs_review';
      reasons.push('Blind answer check could not be completed. Verify manually.');
    }
  }

  return {
    card: {
      id: crypto.randomUUID(),
      question,
      status,
      reasons,
      confirmed: false,
      syllabusConcept,
      blindAnswer,
      verification,
      rawBlock: normalizedBlock,
    },
    syllabusFailedConcept: syllabusConcept,
  };
}

async function repairLoop(
  initialBlock: string,
  expectedId: string,
  title: string,
  durationMinutes: number | null,
  input: Pick<GeneratePipelineInput, 'topicsDone' | 'topicsNotDone' | 'config' | 'client' | 'gradeFn' | 'signal'>,
): Promise<AiGeneratedCard | null> {
  let currentBlock = initialBlock;
  let lastOutcome: VerifiedBlockOutcome | null = null;

  for (let attempt = 0; attempt <= 2; attempt++) {
    const outcome = await verifySingleBlock(currentBlock, expectedId, title, durationMinutes, input);
    lastOutcome = outcome;

    // Clean pass (or MCQ disagreement that should NOT be auto-rewritten)
    if (outcome.card && !outcome.syllabusFailedConcept) {
      return outcome.card;
    }

    if (attempt === 2) break;

    const reason = outcome.parseOrCodeError
      ? outcome.parseOrCodeError
      : `Question uses untaught concept: ${outcome.syllabusFailedConcept}`;

    try {
      const repairRaw = await input.client.chat(
        input.config,
        [
          { role: 'system', content: AI_PROMPT_SYSTEM },
          {
            role: 'user',
            content: buildRepairPrompt({
              reason,
              topicsDone: input.topicsDone,
              topicsNotDone: input.topicsNotDone,
              failedBlock: currentBlock,
            }),
          },
        ],
        input.signal,
      );
      const cleaned = cleanModelOutput(repairRaw);
      const blocks = splitQuestionBlocks(cleaned);
      if (blocks.length > 0) {
        currentBlock = blocks[0].raw;
      }
    } catch (err) {
      if (input.signal?.aborted) throw err;
      break;
    }
  }

  // If still failing syllabus check after 2 repairs, keep card marked Needs review naming concept
  if (lastOutcome?.card) {
    return lastOutcome.card;
  }
  return null;
}

export async function generateQuestionsPipeline(input: GeneratePipelineInput): Promise<AiGenerateResponse> {
  const title = input.title?.trim() || buildDefaultTitle(input.topicsDone);
  const durationMinutes = input.durationMinutes === undefined ? 30 : input.durationMinutes;
  const requestedCount = input.mcqCount + input.codingCount;

  const batches: Array<{ mcq: number; coding: number }> = [];
  let remMcq = input.mcqCount;
  let remCoding = input.codingCount;
  while (remMcq > 0) {
    const n = Math.min(5, remMcq);
    batches.push({ mcq: n, coding: 0 });
    remMcq -= n;
  }
  while (remCoding > 0) {
    const n = Math.min(2, remCoding);
    batches.push({ mcq: 0, coding: n });
    remCoding -= n;
  }

  const cards: AiGeneratedCard[] = [];
  const warnings: string[] = [];
  const avoidTitles = [...(input.avoidTitles || [])];
  let mcqSeq = 1;
  let codingSeq = 1;
  let unreadableFailures = 0;

  for (const batch of batches) {
    if (input.signal?.aborted) {
      throw new AiProviderError('AI_CANCELLED', 'Generation cancelled.', 499);
    }

    let blocks: Array<{ type: 'mcq' | 'coding'; raw: string }> = [];
    let batchError: Error | null = null;

    // Retry once on unreadable output
    for (let fmtAttempt = 0; fmtAttempt < 2; fmtAttempt++) {
      try {
        const raw = await input.client.chat(
          input.config,
          [
            { role: 'system', content: AI_PROMPT_SYSTEM },
            {
              role: 'user',
              content: buildGeneratePrompt({
                mcqCount: batch.mcq,
                codingCount: batch.coding,
                topicsDone: input.topicsDone,
                topicsNotDone: input.topicsNotDone,
                difficulty: input.difficulty,
                existingTitles: avoidTitles,
                savedInstructions: input.savedInstructions,
              }),
            },
          ],
          input.signal,
        );
        const cleaned = cleanModelOutput(raw);
        blocks = splitQuestionBlocks(cleaned);
        if (blocks.length > 0) {
          batchError = null;
          break;
        }
        batchError = new AiProviderError(
          'AI_UNREADABLE_OUTPUT',
          'This model did not follow the format. Try a stronger model.',
          502,
        );
      } catch (err) {
        if (input.signal?.aborted) throw err;
        batchError = err instanceof Error ? err : new Error('Provider error');
        break;
      }
    }

    if (batchError) {
      if (cards.length === 0 && batch === batches[batches.length - 1]) {
        throw batchError;
      }
      if (batchError instanceof AiProviderError && batchError.code === 'AI_UNREADABLE_OUTPUT') {
        unreadableFailures++;
      }
      warnings.push(batchError.message);
      continue;
    }

    const pending = blocks.map((block) => {
      const expectedId = block.type === 'mcq' ? `M${mcqSeq++}` : `C${codingSeq++}`;
      return repairLoop(block.raw, expectedId, title, durationMinutes, input);
    });
    const verifiedCards = await Promise.all(pending);
    for (const card of verifiedCards) {
      if (card) {
        avoidTitles.push(card.question.title);
        cards.push(card);
      }
    }
  }

  if (cards.length === 0 && unreadableFailures > 0) {
    throw new AiProviderError(
      'AI_UNREADABLE_OUTPUT',
      'This model did not follow the format. Try a stronger model.',
      502,
    );
  }

  const droppedCount = Math.max(0, requestedCount - cards.length);
  return {
    title,
    durationMinutes,
    topicsDone: input.topicsDone,
    topicsNotDone: input.topicsNotDone,
    difficulty: input.difficulty,
    requestedCount,
    readyCount: cards.length,
    droppedCount,
    cards,
    warnings,
  };
}

export async function regenerateSingleQuestion(input: {
  type: 'mcq' | 'coding';
  topicsDone: string[];
  topicsNotDone: string[];
  difficulty: AiDifficulty;
  savedInstructions: string;
  avoidTitles: string[];
  reason?: string;
  failedBlock?: string;
  config: AiProviderConfig;
  client: AiHttpClient;
  gradeFn: GradeFn;
  signal?: AbortSignal;
}): Promise<AiGeneratedCard> {
  const userPrompt =
    input.reason && input.failedBlock
      ? buildRepairPrompt({
          reason: input.reason,
          topicsDone: input.topicsDone,
          topicsNotDone: input.topicsNotDone,
          failedBlock: input.failedBlock,
        })
      : buildGeneratePrompt({
          mcqCount: input.type === 'mcq' ? 1 : 0,
          codingCount: input.type === 'coding' ? 1 : 0,
          topicsDone: input.topicsDone,
          topicsNotDone: input.topicsNotDone,
          difficulty: input.difficulty,
          existingTitles: input.avoidTitles,
          savedInstructions: input.savedInstructions,
        });

  const raw = await input.client.chat(
    input.config,
    [
      { role: 'system', content: AI_PROMPT_SYSTEM },
      { role: 'user', content: userPrompt },
    ],
    input.signal,
  );
  const cleaned = cleanModelOutput(raw);
  const blocks = splitQuestionBlocks(cleaned);
  if (blocks.length === 0) {
    throw new AiProviderError(
      'AI_UNREADABLE_OUTPUT',
      'This model did not follow the format. Try a stronger model.',
      502,
    );
  }
  const expectedId = input.type === 'mcq' ? 'M1' : 'C1';
  const card = await repairLoop(blocks[0].raw, expectedId, 'Single Question Check', 30, input);
  if (!card) {
    throw new AiProviderError(
      'AI_REPAIR_FAILED',
      'Could not generate a valid verified question. Try again or pick a stronger model.',
      502,
    );
  }
  return card;
}
