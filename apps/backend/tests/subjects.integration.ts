import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PrismaClient, type User } from '@prisma/client';
import argon2 from 'argon2';
import request from 'supertest';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/modules/auth/service.js';
import { InvitationService } from '../src/modules/invitations/service.js';
import { SubjectService } from '../src/modules/subjects/service.js';
import type { InvitationMail, Mailer } from '../src/plugins/mailer.js';
import { hashToken } from '../src/modules/auth/tokens.js';

const schema = `subjects_test_${randomUUID().replaceAll('-', '')}`;
const baseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://tsu:tsu@localhost:5432/tsuqueue';
const url = new URL(baseUrl); url.searchParams.set('schema', schema);
const control = new PrismaClient({ datasourceUrl: baseUrl });
const db = new PrismaClient({ datasourceUrl: url.toString() });
const auth = new AuthService(db, { secret: 'integration-subject-secret-0123456789', origin: 'http://localhost:5173', secure: false, sessionTtlDays: 7 });
let mail: InvitationMail[] = [], failMail = false;
const mailer: Mailer = { async sendInvitation(message) { if (failMail) throw new Error('SMTP offline'); mail.push(message); } };
const invitations = new InvitationService(db, mailer, auth.config.origin);
const service = new SubjectService(db, invitations);
let app: ReturnType<typeof createApp>, admin: User, hash: string;
const password = 'Test-only-password-456!';
const email = () => `${randomUUID()}@example.test`;
const csv = (address = email()) => `ФИО,Email,Группа\nТестовый Студент,${address},431\n`;
const client = () => request.agent(app);
type Agent = ReturnType<typeof client>;
async function secured(agent: Agent) { const csrf = await agent.get('/api/auth/csrf').expect(200); agent.set('X-CSRF-Token', csrf.body.csrfToken); return agent; }
async function login(user: User) {
  const agent = await secured(client());
  await agent.post('/api/auth/login').send({ email: user.email, password }).expect(200);
  return secured(agent);
}
async function user(teacher = false) {
  return db.user.create({ data: { email: email(), fullName: 'Тестовый Участник', passwordHash: hash, activatedAt: new Date(), teacherRegisteredAt: teacher ? new Date() : null } });
}
async function subject() { return service.create({ title: 'Тестовый предмет', description: '' }, admin.id); }
async function upload(agent: Agent, id: string, text: string | Buffer, preview = false) {
  await secured(agent);
  return agent.post(`/api/subjects/${id}/import`).field('preview', String(preview)).attach('file', Buffer.isBuffer(text) ? text : Buffer.from(text), 'students.csv');
}

beforeAll(async () => {
  await control.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve('prisma/build/index.js'), 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' });
  hash = await argon2.hash(password);
  admin = await db.user.create({ data: { email: email(), fullName: 'Тестовый Администратор', passwordHash: hash, activatedAt: new Date(), isAdmin: true } });
});
beforeEach(() => {
  mail = []; failMail = false;
  app = createApp({ db, logger: pino({ enabled: false }), auth, invitations });
});
afterAll(async () => { await db.$disconnect(); await control.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.$disconnect(); });

describe('Предметы и полномочия', () => {
  it('администратор создаёт предмет, обычный пользователь — нет; чужие предметы не видны', async () => {
    const agent = await login(admin); const ordinary = await user(); const other = await login(ordinary);
    await other.post('/api/subjects').send({ title: 'Запрещено' }).expect(403);
    const created = await agent.post('/api/subjects').send({ title: 'Новый предмет', description: 'Описание' }).expect(201);
    expect(created.body.title).toBe('Новый предмет');
    expect((await other.get('/api/subjects').expect(200)).body).toEqual([]);
    await other.get(`/api/subjects/${created.body.id}`).expect(403);
    await other.get(`/api/subjects/${created.body.id}/members`).expect(403);
  });

  it('несколько ответственных; ответственный правит свой предмет, но не назначает ответственных', async () => {
    const own = await subject(); const other = await subject(); const first = await user(true); const second = await user(true);
    await service.assign(own.id, first.id, admin.id, true); await service.assign(own.id, second.id, admin.id, true);
    const agent = await login(first);
    await agent.patch(`/api/subjects/${own.id}`).send({ title: 'Изменённый предмет' }).expect(200);
    await agent.patch(`/api/subjects/${other.id}`).send({ title: 'Чужой предмет' }).expect(403);
    await agent.put(`/api/subjects/${own.id}/responsible`).send({ userId: second.id, enabled: false }).expect(403);
    await agent.delete(`/api/subjects/${own.id}/teachers/${second.id}`).expect(403);
    expect((await service.get(own.id, admin.id)).responsibles).toHaveLength(2);
  });

  it('назначение преподавателя идемпотентно; преподаватель не получает прав ответственного', async () => {
    const own = await subject(); const teacher = await user(true);
    await Promise.all([service.assign(own.id, teacher.id, admin.id), service.assign(own.id, teacher.id, admin.id)]);
    expect(await db.subjectMember.count({ where: { subjectId: own.id, userId: teacher.id } })).toBe(1);
    const agent = await login(teacher);
    await agent.patch(`/api/subjects/${own.id}`).send({ title: 'Нельзя' }).expect(403);
    await upload(agent, own.id, csv()).then((res) => expect(res.status).toBe(403));
    await agent.delete(`/api/subjects/${own.id}`).expect(403);
  });

  it('справочник содержит зарегистрированных преподавателей; активный аккаунт регистрируется без сброса пароля', async () => {
    const existing = await user(); const own = await subject();
    await expect(service.assign(own.id, existing.id, admin.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    const result = await invitations.inviteTeacher({ email: existing.email, fullName: 'Другое ФИО' });
    expect(result.delivery).toBe('not_needed'); expect(mail).toHaveLength(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: existing.id } })).passwordHash).toBe(existing.passwordHash);
    expect((await service.candidates(admin.id)).map((row) => row.userId)).toContain(existing.id);
    await service.assign(own.id, existing.id, admin.id);
  });

  it('студент получает ФИО и группу, но не email/активацию остальных; преподаватель получает email', async () => {
    const own = await subject(); const student = await user(); const teacher = await user(true);
    await db.subjectMember.create({ data: { subjectId: own.id, userId: student.id, role: 'STUDENT', groupName: '431' } });
    await service.assign(own.id, teacher.id, admin.id);
    const agent = await login(student); const response = await agent.get(`/api/subjects/${own.id}/members`).expect(200);
    for (const member of response.body) { expect(member).not.toHaveProperty('email'); expect(member).not.toHaveProperty('activated'); expect(member).not.toHaveProperty('passwordHash'); }
    expect(response.body.find((row: { userId: string }) => row.userId === student.id).group).toBe('431');
    expect((await service.members(own.id, teacher.id))[0]).toHaveProperty('email');
  });
});

describe('Импорт студентов', () => {
  it('предпросмотр не создаёт аккаунты, состав, токены или письма', async () => {
    const own = await subject(); const address = email(); const agent = await login(admin);
    const response = await upload(agent, own.id, csv(address), true);
    expect(response.status).toBe(200); expect(response.body.created).toBe(1); expect(response.body.preview).toBe(true);
    expect(await db.user.count({ where: { email: address } })).toBe(0);
    expect(await db.subjectMember.count({ where: { subjectId: own.id } })).toBe(0);
    expect(await db.invitation.count({ where: { email: address } })).toBe(0); expect(mail).toHaveLength(0);
  });

  it('корректные строки добавляются, ошибки и дубликаты — в построчном отчёте; существующий аккаунт сохраняется', async () => {
    const own = await subject(); const existing = await user(); const fresh = email();
    const source = `ФИО,Email,Группа\nПервый Студент,${fresh},431\nНеверное ФИО,${existing.email},432\nДубликат Строки,${fresh.toUpperCase()},433\nОшибка Почты,bad,434\n`;
    const result = await upload(await login(admin), own.id, source);
    expect(result.status).toBe(200); expect(result.body).toMatchObject({ created: 1, linked: 1, invited: 1, mailFailed: 0 });
    expect(result.body.rows.filter((row: { status: string }) => row.status === 'error')).toHaveLength(2);
    const saved = await db.user.findUniqueOrThrow({ where: { id: existing.id } });
    expect(saved.fullName).toBe(existing.fullName); expect(saved.passwordHash).toBe(existing.passwordHash);
    const stored = await db.invitation.findFirstOrThrow({ where: { email: fresh } });
    const token = new URLSearchParams(new URL(mail[0]!.url).hash.slice(1)).get('token')!;
    expect(stored.tokenHash).toBe(hashToken(token));
    const activated = await auth.activate({ token, password });
    expect(activated.response.user.memberships).toMatchObject([{ subjectId: own.id, role: 'student', group: '431' }]);
  });

  it('повторный импорт не дублирует участников и не отправляет письма повторно', async () => {
    const own = await subject(); const source = csv(); const agent = await login(admin);
    expect((await upload(agent, own.id, source)).body.created).toBe(1);
    const second = await upload(agent, own.id, source);
    expect(second.body).toMatchObject({ created: 0, linked: 0, skipped: 1, invited: 0 }); expect(mail).toHaveLength(1);
    expect(await db.subjectMember.count({ where: { subjectId: own.id } })).toBe(1);
  });

  it('конкурентные импорты одного файла в один предмет дают одну запись и одно письмо', async () => {
    const own = await subject(); const source = csv();
    const [first, second] = await Promise.all([service.importCsv(own.id, admin.id, source, false), service.importCsv(own.id, admin.id, source, false)]);
    expect(first.created + second.created).toBe(1); expect(first.skipped + second.skipped).toBe(1);
    expect(await db.subjectMember.count({ where: { subjectId: own.id } })).toBe(1); expect(mail).toHaveLength(1);
  });

  it('пересекающиеся импорты в разные предметы не дублируют аккаунт и не создают deadlock', async () => {
    const first = await subject(); const second = await subject(); const a = email(); const b = email();
    const source = `ФИО,Email\nСтудент Первый,${a}\nСтудент Второй,${b}`;
    const reverse = `ФИО,Email\nСтудент Второй,${b}\nСтудент Первый,${a}`;
    await Promise.all([service.importCsv(first.id, admin.id, source, false), service.importCsv(second.id, admin.id, reverse, false)]);
    expect(await db.user.count({ where: { email: { in: [a, b] } } })).toBe(2);
    expect(await db.subjectMember.count({ where: { subjectId: { in: [first.id, second.id] } } })).toBe(4);
    expect(mail).toHaveLength(2);
  });

  it('один человек может быть преподавателем другого предмета, но не студентом своего', async () => {
    const first = await subject(); const second = await subject(); const teacher = await user(true);
    await service.assign(first.id, teacher.id, admin.id, true);
    const input = csv(teacher.email);
    const rejected = await service.importCsv(first.id, admin.id, input, false);
    expect(rejected.rows[0]?.status).toBe('error');
    expect((await service.importCsv(second.id, admin.id, input, false)).linked).toBe(1);
    await expect(service.assign(second.id, teacher.id, admin.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('SMTP-ошибка не теряет импорт, а повторная отправка восстанавливает приглашение', async () => {
    const own = await subject(); const address = email(); failMail = true;
    const result = await service.importCsv(own.id, admin.id, csv(address), false);
    expect(result).toMatchObject({ created: 1, invited: 0, mailFailed: 1 });
    const student = await db.user.findUniqueOrThrow({ where: { email: address } });
    expect(await db.subjectMember.count({ where: { subjectId: own.id, userId: student.id } })).toBe(1);
    failMail = false; await invitations.resend(student.id, own.id); expect(mail).toHaveLength(1);
  });

  it('повреждённые кавычки и не-UTF8 отклоняют файл до записи в БД', async () => {
    const own = await subject(); const address = email(); const agent = await login(admin);
    expect((await upload(agent, own.id, `ФИО,Email\nСтудент Один,${address}\n"Не закрыта`)).status).toBe(400);
    expect((await upload(agent, own.id, Buffer.from([0xff, 0xfe, 0x80]))).status).toBe(400);
    expect(await db.user.count({ where: { email: address } })).toBe(0);
  });
});

describe('Удаление и целостность', () => {
  it('удаление студента отменяет его активные записи и обмены, сохраняет остальные позиции и аккаунт', async () => {
    const own = await subject(); const first = await user(); const removed = await user(); const third = await user();
    await db.subjectMember.createMany({ data: [first, removed, third].map((student) => ({ subjectId: own.id, userId: student.id, role: 'STUDENT' })) });
    const assessment = await db.assessment.create({ data: { subjectId: own.id, createdById: admin.id, title: 'Коллоквиум', mode: 'COMMON', status: 'OPEN', windowStart: new Date(), windowEnd: new Date(), examStart: new Date() } });
    const entries = [];
    for (const [index, student] of [first, removed, third].entries()) entries.push(await db.queueEntry.create({ data: { assessmentId: assessment.id, userId: student.id, queueKey: 'common', position: index + 1, originalPosition: index + 1 } }));
    const swap = await db.swapRequest.create({ data: { assessmentId: assessment.id, requesterEntryId: entries[1]!.id, targetEntryId: entries[2]!.id } });
    await service.removeStudent(own.id, removed.id, admin.id);
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: entries[1]!.id } })).status).toBe('CANCELLED');
    expect((await db.swapRequest.findUniqueOrThrow({ where: { id: swap.id } })).status).toBe('CANCELLED');
    expect((await db.queueEntry.findMany({ where: { assessmentId: assessment.id, status: 'WAITING' }, orderBy: { position: 'asc' } })).map((entry) => entry.position)).toEqual([1, 2]);
    expect(await db.user.findUnique({ where: { id: removed.id } })).not.toBeNull();
    expect(await db.notification.count({ where: { userId: removed.id, type: 'entry:cancelled' } })).toBe(1);
  });

  it('предмет с активной сдачей не удаляется; завершённый удаляется каскадом, аккаунты остаются', async () => {
    const own = await subject(); const student = await user();
    await db.subjectMember.create({ data: { subjectId: own.id, userId: student.id, role: 'STUDENT' } });
    const assessment = await db.assessment.create({ data: { subjectId: own.id, createdById: admin.id, title: 'Коллоквиум', mode: 'COMMON', status: 'RUNNING', windowStart: new Date(), windowEnd: new Date(), examStart: new Date() } });
    await expect(service.remove(own.id, admin.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.subject.findUnique({ where: { id: own.id } })).not.toBeNull();
    await db.assessment.update({ where: { id: assessment.id }, data: { status: 'FINISHED' } });
    await service.remove(own.id, admin.id);
    expect(await db.subject.findUnique({ where: { id: own.id } })).toBeNull();
    expect(await db.assessment.count({ where: { subjectId: own.id } })).toBe(0);
    expect(await db.subjectMember.count({ where: { subjectId: own.id } })).toBe(0);
    expect(await db.user.findUnique({ where: { id: student.id } })).not.toBeNull();
  });
});
