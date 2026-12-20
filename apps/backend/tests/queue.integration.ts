import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import argon2 from 'argon2';
import request from 'supertest';
import pino from 'pino';
import { AssessmentService } from '../src/modules/assessments/service.js';
import { QueueService } from '../src/modules/queue/service.js';
import { SubjectService } from '../src/modules/subjects/service.js';
import { InvitationService } from '../src/modules/invitations/service.js';
import { AuthService } from '../src/modules/auth/service.js';
import { createApp } from '../src/app.js';
import { tick } from '../src/modules/scheduler/index.js';
import { bus, type DomainEvent } from '../src/modules/events/bus.js';

const schema = `queue_test_${randomUUID().replaceAll('-', '')}`;
const baseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://tsu:tsu@localhost:5432/tsuqueue';
const url = new URL(baseUrl); url.searchParams.set('schema', schema);
const control = new PrismaClient({ datasourceUrl: baseUrl });
const db = new PrismaClient({ datasourceUrl: url.toString() });
const assessments = new AssessmentService(db), queue = new QueueService(db);
const invitations = new InvitationService(db, { async sendInvitation() {} }, 'http://localhost:5173');
const subjects = new SubjectService(db, invitations);
let hash: string;
beforeAll(async () => {
  await control.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve('prisma/build/index.js'), 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' });
  hash = await argon2.hash('Test-password-123!');
});
afterAll(async () => { await db.$disconnect(); await control.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.$disconnect(); });

async function fixture(mode: 'common' | 'individual' = 'common', running = true) {
  const people = [];
  for (let index = 0; index < 10; index++) people.push(await db.user.create({ data: {
    email: `${randomUUID()}@example.test`, fullName: `Тестовый Участник ${index}`, activatedAt: new Date(), passwordHash: hash,
    teacherRegisteredAt: index < 3 ? new Date() : null, isAdmin: index === 9,
  } }));
  const [responsible, teacher, observer, ...rest] = people;
  const students = rest.slice(0, 6), admin = people[9]!;
  const subject = await db.subject.create({ data: { title: 'Предмет очереди', members: { create: [
    { userId: responsible!.id, role: 'RESPONSIBLE' }, { userId: teacher!.id, role: 'TEACHER' }, { userId: observer!.id, role: 'TEACHER' },
    ...students.map((student) => ({ userId: student.id, role: 'STUDENT' as const, groupName: '431' })),
  ] } } });
  const input = { title: 'Коллоквиум', description: '', mode, windowStart: new Date(Date.now() - 3600_000).toISOString(), windowEnd: new Date(Date.now() + 3600_000).toISOString(), examStart: new Date(Date.now() + 7200_000).toISOString(), teacherIds: [responsible!.id, teacher!.id] };
  const assessment = await assessments.create(subject.id, input, responsible!.id);
  await assessments.transition(assessment.id, responsible!.id, 'publish');
  if (running) await assessments.transition(assessment.id, responsible!.id, 'start');
  return { subject, assessment, input, responsible: responsible!, teacher: teacher!, observer: observer!, students, admin };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function enroll(f: Fixture, index = 0, teacher = f.responsible.id) {
  return (await queue.enroll(f.assessment.id, f.students[index]!.id, f.input.mode === 'individual' ? teacher : undefined)).id;
}
async function dense(id: string) {
  const rows = await db.queueEntry.findMany({ where: { assessmentId: id, status: 'WAITING', queueKey: { not: null } }, orderBy: [{ queueKey: 'asc' }, { position: 'asc' }] });
  for (const key of new Set(rows.map((row) => row.queueKey))) expect(rows.filter((row) => row.queueKey === key).map((row) => row.position)).toEqual(Array.from({ length: rows.filter((row) => row.queueKey === key).length }, (_, i) => i + 1));
}

describe('Коллоквиумы и права', () => {
  it('администратор не получает права ответственного или принимающего автоматически', async () => {
    const f = await fixture();
    await expect(assessments.create(f.subject.id, f.input, f.admin.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(assessments.transition(f.assessment.id, f.admin.id, 'cancel')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(queue.callNext(f.assessment.id, f.observer.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(queue.callNext(f.assessment.id, f.students[0]!.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('черновик скрыт студентам, режим после публикации не меняется', async () => {
    const f = await fixture('common', false);
    const draft = await assessments.create(f.subject.id, f.input, f.responsible.id);
    await expect(assessments.get(draft.id, f.students[0]!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await assessments.list(f.subject.id, f.students[0]!.id)).map((row) => row.id)).not.toContain(draft.id);
    await assessments.edit(draft.id, { mode: 'individual' }, f.responsible.id);
    await assessments.transition(draft.id, f.responsible.id, 'publish');
    await expect(assessments.edit(draft.id, { mode: 'common' }, f.responsible.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('HTTP проверяет сессию, CSRF, роль и не выдаёт email в очереди', async () => {
    const f = await fixture(); await enroll(f);
    const auth = new AuthService(db, { origin: 'http://localhost:5173', secret: 'integration-queue-secret-123456', secure: false, sessionTtlDays: 7 });
    const app = createApp({ db, logger: pino({ enabled: false }), auth, invitations });
    await request(app).get(`/api/assessments/${f.assessment.id}/queue`).expect(401);
    const agent = request.agent(app); const csrf = await agent.get('/api/auth/csrf');
    await agent.post('/api/auth/login').set('X-CSRF-Token', csrf.body.csrfToken).send({ email: f.students[0]!.email, password: 'Test-password-123!' }).expect(200);
    const response = await agent.get(`/api/assessments/${f.assessment.id}/queue`).expect(200);
    expect(response.body.entries[0]).not.toHaveProperty('email'); expect(response.body.entries[0].group).toBe('431');
    await agent.post(`/api/assessments/${f.assessment.id}/call-next`).expect(403);
    const next = await agent.get('/api/auth/csrf');
    await agent.post(`/api/assessments/${f.assessment.id}/call-next`).set('X-CSRF-Token', next.body.csrfToken).expect(403);
  });
});

describe('FIFO и конкурентные операции', () => {
  it('одновременные записи получают уникальные последовательные места и приоритеты', async () => {
    const f = await fixture(); await Promise.all(f.students.map((_, index) => enroll(f, index)));
    const rows = await db.queueEntry.findMany({ where: { assessmentId: f.assessment.id }, orderBy: { position: 'asc' } });
    expect(rows.map((row) => row.originalPosition)).toEqual([1, 2, 3, 4, 5, 6]); await dense(f.assessment.id);
  });
  it('повторная конкурентная запись одного студента создаёт только одну запись', async () => {
    const f = await fixture(); const results = await Promise.allSettled([enroll(f), enroll(f)]);
    expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    expect(await db.queueEntry.count({ where: { assessmentId: f.assessment.id } })).toBe(1);
  });
  it('два преподавателя получают разных студентов общей очереди', async () => {
    const f = await fixture(); for (let i = 0; i < 3; i++) await enroll(f, i);
    const [a, b] = await Promise.all([queue.callNext(f.assessment.id, f.responsible.id), queue.callNext(f.assessment.id, f.teacher.id)]);
    expect(a.id).not.toBe(b.id); expect(await db.queueEntry.count({ where: { assessmentId: f.assessment.id, status: 'CALLED' } })).toBe(2); await dense(f.assessment.id);
  });
  it('конвейер допускает несколько вызванных, но не два одновременных приёма', async () => {
    const f = await fixture(); const a = await enroll(f), b = await enroll(f, 1);
    await queue.teacherAction(a, f.responsible.id, 'call'); await queue.teacherAction(b, f.responsible.id, 'call');
    const results = await Promise.allSettled([queue.teacherAction(a, f.responsible.id, 'start'), queue.teacherAction(b, f.responsible.id, 'start')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await db.queueEntry.count({ where: { calledById: f.responsible.id, status: 'IN_PROGRESS' } })).toBe(1);
  });
  it('приёмы в разных коллоквиумах одного преподавателя также сериализуются', async () => {
    const f = await fixture(); const second = await assessments.create(f.subject.id, f.input, f.responsible.id);
    await assessments.transition(second.id, f.responsible.id, 'publish'); await assessments.transition(second.id, f.responsible.id, 'start');
    const a = await enroll(f); const b = (await queue.enroll(second.id, f.students[1]!.id)).id;
    await queue.teacherAction(a, f.responsible.id, 'call'); await queue.teacherAction(b, f.responsible.id, 'call');
    const results = await Promise.allSettled([queue.teacherAction(a, f.responsible.id, 'start'), queue.teacherAction(b, f.responsible.id, 'start')]);
    expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
  });
  it('удаление участника одновременно с записью не оставляет активную запись исключённого студента', async () => {
    const f = await fixture(); await Promise.allSettled([enroll(f), subjects.removeStudent(f.subject.id, f.students[0]!.id, f.admin.id)]);
    expect(await db.subjectMember.count({ where: { subjectId: f.subject.id, userId: f.students[0]!.id } })).toBe(0);
    expect(await db.queueEntry.count({ where: { assessmentId: f.assessment.id, userId: f.students[0]!.id, status: { in: ['WAITING', 'CALLED', 'IN_PROGRESS'] } } })).toBe(0);
  });
});

describe('Обмен, переход и отмена', () => {
  it('обмен меняет ровно две позиции, принятие второй раз не меняет порядок', async () => {
    const f = await fixture(); const a = await enroll(f), b = await enroll(f, 1), c = await enroll(f, 2);
    const swap = await queue.requestSwap(a, f.students[0]!.id, c);
    await expect(queue.resolveSwap(swap.id, f.students[0]!.id, 'accept')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await queue.resolveSwap(swap.id, f.students[2]!.id, 'accept'); await queue.resolveSwap(swap.id, f.students[2]!.id, 'accept');
    expect((await db.queueEntry.findMany({ where: { assessmentId: f.assessment.id }, orderBy: { position: 'asc' } })).map((row) => row.id)).toEqual([c, b, a]);
  });
  it('межочередной обмен запрещён, исходящий запрос только один', async () => {
    const f = await fixture('individual'); const a = await enroll(f), b = await enroll(f, 1), c = await enroll(f, 2, f.teacher.id);
    await expect(queue.requestSwap(a, f.students[0]!.id, c)).rejects.toMatchObject({ code: 'CONFLICT' });
    await queue.requestSwap(a, f.students[0]!.id, b);
    await expect(queue.requestSwap(a, f.students[0]!.id, b)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('принятие обмена отменяет остальные запросы обеих записей, включая встречные', async () => {
    const f = await fixture(); const a = await enroll(f), b = await enroll(f, 1), c = await enroll(f, 2), d = await enroll(f, 3);
    const chosen = await queue.requestSwap(a, f.students[0]!.id, b);
    await queue.requestSwap(c, f.students[2]!.id, a);
    await queue.requestSwap(b, f.students[1]!.id, d);
    await queue.requestSwap(d, f.students[3]!.id, b);
    await queue.resolveSwap(chosen.id, f.students[1]!.id, 'accept');
    expect(await db.swapRequest.count({ where: { assessmentId: f.assessment.id, status: 'PENDING' } })).toBe(0);
    expect(await db.swapRequest.count({ where: { assessmentId: f.assessment.id, status: 'CANCELLED' } })).toBe(3);
    await dense(f.assessment.id);
  });
  it('гонка обмен/вызов не вызывает половинчатый обмен и дубли позиций', async () => {
    const f = await fixture(); const a = await enroll(f), b = await enroll(f, 1); await enroll(f, 2);
    const swap = await queue.requestSwap(a, f.students[0]!.id, b);
    await Promise.allSettled([queue.resolveSwap(swap.id, f.students[1]!.id, 'accept'), queue.callNext(f.assessment.id, f.responsible.id)]);
    expect(await db.queueEntry.count({ where: { assessmentId: f.assessment.id, status: 'CALLED' } })).toBe(1);
    expect(['ACCEPTED', 'CANCELLED']).toContain((await db.swapRequest.findUniqueOrThrow({ where: { id: swap.id } })).status); await dense(f.assessment.id);
  });
  it('переход после вызова — в конец; обмены инвалидируются, закрытое окно не мешает переходу', async () => {
    const f = await fixture('individual'); const a = await enroll(f); const b = await enroll(f, 1, f.teacher.id);
    await queue.teacherAction(a, f.responsible.id, 'call'); await assessments.transition(f.assessment.id, f.responsible.id, 'close-window');
    await queue.changeTeacher(a, f.students[0]!.id, f.teacher.id);
    const moved = await db.queueEntry.findUniqueOrThrow({ where: { id: a } });
    expect(moved).toMatchObject({ status: 'WAITING', teacherId: f.teacher.id, position: 2, calledById: null });
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: b } })).position).toBe(1);
    expect(await db.notification.count({ where: { userId: f.responsible.id, type: 'entry:transferred' } })).toBe(1);
  });
  it('гонка вызов/переход сохраняет разрешённый переход после вызова', async () => {
    const f = await fixture('individual'); const a = await enroll(f); await enroll(f, 1, f.teacher.id);
    const results = await Promise.allSettled([queue.teacherAction(a, f.responsible.id, 'call'), queue.changeTeacher(a, f.students[0]!.id, f.teacher.id)]);
    expect(results[1]?.status).toBe('fulfilled');
    expect(await db.queueEntry.findUniqueOrThrow({ where: { id: a } })).toMatchObject({ status: 'WAITING', teacherId: f.teacher.id, calledById: null, position: 2 });
    await dense(f.assessment.id);
  });
  it('нельзя отменять после вызова, переходить в общей очереди или во время приёма', async () => {
    const common = await fixture(); const id = await enroll(common);
    await queue.teacherAction(id, common.responsible.id, 'call');
    await expect(queue.cancel(id, common.students[0]!.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(queue.changeTeacher(id, common.students[0]!.id, common.teacher.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    const individual = await fixture('individual'); const own = await enroll(individual);
    await queue.teacherAction(own, individual.responsible.id, 'call'); await queue.teacherAction(own, individual.responsible.id, 'start');
    await expect(queue.changeTeacher(own, individual.students[0]!.id, individual.teacher.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('гонка начало приёма/переход даёт один непротиворечивый результат', async () => {
    const f = await fixture('individual'); const id = await enroll(f); await queue.teacherAction(id, f.responsible.id, 'call');
    const result = await Promise.allSettled([queue.teacherAction(id, f.responsible.id, 'start'), queue.changeTeacher(id, f.students[0]!.id, f.teacher.id)]);
    expect(result.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    const entry = await db.queueEntry.findUniqueOrThrow({ where: { id } });
    expect(entry.status === 'IN_PROGRESS' ? entry.calledById : entry.teacherId).toBe(entry.status === 'IN_PROGRESS' ? f.responsible.id : f.teacher.id);
  });
  it('невалидный целевой преподаватель откатывает переход; отмена и повторная запись теряют приоритет', async () => {
    const f = await fixture('individual'); const a = await enroll(f); await enroll(f, 1);
    await expect(queue.changeTeacher(a, f.students[0]!.id, f.observer.id)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: a } })).position).toBe(1);
    await queue.cancel(a, f.students[0]!.id); const next = await enroll(f);
    expect(await db.queueEntry.findUniqueOrThrow({ where: { id: next } })).toMatchObject({ position: 2, originalPosition: 3 });
  });
  it('сдвиг номеров из-за вызова третьего студента не отменяет обмен двух ожидающих', async () => {
    const f = await fixture(); await enroll(f); const b = await enroll(f, 1), c = await enroll(f, 2);
    const swap = await queue.requestSwap(b, f.students[1]!.id, c);
    await queue.callNext(f.assessment.id, f.responsible.id);
    expect((await db.swapRequest.findUniqueOrThrow({ where: { id: swap.id } })).status).toBe('PENDING');
    await queue.resolveSwap(swap.id, f.students[2]!.id, 'accept'); await dense(f.assessment.id);
  });
});

describe('Сдача и недоступность преподавателя', () => {
  it('чужой вызванный недоступен; пропуск возвращает в конец, неявка завершает запись', async () => {
    const f = await fixture(); const a = await enroll(f); await enroll(f, 1);
    await queue.teacherAction(a, f.responsible.id, 'call');
    await expect(queue.teacherAction(a, f.teacher.id, 'start')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await queue.teacherAction(a, f.responsible.id, 'skip');
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: a } })).position).toBe(2);
    await queue.teacherAction(a, f.responsible.id, 'call'); await queue.teacherAction(a, f.responsible.id, 'no-show');
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: a } })).status).toBe('NO_SHOW');
  });
  it('удаление принимающего индивидуальной очереди оставляет выбор студенту', async () => {
    const f = await fixture('individual'); const a = await enroll(f, 0, f.teacher.id); const b = await enroll(f, 1, f.teacher.id);
    await queue.teacherAction(a, f.teacher.id, 'call'); await assessments.removeTeacher(f.assessment.id, f.responsible.id, f.teacher.id);
    for (const id of [a, b]) expect(await db.queueEntry.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'WAITING', teacherId: null, queueKey: null, position: null });
    await queue.changeTeacher(a, f.students[0]!.id, f.responsible.id);
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: a } })).position).toBe(1);
    await expect(queue.callNext(f.assessment.id, f.teacher.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('в общей очереди удаление принимающего возвращает на сохранённое место вызова', async () => {
    const f = await fixture(); const a = await enroll(f), b = await enroll(f, 1), c = await enroll(f, 2);
    await queue.teacherAction(b, f.teacher.id, 'call'); await assessments.removeTeacher(f.assessment.id, f.responsible.id, f.teacher.id);
    expect((await db.queueEntry.findMany({ where: { assessmentId: f.assessment.id, status: 'WAITING' }, orderBy: { position: 'asc' } })).map((entry) => entry.id)).toEqual([a, b, c]); await dense(f.assessment.id);
  });
  it('удаление принимающего во время приёма и последнего принимающего запрещено', async () => {
    const f = await fixture(); const a = await enroll(f); await queue.teacherAction(a, f.teacher.id, 'call'); await queue.teacherAction(a, f.teacher.id, 'start');
    await expect(assessments.removeTeacher(f.assessment.id, f.responsible.id, f.teacher.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    await queue.teacherAction(a, f.teacher.id, 'complete', 'passed');
    await assessments.removeTeacher(f.assessment.id, f.responsible.id, f.teacher.id);
    await expect(assessments.removeTeacher(f.assessment.id, f.responsible.id, f.responsible.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('завершение сохраняет результат и помечает неявкой ожидающих/вызванных', async () => {
    const f = await fixture(); const a = await enroll(f), b = await enroll(f, 1); await enroll(f, 2);
    await queue.teacherAction(a, f.responsible.id, 'call'); await queue.teacherAction(a, f.responsible.id, 'start');
    await expect(assessments.transition(f.assessment.id, f.responsible.id, 'finish')).rejects.toMatchObject({ code: 'CONFLICT' });
    await queue.teacherAction(a, f.responsible.id, 'complete', 'passed'); await queue.teacherAction(b, f.teacher.id, 'call');
    await assessments.transition(f.assessment.id, f.teacher.id, 'finish');
    expect((await db.queueEntry.findUniqueOrThrow({ where: { id: a } })).result).toBe('PASSED');
    expect(await db.queueEntry.count({ where: { assessmentId: f.assessment.id, status: 'NO_SHOW' } })).toBe(2);
    await expect(enroll(f, 3)).rejects.toMatchObject({ code: 'WINDOW_CLOSED' });
  });
});

describe('Планировщик и фиксация событий', () => {
  it('пересечение окна и сдачи поддерживается сервером и планировщиком', async () => {
    const f = await fixture('common', false);
    await db.assessment.update({ where: { id: f.assessment.id }, data: { examStart: new Date(Date.now() - 1000) } });
    await tick(db); expect((await assessments.get(f.assessment.id, f.responsible.id))).toMatchObject({ status: 'running', registrationOpen: true });
    await enroll(f);
    await db.assessment.update({ where: { id: f.assessment.id }, data: { windowEnd: new Date(Date.now() - 1000) } });
    await tick(db); expect((await assessments.get(f.assessment.id, f.responsible.id))).toMatchObject({ status: 'running', registrationOpen: false });
    await expect(enroll(f, 1)).rejects.toMatchObject({ code: 'WINDOW_CLOSED' });
  });
  it('отмена конкурентно с планировщиком не переоткрывает сдачу и закрывает обмены', async () => {
    const f = await fixture(); const a = await enroll(f), b = await enroll(f, 1); const swap = await queue.requestSwap(a, f.students[0]!.id, b);
    await Promise.all([assessments.transition(f.assessment.id, f.responsible.id, 'cancel'), tick(db)]);
    expect((await db.assessment.findUniqueOrThrow({ where: { id: f.assessment.id } })).status).toBe('CANCELLED');
    expect(await db.queueEntry.count({ where: { assessmentId: f.assessment.id, status: 'CANCELLED' } })).toBe(2);
    expect((await db.swapRequest.findUniqueOrThrow({ where: { id: swap.id } })).status).toBe('CANCELLED');
  });
  it('ошибочная операция не публикует событий, успешная публикуется после коммита', async () => {
    const f = await fixture('individual'); const entry = await enroll(f);
    const seen: DomainEvent[] = []; const checks: Promise<boolean>[] = [];
    const listener = (event: DomainEvent) => {
      if (event.type === 'queue:changed' && event.assessmentId === f.assessment.id) {
        seen.push(event); checks.push(db.queueEntry.findUniqueOrThrow({ where: { id: entry } }).then((row) => row.teacherId === f.teacher.id));
      }
    };
    bus.on('event', listener);
    try {
      await expect(queue.changeTeacher(entry, f.students[0]!.id, randomUUID())).rejects.toMatchObject({ code: 'VALIDATION' }); expect(seen).toHaveLength(0);
      await queue.changeTeacher(entry, f.students[0]!.id, f.teacher.id);
      expect(seen).toHaveLength(1); expect(await Promise.all(checks)).toEqual([true]);
    } finally { bus.off('event', listener); }
  });
});
