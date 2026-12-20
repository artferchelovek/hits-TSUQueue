import { z } from 'zod';

const Mode = z.enum(['common', 'individual']);
const Status = z.enum(['draft', 'awaiting', 'open', 'closed', 'running', 'finished', 'cancelled']);
const EntryStatus = z.enum(['waiting', 'called', 'in_progress', 'completed', 'cancelled', 'no_show']);
export const CreateAssessment = z.object({
  title: z.string().trim().min(2).max(200), description: z.string().trim().max(2000).default(''),
  mode: Mode, windowStart: z.string().datetime(), windowEnd: z.string().datetime(), examStart: z.string().datetime(),
  teacherIds: z.array(z.string().uuid()).min(1).max(50).refine((ids) => new Set(ids).size === ids.length),
}).strict().refine((value) => new Date(value.windowEnd) > new Date(value.windowStart), { message: 'Закрытие записи должно быть позже открытия', path: ['windowEnd'] });
export type CreateAssessment = z.infer<typeof CreateAssessment>;
export const EditAssessment = z.object({
  title: z.string().trim().min(2).max(200).optional(), description: z.string().trim().max(2000).optional(),
  mode: Mode.optional(), windowStart: z.string().datetime().optional(), windowEnd: z.string().datetime().optional(), examStart: z.string().datetime().optional(),
}).strict().refine((value) => Object.keys(value).length > 0);
export type EditAssessment = z.infer<typeof EditAssessment>;
export const AssessmentDto = z.object({
  id: z.string().uuid(), subjectId: z.string().uuid(), title: z.string(), description: z.string().nullable(),
  mode: Mode, status: Status, windowStart: z.string().datetime(), windowEnd: z.string().datetime(), examStart: z.string().datetime(),
  registrationOpen: z.boolean(), canManage: z.boolean(), canReceive: z.boolean(),
  role: z.enum(['responsible', 'teacher', 'student']).nullable(),
  teachers: z.array(z.object({ userId: z.string().uuid(), fullName: z.string() })),
});
export type AssessmentDto = z.infer<typeof AssessmentDto>;
export const QueueEntryDto = z.object({
  id: z.string().uuid(), userId: z.string().uuid(), fullName: z.string(), group: z.string().nullable(),
  teacherId: z.string().nullable(), queueKey: z.string().nullable(), calledById: z.string().nullable(),
  status: EntryStatus, position: z.number().nullable(), savedPosition: z.number().nullable(),
  createdAt: z.string().datetime(), calledAt: z.string().datetime().nullable(), result: z.enum(['passed', 'failed']).nullable(),
});
export type QueueEntryDto = z.infer<typeof QueueEntryDto>;
export const SwapDto = z.object({
  id: z.string().uuid(), requesterEntryId: z.string(), targetEntryId: z.string(),
  requesterName: z.string(), targetName: z.string(),
  status: z.enum(['pending', 'accepted', 'declined', 'cancelled']),
});
export type SwapDto = z.infer<typeof SwapDto>;
export const QueueSnapshot = z.object({
  assessment: AssessmentDto, entries: z.array(QueueEntryDto), myEntry: QueueEntryDto.nullable(), swaps: z.array(SwapDto),
});
export type QueueSnapshot = z.infer<typeof QueueSnapshot>;
