import { Router } from 'express';
import { z } from 'zod';
import { TeacherInvitationRequest } from '@tsuqueue/shared';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAdmin, requireSubjectRole } from '../../middleware/permissions.js';
import { authRateLimit, requireAuth } from '../auth/http.js';
import type { AuthService } from '../auth/service.js';
import type { InvitationService } from './service.js';

export function invitationRoutes(auth: AuthService, invitations: InvitationService): Router {
  const router = Router();
  const limit = authRateLimit();
  router.post('/users/teachers', requireAuth, requireAdmin(auth), limit, asyncHandler(async (req, res) => {
    res.status(201).json(await invitations.inviteTeacher(TeacherInvitationRequest.parse(req.body)));
  }));
  router.post('/users/:userId/invitation/resend', requireAuth, requireAdmin(auth), limit, asyncHandler(async (req, res) => {
    res.json(await invitations.resend(z.string().uuid().parse(req.params.userId)));
  }));
  router.post('/subjects/:id/invitations/:userId/resend', requireAuth,
    requireSubjectRole(auth, ['RESPONSIBLE'], true), limit, asyncHandler(async (req, res) => {
      res.json(await invitations.resend(z.string().uuid().parse(req.params.userId), z.string().uuid().parse(req.params.id)));
    }));
  return router;
}
