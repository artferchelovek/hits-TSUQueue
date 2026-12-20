import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { defaultPreferences, type NotificationPreferences, type PushRegistration } from '@tsuqueue/shared';
import { ApiError } from '../../lib/api-error.js';
import { logger } from '../../lib/logger.js';
import type { PushSender } from '../../plugins/push.js';
import type { SessionIdentity } from '../auth/service.js';
import { bus, publish, type DomainEvent } from '../events/bus.js';
import { withAssessmentTx } from '../queue/repository.js';
import { registrationOpen } from '../assessments/lifecycle.js';
import { notificationContent, preferenceFor } from './content.js';

export function validatePush(input: PushRegistration): void {
  const endpoint = new URL(input.endpoint);
  const host = endpoint.hostname;
  const approved = host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com'
    || host === 'web.push.apple.com' || host.endsWith('.notify.windows.com');
  if (endpoint.protocol !== 'https:' || !approved || endpoint.username || endpoint.password || endpoint.hash || endpoint.port && endpoint.port !== '443') {
    throw new ApiError('VALIDATION', 'Нужен HTTPS endpoint push-сервиса поддерживаемого браузера');
  }
  const key = Buffer.from(input.keys.p256dh, 'base64url');
  if (key.length !== 65 || key[0] !== 4 || Buffer.from(input.keys.auth, 'base64url').length !== 16) throw new ApiError('VALIDATION', 'Некорректные ключи push-подписки');
}

export class NotificationService {
  private jobs = new Set<Promise<void>>();
  private waiting: (() => void)[] = [];
  private active = 0;
  constructor(private db: PrismaClient, private sender: PushSender | null) {}

  start() {
    const listener = (event: DomainEvent) => {
      const job = this.handle(event).catch(() => logger.error('notifications: ошибка обработки события'));
      this.jobs.add(job); void job.finally(() => this.jobs.delete(job));
    };
    bus.on('event', listener);
    return { stop: async () => { bus.off('event', listener); await this.drain(); } };
  }
  async drain() { while (this.jobs.size) await Promise.all([...this.jobs]); }

  async list(userId: string, cursor?: string) {
    if (cursor && !await this.db.notification.findFirst({ where: { id: cursor, userId }, select: { id: true } })) throw ApiError.notFound('Уведомление не найдено');
    const rows = await this.db.notification.findMany({ where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: 31,
    });
    return { items: rows.slice(0, 30).map(notificationContent), unread: await this.db.notification.count({ where: { userId, readAt: null } }), nextCursor: rows.length > 30 ? rows[29]!.id : null };
  }
  async read(userId: string, id: string) {
    // Условие userId не позволяет пометить чужое уведомление.
    const changed = await this.db.notification.updateMany({ where: { id, userId }, data: { readAt: new Date() } });
    if (!changed.count) throw ApiError.notFound('Уведомление не найдено');
  }
  async preferences(userId: string): Promise<NotificationPreferences> {
    const row = await this.db.notificationSettings.findUnique({ where: { userId } });
    return row ? { opening: row.opening, approaching: row.approaching, swap: row.swap, statuses: row.statuses } : defaultPreferences;
  }
  async setPreferences(userId: string, input: NotificationPreferences) {
    await this.db.notificationSettings.upsert({ where: { userId }, create: { userId, ...input }, update: input });
    return input;
  }
  config() { return { enabled: !!this.sender, publicKey: this.sender?.publicKey ?? null }; }
  async subscribe(session: SessionIdentity, input: PushRegistration) {
    validatePush(input);
    if (!this.sender) throw new ApiError('CONFLICT', 'Push ещё не настроен на сервере');
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'push:' + input.endpoint}, 0))`;
      const current = await tx.session.findFirst({ where: { id: session.id, userId: session.userId, expiresAt: { gt: new Date() } } });
      if (!current) throw ApiError.unauthorized();
      const existing = await tx.pushSubscription.findUnique({ where: { endpoint: input.endpoint } });
      if (existing && existing.userId !== session.userId) throw ApiError.forbidden('Подписка привязана к другому аккаунту');
      const row = await tx.pushSubscription.upsert({ where: { endpoint: input.endpoint }, create: {
        userId: session.userId, sessionId: session.id, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth,
      }, update: { sessionId: session.id, p256dh: input.keys.p256dh, auth: input.keys.auth } });
      return { id: row.id };
    });
  }
  async unsubscribe(session: SessionIdentity, id: string) {
    await this.db.pushSubscription.deleteMany({ where: { id, userId: session.userId, sessionId: session.id } });
  }

  private async createOnce(tx: Prisma.TransactionClient, userId: string, type: string, payload: Prisma.InputJsonObject, key: string, events: DomainEvent[]) {
    const result = await tx.notification.createMany({ data: [{ userId, type, payload, dedupeKey: key }], skipDuplicates: true });
    if (result.count) {
      const row = await tx.notification.findUniqueOrThrow({ where: { dedupeKey: key } });
      events.push({ type: 'notification:new', userId, notificationId: row.id });
    }
  }
  async handle(event: DomainEvent): Promise<void> {
    if (event.type === 'notification:new') { await this.deliver(event.notificationId); return; }
    if (event.type === 'swap:updated') {
      const swap = await this.db.swapRequest.findUnique({ where: { id: event.swapRequestId }, include: { requesterEntry: true, targetEntry: true } });
      if (!swap) return;
      const events: DomainEvent[] = [];
      await this.db.$transaction(async (tx) => {
        const recipients = event.status === 'pending' ? [swap.targetEntry.userId] : [swap.requesterEntry.userId, swap.targetEntry.userId];
        for (const userId of new Set(recipients)) await this.createOnce(tx, userId, event.status === 'pending' ? 'swap:requested' : 'swap:resolved',
          { assessmentId: swap.assessmentId, swapRequestId: swap.id, status: event.status }, `swap:${swap.id}:${event.status}:${userId}`, events);
      });
      events.forEach(publish); return;
    }
    if (event.type !== 'queue:changed' && event.type !== 'assessment:status') return;
    if (!await this.db.assessment.findUnique({ where: { id: event.assessmentId }, select: { id: true } })) return;
    await withAssessmentTx(this.db, event.assessmentId, async ({ tx, assessment, events }) => {
      if (['DRAFT', 'FINISHED', 'CANCELLED'].includes(assessment.status)) return;
      if (event.type === 'queue:changed') {
        const entries = await tx.queueEntry.findMany({ where: { assessmentId: assessment.id, status: 'WAITING', position: { lte: 3, gt: 0 }, queueKey: { not: null } } });
        for (const entry of entries) await this.createOnce(tx, entry.userId, 'entry:approaching', { assessmentId: assessment.id, entryId: entry.id }, `approaching:${entry.id}:${entry.queueKey}`, events);
      } else {
        const members = await tx.subjectMember.findMany({ where: { subjectId: assessment.subjectId }, select: { userId: true } });
        const version = createHash('sha256').update(JSON.stringify([assessment.title, assessment.description, assessment.windowStart, assessment.windowEnd, assessment.examStart, assessment.status, assessment.teachers.map((teacher) => teacher.userId).sort()])).digest('hex');
        for (const member of members) {
          if (registrationOpen(assessment)) await this.createOnce(tx, member.userId, 'assessment:opened', { assessmentId: assessment.id }, `opening:${assessment.id}:${member.userId}`, events);
          await this.createOnce(tx, member.userId, 'assessment:updated', { assessmentId: assessment.id }, `status:${assessment.id}:${member.userId}:${version}`, events);
        }
      }
    });
  }

  async deliver(id: string): Promise<void> {
    if (!this.sender) return;
    if (this.active >= 4) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try { await this.send(id); }
    finally { const next = this.waiting.shift(); if (next) next(); else this.active--; }
  }
  private async send(id: string) {
    const notification = await this.db.notification.findUnique({ where: { id } });
    if (!notification || !this.sender) return;
    const preference = preferenceFor(notification.type);
    if (preference && !(await this.preferences(notification.userId))[preference]) return;
    const ttl = notification.type === 'entry:called' ? 60 : 3600;
    if (Date.now() - notification.createdAt.getTime() > ttl * 1000) return;
    if (notification.type === 'entry:called') {
      const entryId = (notification.payload as Prisma.JsonObject | null)?.entryId;
      if (typeof entryId !== 'string' || !await this.db.queueEntry.findFirst({ where: { id: entryId, userId: notification.userId, status: 'CALLED' } })) return;
    }
    if (notification.type === 'entry:approaching') {
      const entryId = (notification.payload as Prisma.JsonObject | null)?.entryId;
      if (typeof entryId !== 'string' || !await this.db.queueEntry.findFirst({ where: { id: entryId, userId: notification.userId, status: 'WAITING', position: { gt: 0, lte: 3 }, queueKey: { not: null } } })) return;
    }
    const subscriptions = await this.db.pushSubscription.findMany({ where: {
      userId: notification.userId, session: { userId: notification.userId, expiresAt: { gt: new Date() } },
    } });
    for (const subscription of subscriptions) {
      const claim = await this.db.pushDelivery.createMany({ data: [{ notificationId: id, subscriptionId: subscription.id }], skipDuplicates: true });
      if (!claim.count) continue;
      const content = notificationContent(notification);
      try {
        await this.sender.send(subscription, JSON.stringify({ ...content, subscriptionId: subscription.id }), ttl);
        await this.db.pushDelivery.updateMany({ where: { notificationId: id, subscriptionId: subscription.id }, data: { status: 'sent' } });
      } catch (error) {
        const statusCode = error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : null;
        if (statusCode === 410 || statusCode === 404) await this.db.pushSubscription.deleteMany({ where: { id: subscription.id } });
        else await this.db.pushDelivery.updateMany({ where: { notificationId: id, subscriptionId: subscription.id }, data: { status: 'failed' } });
        // Endpoint и ключи не журналируются. Повторной доставки нет.
        logger.warn({ statusCode }, 'push: доставка не выполнена');
      }
    }
  }
}
