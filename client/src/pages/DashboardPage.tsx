import React, { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  Upload,
  Plus,
  Play,
  Pencil,
  Copy,
  Trash2,
  LogOut,
  FileSpreadsheet,
  FileText,
  ClipboardPaste,
  Clock,
  Users,
  HelpCircle,
  Radio,
  CheckCircle2,
  Settings2,
  Sparkles,
} from 'lucide-react';
import type {
  ImportError,
  ImportMode,
  ImportQuestionVerification,
  TrainerDTO,
} from '@codebattle/shared';
import { Logo } from '../components/Logo';
import { Button, Card, Badge, EmptyState, Skeleton, Modal, useToast } from '../components/ui';
import { ImportVerificationView } from '../components/ImportVerificationView';
import { apiFetch, apiUrl, ApiError } from '../lib/api';

interface TestSummary {
  id: string;
  title: string;
  description: string | null;
  durationMinutes: number | null;
  maxViolations: number;
  questionCount: number;
  mcqCount: number;
  codingCount: number;
  totalPoints: number;
  updatedAt: string;
  recentSessions: Array<{ id: string; status: string; joinCode: string; createdAt: string }>;
}

interface SessionSummary {
  id: string;
  testId: string;
  title: string;
  joinCode: string;
  status: 'lobby' | 'live' | 'ended';
  questionCount: number;
  durationMinutes: number | null;
  participantCount: number;
  createdAt: string;
}

interface PreviewState {
  ok: boolean;
  errors: ImportError[];
  verification: ImportQuestionVerification[];
  settings: { title?: string } | null;
  questionCount: number;
  sourceFile?: File | null;
  sourceText?: string | null;
}

const MODE_OPTIONS: Array<{ value: ImportMode; label: string; hint: string }> = [
  { value: 'mixed', label: 'Mixed (MCQ + Coding)', hint: 'Both multiple-choice & coding questions' },
  { value: 'mcq', label: 'MCQ Only', hint: 'Only multiple-choice questions with written answers' },
  { value: 'coding', label: 'Coding Only', hint: 'Only JS coding challenges with 3+ test cases' },
];

export default function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<ImportMode>('mixed');
  const [importing, setImporting] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [importSummary, setImportSummary] = useState<{
    title: string;
    count: number;
    id: string;
    verification: ImportQuestionVerification[];
  } | null>(null);
  const [hostingId, setHostingId] = useState<string | null>(null);

  const { data: meData, isLoading: loadingMe, error: meError } = useQuery({
    queryKey: ['me'],
    queryFn: () => apiFetch<{ trainer: TrainerDTO }>('/api/auth/me'),
    retry: false,
  });

  const { data: testsData, isLoading: loadingTests } = useQuery({
    queryKey: ['tests'],
    queryFn: () => apiFetch<{ tests: TestSummary[] }>('/api/tests'),
    enabled: !!meData?.trainer,
  });

  const { data: sessionsData, isLoading: loadingSessions } = useQuery({
    queryKey: ['sessions'],
    queryFn: () => apiFetch<{ sessions: SessionSummary[] }>('/api/sessions'),
    enabled: !!meData?.trainer,
  });

  if (meError) {
    navigate('/auth', { replace: true });
    return null;
  }

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    queryClient.clear();
    navigate('/');
  };

  const runPreviewFile = async (file: File) => {
    setImporting(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('mode', mode);
      const res = await apiFetch<{
        ok: boolean;
        errors: ImportError[];
        verification: ImportQuestionVerification[];
        settings: { title?: string } | null;
        questionCount: number;
      }>('/api/tests/import/preview', { method: 'POST', body: form });
      setPreview({ ...res, sourceFile: file, sourceText: null });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Preview failed.', 'fail');
    } finally {
      setImporting(false);
    }
  };

  const runPreviewText = async () => {
    if (!pasteText.trim()) {
      toast('Paste a .txt template first.', 'fail');
      return;
    }
    setImporting(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        errors: ImportError[];
        verification: ImportQuestionVerification[];
        settings: { title?: string } | null;
        questionCount: number;
      }>('/api/tests/import/preview', {
        method: 'POST',
        body: JSON.stringify({ text: pasteText, mode }),
      });
      setPasteOpen(false);
      setPreview({ ...res, sourceFile: null, sourceText: pasteText });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not extract text.', 'fail');
    } finally {
      setImporting(false);
    }
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    await runPreviewFile(file);
  };

  const handleConfirmImport = async () => {
    if (!preview || !preview.ok) return;
    setImporting(true);
    try {
      let res: {
        test: { id: string; title: string };
        questions: unknown[];
        verification?: ImportQuestionVerification[];
      };
      if (preview.sourceFile) {
        const form = new FormData();
        form.append('file', preview.sourceFile);
        form.append('mode', mode);
        res = await apiFetch('/api/tests/import', { method: 'POST', body: form });
      } else {
        res = await apiFetch('/api/tests/import', {
          method: 'POST',
          body: JSON.stringify({ text: preview.sourceText || '', mode }),
        });
      }
      setPreview(null);
      setPasteText('');
      setImportSummary({
        title: res.test.title,
        count: res.questions.length,
        id: res.test.id,
        verification: res.verification || [],
      });
      await queryClient.invalidateQueries({ queryKey: ['tests'] });
      toast(`Imported "${res.test.title}" (${res.questions.length} questions).`, 'pass');
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.details)) {
        setPreview({
          ...preview,
          ok: false,
          errors: err.details as ImportError[],
        });
      } else {
        toast(err instanceof ApiError ? err.message : 'Import failed.', 'fail');
      }
    } finally {
      setImporting(false);
    }
  };

  const handleHost = async (testId: string) => {
    setHostingId(testId);
    try {
      const res = await apiFetch<{ session: { id: string } }>(`/api/tests/${testId}/sessions`, {
        method: 'POST',
      });
      await queryClient.invalidateQueries({ queryKey: ['sessions'] });
      navigate(`/host/${res.session.id}`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not host room.', 'fail');
    } finally {
      setHostingId(null);
    }
  };

  const handleDuplicate = async (testId: string) => {
    try {
      await apiFetch(`/api/tests/${testId}/duplicate`, { method: 'POST' });
      await queryClient.invalidateQueries({ queryKey: ['tests'] });
      toast('Test duplicated.', 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not duplicate test.', 'fail');
    }
  };

  const handleDelete = async (test: TestSummary) => {
    if (!window.confirm(`Delete "${test.title}" and all its past sessions? This cannot be undone.`)) return;
    try {
      await apiFetch(`/api/tests/${test.id}`, { method: 'DELETE' });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['tests'] }),
        queryClient.invalidateQueries({ queryKey: ['sessions'] }),
      ]);
      toast('Test deleted.', 'info');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not delete test.', 'fail');
    }
  };

  const handleCreateBlank = async () => {
    try {
      const res = await apiFetch<{ test: { id: string } }>('/api/tests', {
        method: 'POST',
        body: JSON.stringify({
          title:
            mode === 'mcq'
              ? 'Untitled MCQ Quiz'
              : mode === 'coding'
                ? 'Untitled Coding Test'
                : 'Untitled JS Test',
          description: '',
          durationMinutes: 30,
          shuffleQuestions: false,
          maxViolations: 0,
          blockPaste: true,
          questions: [],
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['tests'] });
      navigate(`/tests/${res.test.id}`);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not create test.', 'fail');
    }
  };

  const testsList = testsData?.tests || [];
  const sessionsList = sessionsData?.sessions || [];
  const activeModeMeta = MODE_OPTIONS.find((m) => m.value === mode)!;

  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="sticky top-0 z-30 border-b border-border bg-bg/90 backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <Link to="/dashboard" className="focus:outline-none">
            <Logo size={28} />
          </Link>
          <div className="flex items-center gap-3">
            <Link to="/settings/ai" className="text-sm text-muted hover:text-text inline-flex items-center gap-1.5">
              <Settings2 size={16} />
              <span className="hidden sm:inline">AI Settings</span>
            </Link>
            <Link to="/help" className="text-sm text-muted hover:text-text inline-flex items-center gap-1.5">
              <HelpCircle size={16} />
              <span className="hidden sm:inline">Help</span>
            </Link>
            {meData?.trainer && (
              <span className="hidden md:inline text-sm text-muted border-l border-border pl-3">
                {meData.trainer.name}
              </span>
            )}
            <Button variant="ghost" size="sm" onClick={handleLogout}>
              <LogOut size={15} />
              <span className="hidden sm:inline">Log out</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-8 space-y-8">
        {/* Top bar */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="font-display text-3xl font-bold text-text">Trainer dashboard</h1>
            <p className="text-sm text-muted">
              Choose MCQ Only, Coding Only, or Mixed — download a `.txt` or `.xlsx` template, then extract &amp; verify all answers.
            </p>
          </div>
          <Button onClick={handleCreateBlank}>
            <Plus size={16} />
            New test
          </Button>
        </div>

        {/* Template & Import Studio */}
        <Card className="space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="font-display text-lg font-semibold text-text">Templates &amp; Smart Import</h2>
              <p className="text-xs text-muted">{activeModeMeta.hint}</p>
            </div>

            <div className="flex flex-wrap p-1 rounded-input bg-surface-2 border border-border gap-1">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setMode(opt.value)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${
                    mode === opt.value
                      ? 'bg-primary text-white shadow-sm'
                      : 'text-muted hover:text-text'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-border">
            <a href={apiUrl(`/api/template?type=${mode}&format=txt`)} download>
              <Button variant="ghost" size="sm">
                <FileText size={15} />
                Download .txt template
              </Button>
            </a>
            <a href={apiUrl(`/api/template?type=${mode}&format=xlsx`)} download>
              <Button variant="ghost" size="sm">
                <Download size={15} />
                Download .xlsx template
              </Button>
            </a>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.xlsx"
              className="hidden"
              onChange={handleUpload}
            />
            <Button
              variant="live"
              size="sm"
              onClick={() => fileRef.current?.click()}
              disabled={importing}
            >
              <Upload size={15} />
              {importing ? 'Checking...' : 'Upload .txt / .xlsx'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setPasteOpen(true)}
              disabled={importing}
            >
              <ClipboardPaste size={15} />
              Paste .txt &amp; check
            </Button>
            <Link to="/ai-generate">
              <Button variant="primary" size="sm">
                <Sparkles size={15} />
                Generate with AI
              </Button>
            </Link>
          </div>
        </Card>

        {/* Tests section */}
        <section className="space-y-4">
          <h2 className="font-display text-xl font-semibold text-text">Your tests</h2>

          {loadingMe || loadingTests ? (
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
              <Skeleton className="h-44" />
              <Skeleton className="h-44" />
              <Skeleton className="h-44" />
            </div>
          ) : testsList.length === 0 ? (
            <EmptyState
              icon={<FileSpreadsheet size={24} />}
              title="Launch your first Code Battle in 3 steps"
              description="1) Choose MCQ Only, Coding Only, or Mixed above  ·  2) Download the .txt or .xlsx template  ·  3) Upload or paste to verify answers and host."
              action={
                <div className="flex flex-wrap justify-center gap-3">
                  <a href={apiUrl(`/api/template?type=${mode}&format=txt`)} download>
                    <Button variant="ghost">
                      <FileText size={16} /> Download .txt template
                    </Button>
                  </a>
                  <Button onClick={() => fileRef.current?.click()}>
                    <Upload size={16} /> Upload .txt / .xlsx
                  </Button>
                </div>
              }
            />
          ) : (
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
              {testsList.map((t) => (
                <Card key={t.id} className="flex flex-col gap-4 justify-between">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-display text-lg font-semibold text-text leading-snug">
                        {t.title}
                      </h3>
                      <Badge tone="primary">{t.totalPoints} pts</Badge>
                    </div>
                    {t.description && (
                      <p className="text-sm text-muted line-clamp-2">{t.description}</p>
                    )}
                    <div className="flex flex-wrap gap-3 text-xs text-muted pt-1">
                      <span>{t.mcqCount} MCQ</span>
                      <span>{t.codingCount} Coding</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock size={12} /> {t.durationMinutes ? `${t.durationMinutes} min` : 'No timer'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-3 border-t border-border">
                    <Button
                      size="sm"
                      className="flex-1"
                      onClick={() => handleHost(t.id)}
                      disabled={hostingId === t.id || t.questionCount === 0}
                    >
                      <Play size={14} />
                      {hostingId === t.id ? 'Opening...' : 'Host'}
                    </Button>
                    <Link to={`/tests/${t.id}`}>
                      <Button variant="ghost" size="sm" aria-label={`Edit ${t.title}`}>
                        <Pencil size={14} />
                      </Button>
                    </Link>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Duplicate ${t.title}`}
                      onClick={() => handleDuplicate(t.id)}
                    >
                      <Copy size={14} />
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={`Delete ${t.title}`}
                      onClick={() => handleDelete(t)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>

        {/* Past & live sessions */}
        <section className="space-y-4">
          <h2 className="font-display text-xl font-semibold text-text">Rooms &amp; past sessions</h2>

          {loadingSessions ? (
            <Skeleton className="h-32" />
          ) : sessionsList.length === 0 ? (
            <Card className="text-sm text-muted">
              No rooms hosted yet. Click <strong className="text-text">Host</strong> on any test to open a room with a join code and QR.
            </Card>
          ) : (
            <div className="bg-surface border border-border rounded-card overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="border-b border-border text-xs uppercase tracking-wider text-muted">
                    <th className="px-4 py-3 font-medium">Room</th>
                    <th className="px-4 py-3 font-medium">Code</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Students</th>
                    <th className="px-4 py-3 font-medium">Created</th>
                    <th className="px-4 py-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {sessionsList.map((s) => (
                    <tr key={s.id} className="hover:bg-surface-2/40 transition">
                      <td className="px-4 py-3 font-medium text-text">{s.title}</td>
                      <td className="px-4 py-3 font-mono text-live">{s.joinCode}</td>
                      <td className="px-4 py-3">
                        {s.status === 'live' ? (
                          <Badge tone="live"><Radio size={12} /> Live</Badge>
                        ) : s.status === 'lobby' ? (
                          <Badge tone="primary">Lobby</Badge>
                        ) : (
                          <Badge tone="muted">Ended</Badge>
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Users size={13} /> {s.participantCount}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-muted text-xs">
                        {new Date(s.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link to={`/host/${s.id}`}>
                          <Button variant="ghost" size="sm">
                            {s.status === 'ended' ? 'View results' : 'Open room'}
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {/* Paste .txt template modal */}
      <Modal
        open={pasteOpen}
        title={`Paste .txt template (${activeModeMeta.label})`}
        onClose={() => setPasteOpen(false)}
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          <p className="text-xs text-muted">
            Paste your filled `.txt` template below. We will extract every question, highlight written MCQ answers, and run every coding reference solution against all test cases before saving.
          </p>
          <textarea
            rows={14}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={`[TEST]\ntitle: My JS Quiz\nduration_minutes: 20\n\n[CODING]\nid: C1\ntitle: Sum\n...`}
            className="w-full rounded-input bg-[#0e1528] border border-border p-3 font-mono text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary-soft"
          />
          <div className="flex flex-wrap justify-between items-center gap-2">
            <a
              href={apiUrl(`/api/template?type=${mode}&format=txt`)}
              download
              className="text-xs text-primary-soft hover:underline"
            >
              Download sample {mode} .txt template →
            </a>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setPasteOpen(false)}>Cancel</Button>
              <Button onClick={runPreviewText} disabled={importing || !pasteText.trim()}>
                {importing ? 'Extracting & checking...' : 'Extract & check answers'}
              </Button>
            </div>
          </div>
        </div>
      </Modal>

      {/* Import preview & verification modal */}
      <Modal
        open={!!preview}
        title={preview?.ok ? 'Verified — ready to import' : 'Check extracted questions & errors'}
        onClose={() => setPreview(null)}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-4">
          <ImportVerificationView
            errors={preview?.errors}
            verification={preview?.verification}
            settingsTitle={preview?.settings?.title}
          />
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="ghost" onClick={() => setPreview(null)}>Close</Button>
            {preview?.ok ? (
              <Button onClick={handleConfirmImport} disabled={importing}>
                {importing ? 'Saving...' : `Save & import (${preview.questionCount} Qs)`}
              </Button>
            ) : (
              <Button
                variant="live"
                onClick={() => {
                  const text = preview?.sourceText;
                  setPreview(null);
                  if (text) {
                    setPasteText(text);
                    setPasteOpen(true);
                  } else {
                    fileRef.current?.click();
                  }
                }}
              >
                {preview?.sourceText ? 'Edit & re-check text' : 'Upload fixed file'}
              </Button>
            )}
          </div>
        </div>
      </Modal>

      {/* Import success modal */}
      <Modal
        open={!!importSummary}
        title="Import complete"
        onClose={() => setImportSummary(null)}
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 p-3 rounded-input bg-pass/15 border border-pass/40 text-sm text-pass">
            <CheckCircle2 size={18} className="shrink-0 mt-0.5" />
            <span>
              <strong>{importSummary?.title}</strong> saved with {importSummary?.count} verified question{importSummary?.count === 1 ? '' : 's'}.
            </span>
          </div>
          {importSummary?.verification && importSummary.verification.length > 0 && (
            <ImportVerificationView verification={importSummary.verification} />
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setImportSummary(null)}>Done</Button>
            {importSummary && (
              <>
                <Link to={`/tests/${importSummary.id}`}>
                  <Button variant="ghost">Review in editor</Button>
                </Link>
                <Button onClick={() => handleHost(importSummary.id)}>Host now</Button>
              </>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
