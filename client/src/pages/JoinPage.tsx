import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Clock, FileCode2, ShieldAlert } from 'lucide-react';
import { Logo } from '../components/Logo';
import { Button, CodeInput, GlassCard, Input, Badge } from '../components/ui';
import { apiFetch, ApiError } from '../lib/api';

interface RoomPreview {
  code: string;
  title: string;
  description: string | null;
  status: 'lobby' | 'live';
  durationMinutes: number | null;
  questionCount: number;
  maxViolations: number;
  blockPaste: boolean;
}

export default function JoinPage() {
  const { code: routeCode } = useParams();
  const navigate = useNavigate();
  const [code, setCode] = useState((routeCode || '').toUpperCase().slice(0, 6));
  const [room, setRoom] = useState<RoomPreview | null>(null);
  const [loadingRoom, setLoadingRoom] = useState(false);
  const [roomError, setRoomError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [rollNo, setRollNo] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const lookupRoom = async (targetCode: string) => {
    setLoadingRoom(true);
    setRoomError(null);
    setRoom(null);
    try {
      const data = await apiFetch<{ room: RoomPreview }>(`/api/join/${targetCode}`);
      setRoom(data.room);
    } catch (err) {
      setRoomError(
        err instanceof ApiError
          ? err.message
          : "That code isn't open. Check it with your trainer.",
      );
    } finally {
      setLoadingRoom(false);
    }
  };

  useEffect(() => {
    if (routeCode && routeCode.length === 6) {
      const clean = routeCode.toUpperCase();
      setCode(clean);
      void lookupRoom(clean);
    }
  }, [routeCode]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    setJoining(true);
    setJoinError(null);
    try {
      await apiFetch(`/api/join/${room.code}`, {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), rollNo: rollNo.trim() || undefined }),
      });
      navigate('/play', { state: { needsRules: true } });
    } catch (err) {
      setJoinError(err instanceof ApiError ? err.message : 'Could not join room.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="min-h-screen hero-backdrop hero-dot-bg flex flex-col items-center justify-center p-4">
      <div
        aria-hidden="true"
        className="blob-indigo fixed -top-24 -left-24 w-[380px] h-[380px] rounded-full opacity-20 blur-[90px] pointer-events-none"
        style={{ background: '#6366F1' }}
      />
      <div
        aria-hidden="true"
        className="blob-cyan fixed -bottom-24 -right-24 w-[380px] h-[380px] rounded-full opacity-20 blur-[90px] pointer-events-none"
        style={{ background: '#22D3EE' }}
      />

      <div className="w-full max-w-md relative space-y-5">
        <div className="flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-muted hover:text-text">
            <ArrowLeft size={16} /> Home
          </Link>
          <Logo size={28} />
        </div>

        <GlassCard className="p-7 space-y-6">
          {!room ? (
            <>
              <div className="space-y-1">
                <h1 className="font-display text-2xl font-bold text-text">Join a test room</h1>
                <p className="text-sm text-muted">Enter the 6-character code shown on your trainer's screen.</p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.length === 6) void lookupRoom(code);
                }}
                className="space-y-5"
              >
                <div className="flex justify-center">
                  <CodeInput
                    value={code}
                    onChange={(v) => {
                      setCode(v);
                      setRoomError(null);
                    }}
                    onComplete={(c) => void lookupRoom(c)}
                  />
                </div>
                {roomError && (
                  <div className="p-3 rounded-input bg-fail/15 border border-fail/40 text-sm text-fail" role="alert">
                    {roomError}
                  </div>
                )}
                <Button type="submit" className="w-full" size="lg" disabled={code.length !== 6 || loadingRoom}>
                  {loadingRoom ? 'Checking room...' : 'Continue'}
                </Button>
              </form>
            </>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs tracking-wider text-live">ROOM {room.code}</span>
                  <Badge tone={room.status === 'live' ? 'live' : 'primary'}>
                    {room.status === 'live' ? 'Live now' : 'Waiting lobby'}
                  </Badge>
                </div>
                <h1 className="font-display text-2xl font-bold text-text">{room.title}</h1>
                {room.description && <p className="text-sm text-muted">{room.description}</p>}
                <div className="flex flex-wrap gap-3 pt-1 text-xs text-muted">
                  <span className="inline-flex items-center gap-1">
                    <FileCode2 size={14} /> {room.questionCount} questions
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock size={14} /> {room.durationMinutes ? `${room.durationMinutes} min` : 'No timer'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <ShieldAlert size={14} /> {room.maxViolations === 0 ? 'Strict focus lock' : `${room.maxViolations} warning${room.maxViolations === 1 ? '' : 's'}`}
                  </span>
                </div>
              </div>

              <form onSubmit={handleJoin} className="space-y-4">
                <Input
                  label="Your name"
                  name="name"
                  placeholder="e.g. Aarav Kulkarni"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  minLength={2}
                  maxLength={40}
                  autoFocus
                />
                <Input
                  label="Roll number (optional)"
                  name="rollNo"
                  placeholder="e.g. CS204"
                  value={rollNo}
                  onChange={(e) => setRollNo(e.target.value)}
                  maxLength={40}
                />
                {joinError && (
                  <div className="p-3 rounded-input bg-fail/15 border border-fail/40 text-sm text-fail" role="alert">
                    {joinError}
                  </div>
                )}
                <Button type="submit" className="w-full" size="lg" disabled={joining || name.trim().length < 2}>
                  {joining ? 'Joining room...' : 'Enter room'}
                </Button>
                <button
                  type="button"
                  onClick={() => { setRoom(null); setJoinError(null); }}
                  className="w-full text-xs text-muted hover:text-text py-1"
                >
                  Use a different code
                </button>
              </form>
            </>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
