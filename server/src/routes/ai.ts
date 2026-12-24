import { Router } from 'express';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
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
import { db } from '../db/index.js';
import { aiGenerationEvents, aiSettings, tests } from '../db/schema.js';
import { requireTrainer } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../middleware/error.js';
import { grade } from '../grader/index.js';
import { AiCryptoError, decryptApiKey, encryptApiKey } from '../services/aiCrypto.js';
import {
  AiProviderError,
  defaultAiClient,
  validateCustomBaseUrl,
  type AiHttpClient,
} from '../services/aiProvider.js';
import { generateQuestionsPipeline, regenerateSingleQuestion } from '../services/aiGenerator.js';

const RATE_LIMIT_MAX_PER_HOUR = 10;

function normalizeBaseUrlForCompare(provider: AiProvider, baseUrl?: string | null): string | null {
  if (provider !== 'custom') return null;
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
  return trimmed || null;
}

function handleAiError(err: unknown): never {
  if (err instanceof AppError) throw err;
  if (err instanceof AiProviderError) {
    throw new AppError(err.status, err.code, err.message);
  }
  if (err instanceof AiCryptoError) {
    throw new AppError(500, 'AI_CRYPTO_ERROR', err.message);
  }
  throw err;
}

export function createAiRouter(aiClient: AiHttpClient = defaultAiClient) {
  const router = Router();

  router.get(
    '/settings',
    requireTrainer,
    asyncHandler(async (req, res) => {
      const [row] = await db
        .select({
          provider: aiSettings.provider,
          baseUrl: aiSettings.baseUrl,
          model: aiSettings.model,
          keyLast4: aiSettings.keyLast4,
          instructions: aiSettings.instructions,
          updatedAt: aiSettings.updatedAt,
        })
        .from(aiSettings)
        .where(eq(aiSettings.trainerId, req.trainer!.id))
        .limit(1);

      if (!row) {
        const empty: AiSettingsPublic = { configured: false };
        res.json(empty);
        return;
      }

      const body: AiSettingsPublic = {
        configured: true,
        provider: row.provider,
        baseUrl: row.baseUrl,
        model: row.model,
        keyLast4: row.keyLast4,
        instructions: row.instructions,
        updatedAt: row.updatedAt.toISOString(),
      };
      res.json(body);
    }),
  );

  router.put(
    '/settings',
    requireTrainer,
    asyncHandler(async (req, res) => {
      const body = SaveAiSettingsSchema.parse(req.body);
      const [existing] = await db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.trainerId, req.trainer!.id))
        .limit(1);

      let normalizedCustomUrl: string | null = null;
      if (body.provider === 'custom') {
        if (!body.baseUrl || !body.baseUrl.trim()) {
          throw new AppError(400, 'INVALID_BASE_URL', 'Enter an HTTPS base URL for a Custom provider.');
        }
        try {
          normalizedCustomUrl = await validateCustomBaseUrl(body.baseUrl);
        } catch (err) {
          handleAiError(err);
        }
      }

      const providedKey = (body.apiKey || '').trim();
      const targetChanged =
        existing &&
        (existing.provider !== body.provider ||
          normalizeBaseUrlForCompare(existing.provider, existing.baseUrl) !== normalizedCustomUrl);

      if (targetChanged && !providedKey) {
        throw new AppError(
          400,
          'KEY_REQUIRED_ON_CHANGE',
          'Re-enter your API key when changing provider or base URL.',
        );
      }

      if (!existing && !providedKey) {
        throw new AppError(400, 'API_KEY_REQUIRED', 'Enter your provider API key.');
      }

      let encCiphertext: string;
      let encIv: string;
      let encTag: string;
      let encLast4: string;

      if (providedKey) {
        try {
          const enc = encryptApiKey(providedKey);
          encCiphertext = enc.ciphertext;
          encIv = enc.iv;
          encTag = enc.tag;
          encLast4 = enc.last4;
        } catch (err) {
          handleAiError(err);
        }
      } else {
        encCiphertext = existing!.keyCiphertext;
        encIv = existing!.keyIv;
        encTag = existing!.keyTag;
        encLast4 = existing!.keyLast4;
      }

      const now = new Date();
      await db
        .insert(aiSettings)
        .values({
          trainerId: req.trainer!.id,
          provider: body.provider,
          baseUrl: normalizedCustomUrl,
          model: body.model,
          keyCiphertext: encCiphertext,
          keyIv: encIv,
          keyTag: encTag,
          keyLast4: encLast4,
          instructions: body.instructions ?? '',
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: aiSettings.trainerId,
          set: {
            provider: body.provider,
            baseUrl: normalizedCustomUrl,
            model: body.model,
            keyCiphertext: encCiphertext,
            keyIv: encIv,
            keyTag: encTag,
            keyLast4: encLast4,
            instructions: body.instructions ?? '',
            updatedAt: now,
          },
        });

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
    asyncHandler(async (req, res) => {
      await db.delete(aiSettings).where(eq(aiSettings.trainerId, req.trainer!.id));
      res.json({ ok: true });
    }),
  );

  router.post(
    '/models',
    requireTrainer,
    asyncHandler(async (req, res) => {
      const body = AiModelsRequestSchema.parse(req.body);
      let apiKey = (body.apiKey || '').trim();
      const normalizedCustomUrl = normalizeBaseUrlForCompare(body.provider, body.baseUrl);

      if (!apiKey) {
        const [existing] = await db
          .select()
          .from(aiSettings)
          .where(eq(aiSettings.trainerId, req.trainer!.id))
          .limit(1);
        if (
          !existing ||
          existing.provider !== body.provider ||
          normalizeBaseUrlForCompare(existing.provider, existing.baseUrl) !== normalizedCustomUrl
        ) {
          throw new AppError(400, 'API_KEY_REQUIRED', 'Enter your API key to load models.');
        }
        try {
          apiKey = decryptApiKey({
            ciphertext: existing.keyCiphertext,
            iv: existing.keyIv,
            tag: existing.keyTag,
          });
        } catch (err) {
          handleAiError(err);
        }
      }

      try {
        const models = await aiClient.listModels({
          provider: body.provider,
          baseUrl: body.provider === 'custom' ? normalizedCustomUrl : AI_PROVIDER_BASE_URLS[body.provider],
          apiKey,
        });
        res.json({ models });
      } catch (err) {
        handleAiError(err);
      }
    }),
  );

  router.post(
    '/test',
    requireTrainer,
    asyncHandler(async (req, res) => {
      const body = AiTestConnectionSchema.parse(req.body);
      let apiKey = (body.apiKey || '').trim();
      const normalizedCustomUrl = normalizeBaseUrlForCompare(body.provider, body.baseUrl);

      if (!apiKey) {
        const [existing] = await db
          .select()
          .from(aiSettings)
          .where(eq(aiSettings.trainerId, req.trainer!.id))
          .limit(1);
        if (
          !existing ||
          existing.provider !== body.provider ||
          normalizeBaseUrlForCompare(existing.provider, existing.baseUrl) !== normalizedCustomUrl
        ) {
          throw new AppError(400, 'API_KEY_REQUIRED', 'Enter your API key to test the connection.');
        }
        try {
          apiKey = decryptApiKey({
            ciphertext: existing.keyCiphertext,
            iv: existing.keyIv,
            tag: existing.keyTag,
          });
        } catch (err) {
          handleAiError(err);
        }
      }

      try {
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
      } catch (err) {
        handleAiError(err);
      }
    }),
  );

  router.get(
    '/last-topics',
    requireTrainer,
    asyncHandler(async (req, res) => {
      const [latest] = await db
        .select({ topicsDone: tests.topicsDone, topicsNotDone: tests.topicsNotDone })
        .from(tests)
        .where(eq(tests.trainerId, req.trainer!.id))
        .orderBy(desc(tests.updatedAt))
        .limit(1);

      res.json({
        topicsDone: latest?.topicsDone || [],
        topicsNotDone: latest?.topicsNotDone || [],
      });
    }),
  );

  router.post(
    '/generate',
    requireTrainer,
    asyncHandler(async (req, res) => {
      const body = AiGenerateRequestSchema.parse(req.body);
      if (body.mcqCount + body.codingCount < 1) {
        throw new AppError(400, 'NO_QUESTIONS_REQUESTED', 'Request at least 1 MCQ or coding question.');
      }

      const overlaps = findOverlappingTopics(body.topicsDone, body.topicsNotDone);
      if (overlaps.length > 0) {
        throw new AppError(
          400,
          'TOPIC_OVERLAP',
          `These topics appear in both Done and Not done: ${overlaps.join(', ')}.`,
        );
      }

      const [settings] = await db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.trainerId, req.trainer!.id))
        .limit(1);

      if (!settings) {
        throw new AppError(400, 'AI_NOT_CONFIGURED', 'Configure your AI provider and API key in AI Settings first.');
      }

      // Per-trainer hourly rate limit (10 generations/hour; batched continuations share the parent event)
      if (!body.isContinuation) {
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
        const [countRow] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(aiGenerationEvents)
          .where(
            and(
              eq(aiGenerationEvents.trainerId, req.trainer!.id),
              gte(aiGenerationEvents.createdAt, oneHourAgo),
            ),
          );
        if ((countRow?.count ?? 0) >= RATE_LIMIT_MAX_PER_HOUR) {
          throw new AppError(
            429,
            'AI_GENERATION_RATE_LIMIT',
            'You reached the limit of 10 AI generations per hour. Please try again shortly.',
          );
        }

        await db.insert(aiGenerationEvents).values({ trainerId: req.trainer!.id });
      }

      let apiKey: string;
      try {
        apiKey = decryptApiKey({
          ciphertext: settings.keyCiphertext,
          iv: settings.keyIv,
          tag: settings.keyTag,
        });
      } catch (err) {
        handleAiError(err);
      }

      const abortController = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      try {
        const result = await generateQuestionsPipeline({
          title: body.title,
          durationMinutes: body.durationMinutes,
          topicsDone: body.topicsDone,
          topicsNotDone: body.topicsNotDone,
          mcqCount: body.mcqCount,
          codingCount: body.codingCount,
          difficulty: body.difficulty,
          savedInstructions: settings.instructions,
          avoidTitles: body.avoidTitles,
          config: {
            provider: settings.provider,
            baseUrl: settings.baseUrl,
            model: settings.model,
            apiKey,
          },
          client: aiClient,
          gradeFn: grade,
          signal: abortController.signal,
        });
        res.json(result);
      } catch (err) {
        handleAiError(err);
      }
    }),
  );

  router.post(
    '/regenerate-one',
    requireTrainer,
    asyncHandler(async (req, res) => {
      const body = AiRegenerateOneSchema.parse(req.body);
      const overlaps = findOverlappingTopics(body.topicsDone, body.topicsNotDone);
      if (overlaps.length > 0) {
        throw new AppError(
          400,
          'TOPIC_OVERLAP',
          `These topics appear in both Done and Not done: ${overlaps.join(', ')}.`,
        );
      }

      const [settings] = await db
        .select()
        .from(aiSettings)
        .where(eq(aiSettings.trainerId, req.trainer!.id))
        .limit(1);
      if (!settings) {
        throw new AppError(400, 'AI_NOT_CONFIGURED', 'Configure your AI provider and API key in AI Settings first.');
      }

      let apiKey: string;
      try {
        apiKey = decryptApiKey({
          ciphertext: settings.keyCiphertext,
          iv: settings.keyIv,
          tag: settings.keyTag,
        });
      } catch (err) {
        handleAiError(err);
      }

      try {
        const card = await regenerateSingleQuestion({
          type: body.type,
          topicsDone: body.topicsDone,
          topicsNotDone: body.topicsNotDone,
          difficulty: body.difficulty,
          savedInstructions: settings.instructions,
          avoidTitles: body.avoidTitles,
          reason: body.reason,
          failedBlock: body.failedBlock,
          config: {
            provider: settings.provider,
            baseUrl: settings.baseUrl,
            model: settings.model,
            apiKey,
          },
          client: aiClient,
          gradeFn: grade,
        });
        res.json({ card });
      } catch (err) {
        handleAiError(err);
      }
    }),
  );

  return router;
}

export const aiRouter = createAiRouter();
