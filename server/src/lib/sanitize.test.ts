import { describe, it, expect } from 'vitest';
import {
  toStudentQuestion,
  escapeSpreadsheetCell,
  gradeMcqSelection,
  generateJoinCode,
} from './sanitize.js';
import { JOIN_CODE_REGEX } from '@codebattle/shared';

describe('security & sanitization helpers', () => {
  it('strips correct options, hidden cases, and referenceSolution from student payloads', () => {
    const mcq = toStudentQuestion({
      id: '11111111-1111-1111-1111-111111111111',
      position: 1,
      type: 'mcq',
      title: 'typeof null',
      body: 'What prints?',
      points: 10,
      config: {
        code: 'console.log(typeof null)',
        options: [
          { key: 'A', text: 'null' },
          { key: 'B', text: 'object' },
        ],
        correct: ['B'],
      },
    });
    expect(JSON.stringify(mcq)).not.toContain('correct');

    const coding = toStudentQuestion({
      id: '22222222-2222-2222-2222-222222222222',
      position: 2,
      type: 'coding',
      title: 'Sum',
      body: 'Add a and b',
      points: 20,
      config: {
        functionName: 'sum',
        starterCode: 'function sum(a, b) {}',
        timeLimitMs: 1000,
        referenceSolution: 'function sum(a, b) { return a + b; }',
        cases: [
          { args: [1, 2], expected: 3, hidden: false },
          { args: [77777, 11111], expected: 88888, hidden: true },
        ],
      },
    });
    const raw = JSON.stringify(coding);
    expect(raw).not.toContain('referenceSolution');
    expect(raw).not.toContain('77777');
    expect(raw).not.toContain('88888');
    expect(coding.visibleCases?.length).toBe(1);
    expect(coding.hiddenCaseCount).toBe(1);
  });

  it('escapes spreadsheet formula injection prefixes', () => {
    expect(escapeSpreadsheetCell('=CMD()')).toBe("'=CMD()");
    expect(escapeSpreadsheetCell('+1+1')).toBe("'+1+1");
    expect(escapeSpreadsheetCell('-2+3')).toBe("'-2+3");
    expect(escapeSpreadsheetCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeSpreadsheetCell('Alice')).toBe('Alice');
    expect(escapeSpreadsheetCell(42)).toBe(42);
  });

  it('grades single and multi-select MCQs order-independently', () => {
    expect(gradeMcqSelection(['A', 'C'], ['c', 'a'])).toBe(true);
    expect(gradeMcqSelection(['A', 'C'], ['A'])).toBe(false);
    expect(gradeMcqSelection(['B'], ['B'])).toBe(true);
  });

  it('generates valid 6-character join codes from unambiguous alphabet', () => {
    for (let i = 0; i < 30; i++) {
      expect(generateJoinCode()).toMatch(JOIN_CODE_REGEX);
    }
  });
});
