import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';
import webPush from 'web-push';
import request from 'supertest';
import pino from 'pino';
import { beforeAll, beforeEach, afterAll, expect, it, describe } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/modules/auth/service.js';
import { newToken, hashToken } from '../src/modules/auth/tokens.js';
import { NotificationService, validatePush } from '../src/modules/notifications/service.js';
import { defaultPreferences, PushRegistration } from '@tsuqueue/shared';
import type { PushSender } from '../src/plugins/push.js';

const schema = `push_test_${randomUUID().replaceAll('-', '')}`;
const baseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://tsu:tsu@localhost:5432/tsuqueue';
const url = new URL(baseUrl); url.searchParams.set('schema', schema);
const control = new PrismaClient({ datasourceUrl: baseUrl }); const db = new PrismaClient({ datasourceUrl: url.toString() });
let sent: { payload: Record<string, unknown>; ttl: number }[] = [], failure: number | null = null;
const sender: PushSender = { publicKey: webPush.generateVAPIDKeys().publicKey, async send(_subscription, data, ttl) {
  if (failure) throw { statusCode: failure };
  sent.push({ payload: JSON.parse(data), ttl });
} };
const service = new NotificationService(db, sender);
const auth = new AuthService(db, { origin: 'http://localhost:5173', secret: 'push-test-session-secret-0123456', secure: false, sessionTtlDays: 7 });
const app = createApp({ db, logger: pino({ enabled: false }), auth, notifications: service });

async function actor() {
  const user = await db.user.create({ data: { email: `${randomUUID()}@example.test`, fullName: 'Тестовый Участник', activatedAt: new Date() } });
  const token = newToken(); const session = await db.session.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
  return { user, session, cookie: `tq-session=${token}` };
}
function subscription() {
  return PushRegistration.parse({ endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, keys: { p256dh: webPush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') } });
}
async function notice(userId: string, type = 'assessment:cancelled') { return db.notification.create({ data: { userId, type, payload: {} } }); }
beforeAll(async () => {
  await control.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve('prisma/build/index.js'), 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' });
});
beforeEach(() => { sent = []; failure = null; });
afterAll(async () => { await db.$disconnect(); await control.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.$disconnect(); });

describe('Push-подписки и права', () => {
  it('подписка требует авторизацию и CSRF; endpoint не может указывать на произвольный сервер', async () => {
    await request(app).get('/notifications').expect(404);
    await request(app).get('/api/notifications').expect(401);
    const user = await actor();
    await request(app).post('/api/push-subscriptions').set('Cookie', user.cookie).send(subscription()).expect(403);
    for (const endpoint of ['http://fcm.googleapis.com/test', 'https://localhost/test', 'https://127.0.0.1/test', 'https://fcm.googleapis.com.attacker.test/x', 'https://fcm.googleapis.com:444/x']) {
      expect(() => validatePush({ ...subscription(), endpoint })).toThrow();
    }
  });
  it('подписка идемпотентна, её нельзя перепривязать другому пользователю', async () => {
    const first = await actor(), second = await actor(), input = subscription();
    const a = await service.subscribe(first.session, input); const b = await service.subscribe(first.session, input);
    expect(a.id).toBe(b.id);
    await expect(service.subscribe(second.session, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await service.unsubscribe(second.session, a.id);
    expect(await db.pushSubscription.findUnique({ where: { id: a.id } })).not.toBeNull();
  });
  it('чужие уведомления и курсоры недоступны; чтение не меняет чужую запись', async () => {
    const first = await actor(), second = await actor(); const row = await notice(first.user.id);
    expect((await service.list(second.user.id)).items).toHaveLength(0);
    await expect(service.read(second.user.id, row.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.list(second.user.id, row.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await service.read(first.user.id, row.id); expect((await service.list(first.user.id)).unread).toBe(0);
  });
  it('настройки нельзя расширить отключением обязательных типов', async () => {
    const user = await actor(); const csrf = await request(app).get('/api/auth/csrf').set('Cookie', user.cookie);
    await request(app).put('/api/notification-settings').set('Cookie', user.cookie).set('X-CSRF-Token', csrf.body.csrfToken).send({ ...defaultPreferences, called: false }).expect(400);
  });
});

describe('Доставка', () => {
  it('конкурентная повторная обработка уведомления даёт одну отправку на подписку', async () => {
    const user = await actor(); const registered = await service.subscribe(user.session, subscription()); const row = await notice(user.user.id);
    await Promise.all([service.deliver(row.id), service.deliver(row.id), service.deliver(row.id)]);
    expect(sent).toHaveLength(1); expect(sent[0]!.payload.subscriptionId).toBe(registered.id);
    expect(sent[0]!.payload).not.toHaveProperty('email'); expect(sent[0]!.payload).not.toHaveProperty('fullName');
  });
  it('необязательные типы отключаются, отмена остаётся обязательной; история сохраняется', async () => {
    const user = await actor(); await service.subscribe(user.session, subscription());
    await service.setPreferences(user.user.id, { opening: false, approaching: false, swap: false, statuses: false });
    const optional = await notice(user.user.id, 'assessment:opened'), mandatory = await notice(user.user.id);
    await service.deliver(optional.id); await service.deliver(mandatory.id);
    expect(sent).toHaveLength(1); expect((await service.list(user.user.id)).items).toHaveLength(2);
  });
  it('410 удаляет подписку; 500 не повторяется', async () => {
    const user = await actor(); const registered = await service.subscribe(user.session, subscription()); const row = await notice(user.user.id);
    failure = 500; await service.deliver(row.id); failure = null; await service.deliver(row.id);
    expect(sent).toHaveLength(0); expect((await db.pushDelivery.findUniqueOrThrow({ where: { notificationId_subscriptionId: { notificationId: row.id, subscriptionId: registered.id } } })).status).toBe('failed');
    failure = 410; await service.deliver((await notice(user.user.id)).id);
    expect(await db.pushSubscription.findUnique({ where: { id: registered.id } })).toBeNull();
  });
  it('истёкшая сессия не получает push, logout удаляет привязанные подписки', async () => {
    const user = await actor(); const registered = await service.subscribe(user.session, subscription());
    await db.session.update({ where: { id: user.session.id }, data: { expiresAt: new Date(0) } });
    await service.deliver((await notice(user.user.id)).id); expect(sent).toHaveLength(0);
    await auth.logout(user.session); expect(await db.pushSubscription.findUnique({ where: { id: registered.id } })).toBeNull();
  });
  it('устаревший вызов не доставляется', async () => {
    const user = await actor(); await service.subscribe(user.session, subscription());
    await service.deliver((await notice(user.user.id, 'entry:called')).id); expect(sent).toHaveLength(0);
  });
  it('без VAPID центр и настройки доступны, подписка даёт понятную ошибку', async () => {
    const disabled = new NotificationService(db, null); const user = await actor();
    expect(disabled.config().enabled).toBe(false); await notice(user.user.id);
    expect((await disabled.list(user.user.id)).items).toHaveLength(1);
    await expect(disabled.subscribe(user.session, subscription())).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('Открытие и приближение', () => {
  it('повторные события не создают дубликаты открытия и приближения', async () => {
    const user = await actor(); const subject = await db.subject.create({ data: { title: 'Push-тест', members: { create: { userId: user.user.id, role: 'STUDENT' } } } });
    const assessment = await db.assessment.create({ data: { subjectId: subject.id, createdById: user.user.id, title: 'Тест', mode: 'COMMON', status: 'OPEN', windowStart: new Date(Date.now() - 1000), windowEnd: new Date(Date.now() + 3600_000), examStart: new Date(Date.now() + 7200_000) } });
    await db.queueEntry.create({ data: { assessmentId: assessment.id, userId: user.user.id, queueKey: 'common', position: 3, originalPosition: 3 } });
    const status = { type: 'assessment:status' as const, assessmentId: assessment.id, status: 'open' };
    const queue = { type: 'queue:changed' as const, assessmentId: assessment.id, queueKey: 'common' };
    await Promise.all([service.handle(status), service.handle(status), service.handle(queue), service.handle(queue)]);
    expect(await db.notification.count({ where: { userId: user.user.id, type: 'assessment:opened' } })).toBe(1);
    expect(await db.notification.count({ where: { userId: user.user.id, type: 'entry:approaching' } })).toBe(1);
  });
  it('пагинация не повторяет записи и возвращает следующую страницу', async () => {
    const user = await actor(); for (let i = 0; i < 32; i++) await notice(user.user.id);
    const first = await service.list(user.user.id); const second = await service.list(user.user.id, first.nextCursor!);
    expect(first.items).toHaveLength(30); expect(second.items).toHaveLength(2);
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(32);
  });
});
