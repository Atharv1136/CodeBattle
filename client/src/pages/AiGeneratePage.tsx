import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  AI_PROVIDER_LABELS,
  findOverlappingTopics,
  type AiDifficulty,
  type AiGeneratedCard,
  type AiGenerateResponse,
  type AiSettingsPublic,
  type QuestionInput,
  type TrainerDTO,
} from '@codebattle/shared';
import { Logo } from '../components/Logo';
import { Badge, Button, Card, Modal, useToast } from '../components/ui';
import { apiFetch, ApiError } from '../lib/api';

function parseTopics(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const clean = part.trim();
    const key = clean.toLowerCase().replace(/\s+/g, ' ');
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function buildAutoTitle(done: string[]): string {
  if (done.length === 0) return 'JavaScript Test';
  const head = done.slice(0, 3).join(', ');
  return (done.length > 3 ? `${head} & more Quiz` : `${head} Quiz`).slice(0, 120);
}

function exportCardsToTxt(
  title: string,
  durationMinutes: number | null,
  cards: AiGeneratedCard[],
): string {
  const lines = [
    '[TEST]',
    `title: ${title.replace(/\r?\n/g, ' ').trim()}`,
    `duration_minutes: ${durationMinutes ?? ''}`,
    'shuffle_questions: no',
    'max_violations: 0',
    'block_paste: yes',
    '',
  ];
  let mIdx = 1;
  let cIdx = 1;
  for (const card of cards) {
    const q = card.question;
    if (q.type === 'mcq') {
      lines.push('[MCQ]');
      lines.push(`id: M${mIdx++}`);
      lines.push(`title: ${q.title.replace(/\r?\n/g, ' ').trim()}`);
      lines.push(`question: ${q.body.replace(/\r?\n/g, ' ').trim()}`);
      if (q.config.code && q.config.code.trim()) {
        lines.push('code:');
        lines.push(q.config.code.trimEnd());
        lines.push('end_code');
      }
      for (const opt of q.config.options) {
        lines.push(`${opt.key}: ${opt.text.replace(/\r?\n/g, ' ').trim()}`);
      }
      lines.push(`answer: ${q.config.correct.join(',')}`);
      lines.push(`points: ${q.points}`);
      lines.push('');
    } else {
      lines.push('[CODING]');
      lines.push(`id: C${cIdx++}`);
      lines.push(`title: ${q.title.replace(/\r?\n/g, ' ').trim()}`);
      lines.push(`description: ${q.body.replace(/\r?\n/g, ' ').trim()}`);
      lines.push(`function_name: ${q.config.functionName}`);
      lines.push(`points: ${q.points}`);
      lines.push(`time_limit_ms: ${q.config.timeLimitMs || 1000}`);
      lines.push('starter_code:');
      lines.push(q.config.starterCode.trimEnd());
      lines.push('end_code');
      if (q.config.referenceSolution && q.config.referenceSolution.trim()) {
        lines.push('reference_solution:');
        lines.push(q.config.referenceSolution.trimEnd());
        lines.push('end_code');
      }
      for (const c of q.config.cases) {
        lines.push(
          `case: ${JSON.stringify(c.args)} => ${JSON.stringify(c.expected)} | ${c.hidden ? 'hidden' : 'visible'}`,
        );
      }
      lines.push('');
    }
  }
  return lines.join('\n').trim() + '\n';
}

const PROGRESS_STEPS = ['Generating', 'Checking', 'Fixing'] as const;

export default function AiGeneratePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);

  const { data: meData, error: meError } = useQuery({
    queryKey: ['me'],
    queryFn: () => apiFetch<{ trainer: TrainerDTO }>('/api/auth/me'),
    retry: false,
  });

  const { data: settings, isLoading: loadingSettings } = useQuery({
    queryKey: ['ai-settings'],
    queryFn: () => apiFetch<AiSettingsPublic>('/api/ai/settings'),
    enabled: !!meData?.trainer,
  });

  const { data: lastTopics } = useQuery({
    queryKey: ['ai-last-topics'],
    queryFn: () => apiFetch<{ topicsDone: string[]; topicsNotDone: string[] }>('/api/ai/last-topics'),
    enabled: !!meData?.trainer,
  });

  const [doneInput, setDoneInput] = useState('');
  const [notDoneInput, setNotDoneInput] = useState('');
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [durationStr, setDurationStr] = useState('30');
  const [mcqCount, setMcqCount] = useState(5);
  const [codingCount, setCodingCount] = useState(3);
  const [difficulty, setDifficulty] = useState<AiDifficulty>('mixed');

  const [generating, setGenerating] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [cards, setCards] = useState<AiGeneratedCard[]>([]);
  const [requestedCount, setRequestedCount] = useState(0);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [hasResult, setHasResult] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [addingType, setAddingType] = useState<'mcq' | 'coding' | null>(null);
  const [saving, setSaving] = useState(false);

  const [editingCard, setEditingCard] = useState<AiGeneratedCard | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editPoints, setEditPoints] = useState(10);
  const [editCode, setEditCode] = useState('');
  const [editOptions, setEditOptions] = useState<Array<{ key: 'A' | 'B' | 'C' | 'D'; text: string }>>([]);
  const [editCorrect, setEditCorrect] = useState<Array<'A' | 'B' | 'C' | 'D'>>([]);
  const [editStarter, setEditStarter] = useState('');
  const [editRefSol, setEditRefSol] = useState('');

  useEffect(() => {
    if (lastTopics && !doneInput && !notDoneInput) {
      if (lastTopics.topicsDone.length > 0) setDoneInput(lastTopics.topicsDone.join(', '));
      if (lastTopics.topicsNotDone.length > 0) setNotDoneInput(lastTopics.topicsNotDone.join(', '));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastTopics]);

  const topicsDone = useMemo(() => parseTopics(doneInput), [doneInput]);
  const topicsNotDone = useMemo(() => parseTopics(notDoneInput), [notDoneInput]);
  const overlaps = useMemo(
    () => findOverlappingTopics(topicsDone, topicsNotDone),
    [topicsDone, topicsNotDone],
  );

  useEffect(() => {
    if (!titleTouched && topicsDone.length > 0) {
      setTitle(buildAutoTitle(topicsDone));
    }
  }, [topicsDone, titleTouched]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      abortRef.current?.abort();
    };
  }, []);

  if (meError) {
    navigate('/auth', { replace: true });
    return null;
  }

  const unconfirmedNeedsReviewCount = cards.filter(
    (c) => c.status === 'needs_review' && !c.confirmed,
  ).length;

  const stopProgress = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (topicsDone.length === 0) {
      toast('Enter at least one topic in Topics done.', 'fail');
      return;
    }
    if (overlaps.length > 0) {
      toast(`Remove overlapping topics: ${overlaps.join(', ')}`, 'fail');
      return;
    }
    if (mcqCount + codingCount < 1) {
      toast('Request at least 1 MCQ or coding question.', 'fail');
      return;
    }

    // Split into small fast batches so each call completes well within serverless timeouts (~2-5s each).
    const batches: Array<{ mcq: number; coding: number }> = [];
    let remMcq = mcqCount;
    let remCoding = codingCount;
    while (remMcq > 0) {
      const n = Math.min(2, remMcq);
      batches.push({ mcq: n, coding: 0 });
      remMcq -= n;
    }
    while (remCoding > 0) {
      batches.push({ mcq: 0, coding: 1 });
      remCoding -= 1;
    }

    const totalRequested = mcqCount + codingCount;
    const effectiveTitle = title.trim() || buildAutoTitle(topicsDone);
    const durationMinutes = durationStr.trim() ? Number(durationStr.trim()) : null;
    const safeDuration = durationMinutes && !Number.isNaN(durationMinutes) ? durationMinutes : null;

    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    setStepIdx(0);
    setWarnings([]);
    setCards([]);
    setRequestedCount(totalRequested);
    setHasResult(false);

    const collected: AiGeneratedCard[] = [];
    const collectedWarnings: string[] = [];

    try {
      for (let i = 0; i < batches.length; i++) {
        if (controller.signal.aborted) break;
        const batch = batches[i];
        setStepIdx(i === 0 ? 0 : i < batches.length - 1 ? 1 : 2);

        const res = await fetch('/api/ai/generate', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            title: effectiveTitle,
            durationMinutes: safeDuration,
            topicsDone,
            topicsNotDone,
            mcqCount: batch.mcq,
            codingCount: batch.coding,
            difficulty,
            avoidTitles: collected.map((c) => c.question.title),
            isContinuation: i > 0,
          }),
        });

        const rawText = await res.text();
        let data: (AiGenerateResponse & { error?: { message?: string } }) | null = null;
        try {
          data = rawText ? (JSON.parse(rawText) as AiGenerateResponse & { error?: { message?: string } }) : null;
        } catch {
          data = null;
        }

        if (!res.ok) {
          const fallbackMsg =
            res.status === 504 || rawText.includes('FUNCTION_INVOCATION_TIMEOUT')
              ? 'The request timed out on the server. Try again or pick a faster model.'
              : res.status >= 500
                ? 'The server did not return a valid response. Please try again.'
                : 'Generation failed.';
          const msg = data?.error?.message || fallbackMsg;
          if (collected.length === 0) {
            throw new Error(msg);
          }
          collectedWarnings.push(msg);
          setWarnings([...collectedWarnings]);
          continue;
        }

        if (!data || !Array.isArray(data.cards)) {
          const msg = 'Received an unexpected response from the server. Try again.';
          if (collected.length === 0) throw new Error(msg);
          collectedWarnings.push(msg);
          setWarnings([...collectedWarnings]);
          continue;
        }

        collected.push(...data.cards);
        if (data.warnings?.length) {
          collectedWarnings.push(...data.warnings);
          setWarnings([...collectedWarnings]);
        }
        setTitle(data.title || effectiveTitle);
        setCards([...collected]);
        setHasResult(true);
      }

      const dropped = Math.max(0, totalRequested - collected.length);
      if (collected.length === 0) {
        toast('No questions passed verification. Try again or switch model.', 'fail');
      } else if (dropped > 0) {
        toast(`${collected.length} of ${totalRequested} ready. Some failed verification.`, 'info');
      } else {
        toast(`Generated ${collected.length} questions!`, 'pass');
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        toast(
          collected.length > 0
            ? `Generation cancelled. Kept ${collected.length} generated question(s).`
            : 'Generation cancelled.',
          'info',
        );
      } else {
        toast(err instanceof Error ? err.message : 'Generation failed.', 'fail');
      }
    } finally {
      stopProgress();
      setGenerating(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleConfirmCard = (id: string) => {
    setCards((prev) => prev.map((c) => (c.id === id ? { ...c, confirmed: true } : c)));
  };

  const handleDeleteCard = (id: string) => {
    setCards((prev) => prev.filter((c) => c.id !== id));
  };

  const handleRegenerateOne = async (card: AiGeneratedCard) => {
    setRegeneratingId(card.id);
    try {
      const res = await apiFetch<{ card: AiGeneratedCard }>('/api/ai/regenerate-one', {
        method: 'POST',
        body: JSON.stringify({
          type: card.question.type,
          topicsDone,
          topicsNotDone,
          difficulty,
          avoidTitles: cards.filter((c) => c.id !== card.id).map((c) => c.question.title),
          reason: card.reasons.join('; ') || undefined,
          failedBlock: card.rawBlock || undefined,
        }),
      });
      setCards((prev) => prev.map((c) => (c.id === card.id ? res.card : c)));
      toast('Question regenerated.', 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not regenerate question.', 'fail');
    } finally {
      setRegeneratingId(null);
    }
  };

  const handleAddMore = async (type: 'mcq' | 'coding') => {
    setAddingType(type);
    try {
      const res = await apiFetch<{ card: AiGeneratedCard }>('/api/ai/regenerate-one', {
        method: 'POST',
        body: JSON.stringify({
          type,
          topicsDone,
          topicsNotDone,
          difficulty,
          avoidTitles: cards.map((c) => c.question.title),
        }),
      });
      setCards((prev) => [...prev, res.card]);
      setRequestedCount((prev) => prev + 1);
      toast(`Added 1 ${type.toUpperCase()} question.`, 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not add question.', 'fail');
    } finally {
      setAddingType(null);
    }
  };

  const openEditModal = (card: AiGeneratedCard) => {
    setEditingCard(card);
    setEditTitle(card.question.title);
    setEditBody(card.question.body);
    setEditPoints(card.question.points);
    if (card.question.type === 'mcq') {
      setEditCode(card.question.config.code || '');
      setEditOptions(card.question.config.options.map((o) => ({ ...o })));
      setEditCorrect([...card.question.config.correct]);
    } else {
      setEditStarter(card.question.config.starterCode);
      setEditRefSol(card.question.config.referenceSolution || '');
    }
  };

  const saveEditModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCard) return;
    let updatedQ: QuestionInput;
    if (editingCard.question.type === 'mcq') {
      if (editCorrect.length === 0) {
        toast('Select at least one correct option.', 'fail');
        return;
      }
      updatedQ = {
        type: 'mcq',
        title: editTitle.trim(),
        body: editBody.trim(),
        points: Math.max(1, Number(editPoints) || 10),
        config: {
          code: editCode.trim() ? editCode : null,
          options: editOptions.map((o) => ({ key: o.key, text: o.text.trim() })),
          correct: editCorrect,
        },
      };
    } else {
      updatedQ = {
        type: 'coding',
        title: editTitle.trim(),
        body: editBody.trim(),
        points: Math.max(1, Number(editPoints) || 20),
        config: {
          ...editingCard.question.config,
          starterCode: editStarter,
          referenceSolution: editRefSol.trim() ? editRefSol : null,
        },
      };
    }
    setCards((prev) =>
      prev.map((c) => (c.id === editingCard.id ? { ...c, question: updatedQ, confirmed: true } : c)),
    );
    setEditingCard(null);
    toast('Question updated.', 'pass');
  };

  const handleDownloadTxt = () => {
    const durationMinutes = durationStr.trim() ? Number(durationStr.trim()) : null;
    const content = exportCardsToTxt(
      title.trim() || buildAutoTitle(topicsDone),
      durationMinutes && !Number.isNaN(durationMinutes) ? durationMinutes : null,
      cards,
    );
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(title || 'codebattle-ai-test').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveTest = async () => {
    if (cards.length === 0) {
      toast('Generate or add at least one question first.', 'fail');
      return;
    }
    if (unconfirmedNeedsReviewCount > 0) {
      toast('Review, edit, or confirm all "Needs review" questions before saving.', 'fail');
      return;
    }
    setSaving(true);
    try {
      const durationMinutes = durationStr.trim() ? Number(durationStr.trim()) : null;
      const res = await apiFetch<{ test: { id: string } }>('/api/tests', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim() || buildAutoTitle(topicsDone),
          description: `Generated with AI from: ${topicsDone.join(', ')}`,
          durationMinutes: durationMinutes && !Number.isNaN(durationMinutes) ? durationMinutes : null,
          shuffleQuestions: false,
          maxViolations: 0,
          blockPaste: true,
          topicsDone,
          topicsNotDone,
          questions: cards.map((c) => c.question),
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['tests'] });
      toast('Test saved! Ready to edit or host.', 'pass');
      navigate(`/tests/${res.test.id}`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not save test.', 'fail');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="border-b border-border bg-bg/90 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/dashboard" className="text-muted hover:text-text transition-colors p-1.5 -ml-1.5">
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <Logo size={26} />
            <span className="text-sm text-muted hidden sm:inline">/ Generate with AI</span>
          </div>
          <Link to="/settings/ai">
            <Button variant="ghost" size="sm">
              <Settings2 className="w-4 h-4" />
              AI Settings
            </Button>
          </Link>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight flex items-center gap-2.5">
              <Sparkles className="w-6 h-6 text-live" />
              Generate Test with AI
            </h1>
            <p className="text-muted text-sm mt-1">
              Questions are strictly scoped to topics your students have already learned and verified automatically.
            </p>
          </div>
          {settings?.configured && (
            <Badge tone="pass">
              {AI_PROVIDER_LABELS[settings.provider || 'groq']} · {settings.model}
            </Badge>
          )}
        </div>

        {!loadingSettings && settings && !settings.configured && (
          <Card className="p-6 border-live/40 bg-live/5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <h2 className="font-display font-semibold text-lg">Connect your AI provider first</h2>
                <p className="text-sm text-muted mt-1">
                  Enter your Groq, OpenAI, Google Gemini, or Custom API key. It is encrypted with AES-256-GCM and stored securely for your account.
                </p>
              </div>
              <Link to="/settings/ai">
                <Button>
                  <Settings2 className="w-4 h-4" />
                  Open AI Settings
                </Button>
              </Link>
            </div>
          </Card>
        )}

        <Card className="p-5 sm:p-6">
          <form onSubmit={handleGenerate} className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-text" htmlFor="topics-done">
                  Topics done <span className="text-fail">*</span>
                </label>
                <input
                  id="topics-done"
                  type="text"
                  required
                  value={doneInput}
                  onChange={(e) => setDoneInput(e.target.value)}
                  placeholder="variables, loops, functions, array basics"
                  className="w-full rounded-input border border-border bg-bg px-3.5 py-2.5 text-sm text-text placeholder:text-muted/60 focus:border-primary-soft focus:outline-none"
                />
                {topicsDone.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {topicsDone.map((t) => (
                      <span
                        key={t}
                        className="text-xs px-2 py-0.5 rounded-full bg-live/10 text-live border border-live/25"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-text" htmlFor="topics-not-done">
                  Topics not done <span className="text-xs text-muted">(optional)</span>
                </label>
                <input
                  id="topics-not-done"
                  type="text"
                  value={notDoneInput}
                  onChange={(e) => setNotDoneInput(e.target.value)}
                  placeholder="map, filter, reduce, closures, async"
                  className="w-full rounded-input border border-border bg-bg px-3.5 py-2.5 text-sm text-text placeholder:text-muted/60 focus:border-primary-soft focus:outline-none"
                />
                {topicsNotDone.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {topicsNotDone.map((t) => (
                      <span
                        key={t}
                        className="text-xs px-2 py-0.5 rounded-full bg-surface-2 text-muted border border-border"
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {overlaps.length > 0 && (
              <div className="rounded-input border border-fail/40 bg-fail/10 px-3.5 py-2.5 text-sm text-fail flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                These topics are in both lists: <strong>{overlaps.join(', ')}</strong>. Remove them from one list to continue.
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="col-span-2 sm:col-span-2 space-y-1">
                <label className="block text-xs font-medium text-muted" htmlFor="gen-title">
                  Test title
                </label>
                <input
                  id="gen-title"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitleTouched(true);
                    setTitle(e.target.value);
                  }}
                  placeholder="JavaScript Quiz"
                  className="w-full rounded-input border border-border bg-bg px-3 py-2 text-sm text-text focus:border-primary-soft focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-muted" htmlFor="gen-mcq">
                  MCQs (0–20)
                </label>
                <input
                  id="gen-mcq"
                  type="number"
                  min={0}
                  max={20}
                  value={mcqCount}
                  onChange={(e) => setMcqCount(Math.max(0, Math.min(20, Number(e.target.value) || 0)))}
                  className="w-full rounded-input border border-border bg-bg px-3 py-2 text-sm font-mono text-text focus:border-primary-soft focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-muted" htmlFor="gen-coding">
                  Coding (0–10)
                </label>
                <input
                  id="gen-coding"
                  type="number"
                  min={0}
                  max={10}
                  value={codingCount}
                  onChange={(e) => setCodingCount(Math.max(0, Math.min(10, Number(e.target.value) || 0)))}
                  className="w-full rounded-input border border-border bg-bg px-3 py-2 text-sm font-mono text-text focus:border-primary-soft focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-muted" htmlFor="gen-duration">
                  Minutes (blank = none)
                </label>
                <input
                  id="gen-duration"
                  type="number"
                  min={1}
                  max={600}
                  value={durationStr}
                  onChange={(e) => setDurationStr(e.target.value)}
                  placeholder="30"
                  className="w-full rounded-input border border-border bg-bg px-3 py-2 text-sm font-mono text-text focus:border-primary-soft focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-muted">Difficulty:</span>
                {(['easy', 'medium', 'hard', 'mixed'] as AiDifficulty[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDifficulty(d)}
                    className={`px-3 py-1 rounded-full text-xs font-medium capitalize border transition-colors ${
                      difficulty === d
                        ? 'border-primary bg-primary/15 text-primary-soft'
                        : 'border-border text-muted hover:text-text'
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                {generating && (
                  <Button type="button" variant="ghost" onClick={handleCancel}>
                    <X className="w-4 h-4" />
                    Cancel
                  </Button>
                )}
                <Button
                  type="submit"
                  disabled={generating || !settings?.configured || overlaps.length > 0}
                >
                  <Sparkles className="w-4 h-4" />
                  {generating ? `${PROGRESS_STEPS[stepIdx]}...` : 'Generate questions'}
                </Button>
              </div>
            </div>

            {generating && (
              <div className="flex items-center gap-3 pt-1">
                {PROGRESS_STEPS.map((label, i) => (
                  <div key={label} className="flex items-center gap-2 text-xs">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        i <= stepIdx ? 'bg-live animate-pulse' : 'bg-border'
                      }`}
                    />
                    <span className={i <= stepIdx ? 'text-text font-medium' : 'text-muted'}>
                      {label}
                    </span>
                    {i < PROGRESS_STEPS.length - 1 && <span className="text-muted">→</span>}
                  </div>
                ))}
              </div>
            )}
          </form>
        </Card>

        {hasResult && (
          <div className="space-y-4">
            <div className="rounded-input border border-live/30 bg-live/5 px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-2">
              <span className="text-text font-medium">
                AI can be wrong. Read every question and answer before hosting.
              </span>
              <Badge tone={cards.length === requestedCount ? 'pass' : 'primary'}>
                {cards.length} of {requestedCount} ready
              </Badge>
            </div>

            {warnings.length > 0 && (
              <div className="rounded-input border border-fail/30 bg-fail/10 px-4 py-3 text-xs text-fail space-y-1">
                {warnings.map((w, i) => (
                  <div key={i}>• {w}</div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={addingType === 'mcq'}
                  onClick={() => handleAddMore('mcq')}
                >
                  <Plus className="w-3.5 h-3.5" />
                  {addingType === 'mcq' ? 'Adding...' : 'Add MCQ'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={addingType === 'coding'}
                  onClick={() => handleAddMore('coding')}
                >
                  <Plus className="w-3.5 h-3.5" />
                  {addingType === 'coding' ? 'Adding...' : 'Add Coding'}
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={handleDownloadTxt}>
                  <Download className="w-4 h-4" />
                  Download .txt
                </Button>
                <Button
                  type="button"
                  disabled={saving || cards.length === 0 || unconfirmedNeedsReviewCount > 0}
                  onClick={handleSaveTest}
                >
                  <Save className="w-4 h-4" />
                  {saving ? 'Saving...' : 'Save test'}
                </Button>
              </div>
            </div>

            {unconfirmedNeedsReviewCount > 0 && (
              <p className="text-xs text-fail text-right">
                Confirm or edit {unconfirmedNeedsReviewCount} &ldquo;Needs review&rdquo; question(s) to enable Save test.
              </p>
            )}

            <div className="space-y-3">
              {cards.map((card, idx) => {
                const q = card.question;
                const badgeTone =
                  card.status === 'verified'
                    ? 'pass'
                    : card.status === 'needs_review' && !card.confirmed
                      ? 'fail'
                      : 'primary';
                const badgeLabel =
                  card.status === 'verified'
                    ? 'Verified'
                    : card.status === 'needs_review'
                      ? card.confirmed
                        ? 'Reviewed'
                        : 'Needs review'
                      : 'Check answer';

                return (
                  <Card key={card.id} className="p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-muted">Q{idx + 1}</span>
                          <Badge tone={q.type === 'coding' ? 'live' : 'muted'}>
                            {q.type.toUpperCase()}
                          </Badge>
                          <Badge tone={badgeTone}>
                            {card.status === 'verified' ? (
                              <CheckCircle2 className="w-3 h-3" />
                            ) : card.status === 'needs_review' && !card.confirmed ? (
                              <AlertTriangle className="w-3 h-3" />
                            ) : null}
                            {badgeLabel}
                          </Badge>
                          <span className="font-mono text-xs text-muted">{q.points} pts</span>
                        </div>
                        <h3 className="font-display font-semibold text-base text-text">{q.title}</h3>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {card.status === 'needs_review' && !card.confirmed && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleConfirmCard(card.id)}
                          >
                            Confirm
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => openEditModal(card)}
                          title="Edit question"
                        >
                          <Pencil className="w-4 h-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={regeneratingId === card.id}
                          onClick={() => handleRegenerateOne(card)}
                          title="Regenerate question"
                        >
                          <RefreshCw className={`w-4 h-4 ${regeneratingId === card.id ? 'animate-spin' : ''}`} />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleDeleteCard(card.id)}
                          title="Delete question"
                        >
                          <Trash2 className="w-4 h-4 text-fail" />
                        </Button>
                      </div>
                    </div>

                    {card.reasons.length > 0 && (
                      <div className="rounded-input border border-fail/30 bg-fail/10 px-3 py-2 text-xs text-fail space-y-0.5">
                        {card.reasons.map((r, i) => (
                          <div key={i}>• {r}</div>
                        ))}
                      </div>
                    )}

                    <p className="text-sm text-text/90 whitespace-pre-wrap">{q.body}</p>

                    {q.type === 'mcq' ? (
                      <div className="space-y-2">
                        {q.config.code && (
                          <pre className="rounded-input bg-bg border border-border p-3 text-xs font-mono overflow-x-auto text-text/90">
                            {q.config.code}
                          </pre>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {q.config.options.map((opt) => {
                            const isCorrect = q.config.correct.includes(opt.key);
                            return (
                              <div
                                key={opt.key}
                                className={`rounded-input border px-3 py-2 text-xs flex items-center gap-2 ${
                                  isCorrect
                                    ? 'border-pass/50 bg-pass/10 text-text'
                                    : 'border-border bg-bg/60 text-muted'
                                }`}
                              >
                                <span className="font-mono font-bold">{opt.key}.</span>
                                <span>{opt.text}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="text-xs font-mono text-muted">
                          Function: <span className="text-text">{q.config.functionName}</span> ·{' '}
                          {q.config.cases.filter((c) => !c.hidden).length} visible ·{' '}
                          {q.config.cases.filter((c) => c.hidden).length} hidden cases
                        </div>
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                          <div>
                            <div className="text-[11px] text-muted mb-1">Starter code</div>
                            <pre className="rounded-input bg-bg border border-border p-2.5 text-xs font-mono overflow-x-auto">
                              {q.config.starterCode}
                            </pre>
                          </div>
                          {q.config.referenceSolution && (
                            <div>
                              <div className="text-[11px] text-muted mb-1">Reference solution</div>
                              <pre className="rounded-input bg-bg border border-border p-2.5 text-xs font-mono overflow-x-auto">
                                {q.config.referenceSolution}
                              </pre>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </Card>
                );
              })}
            </div>
          </div>
        )}
      </main>

      <Modal
        open={!!editingCard}
        onClose={() => setEditingCard(null)}
        title={editingCard?.question.type === 'mcq' ? 'Edit MCQ Question' : 'Edit Coding Question'}
      >
        {editingCard && (
          <form onSubmit={saveEditModal} className="space-y-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block text-xs text-muted mb-1">Title</label>
                <input
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full rounded-input border border-border bg-bg px-3 py-2 text-sm text-text"
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Points</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={editPoints}
                  onChange={(e) => setEditPoints(Number(e.target.value) || 1)}
                  className="w-full rounded-input border border-border bg-bg px-3 py-2 text-sm font-mono text-text"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-muted mb-1">
                {editingCard.question.type === 'mcq' ? 'Question prompt' : 'Description'}
              </label>
              <textarea
                required
                rows={3}
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                className="w-full rounded-input border border-border bg-bg px-3 py-2 text-sm text-text"
              />
            </div>

            {editingCard.question.type === 'mcq' ? (
              <>
                <div>
                  <label className="block text-xs text-muted mb-1">Code snippet (optional)</label>
                  <textarea
                    rows={3}
                    value={editCode}
                    onChange={(e) => setEditCode(e.target.value)}
                    className="w-full rounded-input border border-border bg-bg px-3 py-2 text-xs font-mono text-text"
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-xs text-muted">Options (check correct answer)</label>
                  {editOptions.map((opt, i) => (
                    <div key={opt.key} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={editCorrect.includes(opt.key)}
                        onChange={(e) =>
                          setEditCorrect((prev) =>
                            e.target.checked
                              ? Array.from(new Set([...prev, opt.key])).sort()
                              : prev.filter((k) => k !== opt.key),
                          )
                        }
                      />
                      <span className="font-mono text-xs w-5">{opt.key}:</span>
                      <input
                        required
                        value={opt.text}
                        onChange={(e) =>
                          setEditOptions((prev) =>
                            prev.map((o, idx) => (idx === i ? { ...o, text: e.target.value } : o)),
                          )
                        }
                        className="flex-1 rounded-input border border-border bg-bg px-2.5 py-1.5 text-xs text-text"
                      />
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block text-xs text-muted mb-1">Starter code</label>
                  <textarea
                    rows={4}
                    value={editStarter}
                    onChange={(e) => setEditStarter(e.target.value)}
                    className="w-full rounded-input border border-border bg-bg px-3 py-2 text-xs font-mono text-text"
                  />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Reference solution</label>
                  <textarea
                    rows={5}
                    value={editRefSol}
                    onChange={(e) => setEditRefSol(e.target.value)}
                    className="w-full rounded-input border border-border bg-bg px-3 py-2 text-xs font-mono text-text"
                  />
                </div>
              </>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setEditingCard(null)}>
                Cancel
              </Button>
              <Button type="submit">Save changes</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
