import nodemailer, { type Transporter } from 'nodemailer';
import type { EmailOutboxEntry } from '../shared/types.ts';
import { randomId } from './crypto.ts';
import { loadAndValidateEnv, type ValidatedEnv } from './env.ts';
import { logger } from './logger.ts';
import { db } from './storage.ts';

export interface EmailSendResult {
  entry: EmailOutboxEntry;
  sent: boolean;
}

export interface EmailInput {
  orgId: string;
  workflowId: string;
  executionId: string;
  to: string;
  subject: string;
  body: string;
  maxRetries?: number;
}

export interface MailTransportLike {
  sendMail(options: {
    from: string;
    to: string;
    subject: string;
    text: string;
  }): Promise<{ messageId?: string }>;
  verify?(): Promise<boolean>;
}

let cachedTransporter: Transporter | null = null;
let customTransportForTests: MailTransportLike | null = null;

function getEnvSafe(): ValidatedEnv {
  return loadAndValidateEnv();
}

export function getSmtpMode(): 'smtp_live' | 'sandbox_outbox' {
  if (customTransportForTests) return 'smtp_live';
  const env = getEnvSafe();
  return env.SMTP_HOST ? 'smtp_live' : 'sandbox_outbox';
}

export function setMailTransportForTests(transport: MailTransportLike | null): void {
  customTransportForTests = transport;
}

function getTransporter(): MailTransportLike | null {
  if (customTransportForTests) return customTransportForTests;

  const env = getEnvSafe();
  if (!env.SMTP_HOST) return null;

  if (!cachedTransporter) {
    cachedTransporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth:
        env.SMTP_USER && env.SMTP_PASS
          ? {
              user: env.SMTP_USER,
              pass: env.SMTP_PASS,
            }
          : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }
  return cachedTransporter;
}

export async function verifySmtpConnection(): Promise<{ ok: boolean; mode: 'smtp_live' | 'sandbox_outbox'; error?: string }> {
  const mode = getSmtpMode();
  if (mode === 'sandbox_outbox') {
    return { ok: true, mode };
  }
  try {
    const transporter = getTransporter();
    if (!transporter || !transporter.verify) {
      return { ok: true, mode };
    }
    await transporter.verify();
    return { ok: true, mode };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn('SMTP verification failed', { error: msg });
    return { ok: false, mode, error: msg };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function attemptSend(
  entry: EmailOutboxEntry,
  maxRetries: number
): Promise<boolean> {
  const env = getEnvSafe();
  const transporter = getTransporter();

  if (!transporter) {
    // Non-SMTP fallback: explicitly recorded as sandbox_outbox
    entry.deliveryMode = 'sandbox_outbox';
    entry.deliveryStatus = 'sent';
    entry.attempts += 1;
    entry.lastError = undefined;
    entry.sentAt = new Date().toISOString();
    return true;
  }

  entry.deliveryMode = 'smtp_live';
  const totalAttempts = Math.max(1, Math.min(4, maxRetries + 1));

  for (let i = 0; i < totalAttempts; i++) {
    entry.attempts += 1;
    try {
      const info = await transporter.sendMail({
        from: env.SMTP_FROM,
        to: entry.to,
        subject: entry.subject,
        text: entry.body,
      });
      entry.deliveryStatus = 'sent';
      entry.messageId = info.messageId || randomId('msg');
      entry.lastError = undefined;
      entry.sentAt = new Date().toISOString();
      logger.info('Email delivered via SMTP', {
        outboxId: entry.id,
        to: entry.to,
        messageId: entry.messageId,
        attempts: entry.attempts,
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      entry.lastError = msg;
      entry.deliveryStatus = 'failed';
      logger.warn('SMTP delivery attempt failed', {
        outboxId: entry.id,
        to: entry.to,
        attempt: i + 1,
        maxAttempts: totalAttempts,
        error: msg,
      });
      if (i < totalAttempts - 1) {
        const backoff = Math.min(3000, 250 * Math.pow(2, i));
        await sleep(backoff);
      }
    }
  }

  return false;
}

export async function deliverWorkflowEmail(input: EmailInput): Promise<EmailSendResult> {
  const entry: EmailOutboxEntry = {
    id: randomId('mail'),
    orgId: input.orgId,
    workflowId: input.workflowId,
    executionId: input.executionId,
    to: input.to.trim(),
    subject: input.subject,
    body: input.body,
    deliveryMode: getSmtpMode(),
    deliveryStatus: 'queued',
    attempts: 0,
    sentAt: new Date().toISOString(),
  };

  db.state.outbox.unshift(entry);
  if (db.state.outbox.length > 500) db.state.outbox.length = 500;
  db.save();

  const sent = await attemptSend(entry, input.maxRetries ?? 2);
  db.save();

  if (!sent && entry.deliveryMode === 'smtp_live') {
    throw new Error(`SMTP email delivery failed after ${entry.attempts} attempts: ${entry.lastError || 'Unknown error'}`);
  }

  return { entry, sent };
}

export async function deliverPasswordResetEmail(input: {
  orgId: string;
  to: string;
  token: string;
  appUrl?: string;
}): Promise<EmailSendResult> {
  const appUrl = (input.appUrl || 'http://localhost:3000').replace(/\/$/, '');
  return deliverWorkflowEmail({
    orgId: input.orgId,
    workflowId: 'password-reset',
    executionId: 'password-reset',
    to: input.to,
    subject: 'Reset your FlowPilot password',
    body: `A password reset was requested for your FlowPilot account.\n\nOpen ${appUrl}, choose "Forgot password?", then paste this recovery token:\n\n${input.token}\n\nThis token expires in 30 minutes. If you did not request this, ignore this email.`,
  });
}

export function schedulePasswordResetEmail(
  input: Parameters<typeof deliverPasswordResetEmail>[0],
  onError: (error: unknown) => void
): void {
  setTimeout(() => {
    void deliverPasswordResetEmail(input).catch(onError);
  }, 1000);
}

export async function retryOutboxEmail(entry: EmailOutboxEntry, maxRetries = 1): Promise<EmailSendResult> {
  entry.deliveryStatus = 'queued';
  db.save();
  const sent = await attemptSend(entry, maxRetries);
  db.save();
  return { entry, sent };
}
