import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  bigint,
  primaryKey,
} from 'drizzle-orm/pg-core';
import type { SessionSnapshot } from '@codebattle/shared';

export const trainers = pgTable('trainers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tests = pgTable('tests', {
  id: uuid('id').primaryKey().defaultRandom(),
  trainerId: uuid('trainer_id')
    .notNull()
    .references(() => trainers.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description'),
  durationMinutes: integer('duration_minutes'),
  shuffleQuestions: boolean('shuffle_questions').notNull().default(false),
  maxViolations: integer('max_violations').notNull().default(0),
  blockPaste: boolean('block_paste').notNull().default(true),
  topicsDone: text('topics_done').array().notNull().default([]),
  topicsNotDone: text('topics_not_done').array().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const questions = pgTable('questions', {
  id: uuid('id').primaryKey().defaultRandom(),
  testId: uuid('test_id')
    .notNull()
    .references(() => tests.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  type: text('type').$type<'mcq' | 'coding'>().notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  points: integer('points').notNull(),
  config: jsonb('config').$type<Record<string, unknown>>().notNull(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  testId: uuid('test_id')
    .notNull()
    .references(() => tests.id, { onDelete: 'cascade' }),
  joinCode: text('join_code').notNull(),
  status: text('status').$type<'lobby' | 'live' | 'ended'>().notNull().default('lobby'),
  snapshot: jsonb('snapshot').$type<SessionSnapshot>().notNull(),
  allowLateJoin: boolean('allow_late_join').notNull().default(true),
  boardRevealed: boolean('board_revealed').notNull().default(false),
  startedAt: timestamp('started_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const participants = pgTable('participants', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  rollNo: text('roll_no'),
  tokenHash: text('token_hash').notNull(),
  status: text('status')
    .$type<'waiting' | 'active' | 'submitted' | 'locked' | 'removed'>()
    .notNull()
    .default('waiting'),
  violationCount: integer('violation_count').notNull().default(0),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

export const drafts = pgTable(
  'drafts',
  {
    participantId: uuid('participant_id')
      .notNull()
      .references(() => participants.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id').notNull(),
    code: text('code'),
    selected: text('selected').array(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.participantId, table.questionId] })],
);

export const submissions = pgTable('submissions', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id')
    .notNull()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  participantId: uuid('participant_id')
    .notNull()
    .references(() => participants.id, { onDelete: 'cascade' }),
  questionId: uuid('question_id').notNull(),
  source: text('source')
    .$type<'manual' | 'auto_violation' | 'auto_end' | 'auto_finish'>()
    .notNull(),
  code: text('code'),
  selected: text('selected').array(),
  isCorrect: boolean('is_correct').notNull(),
  points: integer('points').notNull().default(0),
  passedCases: integer('passed_cases'),
  totalCases: integer('total_cases'),
  elapsedMs: bigint('elapsed_ms', { mode: 'number' }).notNull(),
  voided: boolean('voided').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const violations = pgTable('violations', {
  id: uuid('id').primaryKey().defaultRandom(),
  participantId: uuid('participant_id')
    .notNull()
    .references(() => participants.id, { onDelete: 'cascade' }),
  type: text('type')
    .$type<'tab_hidden' | 'window_blur' | 'fullscreen_exit' | 'page_leave'>()
    .notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  locked: boolean('locked').notNull().default(false),
  decision: text('decision').$type<'reinstated' | 'kept_locked'>(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
});

export const aiSettings = pgTable('ai_settings', {
  trainerId: uuid('trainer_id')
    .primaryKey()
    .references(() => trainers.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'openai' | 'gemini' | 'groq' | 'custom'>().notNull(),
  baseUrl: text('base_url'),
  model: text('model').notNull(),
  keyCiphertext: text('key_ciphertext').notNull(),
  keyIv: text('key_iv').notNull(),
  keyTag: text('key_tag').notNull(),
  keyLast4: text('key_last4').notNull(),
  instructions: text('instructions').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const aiGenerationEvents = pgTable('ai_generation_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  trainerId: uuid('trainer_id')
    .notNull()
    .references(() => trainers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
