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
  Clock,
  Users,
  HelpCircle,
  Radio,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type { ImportError, TrainerDTO } from '@codebattle/shared';
import { Logo } from '../components/Logo';
import { Button, Card, Badge, EmptyState, Skeleton, Modal, useToast } from '../components/ui';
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

export default function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const [importing, setImporting] = useState(false);
  const [importErrors, setImportErrors] = useState<ImportError[] | null>(null);
  const [importSummary, setImportSummary] = useState<{ title: string; count: number; id: string } | null>(null);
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

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setImporting(true);
    setImportErrors(null);
    setImportSummary(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await apiFetch<{ test: { id: string; title: string }; questions: unknown[] }>(
        '/api/tests/import',
        { method: 'POST', body: form },
      );
      setImportSummary({ title: res.test.title, count: res.questions.length, id: res.test.id });
      await queryClient.invalidateQueries({ queryKey: ['tests'] });
      toast(`Imported "${res.test.title}" (${res.questions.length} questions).`, 'pass');
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.details)) {
        setImportErrors(err.details as ImportError[]);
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
          title: 'Untitled JS Test',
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

  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="sticky top-0 z-30 border-b border-border bg-bg/90 backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <Link to="/dashboard" className="focus:outline-none">
            <Logo size={28} />
          </Link>
          <div className="flex items-center gap-3">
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

      <main className="max-w-6xl mx-auto px-4 py-8 space-y-10">
        {/* Top bar */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-5">
          <div className="space-y-1">
            <h1 className="font-display text-3xl font-bold text-text">Trainer dashboard</h1>
            <p className="text-sm text-muted">
              Import an Excel question sheet or create a test, then host a live room.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <a href={apiUrl('/api/template')} download>
              <Button variant="ghost">
                <Download size={16} />
                Download template
              </Button>
            </a>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={handleUpload}
            />
            <Button
              variant="live"
              onClick={() => fileRef.current?.click()}
              disabled={importing}
            >
              <Upload size={16} />
              {importing ? 'Validating...' : 'Upload .xlsx'}
            </Button>
            <Button onClick={handleCreateBlank}>
              <Plus size={16} />
              New test
            </Button>
          </div>
        </div>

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
              description="1) Download the Excel template  ·  2) Fill MCQs, coding prompts & test cases  ·  3) Upload it and click Host."
              action={
                <div className="flex flex-wrap justify-center gap-3">
                  <a href={apiUrl('/api/template')} download>
                    <Button variant="ghost">
                      <Download size={16} /> Download template
                    </Button>
                  </a>
                  <Button onClick={() => fileRef.current?.click()}>
                    <Upload size={16} /> Upload filled sheet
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

      {/* Import errors modal */}
      <Modal
        open={!!importErrors}
        title="Fix spreadsheet errors before importing"
        onClose={() => setImportErrors(null)}
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 p-3 rounded-input bg-fail/15 border border-fail/40 text-sm text-fail">
            <AlertTriangle size={18} className="shrink-0 mt-0.5" />
            <span>Nothing was saved. Fix the {importErrors?.length} issue(s) listed below and upload the file again.</span>
          </div>
          <div className="bg-surface border border-border rounded-card overflow-x-auto max-h-[50vh]">
            <table className="w-full text-sm text-left">
              <thead className="sticky top-0 bg-surface-2 border-b border-border text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">Sheet</th>
                  <th className="px-3 py-2">Row</th>
                  <th className="px-3 py-2">Column</th>
                  <th className="px-3 py-2">What to fix</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {importErrors?.map((err, i) => (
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
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setImportErrors(null)}>Close</Button>
            <Button onClick={() => { setImportErrors(null); fileRef.current?.click(); }}>
              Upload fixed file
            </Button>
          </div>
        </div>
      </Modal>

      {/* Import success modal */}
      <Modal
        open={!!importSummary}
        title="Import complete"
        onClose={() => setImportSummary(null)}
      >
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 p-3 rounded-input bg-pass/15 border border-pass/40 text-sm text-pass">
            <CheckCircle2 size={18} className="shrink-0 mt-0.5" />
            <span>
              <strong>{importSummary?.title}</strong> imported cleanly with {importSummary?.count} questions (all reference solutions verified).
            </span>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setImportSummary(null)}>Done</Button>
            {importSummary && (
              <>
                <Link to={`/tests/${importSummary.id}`}>
                  <Button variant="ghost">Review questions</Button>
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
