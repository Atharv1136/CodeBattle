import pg from 'pg';

const { Pool } = pg;

// Reuse pool across warm serverless invocations on Vercel.
declare global {
  // eslint-disable-next-line no-var
  var __cbPgPool: pg.Pool | undefined;
}

export function getPool(): pg.Pool {
  if (globalThis.__cbPgPool) return globalThis.__cbPgPool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is not set.');
  }
  const useSsl = connectionString.includes('sslmode=') || connectionString.includes('neon.tech');
  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 10000,
    ssl: useSsl ? { rejectUnauthorized: true } : undefined,
  });
  globalThis.__cbPgPool = pool;
  return pool;
}

export async function checkDbHealth(): Promise<{ ok: boolean; latencyMs: number }> {
  const start = Date.now();
  await getPool().query('SELECT 1');
  return { ok: true, latencyMs: Date.now() - start };
}
