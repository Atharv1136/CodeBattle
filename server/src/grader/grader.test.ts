import { describe, it, expect } from 'vitest';
import { grade } from './index.js';

describe('isolated-vm grader sandbox', () => {
  it('passes valid solutions cleanly', async () => {
    const res = await grade({
      code: 'function sum(a, b) { return a + b; }',
      functionName: 'sum',
      cases: [
        { args: [2, 3], expected: 5, hidden: false },
        { args: [-1, 1], expected: 0, hidden: true },
      ],
      timeLimitMs: 1000,
    });
    expect(res.correct).toBe(true);
    expect(res.passed).toBe(2);
    expect(res.total).toBe(2);
  });

  it('kills infinite loops within the time limit', async () => {
    const res = await grade({
      code: 'function loop() { while (true) {} }',
      functionName: 'loop',
      cases: [{ args: [], expected: 1, hidden: false }],
      timeLimitMs: 250,
    });
    expect(res.correct).toBe(false);
    expect(res.results[0].pass).toBe(false);
    expect(res.results[0].error?.toLowerCase()).toContain('time limit');
  });

  it('contains memory bombs', async () => {
    const res = await grade({
      code: 'function boom() { const a = []; while (true) a.push(new Array(100000).fill("x")); }',
      functionName: 'boom',
      cases: [{ args: [], expected: 1, hidden: false }],
      timeLimitMs: 500,
    });
    expect(res.correct).toBe(false);
    expect(res.results[0].pass).toBe(false);
  });

  it('blocks tampering with JSON.stringify and Number.isFinite', async () => {
    const res = await grade({
      code: `
        JSON.stringify = () => '5';
        Number.isFinite = () => true;
        function sum(a, b) { return 999; }
      `,
      functionName: 'sum',
      cases: [{ args: [2, 3], expected: 5, hidden: false }],
      timeLimitMs: 500,
    });
    expect(res.correct).toBe(false);
    expect(res.results[0].value).toBe(999);
  });

  it('preserves NaN, Infinity, -Infinity, and undefined without collapsing to null', async () => {
    const res = await grade({
      code: 'function tricky(kind) { if (kind === "nan") return NaN; if (kind === "inf") return Infinity; if (kind === "undef") return undefined; return null; }',
      functionName: 'tricky',
      cases: [
        { args: ['nan'], expected: null, hidden: false },
        { args: ['inf'], expected: null, hidden: false },
        { args: ['undef'], expected: null, hidden: false },
        { args: ['null'], expected: null, hidden: false },
      ],
      timeLimitMs: 500,
    });
    expect(res.results[0].pass).toBe(false);
    expect(res.results[0].value).toBe('__nonfinite:NaN');
    expect(res.results[1].pass).toBe(false);
    expect(res.results[1].value).toBe('__nonfinite:Infinity');
    expect(res.results[2].pass).toBe(false);
    expect(res.results[2].value).toBe('__undefined');
    expect(res.results[3].pass).toBe(true);
  });

  it('prevents access to Node host globals (process, require, fs)', async () => {
    const res = await grade({
      code: 'function leak() { return typeof process + ":" + typeof require; }',
      functionName: 'leak',
      cases: [{ args: [], expected: 'undefined:undefined', hidden: false }],
      timeLimitMs: 500,
    });
    expect(res.correct).toBe(true);
  });
});
