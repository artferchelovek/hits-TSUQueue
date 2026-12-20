import { Prisma, type PrismaClient } from '@prisma/client';
import type { QueueSnapshot, QueueEntryDto } from '@tsuqueue/shared';
import { ApiError } from '../../lib/api-error.js';
import { assessmentDto, membership, requireLive, requireReceiving } from '../assessments/access.js';
import { registrationOpen } from '../assessments/lifecycle.js';
import { withAssessmentTx, compactQueue, invalidateSwaps, notify, type QueueContext } from './repository.js';

const active = ['WAITING', 'CALLED', 'IN_PROGRESS'] as const;
const entryInclude = { user: { select: { fullName: true } } } satisfies Prisma.QueueEntryInclude;
type Entry = Prisma.QueueEntryGetPayload<{ include: typeof entryInclude }>;

export class QueueService {
  constructor(private db: PrismaClient) {}

  private changed(context: QueueContext, entryId?: string) {
    context.events.push({ type: 'queue:changed', assessmentId: context.assessment.id, queueKey: null });
    if (entryId) context.events.push({ type: 'entry:updated', entryId });
  }
  private async audit(context: QueueContext, actor: string, action: string, entryId: string, before: Prisma.InputJsonObject, after: Prisma.InputJsonObject) {
    await context.tx.auditLog.create({ data: { actorUserId: actor, action, entityType: 'QueueEntry', entityId: entryId, before, after } });
  }
  private async tail(context: QueueContext, key: string) {
    return (await context.tx.queueEntry.aggregate({ where: { assessmentId: context.assessment.id, queueKey: key, status: 'WAITING' }, _max: { position: true } }))._max.position ?? 0;
  }

  async snapshot(id: string, actor: string): Promise<QueueSnapshot> {
    return withAssessmentTx(this.db, id, async ({ tx, assessment }) => {
      const member = await membership(tx, assessment, actor);
      const entries = await tx.queueEntry.findMany({ where: { assessmentId: id, status: { in: [...active] } }, include: entryInclude, orderBy: [{ position: 'asc' }, { originalPosition: 'asc' }] });
      const own = await tx.queueEntry.findFirst({ where: { assessmentId: id, userId: actor }, include: entryInclude, orderBy: { originalPosition: 'desc' } });
      const members = await tx.subjectMember.findMany({ where: { subjectId: assessment.subjectId }, select: { userId: true, groupName: true } });
      const groups = new Map(members.map((row) => [row.userId, row.groupName]));
      const convert = (entry: Entry): QueueEntryDto => ({
        id: entry.id, userId: entry.userId, fullName: entry.user.fullName, group: groups.get(entry.userId) ?? null,
        teacherId: entry.teacherId, queueKey: entry.queueKey, calledById: entry.calledById,
        status: entry.status.toLowerCase() as QueueEntryDto['status'], position: entry.position, savedPosition: entry.savedPosition,
        createdAt: entry.createdAt.toISOString(), calledAt: entry.calledAt?.toISOString() ?? null,
        result: entry.userId === actor || member.role !== 'STUDENT' ? entry.result?.toLowerCase() as 'passed' | 'failed' ?? null : null,
      });
      const swaps = await tx.swapRequest.findMany({ where: { assessmentId: id, OR: [{ requesterEntry: { userId: actor } }, { targetEntry: { userId: actor } }] },
        include: { requesterEntry: { include: entryInclude }, targetEntry: { include: entryInclude } }, orderBy: { createdAt: 'desc' }, take: 50,
      });
      return { assessment: assessmentDto(assessment, member.role, actor), entries: entries.map(convert), myEntry: own ? convert(own) : null,
        swaps: swaps.map((swap) => ({ id: swap.id, requesterEntryId: swap.requesterEntryId, targetEntryId: swap.targetEntryId,
          requesterName: swap.requesterEntry.user.fullName, targetName: swap.targetEntry.user.fullName,
          status: swap.status.toLowerCase() as QueueSnapshot['swaps'][number]['status'],
        })),
      };
    });
  }

  async enroll(id: string, actor: string, teacherId?: string) {
    return withAssessmentTx(this.db, id, async (context) => {
      const { tx, assessment } = context;
      if ((await membership(tx, assessment, actor)).role !== 'STUDENT') throw ApiError.forbidden('Запись доступна только студентам предмета');
      if (!registrationOpen(assessment)) throw new ApiError('WINDOW_CLOSED', 'Окно записи закрыто');
      const existing = await tx.queueEntry.findFirst({ where: { assessmentId: id, userId: actor, status: { in: [...active] } } });
      if (existing) throw new ApiError('ALREADY_ENROLLED', 'У вас уже есть активная запись');
      if (assessment.mode === 'INDIVIDUAL' && !assessment.teachers.some((teacher) => teacher.userId === teacherId)) throw new ApiError('VALIDATION', 'Выберите принимающего преподавателя');
      if (assessment.mode === 'COMMON' && teacherId) throw new ApiError('VALIDATION', 'В общей очереди преподавателя выбирать не нужно');
      const key = assessment.mode === 'COMMON' ? 'common' : `teacher:${teacherId}`;
      const counter = await tx.assessment.update({ where: { id }, data: { registrationCounter: { increment: 1 } }, select: { registrationCounter: true } });
      const entry = await tx.queueEntry.create({ data: { assessmentId: id, userId: actor, teacherId: assessment.mode === 'COMMON' ? null : teacherId,
        queueKey: key, originalPosition: counter.registrationCounter, position: await this.tail(context, key) + 1,
      } });
      this.changed(context, entry.id);
      return { id: entry.id };
    });
  }

  private async entryContext<T>(id: string, operation: (context: QueueContext, entry: Entry) => Promise<T>) {
    const initial = await this.db.queueEntry.findUnique({ where: { id }, select: { assessmentId: true } });
    if (!initial) throw ApiError.notFound('Запись не найдена');
    return withAssessmentTx(this.db, initial.assessmentId, async (context) => {
      const entry = await context.tx.queueEntry.findUnique({ where: { id }, include: entryInclude });
      if (!entry) throw ApiError.notFound('Запись не найдена');
      return operation(context, entry);
    });
  }

  async cancel(id: string, actor: string) {
    return this.entryContext(id, async (context, entry) => {
      await membership(context.tx, context.assessment, actor);
      if (entry.userId !== actor) throw ApiError.forbidden();
      if (entry.status === 'CANCELLED') return;
      requireLive(context.assessment);
      if (entry.status !== 'WAITING') throw new ApiError('CONFLICT', 'Отмена доступна только ожидающему');
      await invalidateSwaps(context.tx, [id], context.events);
      await context.tx.queueEntry.update({ where: { id }, data: { status: 'CANCELLED', position: null, resolvedAt: new Date() } });
      await compactQueue(context.tx, entry.assessmentId, entry.queueKey);
      this.changed(context, id);
    });
  }

  async changeTeacher(id: string, actor: string, teacherId: string) {
    return this.entryContext(id, async (context, entry) => {
      const { tx, assessment, events } = context;
      await membership(tx, assessment, actor); requireLive(assessment);
      if (entry.userId !== actor) throw ApiError.forbidden();
      if (assessment.mode !== 'INDIVIDUAL' || !['WAITING', 'CALLED'].includes(entry.status)) throw new ApiError('CONFLICT', 'Переход недоступен для этой записи');
      if (!assessment.teachers.some((teacher) => teacher.userId === teacherId)) throw new ApiError('VALIDATION', 'Преподаватель не принимает этот коллоквиум');
      if (entry.teacherId === teacherId) return;
      await invalidateSwaps(tx, [id], events);
      const key = `teacher:${teacherId}`;
      await tx.queueEntry.update({ where: { id }, data: { teacherId, queueKey: key, status: 'WAITING', position: await this.tail(context, key) + 1,
        calledById: null, calledAt: null, savedPosition: null,
      } });
      await compactQueue(tx, entry.assessmentId, entry.queueKey);
      if (entry.calledById) await notify(tx, entry.calledById, 'entry:transferred', { entryId: id, assessmentId: entry.assessmentId }, events);
      await this.audit(context, actor, 'queue:change-teacher', id, { teacherId: entry.teacherId }, { teacherId });
      this.changed(context, id);
    });
  }

  private async call(context: QueueContext, entry: Entry, actor: string) {
    const { tx, assessment, events } = context;
    if (entry.status === 'CALLED' && entry.calledById === actor) return { id: entry.id };
    if (entry.status !== 'WAITING' || !entry.queueKey) throw new ApiError('ENTRY_GONE', 'Студент больше не ожидает в этой очереди');
    if (assessment.mode === 'INDIVIDUAL' && entry.teacherId !== actor) throw new ApiError('QUEUE_NOT_YOURS', 'Это очередь другого преподавателя');
    await invalidateSwaps(tx, [entry.id], events);
    await tx.queueEntry.update({ where: { id: entry.id }, data: { status: 'CALLED', savedPosition: entry.position, position: null, calledById: actor, calledAt: new Date() } });
    await compactQueue(tx, assessment.id, entry.queueKey);
    await this.audit(context, actor, 'queue:call', entry.id, { position: entry.position }, { calledById: actor });
    await notify(tx, entry.userId, 'entry:called', { entryId: entry.id, assessmentId: assessment.id, teacherId: actor }, events);
    this.changed(context, entry.id);
    return { id: entry.id };
  }

  async callNext(id: string, actor: string) {
    return withAssessmentTx(this.db, id, async (context) => {
      await requireReceiving(context.tx, context.assessment, actor);
      if (context.assessment.status !== 'RUNNING') throw new ApiError('CONFLICT', 'Сдача ещё не идёт');
      const key = context.assessment.mode === 'COMMON' ? 'common' : `teacher:${actor}`;
      const entry = await context.tx.queueEntry.findFirst({ where: { assessmentId: id, queueKey: key, status: 'WAITING' }, include: entryInclude, orderBy: { position: 'asc' } });
      if (!entry) throw ApiError.notFound('В очереди нет ожидающих');
      return this.call(context, entry, actor);
    });
  }

  async teacherAction(id: string, actor: string, action: 'call' | 'start' | 'skip' | 'no-show' | 'complete', result?: 'passed' | 'failed') {
    return this.entryContext(id, async (context, entry) => {
      const { tx, assessment, events } = context;
      await requireReceiving(tx, assessment, actor);
      if (assessment.status !== 'RUNNING') throw new ApiError('CONFLICT', 'Сдача не идёт');
      if (action === 'call') { await this.call(context, entry, actor); return; }
      if (entry.calledById !== actor) throw ApiError.forbidden('Эту запись вызвал другой преподаватель');
      if (action === 'start') {
        if (entry.status === 'IN_PROGRESS') return;
        if (entry.status !== 'CALLED') throw new ApiError('CONFLICT', 'Студент не вызван');
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'teacher:' + actor}, 0))`;
        if (await tx.queueEntry.findFirst({ where: { calledById: actor, status: 'IN_PROGRESS' } })) throw new ApiError('NOT_FREE', 'Сначала завершите текущий приём');
        await tx.queueEntry.update({ where: { id }, data: { status: 'IN_PROGRESS' } });
      } else if (action === 'complete') {
        if (entry.status === 'COMPLETED') return;
        if (entry.status !== 'IN_PROGRESS') throw new ApiError('CONFLICT', 'Сначала начните приём');
        await tx.queueEntry.update({ where: { id }, data: { status: 'COMPLETED', resolvedAt: new Date(), result: result === 'passed' ? 'PASSED' : result === 'failed' ? 'FAILED' : null } });
      } else if (action === 'skip') {
        if (entry.status !== 'CALLED') throw new ApiError('CONFLICT', 'Пропустить можно только вызванного');
        const key = assessment.mode === 'COMMON' ? 'common' : `teacher:${actor}`;
        await tx.queueEntry.update({ where: { id }, data: { status: 'WAITING', position: await this.tail(context, key) + 1, calledById: null, calledAt: null, savedPosition: null } });
      } else {
        if (entry.status === 'NO_SHOW') return;
        if (entry.status !== 'CALLED') throw new ApiError('CONFLICT', 'Неявка доступна только для вызванного');
        await tx.queueEntry.update({ where: { id }, data: { status: 'NO_SHOW', resolvedAt: new Date() } });
      }
      await this.audit(context, actor, `queue:${action}`, id, { status: entry.status }, { result: result ?? null });
      await notify(tx, entry.userId, 'entry:updated', { entryId: id, assessmentId: assessment.id }, events);
      this.changed(context, id);
    });
  }

  async requestSwap(id: string, actor: string, targetEntryId: string) {
    return this.entryContext(id, async (context, entry) => {
      const { tx, assessment, events } = context;
      await membership(tx, assessment, actor); requireLive(assessment);
      if (entry.userId !== actor) throw ApiError.forbidden();
      const target = await tx.queueEntry.findUnique({ where: { id: targetEntryId } });
      if (!target || target.assessmentId !== assessment.id || target.userId === actor || entry.status !== 'WAITING' || target.status !== 'WAITING' || !entry.queueKey || entry.queueKey !== target.queueKey) {
        throw new ApiError('CONFLICT', 'Обмен доступен только между ожидающими одной очереди');
      }
      if (await tx.swapRequest.findFirst({ where: { requesterEntryId: id, status: 'PENDING' } })) throw new ApiError('CONFLICT', 'У вас уже есть исходящий запрос');
      const swap = await tx.swapRequest.create({ data: { assessmentId: assessment.id, requesterEntryId: id, targetEntryId } });
      events.push({ type: 'swap:updated', swapRequestId: swap.id, requesterEntryId: id, targetEntryId, status: 'pending' });
      await notify(tx, target.userId, 'swap:requested', { swapRequestId: swap.id, assessmentId: assessment.id }, events, `swap:${swap.id}:pending:${target.userId}`);
      return { id: swap.id };
    });
  }

  async resolveSwap(id: string, actor: string, action: 'accept' | 'decline' | 'cancel') {
    const initial = await this.db.swapRequest.findUnique({ where: { id } });
    if (!initial) throw ApiError.notFound('Запрос обмена не найден');
    return withAssessmentTx(this.db, initial.assessmentId, async (context) => {
      const { tx, assessment, events } = context;
      await membership(tx, assessment, actor); requireLive(assessment);
      const swap = await tx.swapRequest.findUniqueOrThrow({ where: { id }, include: { requesterEntry: true, targetEntry: true } });
      const a = swap.requesterEntry, b = swap.targetEntry;
      if ((action === 'cancel' ? a.userId : b.userId) !== actor) throw ApiError.forbidden();
      const status = action === 'accept' ? 'ACCEPTED' : action === 'decline' ? 'DECLINED' : 'CANCELLED';
      if (swap.status === status) return;
      if (swap.status !== 'PENDING') throw new ApiError('POSITION_CHANGED', 'Запрос уже закрыт или условия обмена изменились');
      if (action === 'accept') {
        if (a.status !== 'WAITING' || b.status !== 'WAITING' || !a.queueKey || a.queueKey !== b.queueKey || a.position === null || b.position === null) throw new ApiError('POSITION_CHANGED', 'Условия обмена изменились');
        await tx.queueEntry.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { position: null } });
        await tx.queueEntry.update({ where: { id: a.id }, data: { position: b.position } });
        await tx.queueEntry.update({ where: { id: b.id }, data: { position: a.position } });
      }
      await tx.swapRequest.update({ where: { id }, data: { status, resolvedAt: new Date() } });
      if (action === 'accept') await invalidateSwaps(tx, [a.id, b.id], events);
      events.push({ type: 'swap:updated', swapRequestId: id, requesterEntryId: a.id, targetEntryId: b.id, status: status.toLowerCase() });
      await notify(tx, a.userId, 'swap:resolved', { swapRequestId: id, assessmentId: assessment.id, status: status.toLowerCase() }, events, `swap:${id}:${status.toLowerCase()}:${a.userId}`);
      this.changed(context);
    });
  }
}
