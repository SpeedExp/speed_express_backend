import { Router } from 'express';
import { isDatabaseHealthy } from '../config/database';
import { cacheStore } from '../config/redis';
import { getQueueStatus } from '../queues/queues';
import { env } from '../config/env';
import { sendSuccess } from '../common/response';

export const healthRouter = Router();

healthRouter.get('/live', (_req, res) => {
  sendSuccess(res, { status: 'ok', service: 'speed-express-api', env: env.APP_ENV });
});

healthRouter.get('/ready', (_req, res) => {
  const dbHealthy = isDatabaseHealthy();
  const payload = {
    status: dbHealthy ? 'ready' : 'degraded',
    database: dbHealthy ? 'connected' : 'disconnected',
    cache: cacheStore.getMode(),
    queues: getQueueStatus(),
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  };
  sendSuccess(res, payload, dbHealthy ? 200 : 503);
});
