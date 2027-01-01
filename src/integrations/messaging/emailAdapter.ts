import nodemailer, { type Transporter } from 'nodemailer';
import { logger } from '../../config/logger';
import { env } from '../../config/env';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

export interface EmailSendResult {
  messageId: string;
  provider: string;
}

export interface EmailAdapter {
  send(message: EmailMessage): Promise<EmailSendResult>;
}

function formatFromHeader(): string {
  const cleanName = (env.EMAIL_FROM_NAME || 'Speed Express').replace(/[<>"]/g, '').trim();
  return cleanName ? `${cleanName} <${env.EMAIL_FROM}>` : env.EMAIL_FROM;
}

class ConsoleEmailAdapter implements EmailAdapter {
  async send(message: EmailMessage): Promise<EmailSendResult> {
    logger.info(
      {
        provider: 'console',
        to: message.to,
        subject: message.subject,
        preview: message.text.slice(0, 180),
      },
      'Email sent (console dev adapter)',
    );
    return { messageId: `dev-email-${Date.now()}`, provider: 'console' };
  }
}

class ResendEmailAdapter implements EmailAdapter {
  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (!env.EMAIL_PROVIDER_API_KEY) {
      throw new Error('EMAIL_PROVIDER_API_KEY is required when EMAIL_PROVIDER=resend');
    }

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.EMAIL_PROVIDER_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: formatFromHeader(),
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        reply_to: message.replyTo || env.EMAIL_REPLY_TO || undefined,
      }),
    });

    const payload = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) {
      throw new Error(payload.message || `Resend API error (HTTP ${res.status})`);
    }

    return { messageId: payload.id || `resend-${Date.now()}`, provider: 'resend' };
  }
}

class SmtpEmailAdapter implements EmailAdapter {
  private transporter: Transporter | null = null;

  private getTransporter(): Transporter {
    if (this.transporter) return this.transporter;
    if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASS) {
      throw new Error(
        'SMTP_HOST, SMTP_USER, and SMTP_PASS are required when EMAIL_PROVIDER=smtp',
      );
    }
    this.transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE || env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    });
    return this.transporter;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const info = await this.getTransporter().sendMail({
      from: formatFromHeader(),
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      replyTo: message.replyTo || env.EMAIL_REPLY_TO || undefined,
    });
    return { messageId: info.messageId || `smtp-${Date.now()}`, provider: 'smtp' };
  }
}

const consoleAdapter = new ConsoleEmailAdapter();
const resendAdapter = new ResendEmailAdapter();
const smtpAdapter = new SmtpEmailAdapter();

export const emailAdapter: EmailAdapter = {
  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (env.EMAIL_PROVIDER === 'resend') {
      return resendAdapter.send(message);
    }
    if (env.EMAIL_PROVIDER === 'smtp') {
      return smtpAdapter.send(message);
    }
    return consoleAdapter.send(message);
  },
};

export function isDevEmailAdapter(): boolean {
  return env.EMAIL_PROVIDER === 'console';
}
