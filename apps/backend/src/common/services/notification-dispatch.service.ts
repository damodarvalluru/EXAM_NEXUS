import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { runInTenantScope, tenantScopeStorage } from '../../database/tenant-scope';
import { OutboundHttpService } from '../net/outbound-http.service';
import type { RequestWithContext } from '../middleware/request-context.middleware';
import {
  signWebhookPayload,
  WEBHOOK_NONCE_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
} from '../webhooks/webhook-signature';
import { AuditService } from './audit.service';

/** Structural subset of the Notification row needed for rendering and dispatch. */
export interface DispatchableNotification {
  id: string;
  tenantId: string | null;
  channel: string;
  templateKey: string | null;
  recipient: string;
  subject: string | null;
  body: string;
  status: string;
  providerMessageId?: string | null;
}

interface RenderedMessage {
  subject: string | null;
  body: string;
  templateKey: string;
}

interface PreparedDelivery {
  provider: 'WEBHOOK' | 'RESEND' | 'TWILIO';
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface DrainResult {
  attempted: number;
  sent: number;
  failed: number;
}

/**
 * Renders NotificationTemplate-backed rows and delivers them through the
 * configured provider. Signed HTTPS webhooks remain supported; when none is
 * configured, email uses Resend and SMS/WhatsApp use Twilio. Delivery is
 * opt-in: nothing is sent unless dispatch() or drainPending() is called.
 */
@Injectable()
export class NotificationDispatchService {
  private readonly logger = new Logger(NotificationDispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly http: OutboundHttpService,
    private readonly audit: AuditService,
  ) {}

  async dispatch(notification: DispatchableNotification, request?: RequestWithContext | null): Promise<boolean> {
    const rendered = await this.render(notification);
    const delivery = this.prepare(notification, rendered);
    if (!delivery) {
      const reason = `No delivery provider is configured for ${notification.channel}`;
      await this.update(notification.id, {
        status: 'FAILED',
        sentAt: null,
        provider: null,
        providerMessageId: null,
        providerResponse: { error: reason },
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
        lastError: reason,
      });
      await this.audit.record({
        actorUserId: request?.principal?.userId ?? null,
        actorEmail: request?.principal?.email ?? null,
        tenantId: notification.tenantId,
        action: 'notification.dispatch_failed',
        resourceType: 'notification',
        resourceId: notification.id,
        outcome: 'FAILURE',
        newValues: { channel: notification.channel, reason },
        request,
      });
      this.logger.warn(`Notification ${notification.id} was not sent: ${reason}`);
      return false;
    }

    try {
      const response = await this.http.request({
        url: delivery.url,
        method: 'POST',
        headers: delivery.headers,
        body: delivery.body,
      });
      const providerMessageId = this.providerMessageId(response.body);
      await this.update(notification.id, {
        status: response.ok ? 'SENT' : 'FAILED',
        sentAt: response.ok ? new Date() : null,
        provider: delivery.provider,
        providerMessageId,
        providerResponse: { status: response.status, body: response.body.slice(0, 4000) },
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
        lastError: response.ok ? null : `Provider returned HTTP ${response.status}`,
      });
      await this.audit.record({
        actorUserId: request?.principal?.userId ?? null,
        actorEmail: request?.principal?.email ?? null,
        tenantId: notification.tenantId,
        action: response.ok ? 'notification.dispatched' : 'notification.dispatch_failed',
        resourceType: 'notification',
        resourceId: notification.id,
        outcome: response.ok ? 'SUCCESS' : 'FAILURE',
        newValues: {
          channel: notification.channel,
          provider: delivery.provider,
          templateKey: rendered.templateKey,
          httpStatus: response.status,
        },
        request,
      });
      if (!response.ok) {
        const providerError = this.extractErrorDetail(response.body);
        this.logger.warn(
          `Notification ${notification.id} (${notification.channel}/${delivery.provider}) returned ${response.status}${providerError ? `: ${providerError}` : ''}`,
        );
      }
      return response.ok;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown notification error';
      await this.update(notification.id, {
        status: 'FAILED',
        sentAt: null,
        provider: delivery.provider,
        providerMessageId: null,
        providerResponse: { error: reason.slice(0, 4000) },
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
        lastError: reason.slice(0, 4000),
      });
      await this.audit.record({
        actorUserId: request?.principal?.userId ?? null,
        actorEmail: request?.principal?.email ?? null,
        tenantId: notification.tenantId,
        action: 'notification.dispatch_failed',
        resourceType: 'notification',
        resourceId: notification.id,
        outcome: 'FAILURE',
        newValues: { reason, provider: delivery.provider },
        request,
      });
      this.logger.warn(`Notification ${notification.id} could not be dispatched: ${reason}`);
      return false;
    }
  }

  /** Explicit drain for operators/workers; no background timer is installed. */
  async drainPending(limit = 20, request?: RequestWithContext | null): Promise<DrainResult> {
    const rows = await this.runElevated((tx) =>
      tx.notification.findMany({
        where: { status: 'PENDING', channel: { in: ['EMAIL', 'SMS', 'WHATSAPP'] } },
        orderBy: { createdAt: 'asc' },
        take: limit,
      }),
    );
    const outcomes = await Promise.allSettled(rows.map((row) => this.dispatch(row, request)));
    const sent = outcomes.filter(
      (outcome): outcome is PromiseFulfilledResult<boolean> => outcome.status === 'fulfilled' && outcome.value,
    ).length;
    const failed = outcomes.length - sent;
    await this.audit.record({
      actorUserId: request?.principal?.userId ?? null,
      actorEmail: request?.principal?.email ?? null,
      action: 'notification.drain',
      resourceType: 'notification',
      outcome: failed ? 'FAILURE' : 'SUCCESS',
      newValues: { attempted: rows.length, sent, failed },
      request,
    });
    return { attempted: rows.length, sent, failed };
  }

  private async render(notification: DispatchableNotification): Promise<RenderedMessage> {
    const templateKey = notification.templateKey ?? 'notification.default';
    const template = await this.runElevated((tx) =>
      tx.notificationTemplate.findFirst({
        where: {
          key: templateKey,
          channel: notification.channel as never,
          active: true,
          ...(notification.tenantId
            ? { OR: [{ tenantId: notification.tenantId }, { tenantId: null }] }
            : { tenantId: null }),
        },
      }),
    );
    const severity = templateKey.split('.').pop() ?? '';
    const context: Record<string, string> = {
      recipient: notification.recipient,
      subject: notification.subject ?? '',
      title: notification.subject ?? '',
      body: notification.body,
      description: notification.body,
      templateKey,
      tenantId: notification.tenantId ?? '',
      severity,
    };
    const interpolate = (value: string | null | undefined): string =>
      (value ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, name: string) => context[name] ?? '');
    if (!template) {
      return {
        templateKey,
        subject: notification.subject,
        body: interpolate(notification.body),
      };
    }
    return {
      templateKey,
      subject: template.subject ? interpolate(template.subject) : notification.subject,
      body: interpolate(template.body),
    };
  }

  private prepare(notification: DispatchableNotification, rendered: RenderedMessage): PreparedDelivery | null {
    if (!['EMAIL', 'SMS', 'WHATSAPP'].includes(notification.channel)) return null;
    const webhookUrl = this.webhookFor(notification.channel);
    if (webhookUrl) return this.prepareWebhook(notification, rendered, webhookUrl);
    if (notification.channel === 'EMAIL') return this.prepareResend(notification, rendered);
    return this.prepareTwilio(notification, rendered);
  }

  private prepareWebhook(
    notification: DispatchableNotification,
    rendered: RenderedMessage,
    webhookUrl: string,
  ): PreparedDelivery {
    const payload = {
      notificationId: notification.id,
      tenantId: notification.tenantId,
      channel: notification.channel,
      templateKey: rendered.templateKey,
      to: notification.recipient,
      ...(notification.channel === 'EMAIL'
        ? {
            from: this.config.get<string>('notifications.fromAddress') ?? 'noreply@examnexus.local',
            subject: rendered.subject,
          }
        : {}),
      text: rendered.body,
    };
    const rawBody = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString('base64url');
    const secret = this.config.get<string>('security.encryptionMasterKey') ?? '';
    return {
      provider: 'WEBHOOK',
      url: webhookUrl,
      body: rawBody,
      headers: {
        'content-type': 'application/json',
        [WEBHOOK_SIGNATURE_HEADER]: signWebhookPayload(secret, timestamp, nonce, rawBody),
        [WEBHOOK_TIMESTAMP_HEADER]: String(timestamp),
        [WEBHOOK_NONCE_HEADER]: nonce,
      },
    };
  }

  private prepareResend(
    notification: DispatchableNotification,
    rendered: RenderedMessage,
  ): PreparedDelivery | null {
    const apiKey = this.config.get<string>('notifications.resendApiKey') ?? '';
    const from = this.config.get<string>('notifications.resendFrom') ?? '';
    const provider = (this.config.get<string>('notifications.emailProvider') ?? 'NONE').toUpperCase();
    if (!apiKey || !from || provider !== 'RESEND') return null;
    return {
      provider: 'RESEND',
      url: 'https://api.resend.com/emails',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [notification.recipient],
        subject: rendered.subject ?? 'ExamNexus notification',
        text: rendered.body,
      }),
    };
  }

  private prepareTwilio(
    notification: DispatchableNotification,
    rendered: RenderedMessage,
  ): PreparedDelivery | null {
    const sid = this.config.get<string>('notifications.twilioSid') ?? '';
    const token = this.config.get<string>('notifications.twilioAuthToken') ?? '';
    const from =
      notification.channel === 'WHATSAPP'
        ? this.config.get<string>('notifications.twilioWhatsappFrom') ?? ''
        : this.config.get<string>('notifications.twilioFrom') ?? '';
    if (!sid || !token || !from) return null;
    const isMessagingService = from.startsWith('MG') && from.length === 34;
    if (!isMessagingService && from === notification.recipient) {
      this.logger.warn(
        `Notification ${notification.id}: configured TWILIO_PHONE sender matches the recipient number; Twilio rejects SMS when To and From are identical.`,
      );
    }
    const params = new URLSearchParams({
      To: notification.recipient,
      ...(isMessagingService ? { MessagingServiceSid: from } : { From: from }),
      Body: rendered.body,
    });
    return {
      provider: 'TWILIO',
      url: `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
      headers: {
        authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    };
  }

  private extractErrorDetail(body: string): string | null {
    if (!body) return null;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      const code = parsed.code ?? parsed.errorCode;
      const msg = typeof parsed.message === 'string' ? parsed.message : null;
      if (code && msg) return `[${code}] ${msg}`;
      return msg ?? (code ? String(code) : null);
    } catch {
      return body.slice(0, 200);
    }
  }

  private webhookFor(channel: string): string | null {
    const key = channel === 'EMAIL' ? 'notifications.emailWebhookUrl' : 'notifications.smsWebhookUrl';
    const value = channel === 'EMAIL' || channel === 'SMS' ? this.config.get<string>(key) ?? '' : '';
    return value || null;
  }

  private providerMessageId(body: string): string | null {
    try {
      const parsed: unknown = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object') return null;
      const record = parsed as Record<string, unknown>;
      for (const key of ['id', 'sid', 'messageId', 'providerMessageId']) {
        if (typeof record[key] === 'string' && (record[key] as string).length <= 200) return record[key] as string;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async update(id: string, data: Prisma.NotificationUpdateInput): Promise<void> {
    await this.runElevated((tx) => tx.notification.update({ where: { id }, data }));
  }

  /** Reuse an already-open elevated transaction (e.g. auth login) to avoid TiDB deadlocks. */
  private async runElevated<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const activeTx = tenantScopeStorage.getStore()?.tx as Prisma.TransactionClient | undefined;
    if (activeTx) return runInTenantScope({ tenantId: null, elevated: true, tx: activeTx }, () => work(activeTx));
    return this.prisma.withElevated(work);
  }
}
