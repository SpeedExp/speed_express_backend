import { logger } from '../../config/logger';
import { env } from '../../config/env';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailAdapter {
  send(message: EmailMessage): Promise<{ messageId: string; provider: string }>;
}

class ConsoleEmailAdapter implements EmailAdapter {
  async send(message: EmailMessage) {
    logger.info(
      { provider: 'console', to: message.to, subject: message.subject },
      'Email queued (console dev adapter)',
    );
    return { messageId: `dev-email-${Date.now()}`, provider: 'console' };
  }
}

export const emailAdapter: EmailAdapter = new ConsoleEmailAdapter();

export function isDevEmailAdapter(): boolean {
  return env.EMAIL_PROVIDER === 'console';
}
