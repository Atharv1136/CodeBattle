-- Code Battle schema for Neon (PostgreSQL). Source of truth for Drizzle models.
CREATE TABLE IF NOT EXISTS trainers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS trainers_email_uq ON trainers (lower(email));

CREATE TABLE IF NOT EXISTS tests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trainer_id        uuid NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
  title             text NOT NULL,
  description       text,
  duration_minutes  int CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 600),
  shuffle_questions boolean NOT NULL DEFAULT false,
  max_violations    int NOT NULL DEFAULT 0 CHECK (max_violations BETWEEN 0 AND 5),
  block_paste       boolean NOT NULL DEFAULT true,
  topics_done       text[] NOT NULL DEFAULT '{}',
  topics_not_done   text[] NOT NULL DEFAULT '{}',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tests ADD COLUMN IF NOT EXISTS topics_done text[] NOT NULL DEFAULT '{}';
ALTER TABLE tests ADD COLUMN IF NOT EXISTS topics_not_done text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS tests_trainer_idx ON tests (trainer_id);

CREATE TABLE IF NOT EXISTS questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id       uuid NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  position      int  NOT NULL,
  type          text NOT NULL CHECK (type IN ('mcq','coding')),
  title         text NOT NULL,
  body          text NOT NULL,
  points        int  NOT NULL CHECK (points > 0),
  -- mcq: {"code":str|null,"options":[{"key":"A","text":..}],"correct":["B"]}
  -- coding: {"functionName":..,"starterCode":..,"timeLimitMs":1000,"referenceSolution":str|null,
  --          "cases":[{"args":[..],"expected":..,"hidden":bool}]}
  config        jsonb NOT NULL,
  UNIQUE (test_id, position)
);

CREATE TABLE IF NOT EXISTS sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id     uuid NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  join_code   text NOT NULL,
  status      text NOT NULL DEFAULT 'lobby' CHECK (status IN ('lobby','live','ended')),
  snapshot    jsonb NOT NULL,           -- frozen copy of test settings + questions
  allow_late_join boolean NOT NULL DEFAULT true,
  board_revealed  boolean NOT NULL DEFAULT false,
  started_at  timestamptz,
  ends_at     timestamptz,              -- NULL = no timer
  ended_at    timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- A code is unique only while its session is open.
CREATE UNIQUE INDEX IF NOT EXISTS sessions_open_code_uq ON sessions (join_code) WHERE status <> 'ended';
CREATE INDEX IF NOT EXISTS sessions_test_idx ON sessions (test_id);

CREATE TABLE IF NOT EXISTS participants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 40),
  roll_no         text,
  token_hash      text NOT NULL,
  status          text NOT NULL DEFAULT 'waiting'
                  CHECK (status IN ('waiting','active','submitted','locked','removed')),
  violation_count int NOT NULL DEFAULT 0,
  joined_at       timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS participants_name_uq ON participants (session_id, lower(name)) WHERE status <> 'removed';

CREATE TABLE IF NOT EXISTS drafts (
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id    uuid NOT NULL,          -- id inside sessions.snapshot
  code           text,
  selected       text[],
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (participant_id, question_id)
);

CREATE TABLE IF NOT EXISTS submissions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id     uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id    uuid NOT NULL,
  source         text NOT NULL CHECK (source IN ('manual','auto_violation','auto_end','auto_finish')),
  code           text,
  selected       text[],
  is_correct     boolean NOT NULL,
  points         int NOT NULL DEFAULT 0,
  passed_cases   int,
  total_cases    int,
  elapsed_ms     bigint NOT NULL,        -- server time since session start
  voided         boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS submissions_board_idx ON submissions (session_id, participant_id, question_id) WHERE NOT voided;

CREATE TABLE IF NOT EXISTS violations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  type           text NOT NULL CHECK (type IN ('tab_hidden','window_blur','fullscreen_exit','page_leave')),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  locked         boolean NOT NULL DEFAULT false,
  decision       text CHECK (decision IN ('reinstated','kept_locked')),
  decided_at     timestamptz
);
CREATE INDEX IF NOT EXISTS violations_participant_idx ON violations (participant_id);

-- Rank: more points, then earlier last solve, then fewer wrong tries, then earlier join.
CREATE OR REPLACE VIEW leaderboard AS
WITH solved AS (            -- first correct submission per question
  SELECT DISTINCT ON (participant_id, question_id)
         participant_id, question_id, points, elapsed_ms
  FROM submissions WHERE is_correct AND NOT voided
  ORDER BY participant_id, question_id, elapsed_ms
),
totals AS (
  SELECT participant_id, SUM(points)::int AS score, COUNT(*)::int AS solved_count,
         MAX(elapsed_ms) AS finish_ms
  FROM solved GROUP BY participant_id
),
wrong AS (                  -- wrong manual tries made before the question was solved
  SELECT s.participant_id, COUNT(*)::int AS wrong_count
  FROM submissions s
  LEFT JOIN solved v USING (participant_id, question_id)
  WHERE NOT s.is_correct AND NOT s.voided AND s.source = 'manual'
    AND (v.elapsed_ms IS NULL OR s.elapsed_ms < v.elapsed_ms)
  GROUP BY s.participant_id
)
SELECT p.session_id, p.id AS participant_id, p.name, p.roll_no, p.status,
       COALESCE(t.score,0) AS score, COALESCE(t.solved_count,0) AS solved_count,
       t.finish_ms, COALESCE(w.wrong_count,0) AS wrong_count,
       RANK() OVER (PARTITION BY p.session_id ORDER BY
         COALESCE(t.score,0) DESC, t.finish_ms ASC NULLS LAST,
         COALESCE(w.wrong_count,0) ASC, p.joined_at ASC)::int AS rank
FROM participants p
LEFT JOIN totals t ON t.participant_id = p.id
LEFT JOIN wrong  w ON w.participant_id = p.id
WHERE p.status <> 'removed';

-- Per-trainer encrypted AI provider settings (BYOK: OpenAI, Gemini, Groq, Custom)
CREATE TABLE IF NOT EXISTS ai_settings (
  trainer_id     uuid PRIMARY KEY REFERENCES trainers(id) ON DELETE CASCADE,
  provider       text NOT NULL CHECK (provider IN ('openai','gemini','groq','custom')),
  base_url       text,
  model          text NOT NULL,
  key_ciphertext text NOT NULL,
  key_iv         text NOT NULL,
  key_tag        text NOT NULL,
  key_last4      text NOT NULL,
  instructions   text NOT NULL DEFAULT '',
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Serverless-safe hourly rate limit log for AI generations (10 per trainer per hour)
CREATE TABLE IF NOT EXISTS ai_generation_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trainer_id uuid NOT NULL REFERENCES trainers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_generation_events_trainer_idx ON ai_generation_events (trainer_id, created_at DESC);
