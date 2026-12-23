import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Logo } from '../components/Logo';
import { Button, GlassCard, Input } from '../components/ui';
import { apiFetch, ApiError } from '../lib/api';

export default function AuthPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'login' | 'signup'>(
    params.get('mode') === 'signup' ? 'signup' : 'login',
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const endpoint = mode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const body = mode === 'signup' ? { name, email, password } : { email, password };
      await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(body) });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in. Please try again.');
    } finally {
      setSubmitting(false);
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
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-muted hover:text-text transition">
            <ArrowLeft size={16} /> Back
          </Link>
          <Logo size={28} />
        </div>

        <GlassCard className="p-7 space-y-6">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-bold text-text">
              {mode === 'signup' ? 'Create trainer account' : 'Trainer log in'}
            </h1>
            <p className="text-sm text-muted">
              {mode === 'signup'
                ? 'Import tests, host live rooms, and view real-time results.'
                : 'Sign in to manage your tests and active rooms.'}
            </p>
          </div>

          <div className="grid grid-cols-2 p-1 rounded-input bg-surface-2 border border-border">
            <button
              type="button"
              onClick={() => { setMode('login'); setError(null); }}
              className={`py-2 text-sm font-medium rounded-md transition ${
                mode === 'login' ? 'bg-surface text-text shadow-sm' : 'text-muted hover:text-text'
              }`}
            >
              Log in
            </button>
            <button
              type="button"
              onClick={() => { setMode('signup'); setError(null); }}
              className={`py-2 text-sm font-medium rounded-md transition ${
                mode === 'signup' ? 'bg-surface text-text shadow-sm' : 'text-muted hover:text-text'
              }`}
            >
              Sign up
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <Input
                label="Full name"
                name="name"
                placeholder="Prof. Sharma"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                minLength={2}
              />
            )}
            <Input
              label="Email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@college.edu"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
            <Input
              label="Password"
              name="password"
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              placeholder={mode === 'signup' ? 'At least 8 characters' : '••••••••'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={mode === 'signup' ? 8 : 1}
            />

            {error && (
              <div className="p-3 rounded-input bg-fail/15 border border-fail/40 text-sm text-fail" role="alert">
                {error}
              </div>
            )}

            <Button type="submit" className="w-full" size="lg" disabled={submitting}>
              {submitting
                ? mode === 'signup' ? 'Creating account...' : 'Signing in...'
                : mode === 'signup' ? 'Create account' : 'Log in'}
            </Button>
          </form>
        </GlassCard>
      </div>
    </div>
  );
}
