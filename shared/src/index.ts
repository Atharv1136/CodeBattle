import { z } from 'zod';

export const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const JOIN_CODE_REGEX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
export const JS_IDENTIFIER_REGEX = /^[A-Za-z_$][\w$]*$/;

export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_QUESTIONS_PER_TEST = 100;
export const MIN_SUBMIT_COOLDOWN_MS = 5000;
export const MAX_CODE_LENGTH = 20000;
export const TIMER_GRACE_MS = 3000;

export const SocketEvents = {
  LOBBY_UPDATE: 'lobby:update',
  SESSION_STARTED: 'session:started',
  SESSION_TIME: 'session:time',
  SESSION_ENDED: 'session:ended',
  BOARD_UPDATE: 'board:update',
  VIOLATION_NEW: 'violation:new',
  PLAYER_LOCKED: 'player:locked',
  PLAYER_REINSTATED: 'player:reinstated',
  PLAYER_REMOVED: 'player:removed',
  PRESENCE_UPDATE: 'presence:update',
  BOARD_REVEALED: 'board:revealed',
} as const;

export const SessionStatusSchema = z.enum(['lobby', 'live', 'ended']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const ParticipantStatusSchema = z.enum(['waiting', 'active', 'submitted', 'locked', 'removed']);
export type ParticipantStatus = z.infer<typeof ParticipantStatusSchema>;

export const ViolationTypeSchema = z.enum(['tab_hidden', 'window_blur', 'fullscreen_exit', 'page_leave']);
export type ViolationType = z.infer<typeof ViolationTypeSchema>;

export const SubmissionSourceSchema = z.enum(['manual', 'auto_violation', 'auto_end', 'auto_finish']);
export type SubmissionSource = z.infer<typeof SubmissionSourceSchema>;

export const McqOptionSchema = z.object({
  key: z.enum(['A', 'B', 'C', 'D']),
  text: z.string().trim().min(1).max(1000),
});
export type McqOption = z.infer<typeof McqOptionSchema>;

export const McqConfigSchema = z.object({
  code: z.string().max(10000).nullable().default(null),
  options: z.array(McqOptionSchema).min(2).max(4),
  correct: z.array(z.enum(['A', 'B', 'C', 'D'])).min(1),
});
export type McqConfig = z.infer<typeof McqConfigSchema>;

export const TestCaseSchema = z.object({
  args: z.array(z.unknown()),
  expected: z.unknown(),
  hidden: z.boolean(),
});
export type TestCase = z.infer<typeof TestCaseSchema>;

export const CodingConfigSchema = z.object({
  functionName: z.string().trim().regex(JS_IDENTIFIER_REGEX, 'Must be a valid JavaScript identifier'),
  starterCode: z.string().min(1).max(MAX_CODE_LENGTH),
  timeLimitMs: z.number().int().min(100).max(5000).default(1000),
  referenceSolution: z.string().max(MAX_CODE_LENGTH).nullable().default(null),
  cases: z.array(TestCaseSchema).min(1),
});
export type CodingConfig = z.infer<typeof CodingConfigSchema>;

export const SignupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().email('Enter a valid email address').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const LoginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').max(160),
  password: z.string().min(1, 'Password is required').max(128),
});

export const TestSettingsSchema = z.object({
  title: z.string().trim().min(2, 'Title must be at least 2 characters').max(160),
  description: z.string().trim().max(2000).nullable().optional(),
  durationMinutes: z.number().int().min(1).max(600).nullable().optional(),
  shuffleQuestions: z.boolean().default(false),
  maxViolations: z.number().int().min(0).max(5).default(0),
  blockPaste: z.boolean().default(true),
});
export type TestSettings = z.infer<typeof TestSettingsSchema>;

export const QuestionInputSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string().uuid().optional(),
    type: z.literal('mcq'),
    title: z.string().trim().min(1, 'Title is required').max(200),
    body: z.string().trim().min(1, 'Question prompt is required').max(5000),
    points: z.number().int().positive('Points must be a positive integer').max(10000),
    config: McqConfigSchema,
  }),
  z.object({
    id: z.string().uuid().optional(),
    type: z.literal('coding'),
    title: z.string().trim().min(1, 'Title is required').max(200),
    body: z.string().trim().min(1, 'Problem statement is required').max(10000),
    points: z.number().int().positive('Points must be a positive integer').max(10000),
    config: CodingConfigSchema,
  }),
]);
export type QuestionInput = z.infer<typeof QuestionInputSchema>;

export const UpdateTestSchema = TestSettingsSchema.partial().extend({
  questions: z.array(QuestionInputSchema).max(MAX_QUESTIONS_PER_TEST).optional(),
});

export const JoinSessionSchema = z.object({
  name: z.string().trim().min(2, 'Name must be 2–40 characters').max(40, 'Name must be 2–40 characters'),
  rollNo: z.string().trim().max(40).optional().transform((v) => (v && v.length > 0 ? v : null)),
});

export const DraftSchema = z.object({
  code: z.string().max(MAX_CODE_LENGTH).nullable().optional(),
  selected: z.array(z.enum(['A', 'B', 'C', 'D'])).max(4).nullable().optional(),
});

export const SubmitSchema = z.object({
  code: z.string().max(MAX_CODE_LENGTH).optional(),
  selected: z.array(z.enum(['A', 'B', 'C', 'D'])).max(4).optional(),
});

export const ViolationSchema = z.object({
  type: ViolationTypeSchema,
  drafts: z
    .array(
      z.object({
        questionId: z.string().uuid(),
        code: z.string().max(MAX_CODE_LENGTH).nullable().optional(),
        selected: z.array(z.enum(['A', 'B', 'C', 'D'])).max(4).nullable().optional(),
      }),
    )
    .max(MAX_QUESTIONS_PER_TEST)
    .optional(),
});

export const ExtendSessionSchema = z.object({
  minutes: z.number().int().min(1).max(120),
});

export const ToggleSessionSettingSchema = z.object({
  allowLateJoin: z.boolean().optional(),
  boardRevealed: z.boolean().optional(),
});

export const TryCodeSchema = z.object({
  code: z.string().min(1).max(MAX_CODE_LENGTH),
  functionName: z.string().trim().regex(JS_IDENTIFIER_REGEX),
  timeLimitMs: z.number().int().min(100).max(5000).default(1000),
  cases: z.array(TestCaseSchema).min(1).max(50),
});

export interface TrainerDTO {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface SnapshotQuestion {
  id: string;
  position: number;
  type: 'mcq' | 'coding';
  title: string;
  body: string;
  points: number;
  config: McqConfig | CodingConfig;
}

export interface SessionSnapshot {
  testId: string;
  title: string;
  description: string | null;
  durationMinutes: number | null;
  shuffleQuestions: boolean;
  maxViolations: number;
  blockPaste: boolean;
  questions: SnapshotQuestion[];
}

export interface StudentVisibleCase {
  args: unknown[];
  expected: unknown;
}

export interface StudentQuestion {
  id: string;
  position: number;
  type: 'mcq' | 'coding';
  title: string;
  body: string;
  points: number;
  // Allow-listed fields ONLY — never correct options, hidden cases, or referenceSolution.
  code?: string | null;
  options?: McqOption[];
  multiSelect?: boolean;
  functionName?: string;
  starterCode?: string;
  timeLimitMs?: number;
  visibleCases?: StudentVisibleCase[];
  hiddenCaseCount?: number;
}

export interface LeaderboardRow {
  sessionId: string;
  participantId: string;
  name: string;
  rollNo: string | null;
  status: ParticipantStatus;
  score: number;
  solvedCount: number;
  finishMs: number | null;
  wrongCount: number;
  rank: number;
  online?: boolean;
  violationCount?: number;
  firstSolvedQuestionIds?: string[];
}

export const ImportModeSchema = z.enum(['mixed', 'mcq', 'coding']);
export type ImportMode = z.infer<typeof ImportModeSchema>;

export const ImportFormatSchema = z.enum(['txt', 'xlsx']);
export type ImportFormat = z.infer<typeof ImportFormatSchema>;

export interface ImportError {
  sheet: string;
  row: number;
  column: string;
  message: string;
}

export interface ImportCaseCheck {
  index: number;
  hidden: boolean;
  args: unknown[];
  expected: unknown;
  actual?: unknown;
  pass: boolean;
  ok: boolean;
  error?: string;
}

export interface ImportQuestionVerification {
  questionIndex: number;
  id?: string;
  type: 'mcq' | 'coding';
  title: string;
  points: number;
  // For MCQ:
  writtenAnswer?: string[];
  options?: McqOption[];
  // For Coding:
  functionName?: string;
  hasReferenceSolution?: boolean;
  passed?: number;
  total?: number;
  correct?: boolean;
  cases?: ImportCaseCheck[];
}

export interface GradeCaseResult {
  hidden: boolean;
  pass: boolean;
  ok: boolean;
  value?: unknown;
  error?: string;
}

export interface GradeResult {
  passed: number;
  total: number;
  correct: boolean;
  results: GradeCaseResult[];
}

export interface StudentQuestionOverview {
  questionId: string;
  index: number;
  type: 'mcq' | 'coding';
  title: string;
  maxPoints: number;
  pointsEarned: number;
  status: 'correct' | 'incorrect' | 'skipped';
  attempts: number;
  source?: SubmissionSource | null;
  elapsedMs?: number | null;
  // MCQ details (only sent after session ends)
  selected?: string[];
  correctOptions?: string[];
  options?: McqOption[];
  // Coding details (only sent after session ends)
  passedCases?: number | null;
  totalCases?: number | null;
  submittedCode?: string | null;
}

export interface StudentResultOverview {
  totalObtained: number;
  totalPossible: number;
  percentage: number;
  rank: number | null;
  totalParticipants: number;
  solvedCount: number;
  totalQuestions: number;
  attemptedCount: number;
  wrongAttempts: number;
  totalAttempts: number;
  finishTimeMs: number | null;
  violationCount: number;
  breakdown: StudentQuestionOverview[];
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

// ── AI Question Generator ─────────────────────────────────────────────

export const AiProviderSchema = z.enum(['openai', 'gemini', 'groq', 'custom']);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const AI_PROVIDER_BASE_URLS: Record<Exclude<AiProvider, 'custom'>, string> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  groq: 'https://api.groq.com/openai/v1',
};

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  groq: 'Groq',
  custom: 'Custom (OpenAI-compatible)',
};

export const AiDifficultySchema = z.enum(['easy', 'medium', 'hard', 'mixed']);
export type AiDifficulty = z.infer<typeof AiDifficultySchema>;

export const AiSettingsPublicSchema = z.object({
  configured: z.boolean(),
  provider: AiProviderSchema.optional(),
  baseUrl: z.string().nullable().optional(),
  model: z.string().optional(),
  keyLast4: z.string().optional(),
  instructions: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type AiSettingsPublic = z.infer<typeof AiSettingsPublicSchema>;

export const SaveAiSettingsSchema = z.object({
  provider: AiProviderSchema,
  baseUrl: z.string().trim().max(500).optional().nullable(),
  model: z.string().trim().min(1, 'Model is required').max(200),
  apiKey: z.string().trim().max(500).optional(),
  instructions: z.string().max(3000, 'Instructions must be 3000 characters or fewer').default(''),
});
export type SaveAiSettingsInput = z.infer<typeof SaveAiSettingsSchema>;

export const AiModelsRequestSchema = z.object({
  provider: AiProviderSchema,
  baseUrl: z.string().trim().max(500).optional().nullable(),
  apiKey: z.string().trim().max(500).optional(),
});

export const AiTestConnectionSchema = z.object({
  provider: AiProviderSchema,
  baseUrl: z.string().trim().max(500).optional().nullable(),
  model: z.string().trim().min(1, 'Model is required').max(200),
  apiKey: z.string().trim().max(500).optional(),
});

export const AiGenerateRequestSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  durationMinutes: z.number().int().min(1).max(600).nullable().optional(),
  topicsDone: z.array(z.string().trim().min(1).max(80)).min(1, 'Enter at least one topic done').max(50),
  topicsNotDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  mcqCount: z.number().int().min(0).max(20).default(5),
  codingCount: z.number().int().min(0).max(10).default(3),
  difficulty: AiDifficultySchema.default('mixed'),
  avoidTitles: z.array(z.string().trim().max(160)).max(100).optional().default([]),
  isContinuation: z.boolean().optional().default(false),
});
export type AiGenerateRequest = z.infer<typeof AiGenerateRequestSchema>;

export const AiRegenerateOneSchema = z.object({
  type: z.enum(['mcq', 'coding']),
  topicsDone: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
  topicsNotDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  difficulty: AiDifficultySchema.default('mixed'),
  avoidTitles: z.array(z.string().trim().max(160)).max(100).optional().default([]),
  reason: z.string().max(1000).optional(),
  failedBlock: z.string().max(10000).optional(),
});

export type AiCardStatus = 'verified' | 'check_answer' | 'needs_review';

export interface AiGeneratedCard {
  id: string;
  question: QuestionInput;
  status: AiCardStatus;
  reasons: string[];
  confirmed?: boolean;
  syllabusConcept?: string;
  blindAnswer?: string;
  verification?: ImportQuestionVerification;
  rawBlock?: string;
}

export interface AiGenerateResponse {
  title: string;
  durationMinutes: number | null;
  topicsDone: string[];
  topicsNotDone: string[];
  difficulty: AiDifficulty;
  requestedCount: number;
  readyCount: number;
  droppedCount: number;
  cards: AiGeneratedCard[];
  warnings: string[];
}

export const AiSaveTestSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(120),
  description: z.string().trim().max(1000).optional().nullable(),
  durationMinutes: z.number().int().min(1).max(600).nullable().optional(),
  shuffleQuestions: z.boolean().optional().default(false),
  maxViolations: z.number().int().min(0).max(5).optional().default(0),
  blockPaste: z.boolean().optional().default(true),
  topicsDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  topicsNotDone: z.array(z.string().trim().min(1).max(80)).max(50).optional().default([]),
  questions: z.array(QuestionInputSchema).min(1, 'Add at least one question').max(100),
});

export function normalizeTopic(topic: string): string {
  return topic.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function findOverlappingTopics(done: string[], notDone: string[]): string[] {
  const doneSet = new Set(done.map(normalizeTopic).filter(Boolean));
  const overlaps: string[] = [];
  const seen = new Set<string>();
  for (const t of notDone) {
    const n = normalizeTopic(t);
    if (n && doneSet.has(n) && !seen.has(n)) {
      seen.add(n);
      overlaps.push(t.trim());
    }
  }
  return overlaps;
}

