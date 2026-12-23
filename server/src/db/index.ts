import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { env } from '../config.js';
import * as schema from './schema.js';

const { Pool } = pg;

const useSsl = env.DATABASE_URL.includes('sslmode=require') || env.DATABASE_URL.includes('neon.tech');

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 15,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ssl: useSsl ? { rejectUnauthorized: false } : undefined,
});

export const db = drizzle(pool, { schema });

export async function checkDbHealth(): Promise<{ ok: boolean; latencyMs: number }> {
  const start = Date.now();
  await pool.query('SELECT 1');
  return { ok: true, latencyMs: Date.now() - start };
}

export async function warmDb(): Promise<void> {
  try {
    await pool.query('SELECT 1');
  } catch {
    // Non-fatal warm-up ping for Neon cold starts.
  }
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
