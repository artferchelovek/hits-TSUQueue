import { z } from 'zod';

const Role = z.enum(['responsible', 'teacher', 'student']);
export const CreateSubject = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).default(''),
}).strict();
export type CreateSubject = z.infer<typeof CreateSubject>;
export const UpdateSubject = CreateSubject.partial().refine((value) => Object.keys(value).length > 0);
export const AssignTeacher = z.object({ userId: z.string().uuid() }).strict();
export const AssignResponsible = AssignTeacher.extend({ enabled: z.boolean().default(true) });
export const SubjectSummary = z.object({
  id: z.string().uuid(), title: z.string(), description: z.string().nullable(),
  role: Role.nullable(), canManage: z.boolean(),
  students: z.number(), teachers: z.number(), activeAssessments: z.number(),
  responsibles: z.array(z.object({ userId: z.string().uuid(), fullName: z.string() })),
});
export type SubjectSummary = z.infer<typeof SubjectSummary>;
export const SubjectMemberDto = z.object({
  userId: z.string().uuid(), fullName: z.string(), role: Role, group: z.string().nullable(),
  email: z.string().optional(), activated: z.boolean().optional(),
});
export type SubjectMemberDto = z.infer<typeof SubjectMemberDto>;
export const TeacherCandidate = z.object({
  userId: z.string().uuid(), fullName: z.string(), email: z.string(), activated: z.boolean(),
});
export type TeacherCandidate = z.infer<typeof TeacherCandidate>;
export const ImportReport = z.object({
  preview: z.boolean(), total: z.number(), created: z.number(), linked: z.number(), skipped: z.number(),
  invited: z.number(), mailFailed: z.number(),
  rows: z.array(z.object({
    line: z.number(), email: z.string(), fullName: z.string(), group: z.string().nullable(),
    status: z.enum(['created', 'linked', 'already_member', 'error']),
    message: z.string().optional(), mailStatus: z.enum(['pending', 'sent', 'failed', 'not_needed']).optional(),
  })),
});
export type ImportReport = z.infer<typeof ImportReport>;
