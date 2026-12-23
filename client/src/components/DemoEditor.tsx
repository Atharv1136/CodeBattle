import { useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import { Play, CheckCircle2, XCircle } from 'lucide-react';
import { Button } from './ui';
import { runInWebWorker, type WorkerRunOutput } from '../lib/workerRunner';
import { formatValue } from '../lib/format';

const STARTER = `function sum(a, b) {\n  // Return the sum of a and b\n  return a + b;\n}`;

const DEMO_CASES = [
  { args: [2, 3], expected: 5 },
  { args: [-1, 4], expected: 3 },
  { args: [0, 0], expected: 0 },
];

export default function DemoEditor() {
  const [code, setCode] = useState(STARTER);
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<WorkerRunOutput | null>(null);

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await runInWebWorker(code, 'sum', DEMO_CASES, 2000);
      setOutput(res);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="bg-surface border border-border rounded-card overflow-hidden grid lg:grid-cols-5">
      <div className="lg:col-span-3 border-b lg:border-b-0 lg:border-r border-border flex flex-col">
        <div className="flex items-center justify-between px-4 py-2.5 bg-surface-2/60 border-b border-border">
          <span className="font-mono text-xs text-muted">sum.js — runs in a Web Worker</span>
          <Button size="sm" onClick={handleRun} disabled={running}>
            <Play size={14} />
            {running ? 'Running...' : 'Run'}
          </Button>
        </div>
        <div className="h-[220px]">
          <CodeMirror
            value={code}
            height="220px"
            theme={oneDark}
            extensions={[javascript()]}
            onChange={(val) => setCode(val)}
          />
        </div>
      </div>

      <div className="lg:col-span-2 p-4 flex flex-col gap-3 bg-[#0e1528]">
        <div className="text-xs font-mono uppercase tracking-wider text-muted">Test Cases</div>
        <div className="space-y-2 flex-1">
          {DEMO_CASES.map((c, idx) => {
            const res = output?.results[idx];
            return (
              <div
                key={idx}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-input bg-surface border border-border font-mono text-xs"
              >
                <span className="text-muted">
                  sum({c.args.join(', ')}) → <span className="text-text">{formatValue(c.expected)}</span>
                </span>
                {res ? (
                  res.pass ? (
                    <span className="inline-flex items-center gap-1 text-pass">
                      <CheckCircle2 size={14} /> pass
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-fail">
                      <XCircle size={14} /> {res.error ? 'error' : formatValue(res.actual)}
                    </span>
                  )
                ) : (
                  <span className="text-muted">ready</span>
                )}
              </div>
            );
          })}
          {output?.runtimeError && (
            <div className="p-2.5 rounded-input bg-fail/15 border border-fail/40 text-xs font-mono text-fail">
              {output.runtimeError}
            </div>
          )}
          {output && output.logs.length > 0 && (
            <div className="pt-2 border-t border-border">
              <div className="text-[11px] font-mono text-muted mb-1">Console</div>
              {output.logs.map((l, i) => (
                <div key={i} className="font-mono text-xs text-live">{l.text}</div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
