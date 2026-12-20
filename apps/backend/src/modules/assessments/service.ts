import type { PrismaClient, Prisma } from '@prisma/client';
import type { CreateAssessment, EditAssessment, AssessmentDto } from '@tsuqueue/shared';
import { ApiError } from '../../lib/api-error.js';
import { assessmentInclude, withAssessmentTx, invalidateSwaps, notify, writeOrder, type QueueContext } from '../queue/repository.js';
import { membership, requireResponsible, requireLive, assessmentDto } from './access.js';
import { lifecycle } from './lifecycle.js';
import { publish } from '../events/bus.js';

export class AssessmentService {
  constructor(private db: PrismaClient) {}

  private async teachers(tx: Prisma.TransactionClient, subjectId: string, ids: string[]) {
    const count = await tx.subjectMember.count({ where: { subjectId, userId: { in: ids }, role: { in: ['TEACHER', 'RESPONSIBLE'] } } });
    if (count !== ids.length) throw new ApiError('VALIDATION', 'Принимающие должны быть преподавателями этого предмета');
  }
  private async changed(context: QueueContext) {
    context.events.push({ type: 'assessment:status', assessmentId: context.assessment.id, status: context.assessment.status.toLowerCase() });
    const members = await context.tx.subjectMember.findMany({ where: { subjectId: context.assessment.subjectId }, select: { userId: true } });
    for (const member of members) context.events.push({ type: 'subjects:changed', userId: member.userId });
    context.events.push({ type: 'queue:changed', assessmentId: context.assessment.id, queueKey: null });
  }

  async list(subjectId: string, actor: string): Promise<AssessmentDto[]> {
    const member = await this.db.subjectMember.findUnique({ where: { subjectId_userId: { subjectId, userId: actor } } });
    if (!member) throw ApiError.forbidden();
    const rows = await this.db.assessment.findMany({ where: { subjectId, ...(member.role !== 'RESPONSIBLE' ? { status: { not: 'DRAFT' as const } } : {}) }, orderBy: [{ examStart: 'desc' }, { id: 'asc' }], select: { id: true } });
    return Promise.all(rows.map((row) => this.get(row.id, actor)));
  }
  async get(id: string, actor: string) {
    return withAssessmentTx(this.db, id, async ({ tx, assessment }) => assessmentDto(assessment, (await membership(tx, assessment, actor)).role, actor));
  }
  async create(subjectId: string, input: CreateAssessment, actor: string) {
    const row = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Subject" WHERE "id" = ${subjectId} FOR KEY SHARE`;
      const member = await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId, userId: actor } } });
      if (member?.role !== 'RESPONSIBLE') throw ApiError.forbidden('Создавать коллоквиумы может только ответственный');
      await this.teachers(tx, subjectId, input.teacherIds);
      return tx.assessment.create({ data: {
        subjectId, createdById: actor, title: input.title, description: input.description,
        mode: input.mode === 'common' ? 'COMMON' : 'INDIVIDUAL',
        windowStart: new Date(input.windowStart), windowEnd: new Date(input.windowEnd), examStart: new Date(input.examStart),
        teachers: { create: input.teacherIds.map((userId) => ({ userId })) },
      }, include: assessmentInclude });
    });
    publish({ type: 'subjects:changed', userId: actor });
    return assessmentDto(row, 'RESPONSIBLE', actor);
  }
  async edit(id: string, input: EditAssessment, actor: string) {
    await withAssessmentTx(this.db, id, async (context) => {
      const { tx, assessment } = context;
      await requireResponsible(tx, assessment, actor);
      if (['FINISHED', 'CANCELLED'].includes(assessment.status)) throw new ApiError('CONFLICT', 'Коллоквиум уже закрыт');
      if (input.mode && assessment.status !== 'DRAFT' && input.mode.toUpperCase() !== assessment.mode) throw new ApiError('CONFLICT', 'Режим очереди меняется только в черновике');
      if (assessment.startedAt && (input.windowStart || input.windowEnd || input.examStart)) throw new ApiError('CONFLICT', 'Расписание начавшейся сдачи уже зафиксировано');
      const windowStart = input.windowStart ? new Date(input.windowStart) : assessment.windowStart;
      const windowEnd = input.windowEnd ? new Date(input.windowEnd) : assessment.windowEnd;
      if (windowEnd <= windowStart) throw new ApiError('VALIDATION', 'Закрытие записи должно быть позже открытия');
      context.assessment = await tx.assessment.update({ where: { id }, data: {
        title: input.title, description: input.description, mode: input.mode ? input.mode === 'common' ? 'COMMON' : 'INDIVIDUAL' : undefined,
        windowStart, windowEnd, examStart: input.examStart ? new Date(input.examStart) : undefined,
      }, include: assessmentInclude });
      await this.changed(context);
    });
    return this.get(id, actor);
  }
  async transition(id: string, actor: string, action: 'publish' | 'start' | 'close-window' | 'finish' | 'cancel') {
    await withAssessmentTx(this.db, id, async (context) => {
      const { tx, assessment, events } = context;
      const member = await membership(tx, assessment, actor);
      if (action === 'finish') {
        if (member.role !== 'RESPONSIBLE' && (member.role === 'STUDENT' || !assessment.teachers.some((row) => row.userId === actor))) throw ApiError.forbidden();
      } else if (member.role !== 'RESPONSIBLE') throw ApiError.forbidden();
      if (action === 'publish') {
        if (assessment.status !== 'DRAFT') return;
        if (!assessment.teachers.length) throw new ApiError('CONFLICT', 'Добавьте принимающего преподавателя');
        const next = lifecycle({ ...assessment, status: 'AWAITING' });
        context.assessment = await tx.assessment.update({ where: { id }, data: next, include: assessmentInclude });
      } else if (action === 'start') {
        requireLive(assessment);
        context.assessment = await tx.assessment.update({ where: { id }, data: { status: 'RUNNING', startedAt: assessment.startedAt ?? new Date() }, include: assessmentInclude });
      } else if (action === 'close-window') {
        requireLive(assessment);
        context.assessment = await tx.assessment.update({ where: { id }, data: { windowClosedAt: assessment.windowClosedAt ?? new Date(), status: assessment.startedAt ? 'RUNNING' : 'CLOSED' }, include: assessmentInclude });
      } else {
        const terminal = action === 'finish' ? 'FINISHED' : 'CANCELLED';
        if (assessment.status === terminal) return;
        if (['FINISHED', 'CANCELLED'].includes(assessment.status)) throw new ApiError('CONFLICT', 'Коллоквиум уже закрыт');
        if (action === 'finish' && assessment.status !== 'RUNNING') throw new ApiError('CONFLICT', 'Сдача ещё не идёт');
        if (action === 'finish' && await tx.queueEntry.count({ where: { assessmentId: id, status: 'IN_PROGRESS' } })) throw new ApiError('CONFLICT', 'Сначала завершите начатые приёмы');
        const entries = await tx.queueEntry.findMany({ where: { assessmentId: id, status: { in: ['WAITING', 'CALLED', 'IN_PROGRESS'] } } });
        await invalidateSwaps(tx, entries.map((entry) => entry.id), events);
        await tx.queueEntry.updateMany({ where: { id: { in: entries.map((entry) => entry.id) } }, data: { status: action === 'finish' ? 'NO_SHOW' : 'CANCELLED', position: null, resolvedAt: new Date() } });
        context.assessment = await tx.assessment.update({ where: { id }, data: { status: terminal, windowClosedAt: assessment.windowClosedAt ?? new Date() }, include: assessmentInclude });
        const members = await tx.subjectMember.findMany({ where: { subjectId: assessment.subjectId }, select: { userId: true } });
        for (const row of members) await notify(tx, row.userId, `assessment:${terminal.toLowerCase()}`, { assessmentId: id }, events);
      }
      await this.changed(context);
    });
  }
  async addTeacher(id: string, actor: string, userId: string) {
    await withAssessmentTx(this.db, id, async (context) => {
      await requireResponsible(context.tx, context.assessment, actor);
      if (['FINISHED', 'CANCELLED'].includes(context.assessment.status)) throw new ApiError('CONFLICT', 'Коллоквиум закрыт');
      await this.teachers(context.tx, context.assessment.subjectId, [userId]);
      await context.tx.sessionTeacher.upsert({ where: { assessmentId_userId: { assessmentId: id, userId } }, create: { assessmentId: id, userId }, update: {} });
      await this.changed(context);
    });
  }
  async removeTeacher(id: string, actor: string, userId: string) {
    await withAssessmentTx(this.db, id, async (context) => {
      const { tx, assessment, events } = context;
      await requireResponsible(tx, assessment, actor);
      if (['FINISHED', 'CANCELLED'].includes(assessment.status)) throw new ApiError('CONFLICT', 'Коллоквиум закрыт');
      if (!assessment.teachers.some((row) => row.userId === userId)) return;
      if (assessment.teachers.length === 1) throw new ApiError('CONFLICT', 'Сначала добавьте замену последнему принимающему или отмените коллоквиум');
      if (await tx.queueEntry.count({ where: { assessmentId: id, calledById: userId, status: 'IN_PROGRESS' } })) throw new ApiError('CONFLICT', 'У преподавателя идёт приём');
      const affected = await tx.queueEntry.findMany({ where: { assessmentId: id, ...(assessment.mode === 'INDIVIDUAL' ? { teacherId: userId, status: { in: ['WAITING' as const, 'CALLED' as const] } } : { calledById: userId, status: 'CALLED' }) }, orderBy: [{ calledAt: 'desc' }, { originalPosition: 'desc' }] });
      await invalidateSwaps(tx, affected.map((entry) => entry.id), events);
      const waiting = assessment.mode === 'COMMON' ? await tx.queueEntry.findMany({ where: { assessmentId: id, status: 'WAITING' }, select: { id: true }, orderBy: { position: 'asc' } }) : [];
      const order = waiting.map((entry) => entry.id);
      for (const entry of affected) {
        await tx.queueEntry.update({ where: { id: entry.id }, data: { status: 'WAITING', teacherId: null, queueKey: assessment.mode === 'COMMON' ? 'common' : null, position: null, calledById: null, calledAt: null, savedPosition: null } });
        if (assessment.mode === 'COMMON') order.splice(Math.min(Math.max((entry.savedPosition ?? 1) - 1, 0), order.length), 0, entry.id);
        await notify(tx, entry.userId, 'teacher:unavailable', { assessmentId: id, teacherId: userId }, events);
      }
      if (assessment.mode === 'COMMON') await writeOrder(tx, order);
      await tx.sessionTeacher.delete({ where: { assessmentId_userId: { assessmentId: id, userId } } });
      await this.changed(context);
    });
  }
}
