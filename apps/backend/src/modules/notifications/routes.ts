import { Router } from 'express';
import { z } from 'zod';
import { NotificationPreferences, PushRegistration } from '@tsuqueue/shared';
import { asyncHandler } from '../../lib/async-handler.js';
import { identity, requireAuth } from '../auth/http.js';
import type { NotificationService } from './service.js';

export function notificationRoutes(service: NotificationService) {
  const router = Router(); router.use(requireAuth);
  router.get('/notifications', asyncHandler(async (req, res) => {
    res.json(await service.list(identity(res)!.userId, z.string().uuid().optional().parse(req.query.cursor)));
  }));
  router.patch('/notifications/:id/read', asyncHandler(async (req, res) => { await service.read(identity(res)!.userId, z.string().uuid().parse(req.params.id)); res.status(204).end(); }));
  router.get('/notification-settings', asyncHandler(async (_req, res) => { res.json(await service.preferences(identity(res)!.userId)); }));
  router.put('/notification-settings', asyncHandler(async (req, res) => { res.json(await service.setPreferences(identity(res)!.userId, NotificationPreferences.parse(req.body))); }));
  router.get('/push/config', (_req, res) => { res.json(service.config()); });
  router.post('/push-subscriptions', asyncHandler(async (req, res) => { res.status(201).json(await service.subscribe(identity(res)!, PushRegistration.parse(req.body))); }));
  router.delete('/push-subscriptions/:id', asyncHandler(async (req, res) => { await service.unsubscribe(identity(res)!, z.string().uuid().parse(req.params.id)); res.status(204).end(); }));
  return router;
}
