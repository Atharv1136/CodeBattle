import { getQuickJS, type QuickJSWASMModule } from 'quickjs-emscripten';
import { isDeepStrictEqual } from 'node:util';
import type { GradeCaseResult, GradeResult, TestCase } from '@codebattle/shared';

const MAX_CODE_LENGTH = 20000;
const IDENTIFIER_RE = /^[A-Za-z_$][\w$]*$/;

let qjsPromise: Promise<QuickJSWASMModule> | null = null;
function loadQuickJS(): Promise<QuickJSWASMModule> {
  if (!qjsPromise) {
    qjsPromise = getQuickJS();
  }
  return qjsPromise;
}

const encodeExpr = `(v) => {
  if (v === undefined) return '"__undefined"';
  return S(v, (k, x) => {
    if (typeof x === 'number' && !F(x)) return '__nonfinite:' + x;
    if (x === undefined) return '__undefined';
    return x;
  });
}`;

async function runCaseInQuickJS(
  qjs: QuickJSWASMModule,
  code: string,
  functionName: string,
  args: unknown[],
  timeLimitMs: number,
): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  if (!IDENTIFIER_RE.test(functionName)) {
    return { ok: false, error: 'Invalid function name' };
  }
  const safeTimeout = Math.max(100, Math.min(5000, Number(timeLimitMs) || 1000));
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(32 * 1024 * 1024); // 32 MB hard cap per case
  runtime.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + safeTimeout;
  runtime.setInterruptHandler(() => Date.now() > deadline);

  const ctx = runtime.newContext();
  try {
    const serializedArgs = JSON.stringify(JSON.stringify(args ?? []));
    const src = `(() => {
      const S = JSON.stringify, P = JSON.parse, F = Number.isFinite;
      const enc = ${encodeExpr};
      const fn = (() => {\n${code}\n;if (typeof ${functionName} !== 'function') { throw new Error('${functionName} is not a function'); }\nreturn ${functionName};})();
      const result = fn(...P(${serializedArgs}));
      const encoded = enc(result);
      if (encoded === undefined) return '"__undefined"';
      return encoded;
    })()`;

    const evalRes = ctx.evalCode(src, 'submission.js');
    if (evalRes.error) {
      const dumped = ctx.dump(evalRes.error);
      evalRes.error.dispose();
      const rawMsg =
        dumped && typeof dumped === 'object' && 'message' in dumped
          ? String((dumped as { message: unknown }).message)
          : String(dumped);
      if (rawMsg.toLowerCase().includes('interrupted') || Date.now() > deadline) {
        return { ok: false, error: 'Time limit exceeded' };
      }
      if (rawMsg.toLowerCase().includes('out of memory')) {
        return { ok: false, error: 'Memory limit exceeded' };
      }
      return { ok: false, error: rawMsg.slice(0, 300) };
    }

    const rawOut = ctx.dump(evalRes.value);
    evalRes.value.dispose();
    if (typeof rawOut !== 'string') {
      return { ok: true, value: undefined };
    }
    return { ok: true, value: JSON.parse(rawOut) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('interrupted') || Date.now() > deadline) {
      return { ok: false, error: 'Time limit exceeded' };
    }
    return { ok: false, error: msg.slice(0, 300) };
  } finally {
    ctx.dispose();
    runtime.dispose();
  }
}

export async function grade(request: {
  code: string;
  functionName: string;
  cases: TestCase[];
  timeLimitMs?: number;
}): Promise<GradeResult> {
  const { code, functionName, cases, timeLimitMs = 1000 } = request;
  if (typeof code !== 'string' || code.length > MAX_CODE_LENGTH) {
    return {
      passed: 0,
      total: cases.length,
      correct: false,
      results: cases.map((c) => ({
        hidden: c.hidden,
        ok: false,
        pass: false,
        error: 'Code exceeds 20,000 character limit.',
      })),
    };
  }
  const qjs = await loadQuickJS();
  const results: GradeCaseResult[] = [];
  for (const c of cases) {
    const r = await runCaseInQuickJS(qjs, code, functionName, c.args, timeLimitMs);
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
