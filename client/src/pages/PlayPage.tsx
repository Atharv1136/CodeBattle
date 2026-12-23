import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  Play,
  Send,
  ShieldAlert,
  Lock,
  CheckCircle2,
  XCircle,
  Trophy,
  Flag,
  Maximize,
  Cloud,
  CloudUpload,
  WifiOff,
  RotateCcw,
} from 'lucide-react';
import {
  SocketEvents,
  type StudentQuestion,
  type StudentResultOverview,
  type LeaderboardRow,
  type ViolationType,
} from '@codebattle/shared';
import { Logo } from '../components/Logo';
import { Button, Card, GlassCard, Badge, Timer, Skeleton, useToast } from '../components/ui';
import { apiFetch, apiUrl, ApiError } from '../lib/api';
import { createRoomSocket, isPollingMode } from '../lib/socket';
import { runInWebWorker, type WorkerRunOutput } from '../lib/workerRunner';
import { formatSolveTime, formatValue } from '../lib/format';

interface PlayStateResponse {
  participant: {
    id: string;
    name: string;
    rollNo: string | null;
    status: 'waiting' | 'active' | 'submitted' | 'locked' | 'removed';
    violationCount: number;
  };
  session: {
    id: string;
    joinCode: string;
    status: 'lobby' | 'live' | 'ended';
    title: string;
    description: string | null;
    durationMinutes: number | null;
    maxViolations: number;
    blockPaste: boolean;
    boardRevealed: boolean;
    startedAt: string | null;
    endsAt: string | null;
    endedAt: string | null;
    lobbyCount: number;
  };
  questions: StudentQuestion[];
  drafts: Array<{ questionId: string; code: string | null; selected: string[] | null }>;
  questionStatus: Record<
    string,
    {
      attempts: number;
      solved: boolean;
      locked: boolean;
      passedCases: number | null;
      totalCases: number | null;
      points: number | null;
      lastSubmittedAt: string | null;
    }
  >;
  leaderboard: LeaderboardRow[] | null;
  myRank: number | null;
  myScore: number | null;
  overview: StudentResultOverview | null;
  serverNow: string;
}

interface ServerSubmitResult {
  type: 'coding' | 'mcq';
  passed?: number;
  total?: number;
  correct?: boolean;
  points?: number;
  locked?: boolean;
  message?: string;
  results?: Array<{ index: number; hidden: boolean; pass: boolean; value?: unknown; error?: string }>;
}

const SYMBOLS = ['(', ')', '{', '}', '[', ']', ';', '=>'];

export default function PlayPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const editorRef = useRef<ReactCodeMirrorRef>(null);

  const [state, setState] = useState<PlayStateResponse | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [disconnected, setDisconnected] = useState(false);

  const [rulesAccepted, setRulesAccepted] = useState(() => {
    return !(location.state as { needsRules?: boolean } | null)?.needsRules;
  });

  const [activeIdx, setActiveIdx] = useState(0);
  const [phoneTab, setPhoneTab] = useState<'questions' | 'problem' | 'code' | 'output'>('problem');

  // Local editable drafts keyed by questionId
  const [codeDrafts, setCodeDrafts] = useState<Record<string, string>>({});
  const [mcqDrafts, setMcqDrafts] = useState<Record<string, string[]>>({});
  const codeDraftsRef = useRef(codeDrafts);
  const mcqDraftsRef = useRef(mcqDrafts);
  codeDraftsRef.current = codeDrafts;
  mcqDraftsRef.current = mcqDrafts;

  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'dirty'>('saved');
  const saveTimerRef = useRef<number | null>(null);

  const [running, setRunning] = useState(false);
  const [workerOut, setWorkerOut] = useState<WorkerRunOutput | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<Record<string, ServerSubmitResult>>({});
  const [cooldownUntil, setCooldownUntil] = useState<Record<string, number>>({});
  const [, setClockTick] = useState(0);

  const lastViolationAtRef = useRef(0);
  const blurTimerRef = useRef<number | null>(null);

  const loadState = useCallback(async () => {
    try {
      const res = await apiFetch<PlayStateResponse>('/api/play/state');
      setState(res);
      setServerOffsetMs(new Date(res.serverNow).getTime() - Date.now());

      // Seed local drafts from server if not already edited locally
      setCodeDrafts((prev) => {
        const next = { ...prev };
        for (const q of res.questions) {
          if (q.type === 'coding' && next[q.id] === undefined) {
            const d = res.drafts.find((x) => x.questionId === q.id);
            next[q.id] = d?.code ?? q.starterCode ?? '';
          }
        }
        return next;
      });
      setMcqDrafts((prev) => {
        const next = { ...prev };
        for (const q of res.questions) {
          if (q.type === 'mcq' && next[q.id] === undefined) {
            const d = res.drafts.find((x) => x.questionId === q.id);
            next[q.id] = d?.selected ?? [];
          }
        }
        return next;
      });
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        toast(err.message, 'fail');
        navigate('/join', { replace: true });
      }
    } finally {
      setLoading(false);
    }
  }, [navigate, toast]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  // Cooldown visual ticker
  useEffect(() => {
    const id = window.setInterval(() => setClockTick((t) => t + 1), 500);
    return () => window.clearInterval(id);
  }, []);

  // Realtime sync: smart 2s REST polling on Vercel serverless, Socket.IO on Docker server
  useEffect(() => {
    if (isPollingMode()) {
      const id = window.setInterval(() => {
        void loadState();
      }, 2000);
      return () => window.clearInterval(id);
    }

    const sock = createRoomSocket({ role: 'participant' });

    sock.on('connect', () => {
      setDisconnected(false);
      void loadState();
    });
    sock.on('disconnect', () => {
      setDisconnected(true);
    });
    sock.on(SocketEvents.LOBBY_UPDATE, (payload: { count: number }) => {
      setState((prev) =>
        prev ? { ...prev, session: { ...prev.session, lobbyCount: payload.count } } : prev,
      );
    });
    sock.on(SocketEvents.SESSION_STARTED, () => {
      void loadState();
    });
    sock.on(SocketEvents.SESSION_TIME, (payload: { endsAt: string; serverNow: string }) => {
      setServerOffsetMs(new Date(payload.serverNow).getTime() - Date.now());
      setState((prev) =>
        prev ? { ...prev, session: { ...prev.session, endsAt: payload.endsAt } } : prev,
      );
    });
    sock.on(SocketEvents.SESSION_ENDED, () => {
      void loadState();
    });
    sock.on(SocketEvents.BOARD_REVEALED, () => {
      void loadState();
    });
    sock.on(SocketEvents.BOARD_UPDATE, (payload: { rows: LeaderboardRow[] }) => {
      setState((prev) => {
        if (!prev) return prev;
        const me = payload.rows.find((r) => r.participantId === prev.participant.id);
        return {
          ...prev,
          leaderboard: payload.rows,
          myRank: me?.rank ?? prev.myRank,
          myScore: me?.score ?? prev.myScore,
        };
      });
    });
    sock.on(SocketEvents.PLAYER_LOCKED, () => {
      void loadState();
    });
    sock.on(SocketEvents.PLAYER_REINSTATED, (payload: { message?: string }) => {
      toast(payload?.message || 'Your trainer reinstated you. Keep going!', 'pass');
      void loadState();
    });
    sock.on(SocketEvents.PLAYER_REMOVED, (payload: { message?: string }) => {
      toast(payload?.message || 'You were removed from the room.', 'fail');
      navigate('/join', { replace: true });
    });
    sock.on('session:replaced', () => {
      toast('Room opened in another tab. Using the newest tab.', 'info');
      setDisconnected(true);
    });

    return () => {
      sock.disconnect();
    };
  }, [loadState, navigate, toast]);

  const flushDraftPayload = useCallback(() => {
    if (!state) return [];
    return state.questions.map((q) => ({
      questionId: q.id,
      code: q.type === 'coding' ? (codeDraftsRef.current[q.id] ?? null) : null,
      selected: q.type === 'mcq' ? (mcqDraftsRef.current[q.id] ?? null) : null,
    }));
  }, [state]);

  // Focus lock enforcement (armed ONLY while live, active, and rules accepted)
  const focusArmed =
    rulesAccepted &&
    state?.session.status === 'live' &&
    state?.participant.status === 'active';

  const reportViolation = useCallback(
    async (type: ViolationType, useBeacon = false) => {
      const now = Date.now();
      if (now - lastViolationAtRef.current < 2000) return;
      lastViolationAtRef.current = now;

      const payload = { type, drafts: flushDraftPayload() };
      if (useBeacon && navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
        navigator.sendBeacon(apiUrl('/api/play/violation'), blob);
        return;
      }

      try {
        const res = await apiFetch<{ locked: boolean; violationCount: number; maxViolations: number }>(
          '/api/play/violation',
          { method: 'POST', body: JSON.stringify(payload) },
        );
        if (res.locked) {
          void loadState();
        } else {
          toast(
            `Focus warning (${res.violationCount}/${res.maxViolations + 1}). Stay on the test page.`,
            'alert',
          );
          void loadState();
        }
      } catch {
        // Ignore transient offline errors; never penalize disconnect
      }
    },
    [flushDraftPayload, loadState, toast],
  );

  useEffect(() => {
    if (!focusArmed) return;

    const onVisibility = () => {
      if (document.hidden) {
        void reportViolation('tab_hidden', true);
      }
    };
    const onBlur = () => {
      if (blurTimerRef.current) window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = window.setTimeout(() => {
        if (!document.hasFocus()) {
          void reportViolation('window_blur');
        }
      }, 1500);
    };
    const onFocus = () => {
      if (blurTimerRef.current) {
        window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    };
    const onFullscreen = () => {
      if (!document.fullscreenElement) {
        void reportViolation('fullscreen_exit');
      }
    };
    const onPageHide = () => {
      void reportViolation('page_leave', true);
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('fullscreenchange', onFullscreen);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      if (blurTimerRef.current) window.clearTimeout(blurTimerRef.current);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('fullscreenchange', onFullscreen);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [focusArmed, reportViolation]);

  // Autosave drafts every 3s of inactivity
  const scheduleDraftSave = useCallback((questionId: string, body: { code?: string; selected?: string[] }) => {
    setSaveState('dirty');
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(async () => {
      setSaveState('saving');
      try {
        await apiFetch(`/api/play/drafts/${questionId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        setSaveState('saved');
      } catch {
        setSaveState('dirty');
      }
    }, 3000);
  }, []);

  const activeQ = state?.questions[activeIdx];
  const activeCooldownLeft = useMemo(() => {
    if (!activeQ) return 0;
    const until = cooldownUntil[activeQ.id] || 0;
    return Math.max(0, Math.ceil((until - Date.now()) / 1000));
  }, [activeQ, cooldownUntil]);

  const handleAcceptRules = async () => {
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => {});
      }
    } finally {
      setRulesAccepted(true);
    }
  };

  const handleRun = async () => {
    if (!activeQ || activeQ.type !== 'coding') return;
    setRunning(true);
    setPhoneTab('output');
    try {
      const code = codeDrafts[activeQ.id] ?? activeQ.starterCode ?? '';
      const out = await runInWebWorker(code, activeQ.functionName || 'solve', activeQ.visibleCases || [], 2000);
      setWorkerOut(out);
    } finally {
      setRunning(false);
    }
  };

  const handleSubmit = async () => {
    if (!activeQ || !state) return;
    setSubmitting(true);
    setPhoneTab('output');
    try {
      if (activeQ.type === 'mcq') {
        const selected = mcqDrafts[activeQ.id] || [];
        const res = await apiFetch<ServerSubmitResult>(`/api/play/submit/${activeQ.id}`, {
          method: 'POST',
          body: JSON.stringify({ selected }),
        });
        setSubmitFeedback((prev) => ({ ...prev, [activeQ.id]: res }));
        toast('MCQ answer locked in.', 'pass');
      } else {
        const code = codeDrafts[activeQ.id] ?? '';
        const res = await apiFetch<ServerSubmitResult>(`/api/play/submit/${activeQ.id}`, {
          method: 'POST',
          body: JSON.stringify({ code }),
        });
        setSubmitFeedback((prev) => ({ ...prev, [activeQ.id]: res }));
        setCooldownUntil((prev) => ({ ...prev, [activeQ.id]: Date.now() + 5000 }));
        if (res.correct) {
          toast(`All ${res.passed}/${res.total} cases passed! +${res.points} pts`, 'pass');
        } else {
          toast(`${res.passed}/${res.total} cases passed. Keep trying!`, 'info');
        }
      }
      await loadState();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Submit failed.', 'fail');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinishTest = async () => {
    if (!window.confirm('Finish and submit your entire test now? You will not be able to edit answers afterwards.')) return;
    try {
      await apiFetch('/api/play/finish', { method: 'POST' });
      await loadState();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not finish test.', 'fail');
    }
  };

  const insertSymbol = (sym: string) => {
    const view = editorRef.current?.view;
    if (!view || !activeQ) return;
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: sym },
      selection: { anchor: from + sym.length },
    });
    view.focus();
  };

  if (loading || !state) {
    return (
      <div className="min-h-screen bg-bg p-6 max-w-4xl mx-auto space-y-4">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }

  const { participant, session, questions, questionStatus } = state;

  /* 1. RULES SCREEN */
  if (!rulesAccepted && (session.status === 'lobby' || session.status === 'live') && participant.status !== 'locked' && participant.status !== 'submitted') {
    return (
      <div className="min-h-screen hero-backdrop hero-dot-bg flex items-center justify-center p-4">
        <GlassCard className="max-w-lg w-full p-7 space-y-6">
          <div className="flex items-center justify-between">
            <Logo size={28} />
            <span className="font-mono text-xs text-live">ROOM {session.joinCode}</span>
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-bold text-text">Before you begin</h1>
            <p className="text-sm text-muted">{session.title} — joining as <strong className="text-text">{participant.name}</strong></p>
          </div>
          <div className="space-y-3 text-sm text-muted bg-surface border border-border rounded-card p-4">
            <div className="flex items-center gap-2 text-alert font-medium">
              <ShieldAlert size={18} />
              <span>Focus lock rules</span>
            </div>
            <ul className="space-y-2 leading-relaxed">
              <li>• Switching tabs, leaving the window for over 1.5s, exiting fullscreen, or reloading triggers a violation.</li>
              <li>
                • {session.maxViolations === 0
                  ? 'The very first violation auto-submits your drafts and locks your test.'
                  : `After ${session.maxViolations} warning(s), your drafts auto-submit and your test locks.`}
              </li>
              <li>• Turn on <strong className="text-text">Do Not Disturb</strong> on your phone so calls or banners do not interrupt you.</li>
              <li>• If your Wi-Fi drops, it shows as disconnected — not as a violation.</li>
            </ul>
          </div>
          <Button size="lg" className="w-full" onClick={handleAcceptRules}>
            <Maximize size={18} />
            I understand — enter test
          </Button>
        </GlassCard>
      </div>
    );
  }

  /* 2. WAITING LOBBY */
  if (session.status === 'lobby') {
    return (
      <div className="min-h-screen hero-backdrop hero-dot-bg flex flex-col items-center justify-center p-4 text-center">
        <GlassCard className="max-w-md w-full p-8 space-y-6 flex flex-col items-center">
          <Logo size={32} />
          <div className="relative flex items-center justify-center w-24 h-24 my-2">
            <div className="breathing-ring absolute inset-0 rounded-full border-2 border-live/60" />
            <div className="w-16 h-16 rounded-full bg-live/15 border border-live/50 flex items-center justify-center font-mono text-xl font-bold text-live tabular-nums">
              {session.lobbyCount}
            </div>
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-bold text-text">Waiting for trainer</h1>
            <p className="text-sm text-muted">
              You're in <strong className="text-text">{session.title}</strong> as <strong className="text-text">{participant.name}</strong>. Questions appear the moment your trainer starts.
            </p>
          </div>
          <Badge tone="live">Room {session.joinCode} · {session.lobbyCount} waiting</Badge>
        </GlassCard>
      </div>
    );
  }

  /* 3. LOCKED SCREEN */
  if (participant.status === 'locked' && session.status === 'live') {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 text-center space-y-5 border-alert/50">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-alert/15 border border-alert/40 flex items-center justify-center text-alert">
            <Lock size={28} />
          </div>
          <h1 className="font-display text-2xl font-bold text-text">Test locked</h1>
          <p className="text-sm text-muted leading-relaxed">
            You left the test page, so your answers were submitted. Your trainer can give you another chance.
          </p>
          <div className="pt-2 flex items-center justify-center gap-2 text-xs text-muted">
            <RotateCcw size={14} className="animate-spin" />
            <span>Waiting for trainer's decision — this screen updates automatically.</span>
          </div>
        </Card>
      </div>
    );
  }

  /* 4A. SUBMITTED EARLY (waiting for trainer to end or timer to expire) */
  if (participant.status === 'submitted' && session.status !== 'ended') {
    return (
      <div className="min-h-screen hero-backdrop hero-dot-bg flex items-center justify-center p-4">
        <GlassCard className="max-w-md w-full p-8 text-center space-y-5">
          <Logo size={32} />
          <div className="w-14 h-14 mx-auto rounded-2xl bg-pass/15 border border-pass/40 flex items-center justify-center text-pass">
            <CheckCircle2 size={28} />
          </div>
          <div className="space-y-2">
            <Badge tone="pass">Test submitted</Badge>
            <h1 className="font-display text-2xl font-bold text-text">Answers locked in</h1>
            <div className="py-2">
              <div className="text-xs text-muted uppercase font-mono">Current Score</div>
              <div className="font-mono text-4xl font-bold text-live tabular-nums">
                {state.myScore ?? 0}
                <span className="text-lg font-normal text-muted">
                  /{questions.reduce((a, q) => a + q.points, 0)}
                </span>
              </div>
            </div>
            <p className="text-sm text-muted leading-relaxed">
              Thanks, <strong className="text-text">{participant.name}</strong>. Your full detailed breakdown (including MCQ answers &amp; final rank) will appear automatically once your trainer ends <strong className="text-text">{session.title}</strong> or the timer runs out.
            </p>
          </div>
          <div className="pt-2 flex flex-col items-center gap-3">
            <Timer endsAt={session.endsAt} serverOffsetMs={serverOffsetMs} />
            <div className="flex items-center gap-2 text-xs text-muted">
              <RotateCcw size={13} className="animate-spin" />
              <span>Waiting for test to end...</span>
            </div>
          </div>
        </GlassCard>
      </div>
    );
  }

  /* 4B. DETAILED STUDENT RESULT OVERVIEW (only once trainer ends test or timer expires) */
  if (session.status === 'ended') {
    const ov = state.overview;
    const totalObtained = ov?.totalObtained ?? state.myScore ?? 0;
    const totalPossible = ov?.totalPossible ?? questions.reduce((a, q) => a + q.points, 0);
    const pct = ov?.percentage ?? (totalPossible > 0 ? Math.round((totalObtained / totalPossible) * 100) : 0);
    const showBoard = !!state.leaderboard;

    return (
      <div className="min-h-screen bg-bg text-text p-4 sm:p-8">
        <div className="max-w-4xl mx-auto space-y-6">
          <header className="flex items-center justify-between gap-3">
            <Logo size={28} />
            <Link to="/join"><Button variant="ghost" size="sm">Join another room</Button></Link>
          </header>

          {/* Hero Marks Card */}
          <Card className="p-6 sm:p-8 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <Badge tone="live">Final results released</Badge>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-text">{session.title}</h1>
                <p className="text-sm text-muted">
                  Student: <strong className="text-text">{participant.name}</strong>
                  {participant.rollNo ? ` · ${participant.rollNo}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-6 shrink-0">
                {ov?.rank && (
                  <div className="text-right">
                    <div className="text-xs text-muted uppercase font-mono">Rank</div>
                    <div className="font-mono text-3xl font-bold text-live tabular-nums">
                      #{ov.rank}
                      <span className="text-sm font-normal text-muted">/{ov.totalParticipants}</span>
                    </div>
                  </div>
                )}
                <div className="text-right">
                  <div className="text-xs text-muted uppercase font-mono">Total Marks</div>
                  <div className="font-mono text-3xl sm:text-4xl font-bold text-text tabular-nums">
                    {totalObtained}
                    <span className="text-lg font-normal text-muted">/{totalPossible}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Percentage bar */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="text-muted">Score percentage</span>
                <span className={pct >= 70 ? 'text-pass font-semibold' : pct >= 40 ? 'text-live font-semibold' : 'text-fail font-semibold'}>
                  {pct}%
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-surface-2 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    pct >= 70 ? 'bg-pass' : pct >= 40 ? 'bg-live' : 'bg-fail'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                />
              </div>
            </div>

            {/* Overview stats strip */}
            {ov && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-border">
                <div className="bg-surface-2/60 border border-border rounded-input p-3">
                  <div className="text-[11px] font-mono uppercase text-muted">Solved</div>
                  <div className="font-mono text-lg font-semibold text-pass tabular-nums">
                    {ov.solvedCount}/{ov.totalQuestions}
                  </div>
                </div>
                <div className="bg-surface-2/60 border border-border rounded-input p-3">
                  <div className="text-[11px] font-mono uppercase text-muted">Attempts</div>
                  <div className="font-mono text-lg font-semibold text-text tabular-nums">
                    {ov.totalAttempts}
                    <span className="text-xs text-muted font-normal ml-1">({ov.wrongAttempts} wrong)</span>
                  </div>
                </div>
                <div className="bg-surface-2/60 border border-border rounded-input p-3">
                  <div className="text-[11px] font-mono uppercase text-muted">Solve Time</div>
                  <div className="font-mono text-lg font-semibold text-live tabular-nums">
                    {formatSolveTime(ov.finishTimeMs)}
                  </div>
                </div>
                <div className="bg-surface-2/60 border border-border rounded-input p-3">
                  <div className="text-[11px] font-mono uppercase text-muted">Focus Warnings</div>
                  <div className={`font-mono text-lg font-semibold tabular-nums ${ov.violationCount > 0 ? 'text-alert' : 'text-text'}`}>
                    {ov.violationCount}
                  </div>
                </div>
              </div>
            )}
          </Card>

          {/* Detailed Question-by-Question Breakdown */}
          {ov && ov.breakdown.length > 0 && (
            <section className="space-y-3">
              <h2 className="font-display text-xl font-semibold text-text">Detailed question breakdown</h2>
              <div className="space-y-3">
                {ov.breakdown.map((item) => (
                  <Card key={item.questionId} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs text-muted">Q{item.index}</span>
                        <Badge tone={item.type === 'coding' ? 'live' : 'primary'} className="!text-[10px] !px-2">
                          {item.type.toUpperCase()}
                        </Badge>
                        <h3 className="font-display font-semibold text-text truncate">{item.title}</h3>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {item.status === 'correct' ? (
                          <Badge tone="pass"><CheckCircle2 size={12} /> {item.pointsEarned}/{item.maxPoints} pts</Badge>
                        ) : item.status === 'incorrect' ? (
                          <Badge tone="fail"><XCircle size={12} /> 0/{item.maxPoints} pts</Badge>
                        ) : (
                          <Badge tone="muted">Skipped · 0/{item.maxPoints} pts</Badge>
                        )}
                      </div>
                    </div>

                    {item.type === 'mcq' && (
                      <div className="grid sm:grid-cols-2 gap-1.5 text-xs">
                        {(item.options || []).map((opt) => {
                          const picked = (item.selected || []).includes(opt.key);
                          const isCorrect = (item.correctOptions || []).includes(opt.key);
                          const style = isCorrect
                            ? 'bg-pass/10 border-pass/40 text-pass'
                            : picked && !isCorrect
                              ? 'bg-fail/10 border-fail/40 text-fail'
                              : 'bg-surface-2/40 border-border text-muted';
                          return (
                            <div key={opt.key} className={`px-3 py-2 rounded-input border flex items-center justify-between gap-2 ${style}`}>
                              <span className="truncate"><strong className="font-mono">{opt.key}.</strong> {opt.text}</span>
                              <span className="font-mono text-[10px] shrink-0">
                                {isCorrect ? '✓ correct' : picked ? '✗ yours' : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {item.type === 'coding' && (
                      <div className="space-y-2 text-xs">
                        <div className="flex flex-wrap items-center gap-3 text-muted font-mono">
                          <span>Cases passed: <strong className={item.status === 'correct' ? 'text-pass' : 'text-fail'}>{item.passedCases ?? 0}/{item.totalCases ?? 0}</strong></span>
                          <span>Attempts: <strong className="text-text">{item.attempts}</strong></span>
                          {item.elapsedMs !== null && item.elapsedMs !== undefined && (
                            <span>Time: <strong className="text-text">{formatSolveTime(item.elapsedMs)}</strong></span>
                          )}
                          {item.source && <span>Mode: {item.source}</span>}
                        </div>
                        {item.submittedCode && (
                          <pre className="bg-[#0e1528] border border-border rounded-input p-3 font-mono text-xs text-text overflow-x-auto max-h-48">
                            {item.submittedCode}
                          </pre>
                        )}
                      </div>
                    )}
                  </Card>
                ))}
              </div>
            </section>
          )}

          {showBoard && state.leaderboard && (
            <Card className="p-0 overflow-x-auto">
              <div className="px-5 py-3.5 border-b border-border flex items-center gap-2 font-display font-semibold">
                <Trophy size={16} className="text-live" /> Final Leaderboard
              </div>
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="border-b border-border text-xs uppercase text-muted">
                    <th className="px-4 py-2.5">Rank</th>
                    <th className="px-4 py-2.5">Name</th>
                    <th className="px-4 py-2.5">Marks</th>
                    <th className="px-4 py-2.5">Solved</th>
                    <th className="px-4 py-2.5">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {state.leaderboard.map((r) => (
                    <tr
                      key={r.participantId}
                      className={r.participantId === participant.id ? 'bg-primary/15' : ''}
                    >
                      <td className="px-4 py-2.5 font-mono text-live">#{r.rank}</td>
                      <td className="px-4 py-2.5 font-medium">{r.name}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums">{r.score}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-muted">{r.solvedCount}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-muted">{formatSolveTime(r.finishMs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      </div>
    );
  }

  /* 5. LIVE TEST WORKSPACE (Desktop 3-pane & Phone 4-tab) */
  const qStatus = (q: StudentQuestion) => {
    const st = questionStatus[q.id];
    if (st?.solved) return 'solved';
    if (st?.locked) return 'locked';
    if (st?.attempts) return 'attempted';
    if (q.type === 'coding' && codeDrafts[q.id] && codeDrafts[q.id] !== q.starterCode) return 'draft';
    if (q.type === 'mcq' && (mcqDrafts[q.id]?.length || 0) > 0) return 'draft';
    return 'empty';
  };

  const activeFeedback = activeQ ? submitFeedback[activeQ.id] : undefined;
  const activeMcqLocked = activeQ?.type === 'mcq' && !!questionStatus[activeQ.id]?.locked;

  return (
    <div className="h-screen flex flex-col bg-bg text-text overflow-hidden">
      {/* Top bar */}
      <header className="shrink-0 h-14 border-b border-border bg-surface px-3 sm:px-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Logo size={24} showWordmark={false} />
          <span className="font-display font-semibold text-sm sm:text-base truncate">{session.title}</span>
          {disconnected && (
            <Badge tone="fail" className="!text-[10px]"><WifiOff size={11} /> Offline</Badge>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <span className="hidden sm:inline-flex items-center gap-1 text-xs text-muted font-mono">
            {saveState === 'saving' ? (
              <><CloudUpload size={14} className="text-live" /> Saving...</>
            ) : saveState === 'dirty' ? (
              <><CloudUpload size={14} className="text-muted" /> Unsaved</>
            ) : (
              <><Cloud size={14} className="text-pass" /> Saved</>
            )}
          </span>
          <Badge tone="live" className="font-mono tabular-nums">
            {state.myScore ?? 0} pts
          </Badge>
          <Timer endsAt={session.endsAt} serverOffsetMs={serverOffsetMs} />
          <Button variant="danger" size="sm" onClick={handleFinishTest}>
            <Flag size={13} />
            <span className="hidden sm:inline">Finish test</span>
          </Button>
        </div>
      </header>

      {/* Phone tabs (< lg) */}
      <div className="lg:hidden grid grid-cols-4 border-b border-border bg-surface text-xs font-medium shrink-0">
        {(['questions', 'problem', 'code', 'output'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setPhoneTab(t)}
            className={`py-2.5 capitalize border-b-2 transition ${
              phoneTab === t ? 'border-live text-live' : 'border-transparent text-muted'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {/* Main split */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Question list (desktop 260px left; phone tab) */}
        <aside
          className={`${
            phoneTab === 'questions' ? 'flex w-full' : 'hidden'
          } lg:flex lg:w-[260px] shrink-0 border-r border-border bg-surface flex-col overflow-y-auto p-3 space-y-1.5`}
        >
          <div className="px-2 py-1 text-[11px] font-mono uppercase tracking-wider text-muted">
            Questions ({questions.length})
          </div>
          {questions.map((q, idx) => {
            const st = qStatus(q);
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => {
                  setActiveIdx(idx);
                  setWorkerOut(null);
                  setPhoneTab('problem');
                }}
                className={`w-full text-left px-3 py-2.5 rounded-input border flex items-center justify-between gap-2 transition ${
                  idx === activeIdx
                    ? 'bg-primary/15 border-primary/50 text-text'
                    : 'bg-surface-2/40 border-transparent hover:border-border text-muted hover:text-text'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px] font-mono">
                    <span>Q{idx + 1}</span>
                    <span className="uppercase opacity-70">{q.type}</span>
                    <span className="opacity-70">· {q.points}p</span>
                  </div>
                  <div className="text-sm font-medium truncate">{q.title}</div>
                </div>
                {st === 'solved' ? (
                  <CheckCircle2 size={15} className="text-pass shrink-0" />
                ) : st === 'locked' ? (
                  <Lock size={14} className="text-primary-soft shrink-0" />
                ) : st === 'attempted' ? (
                  <XCircle size={15} className="text-fail shrink-0" />
                ) : st === 'draft' ? (
                  <span className="w-2 h-2 rounded-full bg-live shrink-0" />
                ) : null}
              </button>
            );
          })}
        </aside>

        {/* Problem pane */}
        {activeQ && (
          <section
            className={`${
              phoneTab === 'problem' ? 'flex w-full' : 'hidden'
            } lg:flex lg:w-[34%] shrink-0 border-r border-border bg-bg flex-col overflow-y-auto p-5 space-y-5`}
          >
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Badge tone={activeQ.type === 'coding' ? 'live' : 'primary'}>
                  {activeQ.type === 'coding' ? 'Coding' : activeQ.multiSelect ? 'MCQ (multi)' : 'MCQ'}
                </Badge>
                <span className="font-mono text-xs text-muted">{activeQ.points} points</span>
              </div>
              <h2 className="font-display text-2xl font-bold text-text">{activeQ.title}</h2>
            </div>

            <p className="text-sm text-text/90 whitespace-pre-wrap leading-relaxed">{activeQ.body}</p>

            {activeQ.type === 'mcq' && activeQ.code && (
              <pre className="font-mono text-xs bg-[#0e1528] border border-border rounded-card p-4 overflow-x-auto text-text">
                {activeQ.code}
              </pre>
            )}

            {activeQ.type === 'coding' && (
              <div className="space-y-3">
                <div className="text-xs font-mono uppercase tracking-wider text-muted">
                  Visible Examples ({activeQ.visibleCases?.length || 0}) · {activeQ.hiddenCaseCount || 0} hidden case(s)
                </div>
                {(activeQ.visibleCases || []).map((tc, i) => (
                  <div key={i} className="bg-surface border border-border rounded-input p-3 font-mono text-xs space-y-1">
                    <div className="text-muted">
                      Input: <span className="text-text">{activeQ.functionName}({tc.args.map(formatValue).join(', ')})</span>
                    </div>
                    <div className="text-muted">
                      Expected: <span className="text-pass">{formatValue(tc.expected)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Right workspace: Code/MCQ + Output */}
        {activeQ && (
          <section
            className={`${
              phoneTab === 'code' || phoneTab === 'output' ? 'flex w-full' : 'hidden'
            } lg:flex flex-1 min-w-0 flex-col bg-[#0e1528]`}
          >
            {activeQ.type === 'mcq' ? (
              <div className="flex-1 overflow-y-auto p-5 sm:p-8 space-y-4">
                <div className="max-w-xl space-y-3">
                  <div className="text-xs font-mono uppercase tracking-wider text-muted">
                    {activeQ.multiSelect ? 'Select all that apply' : 'Select one answer'}
                  </div>
                  {(activeQ.options || []).map((opt) => {
                    const selected = (mcqDrafts[activeQ.id] || []).includes(opt.key);
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        disabled={activeMcqLocked}
                        onClick={() => {
                          if (activeMcqLocked) return;
                          const cur = mcqDrafts[activeQ.id] || [];
                          const next = activeQ.multiSelect
                            ? selected ? cur.filter((k) => k !== opt.key) : [...cur, opt.key]
                            : [opt.key];
                          setMcqDrafts((prev) => ({ ...prev, [activeQ.id]: next }));
                          scheduleDraftSave(activeQ.id, { selected: next });
                        }}
                        className={`w-full text-left px-4 py-3.5 rounded-card border flex items-center gap-3 transition ${
                          selected
                            ? 'bg-primary/20 border-primary text-text'
                            : 'bg-surface border-border text-text/90 hover:border-primary-soft/50'
                        } disabled:opacity-60`}
                      >
                        <span className="w-7 h-7 rounded-lg bg-surface-2 border border-border flex items-center justify-center font-mono text-xs font-semibold shrink-0">
                          {opt.key}
                        </span>
                        <span className="text-sm">{opt.text}</span>
                      </button>
                    );
                  })}

                  <div className="pt-4">
                    {activeMcqLocked ? (
                      <div className="p-3.5 rounded-card bg-surface border border-primary/40 text-sm text-primary-soft flex items-center gap-2">
                        <Lock size={16} />
                        Answer submitted and locked. Result will appear after the trainer ends the session.
                      </div>
                    ) : (
                      <Button
                        size="lg"
                        onClick={handleSubmit}
                        disabled={submitting || (mcqDrafts[activeQ.id]?.length || 0) === 0}
                      >
                        <Send size={16} />
                        {submitting ? 'Submitting...' : 'Submit & lock answer'}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* Code editor pane */}
                <div
                  className={`${
                    phoneTab === 'output' ? 'hidden' : 'flex'
                  } lg:flex flex-1 min-h-0 flex-col`}
                  onPasteCapture={(e) => {
                    if (session.blockPaste) {
                      e.preventDefault();
                      e.stopPropagation();
                      toast('Pasting is disabled for this test.', 'alert');
                    }
                  }}
                >
                  <div className="flex-1 min-h-0 overflow-hidden">
                    <CodeMirror
                      ref={editorRef}
                      value={codeDrafts[activeQ.id] ?? activeQ.starterCode ?? ''}
                      height="100%"
                      theme={oneDark}
                      extensions={[javascript()]}
                      className="h-full"
                      onChange={(val) => {
                        setCodeDrafts((prev) => ({ ...prev, [activeQ.id]: val }));
                        scheduleDraftSave(activeQ.id, { code: val });
                      }}
                    />
                  </div>

                  {/* Mobile JS symbol key bar */}
                  <div className="lg:hidden flex items-center gap-1.5 px-2 py-2 bg-surface border-t border-border overflow-x-auto">
                    {SYMBOLS.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => insertSymbol(sym)}
                        className="px-3 py-1.5 rounded-input bg-surface-2 border border-border font-mono text-sm text-text shrink-0 min-w-[40px]"
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Output & test results pane */}
                <div
                  className={`${
                    phoneTab === 'code' ? 'hidden' : 'flex'
                  } lg:flex lg:h-[220px] shrink-0 border-t border-border bg-surface flex-col`}
                >
                  <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-surface-2/40 text-xs">
                    <span className="font-mono uppercase tracking-wider text-muted">
                      {activeFeedback ? 'Server Submit Result' : 'Run Output (visible cases)'}
                    </span>
                    <div className="hidden lg:flex items-center gap-2">
                      <Button variant="ghost" size="sm" onClick={handleRun} disabled={running}>
                        <Play size={14} /> {running ? 'Running...' : 'Run'}
                      </Button>
                      <Button
                        size="sm"
                        onClick={handleSubmit}
                        disabled={submitting || activeCooldownLeft > 0}
                      >
                        <Send size={14} />
                        {submitting
                          ? 'Grading...'
                          : activeCooldownLeft > 0
                            ? `Wait ${activeCooldownLeft}s`
                            : 'Submit'}
                      </Button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto p-3.5 space-y-2 text-xs font-mono">
                    {activeFeedback && activeFeedback.type === 'coding' && (
                      <div className="space-y-2">
                        <div className={`font-semibold ${activeFeedback.correct ? 'text-pass' : 'text-fail'}`}>
                          Server grade: {activeFeedback.passed}/{activeFeedback.total} cases passed
                          {activeFeedback.correct ? ` (+${activeFeedback.points ?? 0} pts)` : ''}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {(activeFeedback.results || []).map((r) => (
                            <span
                              key={r.index}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-input border ${
                                r.pass ? 'bg-pass/10 border-pass/35 text-pass' : 'bg-fail/10 border-fail/35 text-fail'
                              }`}
                            >
                              {r.pass ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                              {r.hidden ? `Hidden #${r.index}` : `Case #${r.index}`}
                              {!r.pass && r.error ? `: ${r.error}` : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {workerOut && (
                      <div className="space-y-2">
                        {workerOut.runtimeError && (
                          <div className="p-2.5 rounded-input bg-fail/15 border border-fail/40 text-fail">
                            {workerOut.runtimeError}
                          </div>
                        )}
                        {workerOut.results.map((r) => (
                          <div
                            key={r.index}
                            className={`px-3 py-1.5 rounded-input border flex items-center justify-between gap-2 ${
                              r.pass ? 'bg-pass/10 border-pass/30 text-pass' : 'bg-fail/10 border-fail/30 text-fail'
                            }`}
                          >
                            <span>
                              Case #{r.index}: {activeQ.functionName}({r.args.map(formatValue).join(', ')})
                            </span>
                            <span>
                              {r.pass
                                ? 'pass'
                                : r.error
                                  ? r.error
                                  : `got ${formatValue(r.actual)} (want ${formatValue(r.expected)})`}
                            </span>
                          </div>
                        ))}
                        {workerOut.logs.length > 0 && (
                          <div className="pt-2 border-t border-border space-y-0.5">
                            <div className="text-muted text-[10px] uppercase">console</div>
                            {workerOut.logs.map((l, i) => (
                              <div key={i} className={l.level === 'error' ? 'text-fail' : 'text-live'}>
                                {l.text}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {!activeFeedback && !workerOut && (
                      <p className="text-muted">Click Run to test visible cases in the browser, or Submit to grade against all hidden cases on the server.</p>
                    )}
                  </div>
                </div>

                {/* Sticky mobile Run / Submit bar */}
                <div className="lg:hidden shrink-0 flex items-center gap-2 p-2.5 bg-surface border-t border-border">
                  <Button variant="ghost" className="flex-1" onClick={handleRun} disabled={running}>
                    <Play size={15} /> {running ? 'Running...' : 'Run'}
                  </Button>
                  <Button
                    className="flex-1"
                    onClick={handleSubmit}
                    disabled={submitting || activeCooldownLeft > 0}
                  >
                    <Send size={15} />
                    {submitting ? 'Grading...' : activeCooldownLeft > 0 ? `Wait ${activeCooldownLeft}s` : 'Submit'}
                  </Button>
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
