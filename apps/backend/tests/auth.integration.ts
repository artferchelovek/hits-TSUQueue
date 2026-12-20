import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import { PrismaClient, type User } from '@prisma/client';
import argon2 from 'argon2';
import request from 'supertest';
import pino from 'pino';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/modules/auth/service.js';
import { InvitationService } from '../src/modules/invitations/service.js';
import { hashToken, newToken } from '../src/modules/auth/tokens.js';
import type { InvitationMail, Mailer } from '../src/plugins/mailer.js';
import { initGateway } from '../src/modules/events/gateway.js';
import { bus, publish } from '../src/modules/events/bus.js';

// Изолированная схема с UUID: не очищаем таблицы рабочего приложения.
const schema = `auth_test_${randomUUID().replaceAll('-', '')}`;
const baseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://tsu:tsu@localhost:5432/tsuqueue';
const url = new URL(baseUrl); url.searchParams.set('schema', schema);
const control = new PrismaClient({ datasourceUrl: baseUrl });
const db = new PrismaClient({ datasourceUrl: url.toString() });
const config = { secret: 'integration-csrf-secret-0123456789', origin: 'http://localhost:5173', secure: false, sessionTtlDays: 7 };
const auth = new AuthService(db, config);
let mail: InvitationMail[] = [];
let failMail = false;
const mailer: Mailer = { async sendInvitation(message) {
  if (failMail) throw new Error('SMTP offline');
  mail.push(message);
} };
const invitations = new InvitationService(db, mailer, config.origin);
let app: ReturnType<typeof createApp>;
let admin: User;
let passwordHash: string;
const password = 'Test-only-password-456!';

function client() { return request.agent(app); }
type Agent = ReturnType<typeof client>;
async function csrf(agent: Agent) {
  const res = await agent.get('/api/auth/csrf').expect(200);
  return res.body.csrfToken as string;
}
async function login(agent: Agent, user: User = admin) {
  return (await secured(agent)).post('/api/auth/login')
    .send({ email: user.email, password }).expect(200);
}
async function secured(agent: Agent) {
  agent.set('X-CSRF-Token', await csrf(agent));
  return agent;
}
async function activeUser() {
  return db.user.create({ data: { email: `${randomUUID()}@example.test`, fullName: 'Тестовый пользователь', passwordHash, activatedAt: new Date() } });
}
function tokenFromMail(message = mail.at(-1)!) {
  return new URLSearchParams(new URL(message.url).hash.slice(1)).get('token')!;
}
async function invitation() {
  const email = `${randomUUID()}@example.test`;
  const result = await invitations.inviteTeacher({ email, fullName: 'Тестовый преподаватель' });
  return { ...result, email, token: tokenFromMail() };
}

beforeAll(async () => {
  await control.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  const require = createRequire(import.meta.url);
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe',
  });
  passwordHash = await argon2.hash(password);
  admin = await db.user.create({ data: { email: `${randomUUID()}@example.test`, fullName: 'Тестовый администратор', passwordHash, activatedAt: new Date(), isAdmin: true } });
});
beforeEach(() => {
  mail = []; failMail = false;
  app = createApp({ db, logger: pino({ enabled: false }), auth, invitations,
    onSessionRevoked: (id) => bus.emit('session:revoked', id),
  });
});
afterAll(async () => {
  await db.$disconnect();
  await control.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await control.$disconnect();
});

describe('Сессии и CSRF', () => {
  it('гость не видит профиль; произвольная cookie не авторизует', async () => {
    await client().get('/api/auth/me').expect(401);
    await client().get('/api/auth/me').set('Cookie', `tq-session=${newToken()}`).expect(401);
  });

  it('login требует CSRF и проверяет Origin', async () => {
    const agent = client();
    await agent.post('/api/auth/login').send({ email: admin.email, password }).expect(403);
    await (await secured(agent)).post('/api/auth/login')
      .set('Origin', 'https://other.example').send({ email: admin.email, password }).expect(403);
    await agent.post('/api/auth/login').set('X-CSRF-Token', newToken())
      .send({ email: admin.email, password }).expect(403);
  });

  it('неверный пароль, неизвестный email и неактивированный аккаунт имеют одинаковую ошибку', async () => {
    const inactive = await db.user.create({ data: { email: `${randomUUID()}@example.test`, fullName: 'Не активирован', passwordHash } });
    for (const [email, pass] of [[admin.email, 'wrong-password'], ['missing@example.test', password], [inactive.email, password]]) {
      const agent = client();
      const res = await (await secured(agent)).post('/api/auth/login').send({ email, password: pass }).expect(401);
      expect(res.body.error.message).toBe('Неверный email или пароль');
    }
  });

  it('профиль не содержит хешей; cookie HttpOnly, SameSite; в БД только хеш токена', async () => {
    const agent = client();
    const res = await login(agent);
    expect(res.body.user.id).toBe(admin.id);
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(res.body).not.toHaveProperty('token');
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((value) => value.startsWith('tq-session='))!;
    expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('SameSite=Lax');
    const raw = cookie.split(';')[0]!.split('=')[1]!;
    const stored = await db.session.findUniqueOrThrow({ where: { tokenHash: hashToken(raw) } });
    expect(stored.tokenHash).not.toBe(raw);
    await agent.get('/api/auth/me').expect('Cache-Control', 'no-store').expect(200);
  });

  it('повторный login меняет session id; logout отзывает сессию в БД', async () => {
    const agent = client();
    const first = await login(agent);
    const oldCookie = (first.headers['set-cookie'] as unknown as string[]).find((value) => value.startsWith('tq-session='))!.split(';')[0]!;
    await login(agent);
    await client().get('/api/auth/me').set('Cookie', oldCookie).expect(401);
    const sessionCount = await db.session.count({ where: { userId: admin.id } });
    await (await secured(agent)).post('/api/auth/logout').expect(204);
    await agent.get('/api/auth/me').expect(401);
    expect(await db.session.count({ where: { userId: admin.id } })).toBe(sessionCount - 1);
  });

  it('истёкшая сессия больше не даёт доступ', async () => {
    const user = await activeUser(); const agent = client(); await login(agent, user);
    await db.session.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1) } });
    await agent.get('/api/auth/me').expect(401);
  });

  it('анонимный CSRF не подходит после входа', async () => {
    const agent = client(); const anonymous = await csrf(agent);
    await agent.post('/api/auth/login').set('X-CSRF-Token', anonymous).send({ email: admin.email, password }).expect(200);
    await agent.post('/api/auth/logout').set('X-CSRF-Token', anonymous).expect(403);
    await agent.get('/api/auth/me').expect(200);
  });

  it('production выдаёт host-only Secure cookie, а не доступный JavaScript токен', async () => {
    const production = new AuthService(db, { ...config, secure: true, origin: 'https://queue.example.test' });
    const secureApp = createApp({ db, logger: pino({ enabled: false }), auth: production });
    const csrfResponse = await request(secureApp).get('/api/auth/csrf').expect(200);
    const cookie = (csrfResponse.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const res = await request(secureApp).post('/api/auth/login').set('Cookie', cookie)
      .set('X-CSRF-Token', csrfResponse.body.csrfToken).set('Origin', 'https://queue.example.test')
      .send({ email: admin.email, password }).expect(200);
    const sessionCookie = (res.headers['set-cookie'] as unknown as string[]).find((value) => value.startsWith('__Host-tq-session='))!;
    expect(sessionCookie).toContain('Secure'); expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('Path=/'); expect(sessionCookie).not.toContain('Domain=');
  });

  it('частые попытки входа ограничиваются и возвращают Retry-After', async () => {
    const agent = await secured(client());
    for (let attempt = 0; attempt < 30; attempt++) {
      await agent.post('/api/auth/login').send({ email: 'invalid' }).expect(400);
    }
    const res = await agent.post('/api/auth/login').send({ email: 'invalid' }).expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('Приглашения и активация', () => {
  it('только администратор приглашает преподавателей; токена нет в HTTP-ответе', async () => {
    const student = await activeUser(); const agent = client(); await login(agent, student);
    const input = { email: `${randomUUID()}@example.test`, fullName: 'Тестовый преподаватель' };
    await (await secured(agent)).post('/api/users/teachers').send(input).expect(403);
    const administrator = client(); await login(administrator);
    const res = await (await secured(administrator)).post('/api/users/teachers').send(input).expect(201);
    expect(res.body).not.toHaveProperty('token');
    expect(mail).toHaveLength(1);
    const token = tokenFromMail();
    const stored = await db.invitation.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } });
    expect(stored.tokenHash).not.toBe(token);
    expect(new URL(mail[0]!.url).search).toBe('');
    expect(stored.expiresAt.getTime() - Date.now()).toBeGreaterThan(71 * 3600_000);
  });

  it('активация устанавливает Argon2-пароль, создаёт сессию; ссылка одноразовая', async () => {
    const invite = await invitation(); const agent = client();
    await (await secured(agent)).post('/api/auth/activate').send({ token: invite.token, password }).expect(200);
    await agent.get('/api/auth/me').expect(200);
    const user = await db.user.findUniqueOrThrow({ where: { id: invite.userId } });
    expect(await argon2.verify(user.passwordHash!, password)).toBe(true);
    expect(user.activatedAt).not.toBeNull();
    const other = client();
    await (await secured(other)).post('/api/auth/activate').send({ token: invite.token, password }).expect(400);
    await login(client(), user);
  });

  it('две конкурентные активации: ровно одна проходит и создаётся одна сессия', async () => {
    const invite = await invitation(); const first = client(); const second = client();
    const [csrfA, csrfB] = await Promise.all([csrf(first), csrf(second)]);
    const results = await Promise.all([
      first.post('/api/auth/activate').set('X-CSRF-Token', csrfA).send({ token: invite.token, password }),
      second.post('/api/auth/activate').set('X-CSRF-Token', csrfB).send({ token: invite.token, password: 'Other-password-789!' }),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 400]);
    expect(await db.session.count({ where: { userId: invite.userId } })).toBe(1);
  });

  it('истёкшая ссылка не активирует аккаунт', async () => {
    const invite = await invitation();
    await db.invitation.update({ where: { tokenHash: hashToken(invite.token) }, data: { expiresAt: new Date(0) } });
    const agent = client();
    await (await secured(agent)).post('/api/auth/activate').send({ token: invite.token, password }).expect(400);
    expect((await db.user.findUniqueOrThrow({ where: { id: invite.userId } })).activatedAt).toBeNull();
  });

  it('переотправка инвалидирует старую ссылку, новая активирует', async () => {
    const invite = await invitation(); await invitations.resend(invite.userId);
    const nextToken = tokenFromMail(); expect(nextToken).not.toBe(invite.token);
    const agent = client();
    await (await secured(agent)).post('/api/auth/activate').send({ token: invite.token, password }).expect(400);
    await (await secured(agent)).post('/api/auth/activate').send({ token: nextToken, password }).expect(200);
  });

  it('одновременные приглашения одного email не создают дубликат аккаунта или два рабочих токена', async () => {
    const email = `${randomUUID()}@example.test`;
    await Promise.all([1, 2].map(() => invitations.inviteTeacher({ email, fullName: 'Преподаватель' })));
    expect(await db.user.count({ where: { email } })).toBe(1);
    expect(await db.invitation.count({ where: { email, usedAt: null } })).toBe(1);
  });

  it('активация и переотправка сериализуются на одном аккаунте', async () => {
    const invite = await invitation();
    const [activation, resend] = await Promise.allSettled([
      auth.activate({ token: invite.token, password }), invitations.resend(invite.userId),
    ]);
    if (activation.status === 'fulfilled') {
      expect(resend.status).toBe('rejected');
      expect(await db.invitation.count({ where: { email: invite.email, usedAt: null } })).toBe(0);
    } else {
      expect(activation.reason).toMatchObject({ code: 'INVALID_INVITATION' });
      expect(resend.status).toBe('fulfilled');
      expect(await db.session.count({ where: { userId: invite.userId } })).toBe(0);
      await auth.activate({ token: tokenFromMail(), password });
    }
    expect(await db.session.count({ where: { userId: invite.userId } })).toBe(1);
  });

  it('сбой SMTP возвращает понятную ошибку, повторная отправка возможна', async () => {
    const email = `${randomUUID()}@example.test`; failMail = true;
    await expect(invitations.inviteTeacher({ email, fullName: 'Преподаватель' })).rejects.toMatchObject({ code: 'MAIL_UNAVAILABLE' });
    expect(await db.invitation.count({ where: { email, usedAt: null } })).toBe(0);
    failMail = false;
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    await invitations.resend(user.id);
    expect(mail).toHaveLength(1);
  });

  it('ответственный переотправляет приглашение только студенту своего предмета', async () => {
    const responsible = await activeUser(); const student = await activeUser();
    await db.user.update({ where: { id: student.id }, data: { activatedAt: null, passwordHash: null } });
    const own = await db.subject.create({ data: { title: 'Свой предмет' } });
    const other = await db.subject.create({ data: { title: 'Чужой предмет' } });
    await db.subjectMember.createMany({ data: [
      { subjectId: own.id, userId: responsible.id, role: 'RESPONSIBLE' },
      { subjectId: other.id, userId: student.id, role: 'STUDENT' },
    ] });
    const agent = client(); await login(agent, responsible);
    await (await secured(agent)).post(`/api/subjects/${other.id}/invitations/${student.id}/resend`).expect(403);
    await (await secured(agent)).post(`/api/subjects/${own.id}/invitations/${student.id}/resend`).expect(404);
    await db.subjectMember.create({ data: { subjectId: own.id, userId: student.id, role: 'STUDENT' } });
    await (await secured(agent)).post(`/api/subjects/${own.id}/invitations/${student.id}/resend`).expect(200);
  });
});

describe('Socket.IO: изоляция и отзыв сессии', () => {
  let server: Server;
  let gateway: ReturnType<typeof initGateway>;
  let base: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    server = createServer(); gateway = initGateway(server, auth);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });
  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  });

  function socket(cookie?: string) {
    const connection = connect(base, { transports: ['websocket'], reconnection: false, autoConnect: false,
      extraHeaders: cookie ? { Cookie: cookie, Origin: config.origin } : { Origin: config.origin },
    });
    sockets.push(connection); return connection;
  }

  it('анонимное соединение отклоняется', async () => {
    const connection = socket();
    const error = new Promise<Error>((resolve) => connection.once('connect_error', resolve));
    connection.connect(); expect((await error).message).toBe('UNAUTHORIZED');
  });

  it('чужая комната запрещена, выход по HTTP закрывает уже открытый socket', async () => {
    const user = await activeUser(); const agent = client(); const response = await login(agent, user);
    const cookie = (response.headers['set-cookie'] as unknown as string[]).find((value) => value.startsWith('tq-session='))!.split(';')[0]!;
    const connection = socket(cookie);
    const connected = new Promise<void>((resolve) => connection.once('connect', resolve)); connection.connect(); await connected;
    const result = await connection.emitWithAck('join', { kind: 'subject', id: randomUUID() });
    expect(result).toMatchObject({ ok: false, error: 'FORBIDDEN' });
    const disconnected = new Promise<void>((resolve) => connection.once('disconnect', () => resolve()));
    await (await secured(agent)).post('/api/auth/logout').expect(204);
    await disconnected; expect(connection.connected).toBe(false);
  });

  it('события очереди получают только участники комнаты, а не все подключённые', async () => {
    const member = await activeUser(); const outsider = await activeUser();
    const subject = await db.subject.create({ data: { title: 'Предмет socket' } });
    await db.subjectMember.create({ data: { subjectId: subject.id, userId: member.id, role: 'STUDENT' } });
    const assessment = await db.assessment.create({ data: {
      subjectId: subject.id, title: 'Коллоквиум', mode: 'COMMON', status: 'OPEN', createdById: admin.id,
      windowStart: new Date(), windowEnd: new Date(), examStart: new Date(),
    } });
    async function authenticatedSocket(user: User) {
      const agent = client(); const response = await login(agent, user);
      const cookie = (response.headers['set-cookie'] as unknown as string[]).find((value) => value.startsWith('tq-session='))!.split(';')[0]!;
      const connection = socket(cookie); const ready = new Promise<void>((resolve) => connection.once('connect', resolve));
      connection.connect(); await ready; return connection;
    }
    const first = await authenticatedSocket(member); const second = await authenticatedSocket(outsider);
    expect(await first.emitWithAck('join', { kind: 'assessment', id: assessment.id })).toMatchObject({ ok: true });
    expect(await second.emitWithAck('join', { kind: 'assessment', id: assessment.id })).toMatchObject({ ok: false });
    let leaked = false; second.on('queue:changed', () => { leaked = true; });
    const received = new Promise<unknown>((resolve) => first.once('queue:changed', resolve));
    publish({ type: 'queue:changed', assessmentId: assessment.id, queueKey: 'common' });
    expect(await received).toMatchObject({ assessmentId: assessment.id });
    await new Promise((resolve) => setTimeout(resolve, 80)); expect(leaked).toBe(false);
  });
});
