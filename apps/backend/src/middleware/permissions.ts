import { z } from 'zod';
import type { SubjectRole } from '@prisma/client';
import { asyncHandler } from '../lib/async-handler.js';
import { ApiError } from '../lib/api-error.js';
import { identity } from '../modules/auth/http.js';
import type { AuthService } from '../modules/auth/service.js';

export function requireAdmin(auth: AuthService) {
  return asyncHandler(async (_req, res, next) => {
    const session = identity(res);
    if (!session) throw ApiError.unauthorized();
    const user = await auth.db.user.findUnique({ where: { id: session.userId }, select: { isAdmin: true } });
    if (!user?.isAdmin) throw ApiError.forbidden();
    next();
  });
}

export function requireSubjectRole(auth: AuthService, roles: SubjectRole[], allowAdmin = false) {
  return asyncHandler(async (req, res, next) => {
    const session = identity(res);
    if (!session) throw ApiError.unauthorized();
    const subjectId = z.string().uuid().parse(req.params.id);
    if (allowAdmin) {
      const user = await auth.db.user.findUnique({ where: { id: session.userId }, select: { isAdmin: true } });
      if (user?.isAdmin) { next(); return; }
    }
    const member = await auth.db.subjectMember.findUnique({ where: { subjectId_userId: { subjectId, userId: session.userId } } });
    if (!member || !roles.includes(member.role)) throw ApiError.forbidden();
    next();
  });
}

export function requireSessionTeacher(auth: AuthService) {
  return asyncHandler(async (req, res, next) => {
    const session = identity(res);
    if (!session) throw ApiError.unauthorized();
    const assessmentId = z.string().uuid().parse(req.params.id);
    const teacher = await auth.db.sessionTeacher.findUnique({
      where: { assessmentId_userId: { assessmentId, userId: session.userId } },
    });
    // У администратора нет автоматических полномочий принимающего.
    if (!teacher) throw ApiError.forbidden();
    next();
  });
}
