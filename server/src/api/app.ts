import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { requireAuth } from '../auth.js';
import { authRouter } from './routes/auth.js';
import { workspacesRouter } from './routes/workspaces.js';
import { boardsRouter, shareRouter } from './routes/boards.js';
import { objectsRouter } from './routes/objects.js';
import { versionsRouter } from './routes/versions.js';
import { commentsRouter, notificationsRouter } from './routes/comments.js';
import { aiJobsRouter, aiRouter, internalRouter } from './routes/ai.js';
import { evalRouter } from './routes/eval.js';
import { HttpError } from './util.js';
import { loadedRoomCount } from '../docs/docManager.js';
import { redisEnabled } from '../docs/redisBus.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Render (and most PaaS) put one reverse proxy in front: trust its X-Forwarded-For
  // so req.ip is the real client IP, not the proxy's -- the rate limiters key on it.
  app.set('trust proxy', 1);
  app.use(cors());
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req, res) => res.json({
    ok: true, instance: config.instanceId, rooms: loadedRoomCount(), redis: redisEnabled(), ai: config.aiEnabled ? config.anthropicModel : 'heuristic',
  }));
  app.get('/api/config', (_req, res) => res.json({ evalHooks: config.evalHooks, ai: config.aiEnabled, demo: config.seedDemo }));

  if (config.evalHooks) app.use('/api/eval', evalRouter);
  app.use('/api/internal', internalRouter);
  app.use('/api/auth', authRouter);
  app.get('/api/share/:token', (req, res, next) => shareRouter(req, res, next));
  app.use('/api/share', requireAuth, shareRouter);
  app.use('/api/workspaces', requireAuth, workspacesRouter);
  app.use('/api/boards/:boardId/objects', requireAuth, objectsRouter);
  app.use('/api/boards/:boardId/versions', requireAuth, versionsRouter);
  app.use('/api/boards/:boardId/comments', requireAuth, commentsRouter);
  app.use('/api/boards/:boardId/ai', requireAuth, aiRouter);
  app.use('/api/boards', requireAuth, boardsRouter);
  app.use('/api/ai/jobs', requireAuth, aiJobsRouter);
  app.use('/api/notifications', requireAuth, notificationsRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  // Serve the built web client (single-origin deploy) with SPA fallback.
  if (existsSync(config.webDist)) {
    app.use(express.static(config.webDist, { maxAge: '1h', index: false }));
    app.get(/^\/(?!api|sync).*/, (_req, res) => res.sendFile(path.join(config.webDist, 'index.html')));
  }

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON body' });
    console.error(err);
    res.status(500).json({ error: 'internal error' });
  };
  app.use(onError);
  return app;
}
