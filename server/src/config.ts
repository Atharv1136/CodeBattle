import dotenv from 'dotenv';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(SERVER_ROOT, '..');

// Load .env.local first (written by `neon deploy`), then .env, without overriding existing process.env vars.
dotenv.config({ path: path.join(REPO_ROOT, '.env.local') });
dotenv.config({ path: path.join(REPO_ROOT, '.env') });

const defaultLocalDb = 'postgresql://codebattle:codebattle@127.0.0.1:5432/codebattle';

export const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  IS_PROD: process.env.NODE_ENV === 'production',
  PORT: Number(process.env.PORT || 3001),
  DATABASE_URL: process.env.DATABASE_URL || defaultLocalDb,
  DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || defaultLocalDb,
  JWT_SECRET: process.env.JWT_SECRET || 'dev-only-insecure-secret-change-in-production-32chars',
  APP_URL: (process.env.APP_URL || 'http://localhost:5173').replace(/\/+$/, ''),
  CORS_ORIGINS: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
  GRADER_CONCURRENCY: Math.max(
    1,
    Math.min(4, Number(process.env.GRADER_CONCURRENCY || os.cpus().length || 2)),
  ),
  AI_KEY_SECRET: process.env.AI_KEY_SECRET || '',
};

export function getAllowedOrigins(): string[] {
  const origins = new Set<string>([
    env.APP_URL,
    ...env.CORS_ORIGINS,
  ]);
  if (!env.IS_PROD) {
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
    origins.add(`http://localhost:${env.PORT}`);
    origins.add(`http://127.0.0.1:${env.PORT}`);
  }
  return Array.from(origins);
}
