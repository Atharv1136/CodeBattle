import { describe, it, expect } from 'vitest';
import { generateTxtTemplate, parseTxtTemplate } from './txtTemplate.js';

describe('TXT template generator and parser', () => {
  it('generates and parses MCQ-only template with written answers', async () => {
    const txt = generateTxtTemplate('mcq');
    const res = await parseTxtTemplate(txt, { mode: 'mcq', checkReferenceSolutions: true });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.questions.length).toBe(2);
      expect(res.data.questions.every((q) => q.type === 'mcq')).toBe(true);
      expect(res.data.verification[0].writtenAnswer).toEqual(['B']);
      expect(res.data.verification[1].writtenAnswer).toEqual(['A', 'C']);
    }
  });

  it('generates and parses Coding-only template and captures actual output for all 3 test cases', async () => {
    const txt = generateTxtTemplate('coding');
    const res = await parseTxtTemplate(txt, { mode: 'coding', checkReferenceSolutions: true });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.questions.length).toBe(3);
      expect(res.data.questions.every((q) => q.type === 'coding')).toBe(true);
      for (const v of res.data.verification) {
        expect(v.correct).toBe(true);
        expect(v.passed).toBe(3);
        expect(v.total).toBe(3);
        expect(v.cases?.length).toBe(3);
        expect(v.cases?.every((c) => c.pass && c.ok)).toBe(true);
      }
      expect(res.data.verification[0].cases?.[0].actual).toBe(5);
      expect(res.data.verification[0].cases?.[1].actual).toBe(0);
      expect(res.data.verification[0].cases?.[2].actual).toBe(3000000);
    }
  });

  it('generates and parses Mixed template cleanly', async () => {
    const txt = generateTxtTemplate('mixed');
    const res = await parseTxtTemplate(txt, { mode: 'mixed', checkReferenceSolutions: true });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.questions.length).toBe(5);
    }
  });

  it('rejects coding questions when MCQ Only mode is selected', async () => {
    const txt = generateTxtTemplate('mixed');
    const res = await parseTxtTemplate(txt, { mode: 'mcq', checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('MCQ Only'))).toBe(true);
    }
  });

  it('reports actual failing output when a reference solution is wrong', async () => {
    const broken = generateTxtTemplate('coding').replace('return a + b;', 'return a - b;');
    const res = await parseTxtTemplate(broken, { mode: 'coding', checkReferenceSolutions: true });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.column === 'reference_solution')).toBe(true);
      const c1 = res.data?.verification?.[0];
      expect(c1?.cases?.[0].actual).toBe(-1);
      expect(c1?.cases?.[0].expected).toBe(5);
      expect(c1?.cases?.[0].pass).toBe(false);
    }
  });

  it('allows coding question with visible-only test cases (no hidden cases)', async () => {
    const visibleOnly = generateTxtTemplate('coding').replaceAll('| hidden', '| visible');
    const res = await parseTxtTemplate(visibleOnly, { mode: 'coding', checkReferenceSolutions: true });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.questions.length).toBe(3);
      for (const q of res.data.questions) {
        if (q.type === 'coding') {
          expect(q.config.cases.every((c) => !c.hidden)).toBe(true);
        }
      }
    }
  });

  it('rejects coding question with zero visible test cases', async () => {
    const hiddenOnly = generateTxtTemplate('coding').replaceAll('| visible', '| hidden');
    const res = await parseTxtTemplate(hiddenOnly, { mode: 'coding', checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.includes('at least 1 visible test case'))).toBe(true);
    }
  });
});
