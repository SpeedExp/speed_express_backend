import pino from 'pino';
import { env } from './env';

export const logger = pino({
  level: env.isTest ? 'silent' : env.isProduction ? 'info' : 'debug',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.otp',
      '*.otpHash',
      '*.token',
      '*.tokenHash',
      '*.secret',
      '*.apiKey',
      '*.MONGODB_URI',
    ],
    censor: '[REDACTED]',
  },
  base: {
    service: 'speed-express-api',
    env: env.APP_ENV,
  },
  transport:
    !env.isProduction && !env.isTest
      ? {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:HH:MM:ss',
            ignore: 'pid,hostname',
          },
        }
      : undefined,
});
