import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { env, REPO_ROOT } from '../config.js';

const { Client } = pg;

async function migrate() {
  // Neon best practice: use the direct (non-pooled) connection string for schema migrations.
  const connectionString = env.DATABASE_URL_UNPOOLED;
  const isPooled = connectionString.includes('-pooler.');
  const useSsl = connectionString.includes('sslmode=require') || connectionString.includes('neon.tech');
  const host = new URL(connectionString).host;

  console.log(`Connecting for migration to ${host} (${isPooled ? 'pooled' : 'direct/unpooled'})...`);
  const client = new Client({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: true } : undefined,
    connectionTimeoutMillis: 15000,
  });

  await client.connect();
  try {
    const schemaPath = path.join(REPO_ROOT, 'db', 'schema.sql');
    const sql = await fs.readFile(schemaPath, 'utf8');
    console.log(`Applying schema from ${schemaPath}...`);
    await client.query(sql);
    console.log('Schema applied successfully.');
  } finally {
    await client.end();
  }
}

migrate().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
