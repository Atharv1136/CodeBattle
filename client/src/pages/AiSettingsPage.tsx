import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AI_PROVIDER_BASE_URLS,
  AI_PROVIDER_LABELS,
  type AiProvider,
  type AiSettingsPublic,
  type TrainerDTO,
} from '@codebattle/shared';
import { Logo } from '../components/Logo';
import { Badge, Button, Card, useToast } from '../components/ui';
import { apiFetch, ApiError } from '../lib/api';

const PROVIDERS: AiProvider[] = ['groq', 'openai', 'gemini', 'custom'];

export default function AiSettingsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: meData, error: meError } = useQuery({
    queryKey: ['me'],
    queryFn: () => apiFetch<{ trainer: TrainerDTO }>('/api/auth/me'),
    retry: false,
  });

  const { data: settings, isLoading } = useQuery({
    queryKey: ['ai-settings'],
    queryFn: () => apiFetch<AiSettingsPublic>('/api/ai/settings'),
    enabled: !!meData?.trainer,
  });

  const [provider, setProvider] = useState<AiProvider>('groq');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [replacingKey, setReplacingKey] = useState(false);
  const [model, setModel] = useState('');
  const [manualModel, setManualModel] = useState(true);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [testing, setTesting] = useState(false);
  const [testOk, setTestOk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (settings?.configured) {
      setProvider(settings.provider || 'groq');
      setBaseUrl(settings.baseUrl || '');
      setModel(settings.model || '');
      setInstructions(settings.instructions || '');
      setReplacingKey(false);
      setApiKey('');
    } else if (settings && !settings.configured) {
      setReplacingKey(true);
    }
  }, [settings]);

  if (meError) {
    navigate('/auth', { replace: true });
    return null;
  }

  const targetChanged =
    !!settings?.configured &&
    (settings.provider !== provider ||
      (provider === 'custom' &&
        (settings.baseUrl || '').trim().replace(/\/+$/, '') !== baseUrl.trim().replace(/\/+$/, '')));

  const needsKeyInput = !settings?.configured || replacingKey || targetChanged;

  const handleProviderChange = (next: AiProvider) => {
    setProvider(next);
    setTestOk(false);
    setModels([]);
    if (settings?.configured && next !== settings.provider) {
      setReplacingKey(true);
      setApiKey('');
    }
  };

  const handleLoadModels = async () => {
    setLoadingModels(true);
    setTestOk(false);
    try {
      const res = await apiFetch<{ models: string[] }>('/api/ai/models', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          baseUrl: provider === 'custom' ? baseUrl.trim() : undefined,
          apiKey: apiKey.trim() || undefined,
        }),
      });
      setModels(res.models);
      if (res.models.length > 0) {
        setManualModel(false);
        if (!model || !res.models.includes(model)) {
          setModel(res.models[0]);
        }
        toast(`Loaded ${res.models.length} models from ${AI_PROVIDER_LABELS[provider]}.`, 'pass');
      } else {
        setManualModel(true);
        toast('No models returned. Enter a model ID manually.', 'info');
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not load models.', 'fail');
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTest = async () => {
    if (!model.trim()) {
      toast('Select or enter a model first.', 'fail');
      return;
    }
    if (needsKeyInput && !apiKey.trim()) {
      toast('Enter your API key first.', 'fail');
      return;
    }
    setTesting(true);
    setTestOk(false);
    try {
      await apiFetch('/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          baseUrl: provider === 'custom' ? baseUrl.trim() : undefined,
          model: model.trim(),
          apiKey: apiKey.trim() || undefined,
        }),
      });
      setTestOk(true);
      toast('Connection successful! You can save your settings now.', 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Connection test failed.', 'fail');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!model.trim()) {
      toast('Select or enter a model.', 'fail');
      return;
    }
    if (needsKeyInput && !apiKey.trim()) {
      toast('Enter your API key.', 'fail');
      return;
    }
    setSaving(true);
    try {
      const updated = await apiFetch<AiSettingsPublic>('/api/ai/settings', {
        method: 'PUT',
        body: JSON.stringify({
          provider,
          baseUrl: provider === 'custom' ? baseUrl.trim() : null,
          model: model.trim(),
          apiKey: apiKey.trim() || undefined,
          instructions,
        }),
      });
      queryClient.setQueryData(['ai-settings'], updated);
      setApiKey('');
      setReplacingKey(false);
      toast('AI settings saved securely.', 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not save AI settings.', 'fail');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm('Delete your saved AI API key and settings?')) return;
    setDeleting(true);
    try {
      await apiFetch('/api/ai/settings', { method: 'DELETE' });
      queryClient.setQueryData(['ai-settings'], { configured: false });
      setApiKey('');
      setModel('');
      setModels([]);
      setInstructions('');
      setReplacingKey(true);
      setTestOk(false);
      toast('Saved API key deleted.', 'pass');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not delete settings.', 'fail');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="border-b border-border bg-bg/90 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/dashboard" className="text-muted hover:text-text transition-colors p-1.5 -ml-1.5">
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <Logo size={26} />
            <span className="text-sm text-muted hidden sm:inline">/ AI Settings</span>
          </div>
          <Link to="/ai-generate">
            <Button variant="ghost" size="sm">
              <Sparkles className="w-4 h-4 text-live" />
              Generate with AI
            </Button>
          </Link>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">AI Provider Settings</h1>
            <p className="text-muted text-sm mt-1">
              Bring your own API key (Groq, OpenAI, Google Gemini, or any OpenAI-compatible HTTPS endpoint).
            </p>
          </div>
          {settings?.configured && (
            <Badge tone="pass">
              <ShieldCheck className="w-3.5 h-3.5" />
              Key saved ({AI_PROVIDER_LABELS[settings.provider || 'groq']} ••••{settings.keyLast4})
            </Badge>
          )}
        </div>

        <Card className="p-5 sm:p-6">
          {isLoading ? (
            <p className="text-sm text-muted">Loading AI settings...</p>
          ) : (
            <form onSubmit={handleSave} className="space-y-6">
              <div className="space-y-2">
                <label className="block text-sm font-medium text-text">Provider</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {PROVIDERS.map((p) => {
                    const active = provider === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => handleProviderChange(p)}
                        className={`rounded-input border px-3 py-2.5 text-left transition-colors ${
                          active
                            ? 'border-primary bg-primary/15 text-text'
                            : 'border-border bg-surface-2/60 text-muted hover:text-text hover:border-primary-soft/40'
                        }`}
                      >
                        <div className="text-sm font-semibold">{AI_PROVIDER_LABELS[p]}</div>
                        <div className="text-[11px] text-muted mt-0.5 truncate">
                          {p === 'custom' ? 'HTTPS URL' : AI_PROVIDER_BASE_URLS[p].replace('https://', '')}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {provider === 'groq' && (
                  <p className="text-xs text-muted">
                    Groq uses <code className="font-mono text-text">https://api.groq.com/openai/v1</code>. After loading models, pick a general chat/coding model (avoid <code className="font-mono">allam-2-7b</code>, <code className="font-mono">whisper-*</code>, or <code className="font-mono">guard</code> models, which have low limits or aren&apos;t suited for JS coding exams).
                  </p>
                )}
              </div>

              {provider === 'custom' && (
                <div className="space-y-1.5">
                  <label className="block text-sm font-medium text-text" htmlFor="ai-base-url">
                    Custom Base URL (HTTPS only)
                  </label>
                  <input
                    id="ai-base-url"
                    type="url"
                    required
                    value={baseUrl}
                    onChange={(e) => {
                      setBaseUrl(e.target.value);
                      setTestOk(false);
                      if (settings?.configured && settings.provider === 'custom') {
                        setReplacingKey(true);
                      }
                    }}
                    placeholder="https://api.example.com/v1"
                    className="w-full rounded-input border border-border bg-bg px-3.5 py-2.5 text-sm text-text placeholder:text-muted/60 focus:border-primary-soft focus:outline-none"
                  />
                  <p className="text-xs text-muted">
                    Private, loopback, and link-local hosts are blocked for security. Redirects are disabled.
                  </p>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-sm font-medium text-text" htmlFor="ai-api-key">
                    API Key
                  </label>
                  {settings?.configured && !replacingKey && !targetChanged && (
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setReplacingKey(true);
                          setApiKey('');
                          setTestOk(false);
                        }}
                      >
                        Replace
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        disabled={deleting}
                        onClick={handleDelete}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </Button>
                    </div>
                  )}
                </div>

                {!needsKeyInput && settings?.keyLast4 ? (
                  <div className="flex items-center gap-2.5 rounded-input border border-border bg-bg px-3.5 py-2.5">
                    <KeyRound className="w-4 h-4 text-live" />
                    <span className="font-mono text-sm tracking-wider text-text">
                      ••••{settings.keyLast4}
                    </span>
                    <span className="text-xs text-muted ml-auto">Encrypted in database</span>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <input
                      id="ai-api-key"
                      type="password"
                      autoComplete="off"
                      value={apiKey}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        setTestOk(false);
                      }}
                      placeholder={
                        provider === 'groq'
                          ? 'gsk_...'
                          : provider === 'openai'
                            ? 'sk-...'
                            : 'Enter your provider API key'
                      }
                      className="w-full rounded-input border border-border bg-bg px-3.5 py-2.5 text-sm font-mono text-text placeholder:text-muted/60 focus:border-primary-soft focus:outline-none"
                    />
                    {targetChanged && (
                      <p className="text-xs text-live">
                        Re-enter your API key because you changed the provider or base URL.
                      </p>
                    )}
                    <p className="text-xs text-muted">
                      Stored with AES-256-GCM encryption and a unique random IV. Never returned to the browser.
                    </p>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-sm font-medium text-text" htmlFor="ai-model">
                    Model
                  </label>
                  <div className="flex items-center gap-2">
                    {models.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setManualModel((v) => !v)}
                        className="text-xs text-live hover:underline"
                      >
                        {manualModel ? 'Use dropdown' : 'Enter manually'}
                      </button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={loadingModels}
                      onClick={handleLoadModels}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                      {loadingModels ? 'Loading...' : 'Load models'}
                    </Button>
                  </div>
                </div>

                {!manualModel && models.length > 0 ? (
                  <select
                    id="ai-model"
                    value={model}
                    onChange={(e) => {
                      setModel(e.target.value);
                      setTestOk(false);
                    }}
                    className="w-full rounded-input border border-border bg-bg px-3.5 py-2.5 text-sm font-mono text-text focus:border-primary-soft focus:outline-none"
                  >
                    {models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="ai-model"
                    type="text"
                    required
                    value={model}
                    onChange={(e) => {
                      setModel(e.target.value);
                      setTestOk(false);
                    }}
                    placeholder="Click Load models or enter model ID manually"
                    className="w-full rounded-input border border-border bg-bg px-3.5 py-2.5 text-sm font-mono text-text placeholder:text-muted/60 focus:border-primary-soft focus:outline-none"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-sm font-medium text-text" htmlFor="ai-instructions">
                    My instructions
                  </label>
                  <span className="text-xs text-muted font-mono">{instructions.length} / 3000</span>
                </div>
                <textarea
                  id="ai-instructions"
                  rows={4}
                  maxLength={3000}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="Students are second-year beginners. Use simple English and real-life examples."
                  className="w-full rounded-input border border-border bg-bg px-3.5 py-2.5 text-sm text-text placeholder:text-muted/60 focus:border-primary-soft focus:outline-none resize-y"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={testing}
                    onClick={handleTest}
                  >
                    {testing ? 'Testing...' : 'Test connection'}
                  </Button>
                  {testOk && (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-pass">
                      <CheckCircle2 className="w-4 h-4" />
                      Connected
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Link to="/dashboard">
                    <Button type="button" variant="ghost">Cancel</Button>
                  </Link>
                  <Button type="submit" disabled={saving}>
                    {saving ? 'Saving...' : 'Save settings'}
                  </Button>
                </div>
              </div>
            </form>
          )}
        </Card>
      </main>
    </div>
  );
}
