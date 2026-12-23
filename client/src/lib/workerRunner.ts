import type { StudentVisibleCase } from '@codebattle/shared';

export interface WorkerCaseResult {
  index: number;
  pass: boolean;
  ok: boolean;
  args: unknown[];
  expected: unknown;
  actual?: unknown;
  error?: string;
}

export interface WorkerRunOutput {
  logs: Array<{ level: 'log' | 'warn' | 'error'; text: string }>;
  results: WorkerCaseResult[];
  timedOut: boolean;
  runtimeError?: string;
}

function buildWorkerSource(code: string, functionName: string, cases: StudentVisibleCase[]): string {
  const safeName = /^[A-Za-z_$][\w$]*$/.test(functionName) ? functionName : '__invalid_fn__';
  const serializedCases = JSON.stringify(cases);
  // Runs student code directly inside a dedicated blob: Web Worker (no unsafe-eval / new Function needed).
  return `
(function() {
  function encodeVal(v) {
    if (v === undefined) return '__undefined';
    if (typeof v === 'number' && !Number.isFinite(v)) return '__nonfinite:' + v;
    if (Array.isArray(v)) return v.map(encodeVal);
    if (v && typeof v === 'object') {
      var out = {};
      var keys = Object.keys(v);
      for (var i = 0; i < keys.length; i++) out[keys[i]] = encodeVal(v[keys[i]]);
      return out;
    }
    return v;
  }

  function deepEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a !== typeof b || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
      if (a.length !== b.length) return false;
      return a.every(function(item, i) { return deepEqual(item, b[i]); });
    }
    if (typeof a === 'object') {
      var ka = Object.keys(a).sort();
      var kb = Object.keys(b).sort();
      if (ka.length !== kb.length) return false;
      return ka.every(function(k, i) { return k === kb[i] && deepEqual(a[k], b[k]); });
    }
    return false;
  }

  function fmt(v) {
    if (typeof v === 'string') return v;
    if (v === undefined) return 'undefined';
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }

  var logs = [];
  var capture = function(level) {
    return function() {
      if (logs.length < 100) {
        var parts = [];
        for (var i = 0; i < arguments.length; i++) parts.push(fmt(arguments[i]));
        logs.push({ level: level, text: parts.join(' ') });
      }
    };
  };
  var console = { log: capture('log'), warn: capture('warn'), error: capture('error'), info: capture('log') };
  var cases = ${serializedCases};
  var results = [];

  try {
    var fn = (function() {
      ${code}
      ;return (typeof ${safeName} === 'function' ? ${safeName} : null);
    })();
    if (typeof fn !== 'function') {
      self.postMessage({ logs: logs, results: [], timedOut: false, runtimeError: 'Function "${safeName}" was not found.' });
      return;
    }

    for (var i = 0; i < cases.length; i++) {
      var c = cases[i];
      try {
        var clonedArgs = JSON.parse(JSON.stringify(c.args));
        var actual = encodeVal(fn.apply(null, clonedArgs));
        var pass = deepEqual(actual, c.expected);
        results.push({ index: i + 1, ok: true, pass: pass, args: c.args, expected: c.expected, actual: actual });
      } catch (err) {
        results.push({
          index: i + 1,
          ok: false,
          pass: false,
          args: c.args,
          expected: c.expected,
          error: err && err.message ? String(err.message).slice(0, 300) : String(err)
        });
      }
    }
    self.postMessage({ logs: logs, results: results, timedOut: false });
  } catch (err) {
    self.postMessage({
      logs: logs,
      results: [],
      timedOut: false,
      runtimeError: err && err.message ? String(err.message).slice(0, 300) : String(err)
    });
  }
})();
`;
}

/**
 * Runs student JavaScript against visible test cases inside an isolated
 * browser blob: Web Worker with a hard 2s termination timer (never affects score
 * and requires no 'unsafe-eval' CSP relaxation).
 */
export function runInWebWorker(
  code: string,
  functionName: string,
  cases: StudentVisibleCase[],
  timeoutMs = 2000,
): Promise<WorkerRunOutput> {
  return new Promise((resolve) => {
    const source = buildWorkerSource(code, functionName, cases);
    const blob = new Blob([source], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    let done = false;

    const cleanup = () => {
      worker.terminate();
      URL.revokeObjectURL(url);
    };

    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      cleanup();
      resolve({
        logs: [],
        results: cases.map((c, i) => ({
          index: i + 1,
          ok: false,
          pass: false,
          args: c.args,
          expected: c.expected,
          error: 'Time limit exceeded (stopped after 2s)',
        })),
        timedOut: true,
        runtimeError: 'Execution stopped after 2 seconds (possible infinite loop).',
      });
    }, timeoutMs);

    worker.onmessage = (ev: MessageEvent<WorkerRunOutput>) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      cleanup();
      resolve(ev.data);
    };

    worker.onerror = (ev) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      cleanup();
      resolve({
        logs: [],
        results: [],
        timedOut: false,
        runtimeError: ev.message || 'Syntax or runtime error',
      });
    };
  });
}
