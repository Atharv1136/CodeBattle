import { Router, type Request, type Response, type NextFunction, type RequestHandler } from 'express';
import {
  AI_PROVIDER_BASE_URLS,
  AiGenerateRequestSchema,
  AiModelsRequestSchema,
  AiRegenerateOneSchema,
  AiTestConnectionSchema,
  SaveAiSettingsSchema,
  findOverlappingTopics,
  type AiProvider,
  type AiSettingsPublic,
} from '@codebattle/shared';
import { getPool } from './db.js';
import { grade } from './grader.js';
import { AiCryptoError, decryptApiKey, encryptApiKey } from './aiCrypto.js';
import {
  AiProviderError,
  defaultAiClient,
  validateCustomBaseUrl,
  type AiHttpClient,
} from './aiProvider.js';
import { generateQuestionsPipeline, regenerateSingleQuestion } from './aiGenerator.js';

const RATE_LIMIT_MAX_PER_HOUR = 10;

interface AuthedRequest extends Request {
  trainer?: { id: string; name: string; email: string; created_at: Date };
}

class RouteHttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function ah(fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    fn(req as AuthedRequest, res, next).catch((err) => {
      if (err instanceof RouteHttpError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message } });
        return;
      }
      if (err instanceof AiProviderError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message } });
        return;
      }
      if (err instanceof AiCryptoError) {
        res.status(500).json({ error: { code: 'AI_CRYPTO_ERROR', message: err.message } });
        return;
      }
      next(err);
    });
  };
}

function normalizeBaseUrlForCompare(provider: AiProvider, baseUrl?: string | null): string | null {
  if (provider !== 'custom') return null;
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
  return trimmed || null;
}

export function createServerlessAiRouter(
  requireTrainer: RequestHandler,
  aiClient: AiHttpClient = defaultAiClient,
): Router {
  const router = Router();

  router.get(
    '/settings',
    requireTrainer,
    ah(async (req, res) => {
      const pool = getPool();
      const r = await pool.query(
        `SELECT provider, base_url, model, key_last4, instructions, updated_at
         FROM ai_settings WHERE trainer_id = $1 LIMIT 1`,
        [req.trainer!.id],
      );
      const row = r.rows[0];
      if (!row) {
        const empty: AiSettingsPublic = { configured: false };
        res.json(empty);
        return;
      }
      const body: AiSettingsPublic = {
        configured: true,
        provider: row.provider,
        baseUrl: row.base_url,
        model: row.model,
        keyLast4: row.key_last4,
        instructions: row.instructions,
        updatedAt: new Date(row.updated_at).toISOString(),
      };
      res.json(body);
    }),
  );

  router.put(
    '/settings',
    requireTrainer,
    ah(async (req, res) => {
      const body = SaveAiSettingsSchema.parse(req.body);
      const pool = getPool();
      const existingRes = await pool.query(
        `SELECT provider, base_url, model, key_ciphertext, key_iv, key_tag, key_last4, instructions
         FROM ai_settings WHERE trainer_id = $1 LIMIT 1`,
        [req.trainer!.id],
      );
      const existing = existingRes.rows[0];

      let normalizedCustomUrl: string | null = null;
      if (body.provider === 'custom') {
        if (!body.baseUrl || !body.baseUrl.trim()) {
          throw new RouteHttpError(400, 'INVALID_BASE_URL', 'Enter an HTTPS base URL for a Custom provider.');
        }
        normalizedCustomUrl = await validateCustomBaseUrl(body.baseUrl);
      }

      const providedKey = (body.apiKey || '').trim();
      const targetChanged =
        existing &&
        (existing.provider !== body.provider ||
          normalizeBaseUrlForCompare(existing.provider, existing.base_url) !== normalizedCustomUrl);

      if (targetChanged && !providedKey) {
        throw new RouteHttpError(
          400,
          'KEY_REQUIRED_ON_CHANGE',
          'Re-enter your API key when changing provider or base URL.',
        );
      }

      if (!existing && !providedKey) {
        throw new RouteHttpError(400, 'API_KEY_REQUIRED', 'Enter your provider API key.');
      }

      let encCiphertext: string;
      let encIv: string;
      let encTag: string;
      let encLast4: string;

      if (providedKey) {
        const enc = encryptApiKey(providedKey);
        encCiphertext = enc.ciphertext;
        encIv = enc.iv;
        encTag = enc.tag;
        encLast4 = enc.last4;
      } else {
        encCiphertext = existing.key_ciphertext;
        encIv = existing.key_iv;
        encTag = existing.key_tag;
        encLast4 = existing.key_last4;
      }

      const now = new Date();
      await pool.query(
        `INSERT INTO ai_settings (trainer_id, provider, base_url, model, key_ciphertext, key_iv, key_tag, key_last4, instructions, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (trainer_id) DO UPDATE SET
           provider = EXCLUDED.provider,
           base_url = EXCLUDED.base_url,
           model = EXCLUDED.model,
           key_ciphertext = EXCLUDED.key_ciphertext,
           key_iv = EXCLUDED.key_iv,
           key_tag = EXCLUDED.key_tag,
           key_last4 = EXCLUDED.key_last4,
           instructions = EXCLUDED.instructions,
           updated_at = EXCLUDED.updated_at`,
        [
          req.trainer!.id,
          body.provider,
          normalizedCustomUrl,
          body.model,
          encCiphertext,
          encIv,
          encTag,
          encLast4,
          body.instructions ?? '',
          now,
        ],
      );

      const out: AiSettingsPublic = {
        configured: true,
        provider: body.provider,
        baseUrl: normalizedCustomUrl,
        model: body.model,
        keyLast4: encLast4,
        instructions: body.instructions ?? '',
        updatedAt: now.toISOString(),
      };
      res.json(out);
    }),
  );

  router.delete(
    '/settings',
    requireTrainer,
    ah(async (req, res) => {
      await getPool().query('DELETE FROM ai_settings WHERE trainer_id = $1', [req.trainer!.id]);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/models',
    requireTrainer,
    ah(async (req, res) => {
      const body = AiModelsRequestSchema.parse(req.body);
      let apiKey = (body.apiKey || '').trim();
      const normalizedCustomUrl = normalizeBaseUrlForCompare(body.provider, body.baseUrl);

      if (!apiKey) {
        const r = await getPool().query(
          'SELECT provider, base_url, key_ciphertext, key_iv, key_tag FROM ai_settings WHERE trainer_id = $1 LIMIT 1',
          [req.trainer!.id],
        );
        const existing = r.rows[0];
        if (
          !existing ||
          existing.provider !== body.provider ||
          normalizeBaseUrlForCompare(existing.provider, existing.base_url) !== normalizedCustomUrl
        ) {
          throw new RouteHttpError(400, 'API_KEY_REQUIRED', 'Enter your API key to load models.');
        }
        apiKey = decryptApiKey({
          ciphertext: existing.key_ciphertext,
          iv: existing.key_iv,
          tag: existing.key_tag,
        });
      }

      const models = await aiClient.listModels({
        provider: body.provider,
        baseUrl: body.provider === 'custom' ? normalizedCustomUrl : AI_PROVIDER_BASE_URLS[body.provider],
        apiKey,
      });
      res.json({ models });
    }),
  );

  router.post(
    '/test',
    requireTrainer,
    ah(async (req, res) => {
      const body = AiTestConnectionSchema.parse(req.body);
      let apiKey = (body.apiKey || '').trim();
      const normalizedCustomUrl = normalizeBaseUrlForCompare(body.provider, body.baseUrl);

      if (!apiKey) {
        const r = await getPool().query(
          'SELECT provider, base_url, key_ciphertext, key_iv, key_tag FROM ai_settings WHERE trainer_id = $1 LIMIT 1',
          [req.trainer!.id],
        );
        const existing = r.rows[0];
        if (
          !existing ||
          existing.provider !== body.provider ||
          normalizeBaseUrlForCompare(existing.provider, existing.base_url) !== normalizedCustomUrl
        ) {
          throw new RouteHttpError(400, 'API_KEY_REQUIRED', 'Enter your API key to test the connection.');
        }
        apiKey = decryptApiKey({
          ciphertext: existing.key_ciphertext,
          iv: existing.key_iv,
          tag: existing.key_tag,
        });
      }

      await aiClient.chat(
        {
          provider: body.provider,
          baseUrl: normalizedCustomUrl,
          model: body.model,
          apiKey,
        },
        [{ role: 'user', content: 'Reply with OK' }],
      );
      res.json({ ok: true, model: body.model });
    }),
  );

  router.get(
    '/last-topics',
    requireTrainer,
    ah(async (req, res) => {
      const r = await getPool().query(
        `SELECT topics_done, topics_not_done FROM tests
         WHERE trainer_id = $1 ORDER BY updated_at DESC LIMIT 1`,
        [req.trainer!.id],
      );
      const row = r.rows[0];
      res.json({
        topicsDone: Array.isArray(row?.topics_done) ? row.topics_done : [],
        topicsNotDone: Array.isArray(row?.topics_not_done) ? row.topics_not_done : [],
      });
    }),
  );

  router.post(
    '/generate',
    requireTrainer,
    ah(async (req, res) => {
      const body = AiGenerateRequestSchema.parse(req.body);
      if (body.mcqCount + body.codingCount < 1) {
        throw new RouteHttpError(400, 'NO_QUESTIONS_REQUESTED', 'Request at least 1 MCQ or coding question.');
      }

      const overlaps = findOverlappingTopics(body.topicsDone, body.topicsNotDone);
      if (overlaps.length > 0) {
        throw new RouteHttpError(
          400,
          'TOPIC_OVERLAP',
          `These topics appear in both Done and Not done: ${overlaps.join(', ')}.`,
        );
      }

      const pool = getPool();
      const sRes = await pool.query(
        `SELECT provider, base_url, model, key_ciphertext, key_iv, key_tag, instructions
         FROM ai_settings WHERE trainer_id = $1 LIMIT 1`,
        [req.trainer!.id],
      );
      const settings = sRes.rows[0];
      if (!settings) {
        throw new RouteHttpError(400, 'AI_NOT_CONFIGURED', 'Configure your AI provider and API key in AI Settings first.');
      }

      if (!body.isContinuation) {
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
        const countRes = await pool.query(
          `SELECT COUNT(*)::int AS count FROM ai_generation_events
           WHERE trainer_id = $1 AND created_at >= $2`,
          [req.trainer!.id, oneHourAgo],
        );
        if ((countRes.rows[0]?.count ?? 0) >= RATE_LIMIT_MAX_PER_HOUR) {
          throw new RouteHttpError(
            429,
            'AI_GENERATION_RATE_LIMIT',
            'You reached the limit of 10 AI generations per hour. Please try again shortly.',
          );
        }

        await pool.query('INSERT INTO ai_generation_events (trainer_id) VALUES ($1)', [req.trainer!.id]);
      }

      const apiKey = decryptApiKey({
        ciphertext: settings.key_ciphertext,
        iv: settings.key_iv,
        tag: settings.key_tag,
      });

      const abortController = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      const result = await generateQuestionsPipeline({
        title: body.title,
        durationMinutes: body.durationMinutes,
        topicsDone: body.topicsDone,
        topicsNotDone: body.topicsNotDone,
        mcqCount: body.mcqCount,
        codingCount: body.codingCount,
        difficulty: body.difficulty,
        savedInstructions: settings.instructions || '',
        avoidTitles: body.avoidTitles,
        config: {
          provider: settings.provider,
          baseUrl: settings.base_url,
          model: settings.model,
          apiKey,
        },
        client: aiClient,
        gradeFn: grade,
        signal: abortController.signal,
      });
      res.json(result);
    }),
  );

  router.post(
    '/regenerate-one',
    requireTrainer,
    ah(async (req, res) => {
      const body = AiRegenerateOneSchema.parse(req.body);
      const overlaps = findOverlappingTopics(body.topicsDone, body.topicsNotDone);
      if (overlaps.length > 0) {
        throw new RouteHttpError(
          400,
          'TOPIC_OVERLAP',
          `These topics appear in both Done and Not done: ${overlaps.join(', ')}.`,
        );
      }

      const sRes = await getPool().query(
        `SELECT provider, base_url, model, key_ciphertext, key_iv, key_tag, instructions
         FROM ai_settings WHERE trainer_id = $1 LIMIT 1`,
        [req.trainer!.id],
      );
      const settings = sRes.rows[0];
      if (!settings) {
        throw new RouteHttpError(400, 'AI_NOT_CONFIGURED', 'Configure your AI provider and API key in AI Settings first.');
      }

      const apiKey = decryptApiKey({
        ciphertext: settings.key_ciphertext,
        iv: settings.key_iv,
        tag: settings.key_tag,
      });

      const card = await regenerateSingleQuestion({
        type: body.type,
        topicsDone: body.topicsDone,
        topicsNotDone: body.topicsNotDone,
        difficulty: body.difficulty,
        savedInstructions: settings.instructions || '',
        avoidTitles: body.avoidTitles,
        reason: body.reason,
        failedBlock: body.failedBlock,
        config: {
          provider: settings.provider,
          baseUrl: settings.base_url,
          model: settings.model,
          apiKey,
        },
        client: aiClient,
        gradeFn: grade,
      });
      res.json({ card });
    }),
  );

  return router;
}
