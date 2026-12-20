import type { TeacherInvitationRequest, InvitationResponse } from '@tsuqueue/shared';
import type { PrismaClient, Prisma } from '@prisma/client';
import { ApiError } from '../../lib/api-error.js';
import type { Mailer } from '../../plugins/mailer.js';
import { hashToken, newToken } from '../auth/tokens.js';

export class InvitationService {
  constructor(private db: PrismaClient, private mailer: Mailer, private appUrl: string) {}

  async prepare(tx: Prisma.TransactionClient, email: string, role: 'STUDENT' | 'TEACHER', subjectId: string | null) {
    const token = newToken();
    await tx.invitation.updateMany({ where: { email, usedAt: null }, data: { usedAt: new Date() } });
    const invitation = await tx.invitation.create({ data: {
      email, role, subjectId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 72 * 3600_000),
    } });
    return { token, invitation };
  }

  async deliver(pending: Awaited<ReturnType<InvitationService['prepare']>>, userId: string): Promise<InvitationResponse> {
    const { token, invitation } = pending;
    const url = new URL('/activate', this.appUrl);
    url.hash = new URLSearchParams({ token }).toString();
    try {
      await this.mailer.sendInvitation({ to: invitation.email, url: url.toString(), expiresAt: invitation.expiresAt });
    } catch {
      // Не оставляем рабочую ссылку после неуспешной доставки; повторная
      // отправка создаст новую. Не откатываем чужое параллельное приглашение.
      await this.db.invitation.updateMany({ where: { id: invitation.id, usedAt: null }, data: { usedAt: new Date() } });
      throw new ApiError('MAIL_UNAVAILABLE', 'Не удалось отправить письмо. Проверьте SMTP и повторите приглашение.');
    }
    return { userId, expiresAt: invitation.expiresAt.toISOString(), delivery: 'sent' };
  }

  async inviteTeacher(input: TeacherInvitationRequest): Promise<InvitationResponse> {
    const pending = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.email}, 0))`;
      const existing = await tx.user.findUnique({ where: { email: input.email } });
      const user = existing
        ? await tx.user.update({ where: { id: existing.id }, data: { teacherRegisteredAt: existing.teacherRegisteredAt ?? new Date() } })
        : await tx.user.create({ data: { email: input.email, fullName: input.fullName, teacherRegisteredAt: new Date() } });
      if (user.activatedAt) return { userId: user.id, activatedAt: user.activatedAt, prepared: null };
      return { userId: user.id, activatedAt: null, prepared: await this.prepare(tx, user.email, 'TEACHER', null) };
    });
    if (!pending.prepared) return { userId: pending.userId, delivery: 'not_needed' };
    return this.deliver(pending.prepared, pending.userId);
  }

  async resend(userId: string, subjectId?: string): Promise<InvitationResponse> {
    const existing = await this.db.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!existing) throw ApiError.notFound('Пользователь не найден');
    const pending = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${existing.email}, 0))`;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      if (user.activatedAt) throw new ApiError('CONFLICT', 'Аккаунт уже активирован');
      if (subjectId) {
        const member = await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId, userId } } });
        if (member?.role !== 'STUDENT') throw ApiError.notFound('Студент не найден в предмете');
      } else {
        const invitation = await tx.invitation.findFirst({ where: { email: user.email, role: 'TEACHER', subjectId: null } });
        if (!invitation) throw ApiError.notFound('Приглашение преподавателя не найдено');
      }
      return this.prepare(tx, user.email, subjectId ? 'STUDENT' : 'TEACHER', subjectId ?? null);
    });
    return this.deliver(pending, userId);
  }
}
