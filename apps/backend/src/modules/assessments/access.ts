import type { Prisma } from '@prisma/client';
import type { AssessmentDto } from '@tsuqueue/shared';
import { ApiError } from '../../lib/api-error.js';
import type { AssessmentRow } from '../queue/repository.js';
import { registrationOpen } from './lifecycle.js';

export async function membership(tx: Prisma.TransactionClient, assessment: AssessmentRow, actor: string) {
  const member = await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId: assessment.subjectId, userId: actor } } });
  if (!member) throw ApiError.forbidden();
  if (assessment.status === 'DRAFT' && member.role !== 'RESPONSIBLE') throw ApiError.notFound('Коллоквиум не найден');
  return member;
}
export async function requireResponsible(tx: Prisma.TransactionClient, assessment: AssessmentRow, actor: string) {
  const member = await membership(tx, assessment, actor);
  if (member.role !== 'RESPONSIBLE') throw ApiError.forbidden();
  return member;
}
export async function requireReceiving(tx: Prisma.TransactionClient, assessment: AssessmentRow, actor: string) {
  const member = await membership(tx, assessment, actor);
  if (member.role === 'STUDENT' || !assessment.teachers.some((teacher) => teacher.userId === actor)) throw ApiError.forbidden('Вы не принимающий этого коллоквиума');
  return member;
}
export function requireLive(assessment: AssessmentRow) {
  if (['DRAFT', 'FINISHED', 'CANCELLED'].includes(assessment.status)) throw new ApiError('CONFLICT', 'Коллоквиум не активен');
}
export function assessmentDto(assessment: AssessmentRow, role: 'RESPONSIBLE' | 'TEACHER' | 'STUDENT', actor: string): AssessmentDto {
  return {
    id: assessment.id, subjectId: assessment.subjectId, title: assessment.title, description: assessment.description,
    mode: assessment.mode.toLowerCase() as AssessmentDto['mode'], status: assessment.status.toLowerCase() as AssessmentDto['status'],
    windowStart: assessment.windowStart.toISOString(), windowEnd: assessment.windowEnd.toISOString(), examStart: assessment.examStart.toISOString(),
    registrationOpen: registrationOpen(assessment), canManage: role === 'RESPONSIBLE',
    canReceive: role !== 'STUDENT' && assessment.teachers.some((teacher) => teacher.userId === actor),
    role: role.toLowerCase() as AssessmentDto['role'],
    teachers: assessment.teachers.map((teacher) => ({ userId: teacher.userId, fullName: teacher.user.fullName })),
  };
}
