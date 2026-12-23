import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Copy,
  Check,
  Play,
  Square,
  Users,
  Trophy,
  AlertTriangle,
  Eye,
  EyeOff,
  Sun,
  Moon,
  Download,
  Trash2,
  X,
  Plus,
  Radio,
  WifiOff,
  Maximize2,
} from 'lucide-react';
import { SocketEvents, type LeaderboardRow, type SessionSnapshot } from '@codebattle/shared';
import { Logo } from '../components/Logo';
import { Button, Card, GlassCard, Badge, Timer, Skeleton, useToast } from '../components/ui';
import { apiFetch, apiUrl, ApiError } from '../lib/api';
import { createRoomSocket, isPollingMode } from '../lib/socket';
import { formatSolveTime, formatViolationType } from '../lib/format';

interface SessionDetailResponse {
  session: {
    id: string;
    testId: string;
    joinCode: string;
    status: 'lobby' | 'live' | 'ended';
    snapshot: SessionSnapshot;
    allowLateJoin: boolean;
    boardRevealed: boolean;
    startedAt: string | null;
    endsAt: string | null;
    endedAt: string | null;
  };
  participants: Array<{
    id: string;
    name: string;
    rollNo: string | null;
    status: string;
    violationCount: number;
    online: boolean;
    joinedAt: string;
  }>;
  violations: Array<{
    id: string;
    participantId: string;
    participantName: string;
    type: string;
    occurredAt: string;
    locked: boolean;
    decision: string | null;
  }>;
  leaderboard: LeaderboardRow[];
  serverNow: string;
}

export default function HostRoomPage() {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [data, setData] = useState<SessionDetailResponse | null>(null);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<'board' | 'students' | 'questions'>('board');
  const [projector, setProjector] = useState(false);
  const [lightTheme, setLightTheme] = useState(false);

  const loadState = async () => {
    if (!sessionId) return;
    try {
      const res = await apiFetch<SessionDetailResponse>(`/api/sessions/${sessionId}`);
      setData(res);
      setServerOffsetMs(new Date(res.serverNow).getTime() - Date.now());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) navigate('/auth');
      else toast(err instanceof ApiError ? err.message : 'Failed to load room.', 'fail');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadState();
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sessionId) return;
    if (isPollingMode()) {
      const id = window.setInterval(() => {
        void loadState();
      }, 2000);
      return () => window.clearInterval(id);
    }

    const sock = createRoomSocket({ role: 'trainer', sessionId });

    sock.on('connect', () => {
      void loadState();
    });
    sock.on(SocketEvents.LOBBY_UPDATE, () => {
      void loadState();
    });
    sock.on(SocketEvents.BOARD_UPDATE, (payload: { rows: LeaderboardRow[] }) => {
      setData((prev) => (prev ? { ...prev, leaderboard: payload.rows } : prev));
    });
    sock.on(SocketEvents.SESSION_TIME, (payload: { endsAt: string; serverNow: string }) => {
      setServerOffsetMs(new Date(payload.serverNow).getTime() - Date.now());
      setData((prev) => (prev ? { ...prev, session: { ...prev.session, endsAt: payload.endsAt } } : prev));
    });
    sock.on(SocketEvents.SESSION_ENDED, () => {
      toast('Session ended. Results finalized.', 'info');
      void loadState();
    });
    sock.on(SocketEvents.PRESENCE_UPDATE, (payload: { participantId: string; online: boolean }) => {
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          participants: prev.participants.map((p) =>
            p.id === payload.participantId ? { ...p, online: payload.online } : p,
          ),
          leaderboard: prev.leaderboard.map((r) =>
            r.participantId === payload.participantId ? { ...r, online: payload.online } : r,
          ),
        };
      });
    });
    sock.on(
      SocketEvents.VIOLATION_NEW,
      (payload: { participantName: string; type: string; locked: boolean }) => {
        toast(
          `${payload.participantName}: ${formatViolationType(payload.type)}${payload.locked ? ' — LOCKED' : ''}`,
          'alert',
        );
        void loadState();
      },
    );

    return () => {
      sock.disconnect();
    };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.documentElement.classList.toggle('light-theme', lightTheme);
    return () => document.documentElement.classList.remove('light-theme');
  }, [lightTheme]);

  if (loading || !data) {
    return (
      <div className="min-h-screen bg-bg p-6 max-w-6xl mx-auto space-y-4">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }

  const { session, participants, violations, leaderboard } = data;
  const joinUrl = `${window.location.origin}/join/${session.joinCode}`;
  const pendingAlerts = violations.filter((v) => v.locked && !v.decision);

  const copyLink = async () => {
    await navigator.clipboard.writeText(joinUrl);
    setCopied(true);
    toast('Join link copied!', 'pass');
    setTimeout(() => setCopied(false), 2000);
  };

  const handleStart = async () => {
    try {
      await apiFetch(`/api/sessions/${session.id}/start`, { method: 'POST' });
      await loadState();
      toast('Test started! All students received the questions.', 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not start room.', 'fail');
    }
  };

  const handleExtend = async (minutes: number) => {
    try {
      await apiFetch(`/api/sessions/${session.id}/extend`, {
        method: 'POST',
        body: JSON.stringify({ minutes }),
      });
      toast(`Added +${minutes} minute${minutes === 1 ? '' : 's'}.`, 'live' as any);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not extend timer.', 'fail');
    }
  };

  const handleEnd = async () => {
    if (!window.confirm('End this room now? All active students’ drafts will be graded and locked.')) return;
    try {
      await apiFetch(`/api/sessions/${session.id}/end`, { method: 'POST' });
      await loadState();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not end room.', 'fail');
    }
  };

  const toggleSetting = async (patch: { allowLateJoin?: boolean; boardRevealed?: boolean }) => {
    try {
      await apiFetch(`/api/sessions/${session.id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadState();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not update setting.', 'fail');
    }
  };

  const handleRemove = async (pid: string, name: string) => {
    if (!window.confirm(`Remove ${name} from this room?`)) return;
    await apiFetch(`/api/sessions/${session.id}/participants/${pid}/remove`, { method: 'POST' });
    await loadState();
  };

  const handleReinstate = async (pid: string) => {
    try {
      await apiFetch(`/api/sessions/${session.id}/participants/${pid}/reinstate`, { method: 'POST' });
      toast('Student reinstated. Drafts restored and auto submissions voided.', 'pass');
      await loadState();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not reinstate student.', 'fail');
    }
  };

  const handleKeepLocked = async (pid: string) => {
    await apiFetch(`/api/sessions/${session.id}/participants/${pid}/keep-locked`, { method: 'POST' });
    await loadState();
  };

  const handleDeleteSession = async () => {
    if (!window.confirm('Delete this session and all student submissions permanently?')) return;
    await apiFetch(`/api/sessions/${session.id}`, { method: 'DELETE' });
    navigate('/dashboard');
  };

  /* LOBBY STATE */
  if (session.status === 'lobby') {
    return (
      <div className="min-h-screen hero-backdrop hero-dot-bg text-text flex flex-col">
        <header className="border-b border-border bg-bg/85 backdrop-blur sticky top-0 z-30">
          <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Link to="/dashboard" className="text-muted hover:text-text inline-flex items-center gap-1.5 text-sm">
                <ArrowLeft size={16} /> Dashboard
              </Link>
              <span className="text-border hidden sm:inline">|</span>
              <span className="font-display font-semibold hidden sm:inline">{session.snapshot.title}</span>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setLightTheme((v) => !v)} aria-label="Toggle theme">
                {lightTheme ? <Moon size={16} /> : <Sun size={16} />}
              </Button>
              <Logo size={24} showWordmark={false} />
            </div>
          </div>
        </header>

        <main className="max-w-6xl w-full mx-auto px-4 py-10 grid lg:grid-cols-12 gap-8 flex-1 items-start">
          {/* Code & QR */}
          <GlassCard className="lg:col-span-5 p-8 flex flex-col items-center text-center gap-6">
            <Badge tone="live"><Radio size={12} /> Waiting lobby open</Badge>
            <div className="space-y-1">
              <div className="text-xs font-mono uppercase tracking-widest text-muted">Join with room code</div>
              <div className="font-mono text-5xl sm:text-6xl font-bold tracking-[0.16em] text-text tabular-nums select-all">
                {session.joinCode}
              </div>
            </div>

            <div className="p-4 bg-white rounded-2xl shadow-lg">
              <QRCodeSVG value={joinUrl} size={200} bgColor="#FFFFFF" fgColor="#0B1020" level="M" />
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 w-full">
              <Button variant="ghost" onClick={copyLink} className="flex-1">
                {copied ? <Check size={16} className="text-pass" /> : <Copy size={16} />}
                {copied ? 'Copied link' : 'Copy join link'}
              </Button>
            </div>
            <div className="text-xs font-mono text-muted break-all">{joinUrl}</div>
          </GlassCard>

          {/* Arriving students & Start */}
          <div className="lg:col-span-7 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-text">
                  {participants.length} {participants.length === 1 ? 'student' : 'students'} joined
                </h1>
                <p className="text-sm text-muted">
                  {session.snapshot.questions.length} questions ·{' '}
                  {session.snapshot.durationMinutes ? `${session.snapshot.durationMinutes} min timer` : 'No timer'} ·{' '}
                  {session.snapshot.maxViolations === 0 ? 'First tab switch locks' : `${session.snapshot.maxViolations} warnings allowed`}
                </p>
              </div>
              <Button
                size="lg"
                onClick={handleStart}
                disabled={participants.length === 0}
              >
                <Play size={18} />
                Start test
              </Button>
            </div>

            <Card className="min-h-[260px]">
              {participants.length === 0 ? (
                <div className="h-[220px] flex flex-col items-center justify-center text-center gap-2 text-muted">
                  <Users size={32} className="text-live/70" />
                  <p className="text-sm">Waiting for students to scan the QR or enter <span className="font-mono text-text">{session.joinCode}</span>.</p>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2.5">
                  {participants.map((p) => (
                    <motion.div
                      key={p.id}
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className="group inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-surface-2 border border-border text-sm"
                    >
                      <span className={`w-2 h-2 rounded-full ${p.online ? 'bg-pass' : 'bg-muted'}`} />
                      <span className="font-medium text-text">{p.name}</span>
                      {p.rollNo && <span className="font-mono text-xs text-muted">{p.rollNo}</span>}
                      <button
                        type="button"
                        onClick={() => handleRemove(p.id, p.name)}
                        aria-label={`Remove ${p.name}`}
                        className="text-muted hover:text-fail opacity-70 group-hover:opacity-100 transition ml-1"
                      >
                        <X size={14} />
                      </button>
                    </motion.div>
                  ))}
                </div>
              )}
            </Card>

            <div className="flex flex-wrap items-center gap-4 text-sm text-muted">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={session.allowLateJoin}
                  onChange={(e) => toggleSetting({ allowLateJoin: e.target.checked })}
                />
                Allow late join after start
              </label>
            </div>
          </div>
        </main>
      </div>
    );
  }

  /* LIVE / ENDED MONITOR */
  return (
    <div className="min-h-screen bg-bg text-text flex flex-col">
      <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur">
        <div className="max-w-7xl mx-auto px-4 min-h-[64px] py-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {!projector && (
              <Link to="/dashboard" className="text-muted hover:text-text inline-flex items-center gap-1 text-sm">
                <ArrowLeft size={16} />
              </Link>
            )}
            <span className="font-mono font-bold text-live tracking-wider text-base">{session.joinCode}</span>
            <Badge tone={session.status === 'live' ? 'live' : 'muted'}>
              {session.status === 'live' ? 'Live' : 'Ended'}
            </Badge>
            <span className="font-display font-semibold hidden md:inline">{session.snapshot.title}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {session.status === 'live' && (
              <>
                <Timer endsAt={session.endsAt} serverOffsetMs={serverOffsetMs} />
                {session.endsAt && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => handleExtend(1)}>
                      <Plus size={13} /> 1m
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => handleExtend(5)}>
                      <Plus size={13} /> 5m
                    </Button>
                  </>
                )}
              </>
            )}

            <Button
              variant="ghost"
              size="sm"
              onClick={() => toggleSetting({ boardRevealed: !session.boardRevealed })}
              title="Toggle leaderboard visibility for students"
            >
              {session.boardRevealed ? <Eye size={15} /> : <EyeOff size={15} />}
              <span className="hidden lg:inline">{session.boardRevealed ? 'Board visible' : 'Board hidden'}</span>
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => setProjector((v) => !v)}
              title="Projector mode hides roll numbers and emails"
            >
              <Maximize2 size={15} />
              <span className="hidden lg:inline">{projector ? 'Exit projector' : 'Projector'}</span>
            </Button>

            <Button variant="ghost" size="sm" onClick={() => setLightTheme((v) => !v)} aria-label="Toggle light theme">
              {lightTheme ? <Moon size={15} /> : <Sun size={15} />}
            </Button>

            {session.status === 'live' ? (
              <Button variant="danger" size="sm" onClick={handleEnd}>
                <Square size={14} /> End
              </Button>
            ) : (
              <>
                <a href={apiUrl(`/api/sessions/${session.id}/export?format=xlsx`)} download>
                  <Button variant="live" size="sm"><Download size={14} /> XLSX</Button>
                </a>
                <a href={apiUrl(`/api/sessions/${session.id}/export?format=csv`)} download>
                  <Button variant="ghost" size="sm"><Download size={14} /> CSV</Button>
                </a>
                <Button variant="danger" size="sm" onClick={handleDeleteSession} aria-label="Delete session">
                  <Trash2 size={14} />
                </Button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl w-full mx-auto px-4 py-6 grid lg:grid-cols-12 gap-6 flex-1">
        {/* Main area */}
        <div className={projector ? 'lg:col-span-12 space-y-5' : 'lg:col-span-8 space-y-5'}>
          {session.status === 'ended' && leaderboard.length > 0 && (
            <div className="grid sm:grid-cols-3 gap-4">
              {leaderboard.slice(0, 3).map((r, i) => (
                <Card
                  key={r.participantId}
                  className={`text-center space-y-1.5 ${i === 0 ? 'border-live/60 bg-primary/10' : ''}`}
                >
                  <div className="flex items-center justify-center gap-1.5 font-mono text-xs text-live">
                    <Trophy size={14} /> #{r.rank}
                  </div>
                  <div className="font-display text-lg font-bold text-text truncate">{r.name}</div>
                  {!projector && r.rollNo && <div className="text-xs font-mono text-muted">{r.rollNo}</div>}
                  <div className="font-mono text-2xl font-bold text-text tabular-nums">{r.score} pts</div>
                  <div className="text-xs text-muted">{r.solvedCount} solved · {formatSolveTime(r.finishMs)}</div>
                </Card>
              ))}
            </div>
          )}

          {!projector && (
            <div className="flex items-center gap-2 border-b border-border pb-2">
              {(['board', 'students', 'questions'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`px-3.5 py-1.5 rounded-input text-sm font-medium transition ${
                    activeTab === tab ? 'bg-surface-2 text-text border border-border' : 'text-muted hover:text-text'
                  }`}
                >
                  {tab === 'board' ? 'Leaderboard' : tab === 'students' ? `Students (${participants.length})` : `Questions (${session.snapshot.questions.length})`}
                </button>
              ))}
            </div>
          )}

          {(projector || activeTab === 'board') && (
            <div className="bg-surface border border-border rounded-card overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="border-b border-border text-xs uppercase tracking-wider text-muted">
                    <th className="px-4 py-3 font-medium w-16">Rank</th>
                    <th className="px-4 py-3 font-medium">Student</th>
                    {!projector && <th className="px-4 py-3 font-medium">Roll No</th>}
                    <th className="px-4 py-3 font-medium">Score</th>
                    <th className="px-4 py-3 font-medium">Solved</th>
                    <th className="px-4 py-3 font-medium">Time</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {leaderboard.map((row) => (
                    <tr key={row.participantId} className="hover:bg-surface-2/40 transition">
                      <td className="px-4 py-3 font-mono font-semibold tabular-nums text-live">#{row.rank}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 font-medium text-text">
                          <span>{row.name}</span>
                          {row.firstSolvedQuestionIds && row.firstSolvedQuestionIds.length > 0 && (
                            <Badge tone="live" className="!text-[10px] !px-2">
                              <Trophy size={10} /> {row.firstSolvedQuestionIds.length}st
                            </Badge>
                          )}
                          {row.online === false && session.status === 'live' && (
                            <span title="Disconnected" className="text-muted"><WifiOff size={13} /></span>
                          )}
                        </div>
                      </td>
                      {!projector && (
                        <td className="px-4 py-3 font-mono text-xs text-muted">{row.rollNo || '—'}</td>
                      )}
                      <td className="px-4 py-3 font-mono font-semibold tabular-nums text-text">{row.score}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-muted">
                        {row.solvedCount}/{session.snapshot.questions.length}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-muted">
                        {formatSolveTime(row.finishMs)}
                      </td>
                      <td className="px-4 py-3">
                        {row.status === 'locked' ? (
                          <Badge tone="alert">Locked</Badge>
                        ) : row.status === 'submitted' ? (
                          <Badge tone="pass">Finished</Badge>
                        ) : (
                          <Badge tone="primary">{row.status}</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                  {leaderboard.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-muted">
                        No students in this room yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {!projector && activeTab === 'students' && (
            <div className="bg-surface border border-border rounded-card divide-y divide-border">
              {participants.map((p) => (
                <div key={p.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${p.online ? 'bg-pass' : 'bg-muted'}`} />
                    <div className="min-w-0">
                      <div className="font-medium text-text truncate">{p.name}</div>
                      <div className="text-xs text-muted font-mono">
                        {p.rollNo || 'No roll no'} · {p.status} · {p.violationCount} violations
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {p.status === 'locked' && session.status === 'live' && (
                      <Button size="sm" variant="live" onClick={() => handleReinstate(p.id)}>
                        Give another chance
                      </Button>
                    )}
                    <Button size="sm" variant="danger" onClick={() => handleRemove(p.id, p.name)}>
                      Remove
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {!projector && activeTab === 'questions' && (
            <div className="space-y-3">
              {session.snapshot.questions.map((q, i) => (
                <Card key={q.id} className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-muted">Q{i + 1}</span>
                      <Badge tone={q.type === 'coding' ? 'live' : 'primary'}>{q.type.toUpperCase()}</Badge>
                      <h3 className="font-display font-semibold">{q.title}</h3>
                    </div>
                    <span className="font-mono text-xs text-primary-soft">{q.points} pts</span>
                  </div>
                  <p className="text-sm text-muted">{q.body}</p>
                </Card>
              ))}
            </div>
          )}
        </div>

        {/* Right column: Focus lock alert queue */}
        {!projector && (
          <aside className="lg:col-span-4 space-y-4">
            <Card className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-display font-semibold">
                  <AlertTriangle size={18} className="text-alert" />
                  <span>Focus alerts</span>
                </div>
                {pendingAlerts.length > 0 && (
                  <Badge tone="alert">{pendingAlerts.length} locked</Badge>
                )}
              </div>

              {violations.length === 0 ? (
                <p className="text-sm text-muted">No focus violations recorded yet.</p>
              ) : (
                <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
                  {violations.map((v) => (
                    <div
                      key={v.id}
                      className={`p-3 rounded-input border space-y-2 ${
                        v.locked && !v.decision
                          ? 'bg-alert/10 border-alert/40'
                          : 'bg-surface-2/60 border-border'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-text">{v.participantName}</div>
                          <div className="text-xs text-muted">
                            {formatViolationType(v.type)} · {new Date(v.occurredAt).toLocaleTimeString()}
                          </div>
                        </div>
                        {v.decision ? (
                          <Badge tone={v.decision === 'reinstated' ? 'pass' : 'muted'}>
                            {v.decision === 'reinstated' ? 'Reinstated' : 'Kept locked'}
                          </Badge>
                        ) : v.locked ? (
                          <Badge tone="alert">Locked</Badge>
                        ) : (
                          <Badge tone="muted">Warned</Badge>
                        )}
                      </div>

                      {v.locked && !v.decision && session.status === 'live' && (
                        <div className="flex items-center gap-2 pt-1">
                          <Button size="sm" variant="live" className="flex-1" onClick={() => handleReinstate(v.participantId)}>
                            Give another chance
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => handleKeepLocked(v.participantId)}>
                            Keep locked
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </aside>
        )}
      </main>
    </div>
  );
}
