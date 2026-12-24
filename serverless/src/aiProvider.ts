import dns from 'node:dns/promises';
import net from 'node:net';
import { AI_PROVIDER_BASE_URLS, type AiProvider } from '@codebattle/shared';

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiProviderConfig {
  provider: AiProvider;
  baseUrl?: string | null;
  model: string;
  apiKey: string;
}

export class AiProviderError extends Error {
  status: number;
  code: string;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = 'AiProviderError';
    this.code = code;
    this.status = status;
  }
}

export interface AiHttpClient {
  listModels(config: Omit<AiProviderConfig, 'model'>): Promise<string[]>;
  chat(config: AiProviderConfig, messages: AiChatMessage[], signal?: AbortSignal): Promise<string>;
}

const REQUEST_TIMEOUT_MS = 90_000;
const MAX_RETRIES = 2;

export function isPrivateOrLocalIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 192 && b === 0 && parts[2] === 0) return true;
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (lower.startsWith('ff')) return true; // multicast
    // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1
    if (lower.startsWith('::ffff:')) {
      const v4 = lower.slice(7);
      if (net.isIP(v4) === 4) return isPrivateOrLocalIp(v4);
    }
    return false;
  }
  return true;
}

export async function validateCustomBaseUrl(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AiProviderError('INVALID_BASE_URL', 'Custom base URL must be a valid HTTPS URL.', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new AiProviderError('INVALID_BASE_URL', 'Custom base URL must use HTTPS.', 400);
  }
  if (parsed.username || parsed.password) {
    throw new AiProviderError('INVALID_BASE_URL', 'Custom base URL must not contain credentials.', 400);
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new AiProviderError('INVALID_BASE_URL', 'Custom base URL cannot point to a local or private host.', 400);
  }

  // Literal IP check
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrLocalIp(hostname)) {
      throw new AiProviderError('INVALID_BASE_URL', 'Custom base URL cannot point to a private, loopback, or link-local IP address.', 400);
    }
    return trimmed;
  }

  // DNS check at request time to prevent SSRF / DNS rebinding to private networks
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new AiProviderError('INVALID_BASE_URL', 'Could not resolve custom base URL hostname.', 400);
  }
  if (!records || records.length === 0) {
    throw new AiProviderError('INVALID_BASE_URL', 'Could not resolve custom base URL hostname.', 400);
  }
  for (const rec of records) {
    if (isPrivateOrLocalIp(rec.address)) {
      throw new AiProviderError('INVALID_BASE_URL', 'Custom base URL resolves to a private, loopback, or link-local address.', 400);
    }
  }
  return trimmed;
}

export async function resolveBaseUrl(provider: AiProvider, customBaseUrl?: string | null): Promise<string> {
  if (provider !== 'custom') {
    return AI_PROVIDER_BASE_URLS[provider];
  }
  if (!customBaseUrl || !customBaseUrl.trim()) {
    throw new AiProviderError('INVALID_BASE_URL', 'Enter an HTTPS base URL for a Custom provider.', 400);
  }
  return validateCustomBaseUrl(customBaseUrl);
}

function mapHttpError(status: number, bodyText: string): AiProviderError {
  if (status === 401 || status === 403) {
    return new AiProviderError('AI_AUTH_FAILED', 'Your API key was rejected. Check it in AI Settings.', 400);
  }
  if (status === 429) {
    let hint = '';
    try {
      const parsed = JSON.parse(bodyText) as { error?: { message?: unknown } };
      const msg = typeof parsed?.error?.message === 'string' ? parsed.error.message.trim() : '';
      if (msg && msg.length <= 200 && !/sk-|gsk_|AIza|bearer/i.test(msg)) {
        hint = ` (${msg})`;
      }
    } catch {
      // ignore non-JSON body
    }
    return new AiProviderError(
      'AI_RATE_LIMIT',
      `Your provider's limit was reached. Wait a minute or switch to another model/plan.${hint}`,
      429,
    );
  }
  const lower = bodyText.toLowerCase();
  if (status === 404 || (status === 400 && (lower.includes('model') || lower.includes('not found') || lower.includes('does not exist')))) {
    return new AiProviderError('AI_MODEL_NOT_FOUND', 'This model is not available for your key. Pick another.', 400);
  }
  if (status >= 500) {
    return new AiProviderError('AI_UNAVAILABLE', 'The provider did not respond. Try again.', 502);
  }
  return new AiProviderError('AI_PROVIDER_ERROR', 'The provider rejected the request. Check your model and settings.', 502);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function combineSignals(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!external) return timeout;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeout, external]);
  }
  return timeout;
}

function parseRetryAfterMs(res: Response, fallbackMs: number): number {
  const header = res.headers.get('retry-after');
  if (!header) return fallbackMs;
  const secs = Number(header);
  if (!Number.isNaN(secs) && secs >= 0) {
    return Math.min(10_000, Math.max(fallbackMs, Math.round(secs * 1000)));
  }
  return fallbackMs;
}

function modelSortScore(id: string): number {
  const lower = id.toLowerCase();
  // Demote audio, TTS, moderation/guard, embedding, and non-English-first models
  if (
    lower.includes('whisper') ||
    lower.includes('tts') ||
    lower.includes('guard') ||
    lower.includes('embed') ||
    lower.includes('allam') ||
    lower.includes('moderation') ||
    lower.includes('safeguard') ||
    lower.includes('audio') ||
    lower.includes('orpheus')
  ) {
    return 2;
  }
  // Gently prefer versatile general chat/coding families
  if (
    lower.includes('llama-3.3') ||
    lower.includes('llama-3.1') ||
    lower.includes('qwen') ||
    lower.includes('gpt-4') ||
    lower.includes('gpt-oss') ||
    lower.includes('gemini')
  ) {
    return 0;
  }
  return 1;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal,
): Promise<Response> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        redirect: 'error',
        signal: combineSignals(REQUEST_TIMEOUT_MS, externalSignal),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
        const waitMs =
          res.status === 429
            ? parseRetryAfterMs(res, 1500 * Math.pow(2, attempt))
            : 800 * Math.pow(2, attempt);
        await sleep(waitMs);
        continue;
      }
      return res;
    } catch (err) {
      if (externalSignal?.aborted) {
        throw new AiProviderError('AI_CANCELLED', 'Generation cancelled.', 499);
      }
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        await sleep(800 * Math.pow(2, attempt));
        continue;
      }
    }
  }
  if (lastErr instanceof AiProviderError) throw lastErr;
  throw new AiProviderError('AI_TIMEOUT', 'The provider did not respond. Try again.', 504);
}

export const defaultAiClient: AiHttpClient = {
  async listModels(config): Promise<string[]> {
    const base = await resolveBaseUrl(config.provider, config.baseUrl);
    const res = await fetchWithRetry(`${base}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
      },
    });
    const text = await res.text();
    if (!res.ok) {
      throw mapHttpError(res.status, text);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AiProviderError('AI_INVALID_RESPONSE', 'Could not read models list from provider.', 502);
    }
    const rawList = Array.isArray((json as { data?: unknown })?.data)
      ? (json as { data: Array<{ id?: unknown }> }).data
      : [];
    const ids = new Set<string>();
    for (const item of rawList) {
      if (typeof item?.id === 'string' && item.id.trim()) {
        ids.add(item.id.trim());
      }
    }
    return Array.from(ids).sort((a, b) => {
      const diff = modelSortScore(a) - modelSortScore(b);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
  },

  async chat(config, messages, signal): Promise<string> {
    const base = await resolveBaseUrl(config.provider, config.baseUrl);
    // Send ONLY model and messages (providers differ on optional parameters).
    const body = JSON.stringify({
      model: config.model,
      messages,
    });
    const res = await fetchWithRetry(
      `${base}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
      },
      signal,
    );
    const text = await res.text();
    if (!res.ok) {
      throw mapHttpError(res.status, text);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AiProviderError('AI_INVALID_RESPONSE', 'The provider did not respond. Try again.', 502);
    }
    const content = (json as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new AiProviderError('AI_INVALID_RESPONSE', 'This model did not follow the format. Try a stronger model.', 502);
    }
    return content;
  },
};
