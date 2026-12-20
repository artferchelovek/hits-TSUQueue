import type { Prisma, PrismaClient } from '@prisma/client';
import type { DomainEvent } from '../events/bus.js';
import { publish } from '../events/bus.js';
import { ApiError } from '../../lib/api-error.js';
import { lifecycle } from '../assessments/lifecycle.js';

export const assessmentInclude = { teachers: { include: { user: { select: { fullName: true } } } } } satisfies Prisma.AssessmentInclude;
export type AssessmentRow = Prisma.AssessmentGetPayload<{ include: typeof assessmentInclude }>;
export type QueueContext = { tx: Prisma.TransactionClient; assessment: AssessmentRow; events: DomainEvent[] };

export async function withAssessmentTx<T>(db: PrismaClient, id: string, operation: (context: QueueContext) => Promise<T>): Promise<T> {
  const events: DomainEvent[] = [];
  const result = await db.$transaction(async (tx) => {
    const initial = await tx.assessment.findUnique({ where: { id }, select: { subjectId: true } });
    if (!initial) throw ApiError.notFound('Коллоквиум не найден');
    // Такой порядок совместим с изменениями состава: Subject, затем assessment.
    await tx.$queryRaw`SELECT "id" FROM "Subject" WHERE "id" = ${initial.subjectId} FOR KEY SHARE`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
    let assessment = await tx.assessment.findUnique({ where: { id }, include: assessmentInclude });
    if (!assessment) throw ApiError.notFound('Коллоквиум не найден');
    const next = lifecycle(assessment);
    if (assessment.status !== next.status || String(assessment.startedAt) !== String(next.startedAt) || String(assessment.windowClosedAt) !== String(next.windowClosedAt) || String(assessment.windowOpenedAt) !== String(next.windowOpenedAt)) {
      assessment = await tx.assessment.update({ where: { id }, data: next, include: assessmentInclude });
      events.push({ type: 'assessment:status', assessmentId: id, status: assessment.status.toLowerCase() });
    }
    return operation({ tx, assessment, events });
  }, { maxWait: 15_000, timeout: 30_000 });
  events.forEach(publish);
  return result;
}

export async function writeOrder(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await tx.queueEntry.updateMany({ where: { id: { in: ids } }, data: { position: null } });
  for (const [index, id] of ids.entries()) await tx.queueEntry.update({ where: { id }, data: { position: index + 1 } });
}

export async function compactQueue(tx: Prisma.TransactionClient, assessmentId: string, queueKey: string | null) {
  if (!queueKey) return;
  const rows = await tx.queueEntry.findMany({ where: { assessmentId, queueKey, status: 'WAITING' }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
  await writeOrder(tx, rows.map((row) => row.id));
}

export async function invalidateSwaps(tx: Prisma.TransactionClient, ids: string[], events: DomainEvent[]) {
  const swaps = await tx.swapRequest.findMany({ where: { status: 'PENDING', OR: [{ requesterEntryId: { in: ids } }, { targetEntryId: { in: ids } }] } });
  await tx.swapRequest.updateMany({ where: { id: { in: swaps.map((swap) => swap.id) } }, data: { status: 'CANCELLED', resolvedAt: new Date() } });
  events.push(...swaps.map((swap) => ({ type: 'swap:updated' as const, swapRequestId: swap.id, requesterEntryId: swap.requesterEntryId, targetEntryId: swap.targetEntryId, status: 'cancelled' })));
}

export async function notify(tx: Prisma.TransactionClient, userId: string, type: string, payload: Prisma.InputJsonObject, events: DomainEvent[], dedupeKey?: string) {
  if (dedupeKey && !(await tx.notification.createMany({ data: [{ userId, type, payload, dedupeKey }], skipDuplicates: true })).count) return;
  const notification = dedupeKey ? await tx.notification.findUniqueOrThrow({ where: { dedupeKey } }) : await tx.notification.create({ data: { userId, type, payload } });
  events.push({ type: 'notification:new', userId, notificationId: notification.id });
}

// Операция состава предмета использует те же assessment-locks, что и будущие
// команды очереди. Сдвиги позиций не оставляют промежуточных дубликатов.
export async function cancelStudentEntries(tx: Prisma.TransactionClient, subjectId: string, userId: string): Promise<DomainEvent[]> {
  const active = ['WAITING', 'CALLED', 'IN_PROGRESS'] as const;
  const initial = await tx.queueEntry.findMany({ where: { userId, assessment: { subjectId }, status: { in: [...active] } } });
  for (const id of [...new Set(initial.map((entry) => entry.assessmentId))].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
  }
  const entries = await tx.queueEntry.findMany({ where: { userId, assessment: { subjectId }, status: { in: [...active] } } });
  if (!entries.length) return [];
  const ids = entries.map((entry) => entry.id);
  const swaps = await tx.swapRequest.findMany({ where: {
    status: 'PENDING', OR: [{ requesterEntryId: { in: ids } }, { targetEntryId: { in: ids } }],
  } });
  await tx.swapRequest.updateMany({ where: { id: { in: swaps.map((swap) => swap.id) } }, data: { status: 'CANCELLED', resolvedAt: new Date() } });
  await tx.queueEntry.updateMany({ where: { id: { in: ids } }, data: { status: 'CANCELLED', position: null, resolvedAt: new Date() } });
  const events: DomainEvent[] = entries.flatMap((entry) => [
    { type: 'entry:updated', entryId: entry.id },
    { type: 'queue:changed', assessmentId: entry.assessmentId, queueKey: entry.queueKey },
  ]);
  for (const entry of entries) {
    if (entry.queueKey) {
      const waiting = await tx.queueEntry.findMany({
        where: { assessmentId: entry.assessmentId, queueKey: entry.queueKey, status: 'WAITING' },
        orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true },
      });
      await tx.queueEntry.updateMany({ where: { id: { in: waiting.map((row) => row.id) } }, data: { position: null } });
      for (const [index, row] of waiting.entries()) {
        await tx.queueEntry.update({ where: { id: row.id }, data: { position: index + 1 } });
      }
    }
    for (const recipient of new Set([userId, entry.calledById].filter((id): id is string => !!id))) {
      const notification = await tx.notification.create({ data: {
        userId: recipient, type: 'entry:cancelled', payload: { entryId: entry.id, assessmentId: entry.assessmentId, reason: 'subject_membership_removed' },
      } });
      events.push({ type: 'notification:new', userId: recipient, notificationId: notification.id });
    }
  }
  events.push(...swaps.map((swap) => ({ type: 'swap:updated' as const, swapRequestId: swap.id,
    requesterEntryId: swap.requesterEntryId, targetEntryId: swap.targetEntryId, status: 'cancelled' })));
  return events;
}
