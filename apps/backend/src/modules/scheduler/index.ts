import type { PrismaClient } from '@prisma/client';
import { logger } from '../../lib/logger.js';
import { withAssessmentTx } from '../queue/repository.js';

// Окно записи и начало сдачи независимы. Тот же lock используется командами
// преподавателя; обновление после ручного завершения/отмены невозможно.
export async function tick(prisma: PrismaClient): Promise<void> {
  const rows = await prisma.assessment.findMany({ where: { status: { in: ['AWAITING', 'OPEN', 'CLOSED', 'RUNNING'] } }, select: { id: true } });
  for (const row of rows) {
    try { await withAssessmentTx(prisma, row.id, async () => {}); }
    catch (err) { logger.error({ err, assessmentId: row.id }, 'scheduler: ошибка перехода'); }
  }
}
export function startScheduler(prisma: PrismaClient): { stop: () => void } {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void tick(prisma).catch((err: unknown) => logger.error({ err }, 'scheduler: ошибка'))
      .finally(() => { running = false; });
  }, 15_000);
  return { stop: () => clearInterval(timer) };
}
