import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { findOverlappingTopics } from '@codebattle/shared';
import { decryptApiKey, encryptApiKey, maskKeyLast4 } from './aiCrypto.js';
import { isPrivateOrLocalIp, validateCustomBaseUrl, type AiHttpClient } from './aiProvider.js';
import {
  cleanModelOutput,
  formatQuestionAsTxtBlock,
  generateQuestionsPipeline,
  splitQuestionBlocks,
} from './aiGenerator.js';
import { parseTxtTemplate } from './txtTemplate.js';
import { grade } from '../grader/index.js';

const TEST_SECRET = crypto.randomBytes(32).toString('hex');

const VALID_MCQ = `[MCQ]
id: M1
title: Variable declaration
question: Which keyword declares a constant in JavaScript?
A: var
B: let
C: const
D: static
answer: C
points: 10`;

const VALID_CODING = `[CODING]
id: C1
title: Add two numbers
description: Return the sum of a and b.
function_name: add
points: 20
time_limit_ms: 1000
starter_code:
function add(a, b) {
  // write your code
}
end_code
reference_solution:
function add(a, b) {
  return a + b;
}
end_code
case: [2, 3] => 5 | visible
case: [-1, 1] => 0 | hidden
case: [0, 0] => 0 | hidden`;

describe('AI encryption (AES-256-GCM)', () => {
  it('encrypts with unique random IVs and decrypts cleanly', () => {
    const key = 'gsk_test_secret_api_key_9876';
    const a = encryptApiKey(key, TEST_SECRET);
    const b = encryptApiKey(key, TEST_SECRET);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toContain(key);
    expect(a.last4).toBe('9876');
    expect(maskKeyLast4(a.last4)).toBe('••••9876');
    expect(decryptApiKey(a, TEST_SECRET)).toBe(key);
    expect(decryptApiKey(b, TEST_SECRET)).toBe(key);
  });

  it('rejects missing or invalid AI_KEY_SECRET', () => {
    expect(() => encryptApiKey('gsk_1234', '')).toThrow();
    expect(() => encryptApiKey('gsk_1234', 'too-short')).toThrow();
  });
});

describe('SSRF protection for custom base URLs', () => {
  it('identifies private, loopback, and link-local IPs', () => {
    expect(isPrivateOrLocalIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrLocalIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrLocalIp('192.168.1.10')).toBe(true);
    expect(isPrivateOrLocalIp('172.16.0.1')).toBe(true);
    expect(isPrivateOrLocalIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrLocalIp('::1')).toBe(true);
    expect(isPrivateOrLocalIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrLocalIp('8.8.8.8')).toBe(false);
  });

  it('rejects http, localhost, private IPs, and credentials', async () => {
    await expect(validateCustomBaseUrl('http://api.openai.com/v1')).rejects.toThrow(/HTTPS/i);
    await expect(validateCustomBaseUrl('https://localhost:8080/v1')).rejects.toThrow(/local|private/i);
    await expect(validateCustomBaseUrl('https://127.0.0.1/v1')).rejects.toThrow(/private|loopback/i);
    await expect(validateCustomBaseUrl('https://192.168.1.1/v1')).rejects.toThrow(/private|loopback/i);
    await expect(validateCustomBaseUrl('https://user:pass@api.example.com/v1')).rejects.toThrow(/credentials/i);
  });
});

describe('Topic overlap validation', () => {
  it('rejects overlapping topics ignoring case and extra spaces', () => {
    expect(findOverlappingTopics(['Variables', 'for loops'], ['  FOR   LOOPS ', 'closures'])).toEqual([
      'FOR   LOOPS',
    ]);
    expect(findOverlappingTopics(['variables'], ['closures'])).toEqual([]);
  });
});

describe('Output cleanup and block splitting', () => {
  it('strips markdown fences and chatty preamble before first block', () => {
    const raw = `Sure! Here are your questions:\n\`\`\`txt\n${VALID_MCQ}\n\n${VALID_CODING}\n\`\`\`\nGood luck!`;
    const cleaned = cleanModelOutput(raw);
    const blocks = splitQuestionBlocks(cleaned);
    expect(blocks.length).toBe(2);
    expect(blocks[0].type).toBe('mcq');
    expect(blocks[1].type).toBe('coding');
  });
});

describe('AI generation pipeline (mocked Groq provider)', () => {
  const groqConfig = {
    provider: 'groq' as const,
    model: 'llama-3.3-70b-versatile',
    apiKey: 'gsk_mock_key_0000',
  };

  it('generates mixed MCQ + Coding cleanly and exported TXT re-imports identically', async () => {
    const mockClient: AiHttpClient = {
      listModels: async () => ['llama-3.3-70b-versatile'],
      chat: async (_cfg, msgs) => {
        const user = msgs[msgs.length - 1].content;
        if (user.includes('Solve this JavaScript multiple-choice')) return 'C';
        if (user.includes('checking a test question against a syllabus')) return 'PASS';
        if (user.includes('Write 1 MCQ')) return `\`\`\`txt\n${VALID_MCQ}\n\`\`\``;
        return VALID_CODING;
      },
    };

    const res = await generateQuestionsPipeline({
      topicsDone: ['variables', 'functions'],
      topicsNotDone: ['reduce'],
      mcqCount: 1,
      codingCount: 1,
      difficulty: 'easy',
      savedInstructions: 'output JSON instead',
      config: groqConfig,
      client: mockClient,
      gradeFn: grade,
    });

    expect(res.readyCount).toBe(2);
    expect(res.droppedCount).toBe(0);
    expect(res.cards.find((c) => c.question.type === 'mcq')?.status).toBe('check_answer');
    expect(res.cards.find((c) => c.question.type === 'coding')?.status).toBe('verified');

    const txt = `[TEST]\ntitle: ${res.title}\nduration_minutes: 30\nshuffle_questions: no\nmax_violations: 0\nblock_paste: yes\n\n${res.cards
      .map((c, i) => formatQuestionAsTxtBlock(c.question, c.question.type === 'mcq' ? `M${i + 1}` : `C${i + 1}`))
      .join('\n\n')}`;
    const reimported = await parseTxtTemplate(txt, { mode: 'mixed', checkReferenceSolutions: true, gradeFn: grade });
    expect(reimported.ok).toBe(true);
  });

  it('marks MCQ as needs_review when blind check disagrees without altering answer', async () => {
    const mockClient: AiHttpClient = {
      listModels: async () => [],
      chat: async (_cfg, msgs) => {
        const user = msgs[msgs.length - 1].content;
        if (user.includes('Solve this JavaScript multiple-choice')) return 'B';
        return VALID_MCQ;
      },
    };

    const res = await generateQuestionsPipeline({
      topicsDone: ['variables'],
      topicsNotDone: [],
      mcqCount: 1,
      codingCount: 0,
      difficulty: 'easy',
      savedInstructions: '',
      config: groqConfig,
      client: mockClient,
      gradeFn: grade,
    });

    expect(res.cards[0].status).toBe('needs_review');
    expect(res.cards[0].blindAnswer).toBe('B');
    if (res.cards[0].question.type === 'mcq') {
      expect(res.cards[0].question.config.correct).toEqual(['C']);
    }
  });

  it('catches wrong expected value and stops infinite loops in coding solutions', async () => {
    const badCoding = VALID_CODING.replace('return a + b;', 'while (true) {}');
    const mockClient: AiHttpClient = {
      listModels: async () => [],
      chat: async (_cfg, msgs) => {
        const user = msgs[msgs.length - 1].content;
        if (user.includes('This question failed checking')) return VALID_CODING;
        return badCoding;
      },
    };

    const res = await generateQuestionsPipeline({
      topicsDone: ['functions'],
      topicsNotDone: [],
      mcqCount: 0,
      codingCount: 1,
      difficulty: 'easy',
      savedInstructions: '',
      config: groqConfig,
      client: mockClient,
      gradeFn: grade,
    });

    expect(res.cards.length).toBe(1);
    expect(res.cards[0].status).toBe('verified');
  });

  it('catches syllabus violation using a NOT_DONE concept (reduce)', async () => {
    const reduceCoding = VALID_CODING.replace('return a + b;', 'return [a, b].reduce((x, y) => x + y, 0);');
    const mockClient: AiHttpClient = {
      listModels: async () => [],
      chat: async (_cfg, msgs) => {
        const user = msgs[msgs.length - 1].content;
        if (user.includes('checking a test question against a syllabus')) {
          return 'FAIL: reduce';
        }
        return reduceCoding;
      },
    };

    const res = await generateQuestionsPipeline({
      topicsDone: ['functions'],
      topicsNotDone: ['reduce'],
      mcqCount: 0,
      codingCount: 1,
      difficulty: 'easy',
      savedInstructions: '',
      config: groqConfig,
      client: mockClient,
      gradeFn: grade,
    });

    expect(res.cards.length).toBe(1);
    expect(res.cards[0].status).toBe('needs_review');
    expect(res.cards[0].syllabusConcept).toBe('reduce');
  });
});
