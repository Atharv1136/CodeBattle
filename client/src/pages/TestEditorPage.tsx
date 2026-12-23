import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  ArrowLeft,
  Save,
  Play,
  Plus,
  Trash2,
  CheckCircle2,
  XCircle,
  FlaskConical,
} from 'lucide-react';
import type { CodingConfig, McqConfig, GradeResult, QuestionInput, TestCase } from '@codebattle/shared';
import { Button, Card, Input, Badge, Skeleton, useToast } from '../components/ui';
import { apiFetch, ApiError } from '../lib/api';
import { formatValue } from '../lib/format';

interface LoadedTest {
  test: {
    id: string;
    title: string;
    description: string | null;
    durationMinutes: number | null;
    shuffleQuestions: boolean;
    maxViolations: number;
    blockPaste: boolean;
  };
  questions: Array<{
    id: string;
    position: number;
    type: 'mcq' | 'coding';
    title: string;
    body: string;
    points: number;
    config: McqConfig | CodingConfig;
  }>;
}

export default function TestEditorPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data, isLoading } = useQuery({
    queryKey: ['test', id],
    queryFn: () => apiFetch<LoadedTest>(`/api/tests/${id}`),
    enabled: !!id,
  });

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [durationMinutes, setDurationMinutes] = useState<string>('');
  const [maxViolations, setMaxViolations] = useState(0);
  const [shuffleQuestions, setShuffleQuestions] = useState(false);
  const [blockPaste, setBlockPaste] = useState(true);
  const [items, setItems] = useState<QuestionInput[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [saving, setSaving] = useState(false);

  const [tryCode, setTryCode] = useState('');
  const [tryLoading, setTryLoading] = useState(false);
  const [tryResult, setTryResult] = useState<GradeResult | null>(null);

  useEffect(() => {
    if (!data) return;
    setTitle(data.test.title);
    setDescription(data.test.description || '');
    setDurationMinutes(data.test.durationMinutes ? String(data.test.durationMinutes) : '');
    setMaxViolations(data.test.maxViolations);
    setShuffleQuestions(data.test.shuffleQuestions);
    setBlockPaste(data.test.blockPaste);
    setItems(
      data.questions.map((q) =>
        q.type === 'mcq'
          ? { id: q.id, type: 'mcq', title: q.title, body: q.body, points: q.points, config: q.config as McqConfig }
          : { id: q.id, type: 'coding', title: q.title, body: q.body, points: q.points, config: q.config as CodingConfig },
      ),
    );
  }, [data]);

  const activeQ = items[selectedIdx];

  useEffect(() => {
    setTryResult(null);
    if (activeQ?.type === 'coding') {
      setTryCode(activeQ.config.referenceSolution || activeQ.config.starterCode);
    }
  }, [selectedIdx, activeQ?.type]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateActive = (updater: (q: QuestionInput) => QuestionInput) => {
    setItems((prev) => prev.map((q, i) => (i === selectedIdx ? updater(q) : q)));
  };

  const addQuestion = (type: 'mcq' | 'coding') => {
    const newQ: QuestionInput =
      type === 'mcq'
        ? {
            type: 'mcq',
            title: 'New MCQ',
            body: 'What does this expression evaluate to?',
            points: 10,
            config: {
              code: null,
              options: [
                { key: 'A', text: 'Option A' },
                { key: 'B', text: 'Option B' },
                { key: 'C', text: 'Option C' },
                { key: 'D', text: 'Option D' },
              ],
              correct: ['A'],
            },
          }
        : {
            type: 'coding',
            title: 'New coding challenge',
            body: 'Describe the problem and expected return value.',
            points: 20,
            config: {
              functionName: 'solve',
              starterCode: 'function solve(a, b) {\n  // write your code\n}',
              timeLimitMs: 1000,
              referenceSolution: 'function solve(a, b) {\n  return a + b;\n}',
              cases: [
                { args: [1, 2], expected: 3, hidden: false },
                { args: [-5, 5], expected: 0, hidden: true },
              ],
            },
          };
    setItems((prev) => [...prev, newQ]);
    setSelectedIdx(items.length);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await apiFetch(`/api/tests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title,
          description: description || null,
          durationMinutes: durationMinutes ? Number(durationMinutes) : null,
          maxViolations,
          shuffleQuestions,
          blockPaste,
          questions: items,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['tests'] });
      await queryClient.invalidateQueries({ queryKey: ['test', id] });
      toast('Test saved.', 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not save test.', 'fail');
    } finally {
      setSaving(false);
    }
  };

  const handleHost = async () => {
    await handleSave();
    try {
      const res = await apiFetch<{ session: { id: string } }>(`/api/tests/${id}/sessions`, { method: 'POST' });
      navigate(`/host/${res.session.id}`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not host room.', 'fail');
    }
  };

  const handleTryIt = async () => {
    if (!activeQ || activeQ.type !== 'coding') return;
    setTryLoading(true);
    try {
      const res = await apiFetch<{ result: GradeResult }>('/api/tests/try-code', {
        method: 'POST',
        body: JSON.stringify({
          code: tryCode,
          functionName: activeQ.config.functionName,
          timeLimitMs: activeQ.config.timeLimitMs,
          cases: activeQ.config.cases,
        }),
      });
      setTryResult(res.result);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Grader test failed.', 'fail');
    } finally {
      setTryLoading(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-bg p-6 max-w-6xl mx-auto space-y-4">
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-bg text-text flex flex-col">
      <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur">
        <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/dashboard" className="text-muted hover:text-text inline-flex items-center gap-1.5 text-sm shrink-0">
              <ArrowLeft size={16} /> Dashboard
            </Link>
            <span className="text-border">/</span>
            <span className="font-display font-semibold truncate">{title || 'Test editor'}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="ghost" onClick={handleSave} disabled={saving}>
              <Save size={15} /> {saving ? 'Saving...' : 'Save'}
            </Button>
            <Button onClick={handleHost} disabled={items.length === 0}>
              <Play size={15} /> Host
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl w-full mx-auto px-4 py-6 grid lg:grid-cols-12 gap-6 flex-1">
        {/* Left column: settings & question list */}
        <aside className="lg:col-span-4 space-y-4">
          <Card className="space-y-3">
            <h2 className="font-display font-semibold text-base">Test settings</h2>
            <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <Input
              label="Duration (minutes, blank = no timer)"
              type="number"
              min={1}
              max={600}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(e.target.value)}
            />
            <div className="grid grid-cols-2 gap-3">
              <Input
                label="Max warnings (0–5)"
                type="number"
                min={0}
                max={5}
                value={maxViolations}
                onChange={(e) => setMaxViolations(Math.max(0, Math.min(5, Number(e.target.value))))}
              />
              <div className="space-y-2 pt-6 text-xs">
                <label className="flex items-center gap-2 text-muted cursor-pointer">
                  <input type="checkbox" checked={shuffleQuestions} onChange={(e) => setShuffleQuestions(e.target.checked)} />
                  Shuffle order
                </label>
                <label className="flex items-center gap-2 text-muted cursor-pointer">
                  <input type="checkbox" checked={blockPaste} onChange={(e) => setBlockPaste(e.target.checked)} />
                  Block paste
                </label>
              </div>
            </div>
          </Card>

          <Card className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display font-semibold text-base">Questions ({items.length})</h2>
              <div className="flex gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => addQuestion('mcq')}>
                  <Plus size={13} /> MCQ
                </Button>
                <Button size="sm" variant="live" onClick={() => addQuestion('coding')}>
                  <Plus size={13} /> Code
                </Button>
              </div>
            </div>

            {items.length === 0 ? (
              <p className="text-xs text-muted py-4 text-center">No questions yet. Add an MCQ or Coding question above.</p>
            ) : (
              <div className="space-y-1.5 max-h-[420px] overflow-y-auto pr-1">
                {items.map((q, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedIdx(idx)}
                    className={`w-full text-left px-3 py-2.5 rounded-input border flex items-center justify-between gap-2 transition ${
                      idx === selectedIdx
                        ? 'bg-primary/15 border-primary/50 text-text'
                        : 'bg-surface-2/50 border-border text-muted hover:text-text'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Badge tone={q.type === 'coding' ? 'live' : 'primary'} className="!text-[10px] !px-2">
                          {q.type === 'coding' ? 'CODE' : 'MCQ'}
                        </Badge>
                        <span className="text-sm font-medium truncate">{q.title}</span>
                      </div>
                    </div>
                    <span className="font-mono text-xs shrink-0">{q.points}p</span>
                  </button>
                ))}
              </div>
            )}
          </Card>
        </aside>

        {/* Right column: question form + Try it */}
        <section className="lg:col-span-8 space-y-5">
          {!activeQ ? (
            <Card className="p-12 text-center text-muted text-sm">
              Select a question on the left or create a new one.
            </Card>
          ) : (
            <>
              <Card className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <Badge tone={activeQ.type === 'coding' ? 'live' : 'primary'}>
                    {activeQ.type === 'coding' ? 'Coding Challenge' : 'Multiple Choice'}
                  </Badge>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setItems((prev) => prev.filter((_, i) => i !== selectedIdx));
                      setSelectedIdx(Math.max(0, selectedIdx - 1));
                    }}
                  >
                    <Trash2 size={14} /> Remove
                  </Button>
                </div>

                <div className="grid sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-3">
                    <Input
                      label="Title"
                      value={activeQ.title}
                      onChange={(e) => updateActive((q) => ({ ...q, title: e.target.value }))}
                    />
                  </div>
                  <Input
                    label="Points"
                    type="number"
                    min={1}
                    value={activeQ.points}
                    onChange={(e) => updateActive((q) => ({ ...q, points: Math.max(1, Number(e.target.value) || 1) }))}
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-sm font-medium text-muted">Prompt / description</label>
                  <textarea
                    rows={3}
                    value={activeQ.body}
                    onChange={(e) => updateActive((q) => ({ ...q, body: e.target.value }))}
                    className="w-full rounded-input bg-surface-2 border border-border px-3.5 py-2.5 text-sm text-text focus:outline-none focus:ring-2 focus:ring-primary-soft"
                  />
                </div>

                {activeQ.type === 'mcq' ? (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <label className="block text-sm font-medium text-muted">Optional code snippet</label>
                      <textarea
                        rows={2}
                        value={activeQ.config.code || ''}
                        onChange={(e) =>
                          updateActive((q) =>
                            q.type === 'mcq' ? { ...q, config: { ...q.config, code: e.target.value || null } } : q,
                          )
                        }
                        className="w-full font-mono text-xs rounded-input bg-[#0e1528] border border-border px-3 py-2 text-text"
                        placeholder="console.log(typeof null);"
                      />
                    </div>
                    <div className="space-y-2">
                      <div className="text-sm font-medium text-muted">Options (check correct answer(s))</div>
                      {activeQ.config.options.map((opt, oi) => {
                        const checked = activeQ.config.correct.includes(opt.key);
                        return (
                          <div key={opt.key} className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              aria-label={`Mark option ${opt.key} correct`}
                              onChange={() =>
                                updateActive((q) => {
                                  if (q.type !== 'mcq') return q;
                                  const nextCorrect = checked
                                    ? q.config.correct.filter((k) => k !== opt.key)
                                    : [...q.config.correct, opt.key];
                                  return {
                                    ...q,
                                    config: { ...q.config, correct: nextCorrect.length > 0 ? nextCorrect : [opt.key] },
                                  };
                                })
                              }
                            />
                            <span className="font-mono text-xs text-primary-soft w-5">{opt.key}</span>
                            <input
                              value={opt.text}
                              onChange={(e) =>
                                updateActive((q) => {
                                  if (q.type !== 'mcq') return q;
                                  const opts = [...q.config.options];
                                  opts[oi] = { ...opt, text: e.target.value };
                                  return { ...q, config: { ...q.config, options: opts } };
                                })
                              }
                              className="flex-1 min-h-[40px] rounded-input bg-surface-2 border border-border px-3 text-sm text-text"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="grid sm:grid-cols-2 gap-3">
                      <Input
                        label="Function name"
                        value={activeQ.config.functionName}
                        onChange={(e) =>
                          updateActive((q) =>
                            q.type === 'coding' ? { ...q, config: { ...q.config, functionName: e.target.value } } : q,
                          )
                        }
                      />
                      <Input
                        label="Time limit (ms, 100–5000)"
                        type="number"
                        min={100}
                        max={5000}
                        value={activeQ.config.timeLimitMs}
                        onChange={(e) =>
                          updateActive((q) =>
                            q.type === 'coding'
                              ? { ...q, config: { ...q.config, timeLimitMs: Math.max(100, Math.min(5000, Number(e.target.value) || 1000)) } }
                              : q,
                          )
                        }
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-sm font-medium text-muted">Starter code</label>
                      <div className="border border-border rounded-input overflow-hidden h-[130px]">
                        <CodeMirror
                          value={activeQ.config.starterCode}
                          height="130px"
                          theme={oneDark}
                          extensions={[javascript()]}
                          onChange={(val) =>
                            updateActive((q) =>
                              q.type === 'coding' ? { ...q, config: { ...q.config, starterCode: val } } : q,
                            )
                          }
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-muted">Test cases ({activeQ.config.cases.length})</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            updateActive((q) =>
                              q.type === 'coding'
                                ? { ...q, config: { ...q.config, cases: [...q.config.cases, { args: [], expected: null, hidden: true }] } }
                                : q,
                            )
                          }
                        >
                          <Plus size={13} /> Add case
                        </Button>
                      </div>
                      <div className="space-y-2">
                        {activeQ.config.cases.map((tc: TestCase, ci: number) => (
                          <div key={ci} className="grid grid-cols-12 gap-2 items-center bg-surface-2/60 p-2 rounded-input border border-border">
                            <input
                              className="col-span-5 font-mono text-xs bg-bg border border-border rounded px-2 py-1.5 text-text"
                              defaultValue={JSON.stringify(tc.args)}
                              aria-label={`Case ${ci + 1} args JSON`}
                              onBlur={(e) => {
                                try {
                                  const parsed = JSON.parse(e.target.value);
                                  if (Array.isArray(parsed)) {
                                    updateActive((q) => {
                                      if (q.type !== 'coding') return q;
                                      const cases = [...q.config.cases];
                                      cases[ci] = { ...tc, args: parsed };
                                      return { ...q, config: { ...q.config, cases } };
                                    });
                                  }
                                } catch {
                                  toast('args_json must be a valid JSON array.', 'fail');
                                }
                              }}
                            />
                            <input
                              className="col-span-4 font-mono text-xs bg-bg border border-border rounded px-2 py-1.5 text-text"
                              defaultValue={JSON.stringify(tc.expected)}
                              aria-label={`Case ${ci + 1} expected JSON`}
                              onBlur={(e) => {
                                try {
                                  const parsed = JSON.parse(e.target.value);
                                  updateActive((q) => {
                                    if (q.type !== 'coding') return q;
                                    const cases = [...q.config.cases];
                                    cases[ci] = { ...tc, expected: parsed };
                                    return { ...q, config: { ...q.config, cases } };
                                  });
                                } catch {
                                  toast('expected_json must be valid JSON.', 'fail');
                                }
                              }}
                            />
                            <label className="col-span-2 flex items-center gap-1 text-[11px] text-muted cursor-pointer">
                              <input
                                type="checkbox"
                                checked={tc.hidden}
                                onChange={(e) =>
                                  updateActive((q) => {
                                    if (q.type !== 'coding') return q;
                                    const cases = [...q.config.cases];
                                    cases[ci] = { ...tc, hidden: e.target.checked };
                                    return { ...q, config: { ...q.config, cases } };
                                  })
                                }
                              />
                              Hidden
                            </label>
                            <button
                              type="button"
                              aria-label="Remove test case"
                              className="col-span-1 text-muted hover:text-fail flex justify-center"
                              onClick={() =>
                                updateActive((q) =>
                                  q.type === 'coding'
                                    ? { ...q, config: { ...q.config, cases: q.config.cases.filter((_, idx) => idx !== ci) } }
                                    : q,
                                )
                              }
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </Card>

              {/* Live isolated-vm Try it panel for coding questions */}
              {activeQ.type === 'coding' && (
                <Card className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 font-display font-semibold">
                      <FlaskConical size={18} className="text-live" />
                      <span>Try it in isolated server sandbox</span>
                    </div>
                    <Button size="sm" variant="live" onClick={handleTryIt} disabled={tryLoading}>
                      <Play size={14} />
                      {tryLoading ? 'Grading...' : 'Run all cases'}
                    </Button>
                  </div>
                  <div className="border border-border rounded-input overflow-hidden h-[150px]">
                    <CodeMirror
                      value={tryCode}
                      height="150px"
                      theme={oneDark}
                      extensions={[javascript()]}
                      onChange={(val) => setTryCode(val)}
                    />
                  </div>
                  {tryResult && (
                    <div className="space-y-2.5">
                      <div className="text-sm font-medium">
                        Passed{' '}
                        <span className={tryResult.correct ? 'text-pass' : 'text-fail'}>
                          {tryResult.passed}/{tryResult.total}
                        </span>{' '}
                        cases
                      </div>
                      <div className="bg-[#0e1528] border border-border rounded-input overflow-x-auto">
                        <table className="w-full text-xs text-left font-mono">
                          <thead>
                            <tr className="border-b border-border text-[11px] uppercase text-muted">
                              <th className="px-3 py-2">Case</th>
                              <th className="px-3 py-2">Visibility</th>
                              <th className="px-3 py-2">Input</th>
                              <th className="px-3 py-2">Expected</th>
                              <th className="px-3 py-2">Actual Output</th>
                              <th className="px-3 py-2 text-right">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/70">
                            {tryResult.results.map((r, i) => {
                              const tc = activeQ.config.cases[i];
                              return (
                                <tr key={i}>
                                  <td className="px-3 py-2 text-muted">#{i + 1}</td>
                                  <td className="px-3 py-2 text-muted">{r.hidden ? 'hidden' : 'visible'}</td>
                                  <td className="px-3 py-2 text-text">
                                    {tc ? `${activeQ.config.functionName}(${tc.args.map(formatValue).join(', ')})` : '—'}
                                  </td>
                                  <td className="px-3 py-2 text-live">{tc ? formatValue(tc.expected) : '—'}</td>
                                  <td className={`px-3 py-2 ${r.pass ? 'text-pass' : 'text-fail'}`}>
                                    {r.ok ? formatValue(r.value) : r.error || 'error'}
                                  </td>
                                  <td className="px-3 py-2 text-right">
                                    {r.pass ? (
                                      <span className="inline-flex items-center gap-1 text-pass">
                                        <CheckCircle2 size={13} /> PASS
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 text-fail">
                                        <XCircle size={13} /> FAIL
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </Card>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}
