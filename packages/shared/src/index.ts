import { z } from 'zod';

// ---------- Роли и справочники (ROLES.md, DATA_MODEL.md) ----------

export const SubjectRole = z.enum(['responsible', 'teacher', 'student']);
export type SubjectRole = z.infer<typeof SubjectRole>;

export const AssessmentMode = z.enum(['common', 'individual']);
export type AssessmentMode = z.infer<typeof AssessmentMode>;

export const AssessmentStatus = z.enum([
  'draft',
  'awaiting',
  'open',
  'closed',
  'running',
  'finished',
  'cancelled',
]);
export type AssessmentStatus = z.infer<typeof AssessmentStatus>;

export const QueueEntryStatus = z.enum([
  'waiting',
  'called',
  'in_progress',
  'completed',
  'cancelled',
  'no_show',
]);
export type QueueEntryStatus = z.infer<typeof QueueEntryStatus>;

export const EntryResult = z.enum(['passed', 'failed']);
export type EntryResult = z.infer<typeof EntryResult>;

export const SwapRequestStatus = z.enum(['pending', 'accepted', 'declined', 'cancelled']);
export type SwapRequestStatus = z.infer<typeof SwapRequestStatus>;

// Активные статусы записи — один студент, одна активная запись на коллоквиум
export const ACTIVE_ENTRY_STATUSES: readonly QueueEntryStatus[] = ['waiting', 'called', 'in_progress'];

// ---------- Контракт ошибок (API.md) ----------

export const ApiErrorCode = z.enum([
  'INTERNAL',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION',
  'CONFLICT',
  'ENTRY_GONE',
  'POSITION_CHANGED',
  'NOT_FREE',
  'WINDOW_CLOSED',
  'ALREADY_ENROLLED',
  'QUEUE_NOT_YOURS',
  'INVALID_INVITATION',
  'RATE_LIMITED',
  'MAIL_UNAVAILABLE',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export const ApiErrorBody = z.object({
  error: z.object({
    code: ApiErrorCode,
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

// ---------- Запросы авторизации ----------

export const LoginRequest = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const ActivateRequest = z.object({
  token: z.string().min(20).max(128),
  password: z.string().min(8).max(128),
});
export type ActivateRequest = z.infer<typeof ActivateRequest>;

export const TeacherInvitationRequest = z.object({
  email: LoginRequest.shape.email,
  fullName: z.string().trim().min(2).max(200),
}).strict();
export type TeacherInvitationRequest = z.infer<typeof TeacherInvitationRequest>;

export const AuthUser = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string(),
  isAdmin: z.boolean(),
  memberships: z.array(z.object({
    subjectId: z.string().uuid(),
    title: z.string(),
    role: SubjectRole,
    group: z.string().nullable(),
  })),
});
export type AuthUser = z.infer<typeof AuthUser>;

export const AuthResponse = z.object({
  user: AuthUser,
  expiresAt: z.string().datetime(),
});
export type AuthResponse = z.infer<typeof AuthResponse>;

export const InvitationResponse = z.discriminatedUnion('delivery', [
  z.object({ userId: z.string().uuid(), delivery: z.literal('sent'), expiresAt: z.string().datetime() }),
  z.object({ userId: z.string().uuid(), delivery: z.literal('not_needed') }),
]);
export type InvitationResponse = z.infer<typeof InvitationResponse>;

export * from './subjects.js';
export * from './assessments.js';
export * from './notifications.js';
