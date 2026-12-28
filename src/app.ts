import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { env } from './config/env';
import { requestContext } from './middleware/requestContext';
import { csrfOriginCheck } from './middleware/security';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { rateLimit } from './middleware/rateLimit';
import { apiRouter } from './routes';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/+$/, '');
        const isLocalDev =
          !env.isProduction &&
          (normalized.startsWith('http://localhost:') || normalized.startsWith('http://127.0.0.1:'));
        if (env.allowedOrigins.includes(normalized) || isLocalDev) {
          return callback(null, true);
        }
        return callback(new Error(`CORS origin not allowed: ${origin}`));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'Idempotency-Key', 'X-SX-Signature'],
    }),
  );

  app.use(compression());
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  app.use(requestContext);
  app.use(
    rateLimit({
      keyPrefix: 'global',
      maxRequests: 300,
      windowSeconds: 60,
    }),
  );
  app.use(csrfOriginCheck);

  app.get('/', (_req, res) => {
    res.json({
      service: 'Speed Express API',
      version: '1.0.0',
      docs: '/api/v1/health/ready',
    });
  });

  app.use('/api/v1', apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
