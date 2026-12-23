import { Router } from 'express';
import { checkDbHealth } from '../db/index.js';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  try {
    const dbStatus = await checkDbHealth();
    res.json({
      ok: true,
      service: 'codebattle',
      database: dbStatus,
      serverNow: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      service: 'codebattle',
      database: { ok: false, error: err instanceof Error ? err.message : 'DB unreachable' },
    });
  }
});
