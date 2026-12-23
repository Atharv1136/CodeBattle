<p align="center">
  <img src="client/public/logo.jpg" alt="Code Battle logo" width="120" />
</p>

# Code Battle

**Live JavaScript test platform** with real-time leaderboard, Excel question import, QR room join, tab-switch focus lock, and isolated server-side grading (`isolated-vm`).

## Architecture

- **`client/`** — React 18, Vite, TypeScript, Tailwind CSS, CodeMirror 6, TanStack Query, Framer Motion, Socket.IO client, self-hosted Space Grotesk / Inter / JetBrains Mono fonts.
- **`server/`** — Node 22, Express, Socket.IO, Drizzle ORM + Neon PostgreSQL (`pg`), `argon2id` + httpOnly JWT cookies, `exceljs`, and `isolated-vm` running in a separate child process with stripped environment variables (`--no-node-snapshot`).
- **`shared/`** — Shared Zod validation schemas, TypeScript DTOs, constants, and Socket.IO event names.
- **`db/schema.sql`** — Source-of-truth PostgreSQL schema and `leaderboard` view for Neon.

## Quick start (local)

1. Copy `.env.example` to `.env` and set your `DATABASE_URL` (Neon pooled connection string with `?sslmode=require`) and a strong `JWT_SECRET`.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Apply the schema to PostgreSQL / Neon:
   ```bash
   npm run db:migrate
   ```
4. Start both server and client:
   ```bash
   npm run dev
   ```
   - Client: `http://localhost:5173`
   - Server health check: `http://localhost:3001/api/health`

## Commands

- `npm run dev` — start Express/Socket.IO server and Vite client together
- `npm run build` — compile `shared/`, `server/`, and `client/`
- `npm run typecheck` — TypeScript check across all workspaces
- `npm run lint` — ESLint across all source files
- `npm test` — run Vitest suite (isolated-vm sandbox tests, Excel import validation, allow-list leak tests)
- `npm run db:migrate` — apply `db/schema.sql` idempotently

## Deployment

### Recommended: Full-stack Docker (Railway / Render / Fly / VPS)
Because Code Battle uses persistent **Socket.IO** rooms and native **`isolated-vm`** grading in a child process, the backend must run as a long-running Node 22 container:

```bash
docker build -t codebattle .
docker run -p 3001:3001 \
  -e DATABASE_URL="postgresql://...neon.tech/neondb?sslmode=require" \
  -e JWT_SECRET="your-32-char-random-secret" \
  -e APP_URL="https://your-domain.com" \
  codebattle
```

### Frontend on Vercel (split deployment)
A `vercel.json` is included to deploy the `client/` SPA to Vercel. Set:
- `VITE_API_URL` = your running backend container URL (e.g. `https://api.codebattle.app`)
- On the backend container, set `CORS_ORIGINS` = your Vercel URL (e.g. `https://codebattle.vercel.app`)

## Honest limits
A website cannot block tab switching — it detects tab hides, window blurs (> 1.5s), fullscreen exits, and page leaves, auto-submits drafts, and notifies the trainer who can reinstate a student with drafts intact. See `/help` inside the app for the full list.
