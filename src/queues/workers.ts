import { Worker } from 'bullmq';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { emailAdapter, type EmailMessage } from '../integrations/messaging/emailAdapter';
import { smsAdapter, type SmsMessage } from '../integrations/messaging/smsAdapter';
import type { NotificationJobPayload } from './queues';

/**
 * Standalone BullMQ Worker process.
 * Run with: npm run worker:start (requires REDIS_ENABLED=true and running Redis).
 */
async function startWorkers() {
  if (!env.REDIS_ENABLED) {
    logger.warn('REDIS_ENABLED is false. Workers require Redis to process background jobs.');
    return;
  }

  const connection = { url: env.REDIS_URL };

  const emailWorker = new Worker<EmailMessage>(
    'sx-email',
    async (job) => {
      await emailAdapter.send(job.data);
      logger.info({ jobId: job.id, to: job.data.to }, 'Email job processed');
    },
    { connection, concurrency: 5 },
  );

  const smsWorker = new Worker<SmsMessage>(
    'sx-sms',
    async (job) => {
      await smsAdapter.send(job.data);
      logger.info({ jobId: job.id, to: job.data.to }, 'SMS job processed');
    },
    { connection, concurrency: 10 },
  );

  const notificationWorker = new Worker<NotificationJobPayload>(
    'sx-notifications',
    async (job) => {
      logger.info({ jobId: job.id, type: job.data.type }, 'Notification job processed');
    },
    { connection, concurrency: 10 },
  );

  const shutdown = async () => {
    logger.info('Shutting down BullMQ workers...');
    await Promise.all([emailWorker.close(), smsWorker.close(), notificationWorker.close()]);
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  logger.info('Speed Express BullMQ workers started');
}

startWorkers().catch((err) => {
  logger.error({ err }, 'Worker startup failed');
  process.exit(1);
});
