import { CheckCircle2, XCircle, AlertTriangle, Code2, ListChecks } from 'lucide-react';
import type { ImportError, ImportQuestionVerification } from '@codebattle/shared';
import { Badge } from './ui';
import { formatValue } from '../lib/format';

interface Props {
  errors?: ImportError[];
  verification?: ImportQuestionVerification[];
  settingsTitle?: string | null;
}

export function ImportVerificationView({ errors = [], verification = [], settingsTitle }: Props) {
  return (
    <div className="space-y-4">
      {errors.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-start gap-2.5 p-3 rounded-input bg-fail/15 border border-fail/40 text-sm text-fail">
            <AlertTriangle size={18} className="shrink-0 mt-0.5" />
            <span>
              Found <strong>{errors.length}</strong> issue{errors.length === 1 ? '' : 's'}. Nothing was saved yet — fix them and re-check.
            </span>
          </div>
          <div className="bg-surface border border-border rounded-card overflow-x-auto max-h-[35vh]">
            <table className="w-full text-sm text-left">
              <thead className="sticky top-0 bg-surface-2 border-b border-border text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">Section</th>
                  <th className="px-3 py-2">Line / Row</th>
                  <th className="px-3 py-2">Field</th>
                  <th className="px-3 py-2">What to fix</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {errors.map((err, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2 font-mono text-xs text-live">{err.sheet}</td>
                    <td className="px-3 py-2 font-mono text-xs tabular-nums">{err.row || '—'}</td>
                    <td className="px-3 py-2 font-mono text-xs text-primary-soft">{err.column}</td>
                    <td className="px-3 py-2 text-xs text-text">{err.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {verification.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-display font-semibold text-text">
              {settingsTitle ? `${settingsTitle} — ` : ''}Extracted {verification.length} question{verification.length === 1 ? '' : 's'}
            </div>
            <div className="flex gap-2 text-xs">
              <Badge tone="primary">{verification.filter((v) => v.type === 'mcq').length} MCQ</Badge>
              <Badge tone="live">{verification.filter((v) => v.type === 'coding').length} Coding</Badge>
            </div>
          </div>

          <div className="space-y-3 max-h-[48vh] overflow-y-auto pr-1">
            {verification.map((q) => (
              <div
                key={q.questionIndex}
                className="bg-surface border border-border rounded-card p-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-xs text-muted">
                      Q{q.questionIndex}{q.id ? ` · ${q.id}` : ''}
                    </span>
                    <Badge tone={q.type === 'coding' ? 'live' : 'primary'} className="!text-[10px] !px-2">
                      {q.type === 'coding' ? <><Code2 size={10} /> CODING</> : <><ListChecks size={10} /> MCQ</>}
                    </Badge>
                    <span className="font-medium text-sm text-text truncate">{q.title}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {q.type === 'coding' && q.hasReferenceSolution && (
                      <Badge tone={q.correct ? 'pass' : 'fail'}>
                        {q.correct ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                        {q.passed}/{q.total} passed
                      </Badge>
                    )}
                    <span className="font-mono text-xs text-muted">{q.points} pts</span>
                  </div>
                </div>

                {q.type === 'mcq' && (
                  <div className="space-y-1.5">
                    <div className="text-xs text-muted">
                      Written answer:{' '}
                      <span className="font-mono font-semibold text-pass">
                        {(q.writtenAnswer || []).join(', ') || '—'}
                      </span>
                    </div>
                    <div className="grid sm:grid-cols-2 gap-1.5">
                      {(q.options || []).map((opt) => {
                        const isAns = (q.writtenAnswer || []).includes(opt.key);
                        return (
                          <div
                            key={opt.key}
                            className={`px-2.5 py-1.5 rounded-input border text-xs flex items-center gap-2 ${
                              isAns
                                ? 'bg-pass/10 border-pass/40 text-pass font-medium'
                                : 'bg-surface-2/50 border-border text-muted'
                            }`}
                          >
                            <span className="font-mono font-semibold">{opt.key}.</span>
                            <span className="truncate">{opt.text}</span>
                            {isAns && <CheckCircle2 size={12} className="ml-auto shrink-0" />}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {q.type === 'coding' && (
                  <div className="bg-[#0e1528] border border-border rounded-input overflow-x-auto">
                    <table className="w-full text-xs text-left font-mono">
                      <thead>
                        <tr className="border-b border-border text-[11px] uppercase text-muted">
                          <th className="px-2.5 py-1.5">Case</th>
                          <th className="px-2.5 py-1.5">Visibility</th>
                          <th className="px-2.5 py-1.5">Input</th>
                          <th className="px-2.5 py-1.5">Expected</th>
                          <th className="px-2.5 py-1.5">Actual Output</th>
                          <th className="px-2.5 py-1.5 text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {(q.cases || []).map((c) => (
                          <tr key={c.index}>
                            <td className="px-2.5 py-1.5 text-muted">#{c.index}</td>
                            <td className="px-2.5 py-1.5 text-muted">{c.hidden ? 'hidden' : 'visible'}</td>
                            <td className="px-2.5 py-1.5 text-text">
                              {q.functionName}({c.args.map(formatValue).join(', ')})
                            </td>
                            <td className="px-2.5 py-1.5 text-live">{formatValue(c.expected)}</td>
                            <td className={`px-2.5 py-1.5 ${c.pass ? 'text-pass' : 'text-fail'}`}>
                              {q.hasReferenceSolution
                                ? c.ok
                                  ? formatValue(c.actual)
                                  : c.error || 'error'
                                : '— (no ref solution)'}
                            </td>
                            <td className="px-2.5 py-1.5 text-right">
                              {q.hasReferenceSolution ? (
                                c.pass ? (
                                  <span className="inline-flex items-center gap-1 text-pass">
                                    <CheckCircle2 size={12} /> PASS
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-fail">
                                    <XCircle size={12} /> FAIL
                                  </span>
                                )
                              ) : (
                                <span className="text-muted">unchecked</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
