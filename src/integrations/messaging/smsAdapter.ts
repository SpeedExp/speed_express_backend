import { logger } from '../../config/logger';
import { env } from '../../config/env';

export interface SmsMessage {
  to: string;
  body: string;
}

export interface SmsAdapter {
  send(message: SmsMessage): Promise<{ messageId: string; provider: string }>;
}

class ConsoleSmsAdapter implements SmsAdapter {
  async send(message: SmsMessage) {
    logger.info(
      { provider: 'console', to: message.to },
      'SMS queued (console dev adapter)',
    );
    return { messageId: `dev-sms-${Date.now()}`, provider: 'console' };
  }
}

export const smsAdapter: SmsAdapter = new ConsoleSmsAdapter();

export function isDevSmsAdapter(): boolean {
  return env.SMS_PROVIDER === 'console';
}
