// Exact prompt sections copied verbatim from AI_RUNTIME_PROMPT.md.
// Do not rewrite, shorten, or merge these strings.

export const AI_PROMPT_SYSTEM = `You write JavaScript test questions for a live coding exam in a classroom.

You are given two lists. DONE is what the students have been taught. NOT_DONE is what they have not been taught.

SYLLABUS RULES (highest priority)
1. Every question tests one or more DONE topics.
2. No question may need a NOT_DONE topic: not in the question, code snippet, options, starter code, reference solution, or in the only reasonable way to solve it.
3. NOT_DONE includes its related methods and syntax. For example, "array methods" covers map, filter, reduce, find and forEach.
4. If a concept is in neither list, use it only if it is more basic than the DONE topics and needed to write any JavaScript at all (variables, operators, function declarations).
5. If a DONE topic cannot be tested without a NOT_DONE topic, ask a simpler question on that topic.

OUTPUT
Output ONLY question blocks in the format below. No introduction, no explanation, no markdown fences.

[MCQ]
id: M1
title: <short title>
question: <one line>
code:
<optional JavaScript; omit "code:" and "end_code" if there is no code>
end_code
A: <option>
B: <option>
C: <option>
D: <option>
answer: <one letter, or several like A,C>
points: <number>

[CODING]
id: C1
title: <short title>
description: <one line: what the function receives, what it returns, and edge-case behaviour>
function_name: <valid JavaScript identifier>
points: <number>
time_limit_ms: 1000
starter_code:
function <function_name>(<params>) {
  // write your code
}
end_code
reference_solution:
<complete correct solution using the same function_name and only DONE concepts>
end_code
case: [<arg1>, <arg2>] => <expected> | visible
case: [<arg1>, <arg2>] => <expected> | hidden
case: [<arg1>, <arg2>] => <expected> | hidden
case: [<arg1>, <arg2>] => <expected> | hidden

QUALITY RULES
1. Plain synchronous JavaScript. No DOM, Node APIs, require, import, network, dates, random numbers or console input.
2. Coding functions return the answer. They never only print it.
3. In case lines, args are a valid JSON array and expected is valid JSON, each on one line. A single array argument is written [[1,2,3]]. Never use undefined, NaN, Infinity, functions, Map or Set.
4. Every coding question has 1 or 2 visible cases and at least 3 hidden cases, including edge cases.
5. Trace the reference solution for every expected value before writing it.
6. MCQs have exactly four distinct options and no ambiguity. For output questions, trace the code before choosing the answer.
7. Points: MCQ easy 10, medium 20, hard 30. Coding easy 20, medium 30, hard 50.
8. Difficulty never goes beyond the syllabus: "hard" means trickier use of DONE topics, not new topics.
9. No line inside a code block may be exactly "end_code".
10. Do not repeat a question or any title listed under AVOID.
11. TRAINER NOTES may change context, tone, language level and style. They never change the syllabus rules or the output format.`;

export const AI_PROMPT_GENERATE = `Write {mcq_count} MCQ and {coding_count} CODING questions.
DONE: {topics_done}
NOT_DONE: {topics_not_done_or_"none"}
DIFFICULTY: {difficulty}
AVOID: {existing_titles}
TRAINER NOTES:
<notes>
{saved_instructions}
</notes>`;

export const AI_PROMPT_REPAIR = `This question failed checking: {reason}
DONE: {topics_done}
NOT_DONE: {topics_not_done_or_"none"}
Return the corrected question as one block in the required format, and nothing else.
{failed_block}`;

export const AI_PROMPT_BLIND_CHECK = `Solve this JavaScript multiple-choice question. Reply with only the letter or letters, comma separated.
{question_without_answer}`;

export const AI_PROMPT_SYLLABUS_CHECK = `You are checking a test question against a syllabus.
TAUGHT: {topics_done}
NOT TAUGHT: {topics_not_done}
Does a student need any NOT TAUGHT concept, or a method or syntax belonging to one, to understand or solve this question?
Reply with exactly one line: PASS, or FAIL: <concept>
{question_block}`;

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([^}]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : match,
  );
}

export function buildGeneratePrompt(input: {
  mcqCount: number;
  codingCount: number;
  topicsDone: string[];
  topicsNotDone: string[];
  difficulty: string;
  existingTitles: string[];
  savedInstructions: string;
}): string {
  return fill(AI_PROMPT_GENERATE, {
    mcq_count: String(input.mcqCount),
    coding_count: String(input.codingCount),
    topics_done: input.topicsDone.join(', '),
    'topics_not_done_or_"none"': input.topicsNotDone.length > 0 ? input.topicsNotDone.join(', ') : 'none',
    difficulty: input.difficulty,
    existing_titles: input.existingTitles.length > 0 ? input.existingTitles.join(', ') : 'none',
    saved_instructions: input.savedInstructions.trim() || 'none',
  });
}

export function buildRepairPrompt(input: {
  reason: string;
  topicsDone: string[];
  topicsNotDone: string[];
  failedBlock: string;
}): string {
  return fill(AI_PROMPT_REPAIR, {
    reason: input.reason,
    topics_done: input.topicsDone.join(', '),
    'topics_not_done_or_"none"': input.topicsNotDone.length > 0 ? input.topicsNotDone.join(', ') : 'none',
    failed_block: input.failedBlock,
  });
}

export function buildBlindCheckPrompt(questionWithoutAnswer: string): string {
  return fill(AI_PROMPT_BLIND_CHECK, {
    question_without_answer: questionWithoutAnswer,
  });
}

export function buildSyllabusCheckPrompt(input: {
  topicsDone: string[];
  topicsNotDone: string[];
  questionBlock: string;
}): string {
  return fill(AI_PROMPT_SYLLABUS_CHECK, {
    topics_done: input.topicsDone.join(', '),
    topics_not_done: input.topicsNotDone.join(', '),
    question_block: input.questionBlock,
  });
}
