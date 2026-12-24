import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { REPO_ROOT, getAllowedOrigins } from './config.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { testsRouter } from './routes/tests.js';
import { aiRouter } from './routes/ai.js';
import { createSessionsRouter } from './routes/sessions.js';
import { createPlayRouter } from './routes/play.js';
import { csrfOriginCheck } from './middleware/auth.js';
import { errorHandler } from './middleware/error.js';
import type { SocketHub } from './sockets/index.js';

export function createApp(hub: SocketHub) {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = getAllowedOrigins();

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          workerSrc: ["'self'", 'blob:'],
          connectSrc: ["'self'", 'ws:', 'wss:', ...allowedOrigins],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin.replace(/\/+$/, ''))) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
    }),
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '512kb' }));
  app.use(express.text({ type: 'text/plain', limit: '512kb' }));
  app.use('/api', csrfOriginCheck);

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api', testsRouter);
  app.use('/api/sessions', createSessionsRouter(hub));
  app.use('/api', createPlayRouter(hub));

  // Serve built React SPA when deployed as a single Docker service
  const clientDist = path.join(REPO_ROOT, 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api\/|\/socket\.io\/).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
