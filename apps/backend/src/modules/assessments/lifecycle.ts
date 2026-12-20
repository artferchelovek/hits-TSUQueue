import type { Assessment } from '@prisma/client';

export function registrationOpen(assessment: Assessment, now = new Date()): boolean {
  return !['DRAFT', 'FINISHED', 'CANCELLED'].includes(assessment.status)
    && !assessment.windowClosedAt && now >= assessment.windowStart && now < assessment.windowEnd;
}

export function lifecycle(assessment: Assessment, now = new Date()) {
  if (['DRAFT', 'FINISHED', 'CANCELLED'].includes(assessment.status)) return { status: assessment.status, startedAt: assessment.startedAt, windowClosedAt: assessment.windowClosedAt, windowOpenedAt: assessment.windowOpenedAt };
  const startedAt = assessment.startedAt ?? (now >= assessment.examStart ? assessment.examStart : null);
  const windowClosedAt = assessment.windowClosedAt ?? (now >= assessment.windowEnd ? assessment.windowEnd : null);
  const status = startedAt ? 'RUNNING' : windowClosedAt ? 'CLOSED' : now >= assessment.windowStart ? 'OPEN' : 'AWAITING';
  const windowOpenedAt = assessment.windowOpenedAt ?? (now >= assessment.windowStart ? assessment.windowStart : null);
  return { status, startedAt, windowClosedAt, windowOpenedAt } as const;
}
