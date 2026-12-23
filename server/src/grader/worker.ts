import ivm from 'isolated-vm';
import { isDeepStrictEqual } from 'node:util';
import type { TestCase, GradeCaseResult, GradeResult } from '@codebattle/shared';

interface GradeJobMessage {
  id: string;
  code: string;
  functionName: string;
  cases: TestCase[];
  timeLimitMs: number;
}

const MAX_CODE_LENGTH = 20000;
const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/;

// NaN / Infinity / -Infinity / undefined must not collapse into null during JSON transfer.
const encodeExpr = `(v) => {
  if (v === undefined) return '"__undefined"';
  return S(v, (k, x) => {
    if (typeof x === 'number' && !F(x)) return '__nonfinite:' + x;
    if (x === undefined) return '__undefined';
    return x;
  });
}`;

// Also avoid JSON.stringify returning undefined when the top-level value is undefined or a symbol/function.
async function runCase(
  code: string,
  functionName: string,
  args: unknown[],
  timeLimitMs: number,
): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  if (!IDENTIFIER_RE.test(functionName)) {
    return { ok: false, error: 'Invalid function name' };
  }
  const safeTimeout = Math.max(100, Math.min(5000, Number(timeLimitMs) || 1000));
  const isolate = new ivm.Isolate({ memoryLimit: 64 });
  try {
    const context = await isolate.createContext();
    const serializedArgs = JSON.stringify(JSON.stringify(args ?? []));
    // Capture JSON and Number.isFinite BEFORE student code runs so tampering cannot affect encoding.
    const src = `(() => {
      const S = JSON.stringify, P = JSON.parse, F = Number.isFinite;
      const enc = ${encodeExpr};
      const fn = (() => {\n${code}\n;if (typeof ${functionName} !== 'function') { throw new Error('${functionName} is not a function'); }\nreturn ${functionName};})();
      const result = fn(...P(${serializedArgs}));
      const encoded = enc(result);
      if (encoded === undefined) return '"__undefined"';
      return encoded;
    })()`;
    const script = await isolate.compileScript(src);
    const out = await script.run(context, { timeout: safeTimeout, copy: true });
    if (typeof out !== 'string') {
      return { ok: true, value: undefined };
    }
    return { ok: true, value: JSON.parse(out) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('script execution timed out')) {
      return { ok: false, error: 'Time limit exceeded' };
    }
    if (msg.toLowerCase().includes('out of memory') || msg.toLowerCase().includes('memory limit')) {
      return { ok: false, error: 'Memory limit exceeded' };
    }
    return { ok: false, error: msg.slice(0, 300) };
  } finally {
    if (!isolate.isDisposed) isolate.dispose();
  }
}

export async function gradeInIsolate(job: GradeJobMessage): Promise<GradeResult> {
  const { code, functionName, cases, timeLimitMs } = job;
  if (typeof code !== 'string' || code.length > MAX_CODE_LENGTH) {
    return {
      passed: 0,
      total: cases.length,
      correct: false,
      results: cases.map((c) => ({
        hidden: c.hidden,
        pass: false,
        ok: false,
        error: 'Code exceeds 20,000 character limit.',
      })),
    };
  }
  const results: GradeCaseResult[] = [];
  for (const c of cases) {
    const r = await runCase(code, functionName, c.args, timeLimitMs);
    if (r.ok) {
      results.push({
        hidden: c.hidden,
        ok: true,
        pass: isDeepStrictEqual(r.value, c.expected),
        value: r.value,
      });
    } else {
      results.push({
        hidden: c.hidden,
        ok: false,
        pass: false,
        error: r.error,
      });
    }
  }
  const passed = results.filter((r) => r.pass).length;
  return {
    passed,
    total: cases.length,
    correct: passed === cases.length && passed > 0,
    results,
  };
}

// IPC listener when spawned as a separate child process
if (typeof process.send === 'function') {
  process.on('message', async (msg: GradeJobMessage) => {
    try {
      const result = await gradeInIsolate(msg);
      process.send?.({ id: msg.id, ok: true, result });
    } catch (err) {
      process.send?.({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message.slice(0, 300) : 'Grader error',
      });
    }
  });
}
