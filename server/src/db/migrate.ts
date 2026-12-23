import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT } from '../config.js';
import { pool, closeDb } from './index.js';

async function migrate() {
  const schemaPath = path.join(REPO_ROOT, 'db', 'schema.sql');
  const sql = await fs.readFile(schemaPath, 'utf8');
  console.log(`Applying schema from ${schemaPath}...`);
  await pool.query(sql);
  console.log('Schema applied successfully.');
}

migrate()
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
