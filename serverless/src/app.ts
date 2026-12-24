import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { z, ZodError } from 'zod';
import {
  JOIN_CODE_REGEX,
  MAX_IMPORT_FILE_BYTES,
  MIN_SUBMIT_COOLDOWN_MS,
  TIMER_GRACE_MS,
  ImportModeSchema,
  SignupSchema,
  LoginSchema,
  TestSettingsSchema,
  UpdateTestSchema,
  QuestionInputSchema,
  TryCodeSchema,
  JoinSessionSchema,
  DraftSchema,
  SubmitSchema,
  ViolationSchema,
  ExtendSessionSchema,
  ToggleSessionSettingSchema,
  type SessionSnapshot,
  type SnapshotQuestion,
  type LeaderboardRow,
  type McqConfig,
  type CodingConfig,
} from '@codebattle/shared';
import { getPool, checkDbHealth } from './db.js';
import { hashPassword, verifyPassword } from './password.js';
import { grade } from './grader.js';
import {
  generateJoinCode,
  sortQuestionsForParticipant,
  toStudentQuestion,
  gradeMcqSelection,
  buildStudentOverview,
} from './sanitize.js';
import {
  generateTemplateWorkbook,
  parseQuestionWorkbook,
  generateExportCsv,
  generateExportXlsx,
} from './excel.js';
import { generateTxtTemplate, parseTxtTemplate } from './txtTemplate.js';
import { createServerlessAiRouter } from './aiRoutes.js';

const TRAINER_COOKIE = 'cb_trainer';
const PARTICIPANT_COOKIE = 'cb_participant';

const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
const getJwtSecret = () => {
  const s = process.env.JWT_SECRET;
  if (!s) {
    if (IS_PROD) throw new Error('JWT_SECRET environment variable is not set.');
    return 'dev-only-insecure-secret-change-in-production-32chars';
  }
  return s;
};

class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

const hashToken = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');

const cookieOpts = (maxAge: number) => ({
  httpOnly: true,
  secure: IS_PROD,
  sameSite: 'lax' as const,
  maxAge,
  path: '/',
});

interface TrainerInfo {
  id: string;
  name: string;
  email: string;
  createdAt: Date;
}

interface ParticipantInfo {
  id: string;
  sessionId: string;
  name: string;
  rollNo: string | null;
  status: 'waiting' | 'active' | 'submitted' | 'locked' | 'removed';
  violationCount: number;
  joinedAt: Date;
  finishedAt: Date | null;
}

interface AuthedRequest extends Request {
  trainer?: TrainerInfo;
  participant?: ParticipantInfo;
}

const requireTrainer = ah(async (req: AuthedRequest, _res, next) => {
  const raw = req.cookies?.[TRAINER_COOKIE];
  if (!raw) throw new AppError(401, 'UNAUTHORIZED', 'Please log in as a trainer to continue.');
  let decoded: { role?: string; sub?: string };
  try {
    decoded = jwt.verify(raw, getJwtSecret()) as { role?: string; sub?: string };
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Trainer session expired. Please log in again.');
  }
  if (decoded.role !== 'trainer' || !decoded.sub) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid trainer session.');
  }
  const r = await getPool().query(
    'SELECT id, name, email, created_at FROM trainers WHERE id = $1 LIMIT 1',
    [decoded.sub],
  );
  if (!r.rows[0]) throw new AppError(401, 'UNAUTHORIZED', 'Trainer account not found.');
  req.trainer = {
    id: r.rows[0].id,
    name: r.rows[0].name,
    email: r.rows[0].email,
    createdAt: r.rows[0].created_at,
  };
  next();
});

const requireParticipant = ah(async (req: AuthedRequest, _res, next) => {
  const raw = req.cookies?.[PARTICIPANT_COOKIE];
  if (!raw) throw new AppError(401, 'UNAUTHORIZED', 'Join a room first to access the test.');
  let decoded: { role?: string; sub?: string; sessionId?: string; jti?: string };
  try {
    decoded = jwt.verify(raw, getJwtSecret()) as typeof decoded;
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Your room session expired. Please rejoin.');
  }
  if (decoded.role !== 'participant' || !decoded.sub || !decoded.sessionId || !decoded.jti) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid room session.');
  }
  const r = await getPool().query('SELECT * FROM participants WHERE id = $1 LIMIT 1', [decoded.sub]);
  const p = r.rows[0];
  if (!p || p.session_id !== decoded.sessionId) {
    throw new AppError(401, 'UNAUTHORIZED', 'Room entry no longer valid.');
  }
  if (p.token_hash !== hashToken(decoded.jti)) {
    throw new AppError(401, 'SESSION_REPLACED', 'This entry was opened elsewhere or reset.');
  }
  if (p.status === 'removed') {
    throw new AppError(403, 'REMOVED', 'You were removed from this room by the trainer.');
  }
  req.participant = {
    id: p.id,
    sessionId: p.session_id,
    name: p.name,
    rollNo: p.roll_no,
    status: p.status,
    violationCount: Number(p.violation_count),
    joinedAt: p.joined_at,
    finishedAt: p.finished_at,
  };
  next();
});

async function verifySessionOwner(sessionId: string, trainerId: string) {
  const r = await getPool().query(
    `SELECT s.* FROM sessions s JOIN tests t ON t.id = s.test_id WHERE s.id = $1 AND t.trainer_id = $2 LIMIT 1`,
    [sessionId, trainerId],
  );
  if (!r.rows[0]) throw new AppError(404, 'SESSION_NOT_FOUND', 'Room not found.');
  return r.rows[0];
}

async function getLeaderboardRows(sessionId: string): Promise<LeaderboardRow[]> {
  const pool = getPool();
  const lb = await pool.query(
    `SELECT lb.session_id, lb.participant_id, lb.name, lb.roll_no, lb.status,
            lb.score, lb.solved_count, lb.finish_ms, lb.wrong_count, lb.rank,
            p.violation_count
     FROM leaderboard lb
     JOIN participants p ON p.id = lb.participant_id
     WHERE lb.session_id = $1
     ORDER BY lb.rank ASC, lb.score DESC, lb.finish_ms ASC NULLS LAST, lb.wrong_count ASC`,
    [sessionId],
  );
  const first = await pool.query(
    `SELECT DISTINCT ON (s.question_id) s.question_id, s.participant_id
     FROM submissions s
     JOIN participants p ON p.id = s.participant_id
     WHERE s.session_id = $1 AND s.is_correct AND NOT s.voided AND p.status <> 'removed'
     ORDER BY s.question_id, s.elapsed_ms ASC, s.created_at ASC`,
    [sessionId],
  );
  const firstMap = new Map<string, string[]>();
  for (const row of first.rows) {
    const list = firstMap.get(String(row.participant_id)) || [];
    list.push(String(row.question_id));
    firstMap.set(String(row.participant_id), list);
  }
  return lb.rows.map((r) => ({
    sessionId: String(r.session_id),
    participantId: String(r.participant_id),
    name: String(r.name),
    rollNo: r.roll_no ? String(r.roll_no) : null,
    status: r.status,
    score: Number(r.score),
    solvedCount: Number(r.solved_count),
    finishMs: r.finish_ms !== null ? Number(r.finish_ms) : null,
    wrongCount: Number(r.wrong_count),
    rank: Number(r.rank),
    online: true,
    violationCount: Number(r.violation_count),
    firstSolvedQuestionIds: firstMap.get(String(r.participant_id)) || [],
  }));
}

async function gradeAutoSubmissions(
  session: { id: string; snapshot: SessionSnapshot },
  participantId: string,
  source: 'auto_violation' | 'auto_end' | 'auto_finish',
  elapsedMs: number,
  extraDrafts?: Array<{ questionId: string; code?: string | null; selected?: string[] | null }>,
) {
  const pool = getPool();
  const validIds = new Set(session.snapshot.questions.map((q) => q.id));
  if (extraDrafts && extraDrafts.length > 0) {
    for (const d of extraDrafts) {
      if (!validIds.has(d.questionId)) continue;
      await pool.query(
        `INSERT INTO drafts (participant_id, question_id, code, selected, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (participant_id, question_id)
         DO UPDATE SET code = EXCLUDED.code, selected = EXCLUDED.selected, updated_at = now()`,
        [participantId, d.questionId, d.code ?? null, d.selected ?? null],
      );
    }
  }

  const dRes = await pool.query('SELECT * FROM drafts WHERE participant_id = $1', [participantId]);
  const sRes = await pool.query(
    'SELECT question_id, is_correct FROM submissions WHERE participant_id = $1 AND NOT voided',
    [participantId],
  );
  const solvedIds = new Set(sRes.rows.filter((x) => x.is_correct).map((x) => String(x.question_id)));
  const qMap = new Map<string, SnapshotQuestion>(session.snapshot.questions.map((q) => [q.id, q]));
  const mcqSubmitted = new Set(
    sRes.rows.filter((x) => qMap.get(String(x.question_id))?.type === 'mcq').map((x) => String(x.question_id)),
  );

  for (const d of dRes.rows) {
    const q = qMap.get(String(d.question_id));
    if (!q) continue;
    if (q.type === 'mcq') {
      if (mcqSubmitted.has(q.id) || !Array.isArray(d.selected) || d.selected.length === 0) continue;
      const cfg = q.config as McqConfig;
      const ok = gradeMcqSelection(cfg.correct, d.selected);
      await pool.query(
        `INSERT INTO submissions (session_id, participant_id, question_id, source, selected, is_correct, points, passed_cases, total_cases, elapsed_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9)`,
        [session.id, participantId, q.id, source, d.selected, ok, ok ? q.points : 0, ok ? 1 : 0, elapsedMs],
      );
    } else {
      if (solvedIds.has(q.id)) continue;
      const code = String(d.code ?? '');
      const cfg = q.config as CodingConfig;
      if (!code.trim() || code.trim() === cfg.starterCode.trim()) continue;
      const res = await grade({ code, functionName: cfg.functionName, cases: cfg.cases, timeLimitMs: cfg.timeLimitMs });
      await pool.query(
        `INSERT INTO submissions (session_id, participant_id, question_id, source, code, is_correct, points, passed_cases, total_cases, elapsed_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [session.id, participantId, q.id, source, code, res.correct, res.correct ? q.points : 0, res.passed, res.total, elapsedMs],
      );
    }
  }
}

async function endSessionNow(sessionId: string) {
  const pool = getPool();
  const client = await pool.connect();
  const now = new Date();
  let sessionRow: { id: string; snapshot: SessionSnapshot; started_at: Date | null } | null = null;
  let activeIds: string[] = [];

  try {
    await client.query('BEGIN');
    const r = await client.query('SELECT * FROM sessions WHERE id = $1 FOR UPDATE', [sessionId]);
    if (!r.rows[0] || r.rows[0].status === 'ended') {
      await client.query('COMMIT');
      return r.rows[0] || null;
    }
    sessionRow = r.rows[0];
    await client.query(`UPDATE sessions SET status = 'ended', ended_at = $2 WHERE id = $1`, [sessionId, now]);
    const p = await client.query(
      `UPDATE participants
       SET status = CASE WHEN status IN ('active','waiting') THEN 'submitted' ELSE status END,
           finished_at = COALESCE(finished_at, $2)
       WHERE session_id = $1 AND status IN ('active','waiting')
       RETURNING id`,
      [sessionId, now],
    );
    activeIds = p.rows.map((x) => String(x.id));
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  if (sessionRow) {
    const startMs = sessionRow.started_at ? new Date(sessionRow.started_at).getTime() : now.getTime();
    const elapsedMs = Math.max(0, now.getTime() - startMs);
    for (const pid of activeIds) {
      await gradeAutoSubmissions(sessionRow, pid, 'auto_end', elapsedMs).catch(() => {});
    }
  }
  const final = await pool.query('SELECT * FROM sessions WHERE id = $1', [sessionId]);
  return final.rows[0];
}

/** Lazy timer check replacing the persistent setInterval on Vercel Serverless. */
async function sweepIfOverdue(sessionRow: { id: string; status: string; ends_at: Date | null }) {
  if (
    sessionRow.status === 'live' &&
    sessionRow.ends_at &&
    Date.now() > new Date(sessionRow.ends_at).getTime() + TIMER_GRACE_MS
  ) {
    await endSessionNow(sessionRow.id);
    return true;
  }
  return false;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_FILE_BYTES },
  fileFilter: (_req, file, cb) => {
    const lower = file.originalname.toLowerCase();
    const ok =
      lower.endsWith('.xlsx') ||
      lower.endsWith('.txt') ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      file.mimetype === 'text/plain';
    if (!ok) {
      cb(new AppError(400, 'INVALID_FILE_TYPE', 'Only .xlsx Excel or .txt template files are supported.'));
      return;
    }
    cb(null, true);
  },
});

function parseImportMode(raw: unknown) {
  const res = ImportModeSchema.safeParse(String(raw || 'mixed').toLowerCase());
  return res.success ? res.data : 'mixed';
}

async function parseIncomingImport(req: Request) {
  const mode = parseImportMode(req.body?.mode ?? req.query?.mode);
  if (req.file) {
    const lower = req.file.originalname.toLowerCase();
    if (lower.endsWith('.txt') || req.file.mimetype === 'text/plain') {
      return parseTxtTemplate(req.file.buffer.toString('utf8'), { mode, checkReferenceSolutions: true });
    }
    return parseQuestionWorkbook(req.file.buffer, { mode, checkReferenceSolutions: true });
  }
  if (typeof req.body?.text === 'string' && req.body.text.trim().length > 0) {
    return parseTxtTemplate(req.body.text, { mode, checkReferenceSolutions: true });
  }
  throw new AppError(400, 'MISSING_FILE', 'Upload an .xlsx/.txt file or paste template text to import.');
}

const CreateTestSchema = TestSettingsSchema.extend({
  topicsDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  topicsNotDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  questions: z.array(QuestionInputSchema).max(100).optional().default([]),
});

export function createServerlessApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(cors({ origin: true, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '512kb' }));
  app.use(express.text({ type: 'text/plain', limit: '512kb' }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait a few minutes.' } },
  });

  const joinLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 200,
    keyGenerator: (req) => `join:${String(req.params.code || '').toUpperCase()}`,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many students joining at once. Retry in a few seconds.' } },
  });

  /* Health */
  app.get('/api/health', ah(async (_req, res) => {
    try {
      const db = await checkDbHealth();
      res.json({ ok: true, service: 'codebattle-vercel', grader: 'quickjs-wasm', database: db, serverNow: new Date().toISOString() });
    } catch (err) {
      res.status(503).json({ ok: false, service: 'codebattle-vercel', database: { ok: false, error: err instanceof Error ? err.message : 'DB unreachable' } });
    }
  }));

  /* Auth */
  app.post('/api/auth/signup', authLimiter, ah(async (req, res) => {
    const data = SignupSchema.parse(req.body);
    const email = data.email.toLowerCase();
    const pool = getPool();
    const dup = await pool.query('SELECT id FROM trainers WHERE lower(email) = $1 LIMIT 1', [email]);
    if (dup.rows.length > 0) throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    const passwordHash = await hashPassword(data.password);
    const ins = await pool.query(
      'INSERT INTO trainers (name, email, password_hash) VALUES ($1,$2,$3) RETURNING id, name, email, created_at',
      [data.name, email, passwordHash],
    );
    const t = ins.rows[0];
    const token = jwt.sign({ role: 'trainer', sub: t.id }, getJwtSecret(), { expiresIn: '7d' });
    res.cookie(TRAINER_COOKIE, token, cookieOpts(7 * 24 * 60 * 60 * 1000));
    res.status(201).json({ trainer: { id: t.id, name: t.name, email: t.email, createdAt: new Date(t.created_at).toISOString() } });
  }));

  app.post('/api/auth/login', authLimiter, ah(async (req, res) => {
    const data = LoginSchema.parse(req.body);
    const email = data.email.toLowerCase();
    const r = await getPool().query('SELECT * FROM trainers WHERE lower(email) = $1 LIMIT 1', [email]);
    const t = r.rows[0];
    if (!t || !(await verifyPassword(t.password_hash, data.password))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
    }
    const token = jwt.sign({ role: 'trainer', sub: t.id }, getJwtSecret(), { expiresIn: '7d' });
    res.cookie(TRAINER_COOKIE, token, cookieOpts(7 * 24 * 60 * 60 * 1000));
    res.json({ trainer: { id: t.id, name: t.name, email: t.email, createdAt: new Date(t.created_at).toISOString() } });
  }));

  app.post('/api/auth/logout', (_req, res) => {
    res.clearCookie(TRAINER_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireTrainer, (req: AuthedRequest, res) => {
    const t = req.trainer!;
    res.json({ trainer: { id: t.id, name: t.name, email: t.email, createdAt: new Date(t.createdAt).toISOString() } });
  });

  /* Template & Import */
  app.get('/api/template', requireTrainer, ah(async (req, res) => {
    const mode = parseImportMode(req.query.type ?? req.query.mode);
    const format = String(req.query.format || 'xlsx').toLowerCase();
    const suffix = mode === 'mixed' ? 'question' : mode;
    if (format === 'txt') {
      const txt = generateTxtTemplate(mode);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="codebattle-${suffix}-template.txt"`);
      res.send(txt);
      return;
    }
    const buf = await generateTemplateWorkbook(mode);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="codebattle-${suffix}-template.xlsx"`);
    res.send(buf);
  }));

  app.post('/api/tests/import/preview', requireTrainer, upload.single('file'), ah(async (req, res) => {
    const parsed = await parseIncomingImport(req);
    if (!parsed.ok) {
      res.json({
        ok: false,
        errors: parsed.errors,
        verification: parsed.data?.verification || [],
        settings: parsed.data?.settings || null,
        questionCount: parsed.data?.questions?.length || 0,
      });
      return;
    }
    res.json({
      ok: true,
      errors: [],
      verification: parsed.data.verification,
      settings: parsed.data.settings,
      questionCount: parsed.data.questions.length,
    });
  }));

  app.post('/api/tests/import', requireTrainer, upload.single('file'), ah(async (req: AuthedRequest, res) => {
    const parsed = await parseIncomingImport(req);
    if (!parsed.ok) {
      res.status(400).json({
        error: {
          code: 'IMPORT_VALIDATION_FAILED',
          message: `Found ${parsed.errors.length} issue(s) in the template. Fix them and try again.`,
          details: parsed.errors,
        },
        verification: parsed.data?.verification || [],
      });
      return;
    }
    const { settings, questions, verification } = parsed.data;
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const tRes = await client.query(
        `INSERT INTO tests (trainer_id, title, description, duration_minutes, shuffle_questions, max_violations, block_paste)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [req.trainer!.id, settings.title, settings.description ?? null, settings.durationMinutes ?? null, settings.shuffleQuestions, settings.maxViolations, settings.blockPaste],
      );
      const test = tRes.rows[0];
      const qRows = [];
      for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        const qr = await client.query(
          `INSERT INTO questions (test_id, position, type, title, body, points, config)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [test.id, i + 1, q.type, q.title, q.body, q.points, JSON.stringify(q.config)],
        );
        qRows.push(qr.rows[0]);
      }
      await client.query('COMMIT');
      res.status(201).json({
        test: {
          id: test.id,
          title: test.title,
          description: test.description,
          durationMinutes: test.duration_minutes,
          shuffleQuestions: test.shuffle_questions,
          maxViolations: test.max_violations,
          blockPaste: test.block_paste,
        },
        questions: qRows,
        verification,
      });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }));

  app.post('/api/tests/try-code', requireTrainer, ah(async (req, res) => {
    const body = TryCodeSchema.parse(req.body);
    const result = await grade({ code: body.code, functionName: body.functionName, cases: body.cases, timeLimitMs: body.timeLimitMs });
    res.json({ result });
  }));

  /* Tests CRUD */
  app.get('/api/tests', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const pool = getPool();
    const tr = await pool.query('SELECT * FROM tests WHERE trainer_id = $1 ORDER BY updated_at DESC', [req.trainer!.id]);
    const out = await Promise.all(
      tr.rows.map(async (t) => {
        const qs = await pool.query('SELECT type, points FROM questions WHERE test_id = $1', [t.id]);
        const ss = await pool.query('SELECT id, status, join_code, created_at FROM sessions WHERE test_id = $1 ORDER BY created_at DESC LIMIT 3', [t.id]);
        return {
          id: t.id,
          title: t.title,
          description: t.description,
          durationMinutes: t.duration_minutes,
          shuffleQuestions: t.shuffle_questions,
          maxViolations: t.max_violations,
          blockPaste: t.block_paste,
          updatedAt: new Date(t.updated_at).toISOString(),
          questionCount: qs.rows.length,
          mcqCount: qs.rows.filter((q) => q.type === 'mcq').length,
          codingCount: qs.rows.filter((q) => q.type === 'coding').length,
          totalPoints: qs.rows.reduce((a, q) => a + Number(q.points), 0),
          recentSessions: ss.rows.map((s) => ({ id: s.id, status: s.status, joinCode: s.join_code, createdAt: s.created_at })),
        };
      }),
    );
    res.json({ tests: out });
  }));

  app.use('/api/ai', createServerlessAiRouter(requireTrainer));

  app.post('/api/tests', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const body = CreateTestSchema.parse(req.body);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const tr = await client.query(
        `INSERT INTO tests (trainer_id, title, description, duration_minutes, shuffle_questions, max_violations, block_paste, topics_done, topics_not_done)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [
          req.trainer!.id,
          body.title,
          body.description ?? null,
          body.durationMinutes ?? null,
          body.shuffleQuestions,
          body.maxViolations,
          body.blockPaste,
          body.topicsDone,
          body.topicsNotDone,
        ],
      );
      const test = tr.rows[0];
      const qRows = [];
      for (let i = 0; i < body.questions.length; i++) {
        const q = body.questions[i];
        const qr = await client.query(
          `INSERT INTO questions (test_id, position, type, title, body, points, config)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [test.id, i + 1, q.type, q.title, q.body, q.points, JSON.stringify(q.config)],
        );
        qRows.push(qr.rows[0]);
      }
      await client.query('COMMIT');
      res.status(201).json({
        test: {
          id: test.id,
          title: test.title,
          description: test.description,
          durationMinutes: test.duration_minutes,
          shuffleQuestions: test.shuffle_questions,
          maxViolations: test.max_violations,
          blockPaste: test.block_paste,
        },
        questions: qRows,
      });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }));

  app.get('/api/tests/:id', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const pool = getPool();
    const tr = await pool.query('SELECT * FROM tests WHERE id = $1 AND trainer_id = $2 LIMIT 1', [req.params.id, req.trainer!.id]);
    const t = tr.rows[0];
    if (!t) throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    const qr = await pool.query('SELECT * FROM questions WHERE test_id = $1 ORDER BY position ASC', [t.id]);
    res.json({
      test: {
        id: t.id,
        title: t.title,
        description: t.description,
        durationMinutes: t.duration_minutes,
        shuffleQuestions: t.shuffle_questions,
        maxViolations: t.max_violations,
        blockPaste: t.block_paste,
      },
      questions: qr.rows,
    });
  }));

  app.patch('/api/tests/:id', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const body = UpdateTestSchema.parse(req.body);
    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ex = await client.query('SELECT * FROM tests WHERE id = $1 AND trainer_id = $2 LIMIT 1', [req.params.id, req.trainer!.id]);
      const t = ex.rows[0];
      if (!t) throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
      const up = await client.query(
        `UPDATE tests SET title=$2, description=$3, duration_minutes=$4, shuffle_questions=$5, max_violations=$6, block_paste=$7, updated_at=now()
         WHERE id=$1 RETURNING *`,
        [
          t.id,
          body.title ?? t.title,
          body.description !== undefined ? body.description : t.description,
          body.durationMinutes !== undefined ? body.durationMinutes : t.duration_minutes,
          body.shuffleQuestions ?? t.shuffle_questions,
          body.maxViolations ?? t.max_violations,
          body.blockPaste ?? t.block_paste,
        ],
      );
      if (body.questions !== undefined) {
        await client.query('DELETE FROM questions WHERE test_id = $1', [t.id]);
        for (let i = 0; i < body.questions.length; i++) {
          const q = body.questions[i];
          await client.query(
            `INSERT INTO questions (test_id, position, type, title, body, points, config) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [t.id, i + 1, q.type, q.title, q.body, q.points, JSON.stringify(q.config)],
          );
        }
      }
      const qr = await client.query('SELECT * FROM questions WHERE test_id = $1 ORDER BY position ASC', [t.id]);
      await client.query('COMMIT');
      res.json({
        test: {
          id: up.rows[0].id,
          title: up.rows[0].title,
          description: up.rows[0].description,
          durationMinutes: up.rows[0].duration_minutes,
          shuffleQuestions: up.rows[0].shuffle_questions,
          maxViolations: up.rows[0].max_violations,
          blockPaste: up.rows[0].block_paste,
        },
        questions: qr.rows,
      });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }));

  app.post('/api/tests/:id/duplicate', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const ex = await client.query('SELECT * FROM tests WHERE id = $1 AND trainer_id = $2 LIMIT 1', [req.params.id, req.trainer!.id]);
      const t = ex.rows[0];
      if (!t) throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
      const cp = await client.query(
        `INSERT INTO tests (trainer_id, title, description, duration_minutes, shuffle_questions, max_violations, block_paste)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [req.trainer!.id, `${t.title} (Copy)`, t.description, t.duration_minutes, t.shuffle_questions, t.max_violations, t.block_paste],
      );
      const qs = await client.query('SELECT * FROM questions WHERE test_id = $1 ORDER BY position ASC', [t.id]);
      for (const q of qs.rows) {
        await client.query(
          `INSERT INTO questions (test_id, position, type, title, body, points, config) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [cp.rows[0].id, q.position, q.type, q.title, q.body, q.points, JSON.stringify(q.config)],
        );
      }
      await client.query('COMMIT');
      res.status(201).json({ test: cp.rows[0] });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }));

  app.delete('/api/tests/:id', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const del = await getPool().query('DELETE FROM tests WHERE id = $1 AND trainer_id = $2 RETURNING id', [req.params.id, req.trainer!.id]);
    if (del.rows.length === 0) throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    res.json({ ok: true });
  }));

  app.post('/api/tests/:id/sessions', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const pool = getPool();
    const tr = await pool.query('SELECT * FROM tests WHERE id = $1 AND trainer_id = $2 LIMIT 1', [req.params.id, req.trainer!.id]);
    const t = tr.rows[0];
    if (!t) throw new AppError(404, 'TEST_NOT_FOUND', 'Test not found.');
    const qr = await pool.query('SELECT * FROM questions WHERE test_id = $1 ORDER BY position ASC', [t.id]);
    if (qr.rows.length === 0) throw new AppError(400, 'EMPTY_TEST', 'Add at least 1 question before hosting a room.');

    const snapshot: SessionSnapshot = {
      testId: t.id,
      title: t.title,
      description: t.description,
      durationMinutes: t.duration_minutes,
      shuffleQuestions: t.shuffle_questions,
      maxViolations: t.max_violations,
      blockPaste: t.block_paste,
      questions: qr.rows.map((q) => ({
        id: q.id,
        position: q.position,
        type: q.type,
        title: q.title,
        body: q.body,
        points: q.points,
        config: q.config,
      })),
    };

    for (let i = 0; i < 8; i++) {
      const code = generateJoinCode();
      try {
        const s = await pool.query(
          `INSERT INTO sessions (test_id, join_code, status, snapshot, allow_late_join, board_revealed)
           VALUES ($1,$2,'lobby',$3,true,false) RETURNING *`,
          [t.id, code, JSON.stringify(snapshot)],
        );
        res.status(201).json({ session: { ...s.rows[0], joinCode: s.rows[0].join_code } });
        return;
      } catch (err) {
        if ((err as { code?: string }).code !== '23505') throw err;
      }
    }
    throw new AppError(500, 'CODE_GENERATION_FAILED', 'Could not generate a unique room code.');
  }));

  /* Sessions (trainer) */
  app.get('/api/sessions', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const pool = getPool();
    const r = await pool.query(
      `SELECT s.*, (SELECT COUNT(*)::int FROM participants p WHERE p.session_id = s.id AND p.status <> 'removed') AS p_count
       FROM sessions s JOIN tests t ON t.id = s.test_id
       WHERE t.trainer_id = $1 ORDER BY s.created_at DESC LIMIT 50`,
      [req.trainer!.id],
    );
    res.json({
      sessions: r.rows.map((s) => ({
        id: s.id,
        testId: s.test_id,
        title: s.snapshot.title,
        joinCode: s.join_code,
        status: s.status,
        questionCount: s.snapshot.questions.length,
        durationMinutes: s.snapshot.durationMinutes,
        allowLateJoin: s.allow_late_join,
        boardRevealed: s.board_revealed,
        participantCount: Number(s.p_count),
        startedAt: s.started_at ? new Date(s.started_at).toISOString() : null,
        endsAt: s.ends_at ? new Date(s.ends_at).toISOString() : null,
        endedAt: s.ended_at ? new Date(s.ended_at).toISOString() : null,
        createdAt: new Date(s.created_at).toISOString(),
      })),
    });
  }));

  app.get('/api/sessions/:id', requireTrainer, ah(async (req: AuthedRequest, res) => {
    let session = await verifySessionOwner(String(req.params.id), req.trainer!.id);
    if (await sweepIfOverdue(session)) {
      session = await verifySessionOwner(String(req.params.id), req.trainer!.id);
    }
    const pool = getPool();
    const pRows = await pool.query(
      `SELECT id, name, roll_no, status, violation_count, joined_at, finished_at
       FROM participants WHERE session_id = $1 AND status <> 'removed' ORDER BY joined_at ASC`,
      [session.id],
    );
    const active = pRows.rows.map((p) => ({
      id: p.id,
      name: p.name,
      rollNo: p.roll_no,
      status: p.status,
      violationCount: Number(p.violation_count),
      joinedAt: new Date(p.joined_at).toISOString(),
      finishedAt: p.finished_at ? new Date(p.finished_at).toISOString() : null,
      online: true,
    }));
    const vRows = active.length
      ? await pool.query(
          `SELECT v.*, p.name AS p_name FROM violations v JOIN participants p ON p.id = v.participant_id
           WHERE p.session_id = $1 ORDER BY v.occurred_at DESC LIMIT 200`,
          [session.id],
        )
      : { rows: [] };
    const leaderboard = await getLeaderboardRows(session.id);

    res.json({
      session: {
        id: session.id,
        testId: session.test_id,
        joinCode: session.join_code,
        status: session.status,
        snapshot: session.snapshot,
        allowLateJoin: session.allow_late_join,
        boardRevealed: session.board_revealed,
        startedAt: session.started_at ? new Date(session.started_at).toISOString() : null,
        endsAt: session.ends_at ? new Date(session.ends_at).toISOString() : null,
        endedAt: session.ended_at ? new Date(session.ended_at).toISOString() : null,
        createdAt: new Date(session.created_at).toISOString(),
      },
      participants: active,
      violations: vRows.rows.map((v) => ({
        id: v.id,
        participantId: v.participant_id,
        participantName: v.p_name,
        type: v.type,
        occurredAt: new Date(v.occurred_at).toISOString(),
        locked: v.locked,
        decision: v.decision,
        decidedAt: v.decided_at ? new Date(v.decided_at).toISOString() : null,
      })),
      leaderboard,
      serverNow: new Date().toISOString(),
    });
  }));

  app.get('/api/sessions/:id/leaderboard', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const session = await verifySessionOwner(String(req.params.id), req.trainer!.id);
    await sweepIfOverdue(session);
    const rows = await getLeaderboardRows(session.id);
    res.json({ rows, serverNow: new Date().toISOString() });
  }));

  app.patch('/api/sessions/:id/settings', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const session = await verifySessionOwner(String(req.params.id), req.trainer!.id);
    const body = ToggleSessionSettingSchema.parse(req.body);
    const up = await getPool().query(
      'UPDATE sessions SET allow_late_join = $2, board_revealed = $3 WHERE id = $1 RETURNING *',
      [session.id, body.allowLateJoin ?? session.allow_late_join, body.boardRevealed ?? session.board_revealed],
    );
    res.json({ session: up.rows[0] });
  }));

  app.post('/api/sessions/:id/start', requireTrainer, ah(async (req: AuthedRequest, res) => {
    await verifySessionOwner(String(req.params.id), req.trainer!.id);
    const client = await getPool().connect();
    const now = new Date();
    try {
      await client.query('BEGIN');
      const r = await client.query('SELECT * FROM sessions WHERE id = $1 FOR UPDATE', [req.params.id]);
      const s = r.rows[0];
      if (!s || s.status !== 'lobby') throw new AppError(400, 'INVALID_STATE', 'Room has already started or ended.');
      const cnt = await client.query(`SELECT COUNT(*)::int AS c FROM participants WHERE session_id = $1 AND status <> 'removed'`, [s.id]);
      if (Number(cnt.rows[0].c) === 0) throw new AppError(400, 'NO_PARTICIPANTS', 'Wait for at least one student to join.');
      const dur = s.snapshot?.durationMinutes as number | null;
      const endsAt = dur && dur > 0 ? new Date(now.getTime() + dur * 60 * 1000) : null;
      await client.query(`UPDATE sessions SET status='live', started_at=$2, ends_at=$3 WHERE id=$1`, [s.id, now, endsAt]);
      await client.query(`UPDATE participants SET status='active' WHERE session_id=$1 AND status='waiting'`, [s.id]);
      await client.query('COMMIT');
      const final = await getPool().query('SELECT * FROM sessions WHERE id = $1', [s.id]);
      res.json({ session: { ...final.rows[0], startedAt: now.toISOString(), endsAt: endsAt?.toISOString() ?? null }, serverNow: now.toISOString() });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }));

  app.post('/api/sessions/:id/extend', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const session = await verifySessionOwner(String(req.params.id), req.trainer!.id);
    const { minutes } = ExtendSessionSchema.parse(req.body);
    if (session.status !== 'live' || !session.ends_at) throw new AppError(400, 'NO_TIMER', 'Only live timed rooms can be extended.');
    const next = new Date(new Date(session.ends_at).getTime() + minutes * 60 * 1000);
    await getPool().query('UPDATE sessions SET ends_at = $2 WHERE id = $1', [session.id, next]);
    res.json({ endsAt: next.toISOString(), serverNow: new Date().toISOString() });
  }));

  app.post('/api/sessions/:id/end', requireTrainer, ah(async (req: AuthedRequest, res) => {
    await verifySessionOwner(String(req.params.id), req.trainer!.id);
    const updated = await endSessionNow(String(req.params.id));
    res.json({ session: updated });
  }));

  app.post('/api/sessions/:id/participants/:pid/remove', requireTrainer, ah(async (req: AuthedRequest, res) => {
    await verifySessionOwner(String(req.params.id), req.trainer!.id);
    const up = await getPool().query(
      `UPDATE participants SET status='removed' WHERE id=$1 AND session_id=$2 RETURNING id`,
      [req.params.pid, req.params.id],
    );
    if (up.rows.length === 0) throw new AppError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
    res.json({ ok: true });
  }));

  app.post('/api/sessions/:id/participants/:pid/reinstate', requireTrainer, ah(async (req: AuthedRequest, res) => {
    await verifySessionOwner(String(req.params.id), req.trainer!.id);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const s = await client.query('SELECT status FROM sessions WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!s.rows[0] || s.rows[0].status !== 'live') throw new AppError(400, 'SESSION_NOT_LIVE', 'Cannot reinstate after session ended.');
      const p = await client.query('SELECT * FROM participants WHERE id=$1 AND session_id=$2 FOR UPDATE', [req.params.pid, req.params.id]);
      if (!p.rows[0]) throw new AppError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
      if (p.rows[0].status !== 'locked') throw new AppError(400, 'NOT_LOCKED', 'Student is not locked.');
      await client.query(`UPDATE submissions SET voided = true WHERE participant_id=$1 AND source='auto_violation' AND NOT voided`, [req.params.pid]);
      await client.query(`UPDATE participants SET status='active', violation_count=0, finished_at=NULL WHERE id=$1`, [req.params.pid]);
      await client.query(`UPDATE violations SET decision='reinstated', decided_at=now() WHERE participant_id=$1 AND decision IS NULL`, [req.params.pid]);
      await client.query('COMMIT');
      res.json({ ok: true });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }));

  app.post('/api/sessions/:id/participants/:pid/keep-locked', requireTrainer, ah(async (req: AuthedRequest, res) => {
    await verifySessionOwner(String(req.params.id), req.trainer!.id);
    await getPool().query(`UPDATE violations SET decision='kept_locked', decided_at=now() WHERE participant_id=$1`, [req.params.pid]);
    res.json({ ok: true });
  }));

  app.get('/api/sessions/:id/export', requireTrainer, ah(async (req: AuthedRequest, res) => {
    const session = await verifySessionOwner(String(req.params.id), req.trainer!.id);
    const rows = await getLeaderboardRows(session.id);
    const exp = rows.map((r) => ({
      rank: r.rank,
      name: r.name,
      rollNo: r.rollNo,
      status: r.status,
      score: r.score,
      solvedCount: r.solvedCount,
      finishMs: r.finishMs,
      wrongCount: r.wrongCount,
      violationCount: r.violationCount ?? 0,
    }));
    const safe = String(session.snapshot.title || 'results').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'results';
    if (String(req.query.format || 'xlsx').toLowerCase() === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="codebattle-${safe}.csv"`);
      res.send(generateExportCsv(exp));
      return;
    }
    const buf = await generateExportXlsx(session.snapshot.title, exp);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="codebattle-${safe}.xlsx"`);
    res.send(buf);
  }));

  app.delete('/api/sessions/:id', requireTrainer, ah(async (req: AuthedRequest, res) => {
    await verifySessionOwner(String(req.params.id), req.trainer!.id);
    await getPool().query('DELETE FROM sessions WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  }));

  /* Public Join & Student Play */
  app.get('/api/join/:code', ah(async (req, res) => {
    const code = String(req.params.code || '').toUpperCase().trim();
    if (!JOIN_CODE_REGEX.test(code)) throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
    const pool = getPool();
    const r = await pool.query(`SELECT * FROM sessions WHERE join_code=$1 AND status <> 'ended' LIMIT 1`, [code]);
    if (!r.rows[0]) {
      const ended = await pool.query('SELECT id FROM sessions WHERE join_code=$1 LIMIT 1', [code]);
      if (ended.rows[0]) throw new AppError(410, 'ROOM_ENDED', 'This test session has already ended.');
      throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
    }
    const s = r.rows[0];
    if (s.status === 'live' && !s.allow_late_join) throw new AppError(403, 'LATE_JOIN_DISABLED', 'Late joining is turned off for this room.');
    res.json({
      room: {
        code: s.join_code,
        title: s.snapshot.title,
        description: s.snapshot.description,
        status: s.status,
        durationMinutes: s.snapshot.durationMinutes,
        questionCount: s.snapshot.questions.length,
        maxViolations: s.snapshot.maxViolations,
        blockPaste: s.snapshot.blockPaste,
      },
    });
  }));

  app.post('/api/join/:code', joinLimiter, ah(async (req, res) => {
    const code = String(req.params.code || '').toUpperCase().trim();
    if (!JOIN_CODE_REGEX.test(code)) throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
    const data = JoinSessionSchema.parse(req.body);
    const pool = getPool();
    const r = await pool.query(`SELECT * FROM sessions WHERE join_code=$1 AND status <> 'ended' LIMIT 1`, [code]);
    const s = r.rows[0];
    if (!s) throw new AppError(404, 'ROOM_NOT_FOUND', "That code isn't open. Check it with your trainer.");
    if (s.status === 'live' && !s.allow_late_join) throw new AppError(403, 'LATE_JOIN_DISABLED', 'Late joining is turned off for this room.');

    const dup = await pool.query(
      `SELECT id FROM participants WHERE session_id=$1 AND status <> 'removed' AND lower(name)=lower($2) LIMIT 1`,
      [s.id, data.name],
    );
    if (dup.rows.length > 0) throw new AppError(409, 'NAME_TAKEN', 'That name is already taken in this room.');

    const jti = crypto.randomBytes(24).toString('hex');
    const ins = await pool.query(
      `INSERT INTO participants (session_id, name, roll_no, token_hash, status) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [s.id, data.name, data.rollNo, hashToken(jti), s.status === 'live' ? 'active' : 'waiting'],
    );
    const p = ins.rows[0];
    const token = jwt.sign({ role: 'participant', sub: p.id, sessionId: s.id, jti }, getJwtSecret(), { expiresIn: '24h' });
    res.cookie(PARTICIPANT_COOKIE, token, cookieOpts(24 * 60 * 60 * 1000));
    res.status(201).json({
      participant: { id: p.id, name: p.name, rollNo: p.roll_no, status: p.status, sessionId: s.id },
      session: { id: s.id, joinCode: s.join_code, status: s.status, title: s.snapshot.title, maxViolations: s.snapshot.maxViolations, blockPaste: s.snapshot.blockPaste },
    });
  }));

  app.get('/api/play/state', requireParticipant, ah(async (req: AuthedRequest, res) => {
    const p = req.participant!;
    const pool = getPool();
    let sr = await pool.query('SELECT * FROM sessions WHERE id=$1 LIMIT 1', [p.sessionId]);
    let s = sr.rows[0];
    if (!s) throw new AppError(404, 'SESSION_NOT_FOUND', 'Room no longer exists.');
    if (await sweepIfOverdue(s)) {
      sr = await pool.query('SELECT * FROM sessions WHERE id=$1 LIMIT 1', [p.sessionId]);
      s = sr.rows[0];
    }
    const snap = s.snapshot as SessionSnapshot;
    const isEnded = s.status === 'ended';
    const cnt = await pool.query(`SELECT COUNT(*)::int AS c FROM participants WHERE session_id=$1 AND status <> 'removed'`, [s.id]);
    const showQ = s.status === 'live' || isEnded;
    const orderedRaw = showQ ? sortQuestionsForParticipant(snap.questions, p.id, snap.shuffleQuestions) : [];
    const questions = orderedRaw.map(toStudentQuestion);
    const dRes = await pool.query('SELECT question_id, code, selected, updated_at FROM drafts WHERE participant_id=$1', [p.id]);
    const sRes = await pool.query('SELECT * FROM submissions WHERE participant_id=$1 AND NOT voided ORDER BY created_at DESC', [p.id]);

    const qType = new Map(snap.questions.map((q) => [q.id, q.type]));
    const questionStatus: Record<string, any> = {};
    for (const sub of sRes.rows) {
      const qid = String(sub.question_id);
      const cur = questionStatus[qid] || { attempts: 0, solved: false, locked: false, passedCases: null, totalCases: null, points: null, lastSubmittedAt: null };
      cur.attempts += 1;
      if (!cur.lastSubmittedAt) {
        cur.lastSubmittedAt = new Date(sub.created_at).toISOString();
        cur.passedCases = sub.passed_cases;
        cur.totalCases = sub.total_cases;
      }
      if (qType.get(qid) === 'mcq') {
        cur.locked = true;
        if (isEnded) {
          if (sub.is_correct) cur.solved = true;
          cur.points = sub.points;
        }
      } else if (sub.is_correct) {
        cur.solved = true;
        cur.points = sub.points;
      }
      questionStatus[qid] = cur;
    }

    // Re-read participant status in case sweepIfOverdue changed it
    const pr = await pool.query('SELECT status, violation_count FROM participants WHERE id=$1', [p.id]);
    const currentViolationCount = Number(pr.rows[0]?.violation_count ?? p.violationCount);

    const showBoard = s.board_revealed || isEnded;
    let leaderboard: LeaderboardRow[] | null = null;
    let myRank: number | null = null;
    let myScore = 0;
    let overview = null;

    if (showBoard || s.status === 'live') {
      const rows = await getLeaderboardRows(s.id);
      const me = rows.find((x) => x.participantId === p.id);
      if (me) {
        myScore = me.score;
        if (showBoard) myRank = me.rank;
      }
      if (showBoard) {
        leaderboard = rows.map((x) => ({ ...x, rollNo: null, violationCount: undefined }));
      }
      if (isEnded) {
        overview = buildStudentOverview({
          orderedQuestions: orderedRaw,
          submissionsDesc: sRes.rows.map((sub) => ({
            questionId: String(sub.question_id),
            source: sub.source,
            code: sub.code,
            selected: sub.selected,
            isCorrect: Boolean(sub.is_correct),
            points: Number(sub.points),
            passedCases: sub.passed_cases !== null ? Number(sub.passed_cases) : null,
            totalCases: sub.total_cases !== null ? Number(sub.total_cases) : null,
            elapsedMs: Number(sub.elapsed_ms),
          })),
          rank: myRank,
          totalParticipants: rows.length,
          violationCount: currentViolationCount,
        });
      }
    }

    res.json({
      participant: {
        id: p.id,
        name: p.name,
        rollNo: p.rollNo,
        status: pr.rows[0]?.status ?? p.status,
        violationCount: currentViolationCount,
      },
      session: {
        id: s.id,
        joinCode: s.join_code,
        status: s.status,
        title: snap.title,
        description: snap.description,
        durationMinutes: snap.durationMinutes,
        maxViolations: snap.maxViolations,
        blockPaste: snap.blockPaste,
        boardRevealed: s.board_revealed,
        startedAt: s.started_at ? new Date(s.started_at).toISOString() : null,
        endsAt: s.ends_at ? new Date(s.ends_at).toISOString() : null,
        endedAt: s.ended_at ? new Date(s.ended_at).toISOString() : null,
        lobbyCount: Number(cnt.rows[0].c),
      },
      questions,
      drafts: dRes.rows.map((d) => ({ questionId: d.question_id, code: d.code, selected: d.selected, updatedAt: new Date(d.updated_at).toISOString() })),
      questionStatus,
      leaderboard,
      myRank,
      myScore,
      overview,
      serverNow: new Date().toISOString(),
    });
  }));

  app.put('/api/play/drafts/:qid', requireParticipant, ah(async (req: AuthedRequest, res) => {
    const p = req.participant!;
    const data = DraftSchema.parse(req.body);
    const pool = getPool();
    const sr = await pool.query('SELECT status, snapshot FROM sessions WHERE id=$1', [p.sessionId]);
    if (!sr.rows[0] || sr.rows[0].status !== 'live') throw new AppError(400, 'SESSION_NOT_LIVE', 'Cannot save draft outside a live test.');
    if (p.status !== 'active') throw new AppError(403, 'NOT_ACTIVE', 'You cannot edit answers right now.');
    if (!(sr.rows[0].snapshot as SessionSnapshot).questions.some((q) => q.id === req.params.qid)) {
      throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
    }
    const now = new Date();
    await pool.query(
      `INSERT INTO drafts (participant_id, question_id, code, selected, updated_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (participant_id, question_id) DO UPDATE SET code=EXCLUDED.code, selected=EXCLUDED.selected, updated_at=EXCLUDED.updated_at`,
      [p.id, req.params.qid, data.code ?? null, data.selected ?? null, now],
    );
    res.json({ ok: true, savedAt: now.toISOString() });
  }));

  app.post('/api/play/submit/:qid', requireParticipant, ah(async (req: AuthedRequest, res) => {
    const arrivalMs = Date.now();
    const p = req.participant!;
    const qid = String(req.params.qid);
    const body = SubmitSchema.parse(req.body);
    const pool = getPool();
    const client = await pool.connect();
    let sRow: any;
    let question: SnapshotQuestion | undefined;
    let elapsedMs = 0;

    try {
      await client.query('BEGIN');
      const pRes = await client.query('SELECT status FROM participants WHERE id=$1 FOR UPDATE', [p.id]);
      if (!pRes.rows[0] || pRes.rows[0].status !== 'active') {
        throw new AppError(403, pRes.rows[0]?.status === 'locked' ? 'LOCKED' : 'NOT_ACTIVE', 'You cannot submit right now.');
      }
      const sr = await client.query('SELECT * FROM sessions WHERE id=$1', [p.sessionId]);
      sRow = sr.rows[0];
      if (!sRow || sRow.status !== 'live') throw new AppError(400, 'ROOM_ENDED', 'Session is not live.');
      if (sRow.ends_at && arrivalMs > new Date(sRow.ends_at).getTime() + TIMER_GRACE_MS) {
        throw new AppError(400, 'TIME_UP', 'Time is up for this test.');
      }
      question = (sRow.snapshot as SessionSnapshot).questions.find((q) => q.id === qid);
      if (!question) throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found.');
      elapsedMs = Math.max(0, arrivalMs - (sRow.started_at ? new Date(sRow.started_at).getTime() : arrivalMs));

      if (question.type === 'mcq') {
        const already = await client.query(`SELECT id FROM submissions WHERE participant_id=$1 AND question_id=$2 AND NOT voided LIMIT 1`, [p.id, qid]);
        if (already.rows.length > 0) throw new AppError(409, 'MCQ_LOCKED', 'MCQ answer is already submitted and locked.');
        const selected = body.selected || [];
        if (selected.length === 0) throw new AppError(400, 'EMPTY_SELECTION', 'Pick at least one option.');
        const ok = gradeMcqSelection((question.config as McqConfig).correct, selected);
        await client.query(
          `INSERT INTO drafts (participant_id, question_id, selected, updated_at) VALUES ($1,$2,$3,now())
           ON CONFLICT (participant_id, question_id) DO UPDATE SET selected=EXCLUDED.selected, updated_at=now()`,
          [p.id, qid, selected],
        );
        await client.query(
          `INSERT INTO submissions (session_id, participant_id, question_id, source, selected, is_correct, points, passed_cases, total_cases, elapsed_ms)
           VALUES ($1,$2,$3,'manual',$4,$5,$6,$7,1,$8)`,
          [sRow.id, p.id, qid, selected, ok, ok ? question.points : 0, ok ? 1 : 0, elapsedMs],
        );
        await client.query('COMMIT');
        res.json({ type: 'mcq', locked: true, message: 'Answer saved and locked. Result will be shown after the session ends.' });
        return;
      }

      const last = await client.query(
        `SELECT created_at FROM submissions WHERE participant_id=$1 AND question_id=$2 AND source='manual' AND NOT voided ORDER BY created_at DESC LIMIT 1`,
        [p.id, qid],
      );
      if (last.rows[0] && arrivalMs - new Date(last.rows[0].created_at).getTime() < MIN_SUBMIT_COOLDOWN_MS) {
        const wait = Math.ceil((MIN_SUBMIT_COOLDOWN_MS - (arrivalMs - new Date(last.rows[0].created_at).getTime())) / 1000);
        throw new AppError(429, 'SUBMIT_COOLDOWN', `Please wait ${wait}s before submitting again.`);
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    const code = body.code ?? '';
    if (!code.trim()) throw new AppError(400, 'EMPTY_CODE', 'Write some code before submitting.');
    const cfg = question!.config as CodingConfig;
    await pool.query(
      `INSERT INTO drafts (participant_id, question_id, code, updated_at) VALUES ($1,$2,$3,now())
       ON CONFLICT (participant_id, question_id) DO UPDATE SET code=EXCLUDED.code, updated_at=now()`,
      [p.id, qid, code],
    );

    const g = await grade({ code, functionName: cfg.functionName, cases: cfg.cases, timeLimitMs: cfg.timeLimitMs });

    const rec = await pool.connect();
    try {
      await rec.query('BEGIN');
      const pCheck = await rec.query('SELECT status FROM participants WHERE id=$1 FOR UPDATE', [p.id]);
      if (!pCheck.rows[0] || pCheck.rows[0].status !== 'active') throw new AppError(403, 'LOCKED', 'Your test was locked while grading.');
      await rec.query(
        `INSERT INTO submissions (session_id, participant_id, question_id, source, code, is_correct, points, passed_cases, total_cases, elapsed_ms)
         VALUES ($1,$2,$3,'manual',$4,$5,$6,$7,$8,$9)`,
        [sRow.id, p.id, qid, code, g.correct, g.correct ? question!.points : 0, g.passed, g.total, elapsedMs],
      );
      await rec.query('COMMIT');
    } catch (e) {
      await rec.query('ROLLBACK');
      throw e;
    } finally {
      rec.release();
    }

    res.json({
      type: 'coding',
      passed: g.passed,
      total: g.total,
      correct: g.correct,
      points: g.correct ? question!.points : 0,
      results: g.results.map((r, i) => ({
        index: i + 1,
        hidden: r.hidden,
        pass: r.pass,
        error: r.hidden ? (r.ok ? undefined : r.pass ? undefined : r.error) : r.error,
        value: r.hidden ? undefined : r.value,
      })),
    });
  }));

  app.post('/api/play/finish', requireParticipant, ah(async (req: AuthedRequest, res) => {
    const arrivalMs = Date.now();
    const p = req.participant!;
    const client = await getPool().connect();
    let sRow: any;
    try {
      await client.query('BEGIN');
      const pRes = await client.query('SELECT status FROM participants WHERE id=$1 FOR UPDATE', [p.id]);
      if (!pRes.rows[0] || pRes.rows[0].status !== 'active') throw new AppError(400, 'NOT_ACTIVE', 'Your test is already finished or locked.');
      const sr = await client.query('SELECT * FROM sessions WHERE id=$1', [p.sessionId]);
      sRow = sr.rows[0];
      if (!sRow || sRow.status !== 'live') throw new AppError(400, 'ROOM_ENDED', 'Session is not live.');
      await client.query(`UPDATE participants SET status='submitted', finished_at=now() WHERE id=$1`, [p.id]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    const elapsedMs = Math.max(0, arrivalMs - (sRow.started_at ? new Date(sRow.started_at).getTime() : arrivalMs));
    await gradeAutoSubmissions(sRow, p.id, 'auto_finish', elapsedMs);
    res.json({ ok: true, status: 'submitted' });
  }));

  app.post('/api/play/violation', requireParticipant, ah(async (req: AuthedRequest, res) => {
    const arrivalMs = Date.now();
    const p = req.participant!;
    const rawBody = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const data = ViolationSchema.parse(rawBody);
    const client = await getPool().connect();
    let sRow: any;
    let locked = false;
    let newCount = 0;

    try {
      await client.query('BEGIN');
      const sr = await client.query('SELECT * FROM sessions WHERE id=$1', [p.sessionId]);
      sRow = sr.rows[0];
      if (!sRow || sRow.status !== 'live') {
        await client.query('COMMIT');
        res.json({ ok: true, ignored: true });
        return;
      }
      const pRes = await client.query('SELECT * FROM participants WHERE id=$1 FOR UPDATE', [p.id]);
      if (!pRes.rows[0] || pRes.rows[0].status !== 'active') {
        await client.query('COMMIT');
        res.json({ ok: true, locked: pRes.rows[0]?.status === 'locked', ignored: true });
        return;
      }
      newCount = Number(pRes.rows[0].violation_count) + 1;
      locked = newCount > Number(sRow.snapshot.maxViolations ?? 0);
      await client.query(`INSERT INTO violations (participant_id, type, locked) VALUES ($1,$2,$3)`, [p.id, data.type, locked]);
      await client.query(
        `UPDATE participants SET violation_count=$2, status=CASE WHEN $3 THEN 'locked' ELSE status END, finished_at=CASE WHEN $3 THEN now() ELSE finished_at END WHERE id=$1`,
        [p.id, newCount, locked],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    if (locked && sRow) {
      const elapsedMs = Math.max(0, arrivalMs - (sRow.started_at ? new Date(sRow.started_at).getTime() : arrivalMs));
      await gradeAutoSubmissions(sRow, p.id, 'auto_violation', elapsedMs, data.drafts);
    }
    res.json({ ok: true, violationCount: newCount, maxViolations: sRow?.snapshot.maxViolations ?? 0, locked });
  }));

  /* Error handler */
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: err.issues[0]?.message || 'Invalid request data' } });
      return;
    }
    if ((err as { code?: string })?.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'File exceeds the 2 MB limit.' } });
      return;
    }
    console.error('Serverless error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' } });
  });

  return app;
}

export default createServerlessApp();
