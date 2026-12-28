import { Queue } from 'bullmq';
import { cacheStore } from '../config/redis';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { emailAdapter, type EmailMessage } from '../integrations/messaging/emailAdapter';
import { smsAdapter, type SmsMessage } from '../integrations/messaging/smsAdapter';

export interface OtpJobPayload {
  channel: 'email' | 'sms';
  to: string;
  subject?: string;
  body: string;
}

export interface NotificationJobPayload {
  type: 'shipment_booked' | 'shipment_delivered' | 'ndr_alert' | 'wallet_recharged';
  to: string;
  subject: string;
  body: string;
}

let emailQueue: Queue<EmailMessage> | null = null;
let smsQueue: Queue<SmsMessage> | null = null;
let notificationQueue: Queue<NotificationJobPayload> | null = null;

function getConnection() {
  return { url: env.REDIS_URL };
}

export function initQueues(): void {
  if (!env.REDIS_ENABLED || !cacheStore.isRedisReady()) {
    logger.info('BullMQ queues operating in inline async mode (Redis not active)');
    return;
  }

  try {
    const connection = getConnection();
    emailQueue = new Queue<EmailMessage>('sx-email', {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
      },
    });
    smsQueue = new Queue<SmsMessage>('sx-sms', {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1500 },
        removeOnComplete: 500,
        removeOnFail: 1000,
      },
    });
    notificationQueue = new Queue<NotificationJobPayload>('sx-notifications', {
      connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 500,
        removeOnFail: 1000,
      },
    });
    logger.info('BullMQ queues initialized (sx-email, sx-sms, sx-notifications)');
  } catch (err) {
    logger.warn({ err }, 'Failed to initialize BullMQ queues; using inline mode');
  }
}

export async function enqueueEmail(message: EmailMessage): Promise<void> {
  if (emailQueue) {
    try {
      await emailQueue.add('send-email', message);
      return;
    } catch (err) {
      logger.warn({ err }, 'BullMQ email enqueue failed; falling back to inline send');
    }
  }
  await emailAdapter.send(message);
}

export async function enqueueSms(message: SmsMessage): Promise<void> {
  if (smsQueue) {
    try {
      await smsQueue.add('send-sms', message);
      return;
    } catch (err) {
      logger.warn({ err }, 'BullMQ sms enqueue failed; falling back to inline send');
    }
  }
  await smsAdapter.send(message);
}

export async function enqueueNotification(payload: NotificationJobPayload): Promise<void> {
  if (notificationQueue) {
    try {
      await notificationQueue.add('send-notification', payload);
      return;
    } catch (err) {
      logger.warn({ err }, 'BullMQ notification enqueue failed; falling back to inline');
    }
  }
  logger.info({ type: payload.type, to: payload.to }, 'Notification dispatched (inline)');
}

export async function closeQueues(): Promise<void> {
  await Promise.allSettled([
    emailQueue?.close(),
    smsQueue?.close(),
    notificationQueue?.close(),
  ]);
  emailQueue = null;
  smsQueue = null;
  notificationQueue = null;
}

export function getQueueStatus(): { mode: 'bullmq-redis' | 'inline-async'; queues: string[] } {
  return {
    mode: emailQueue ? 'bullmq-redis' : 'inline-async',
    queues: ['sx-email', 'sx-sms', 'sx-notifications'],
  };
}
