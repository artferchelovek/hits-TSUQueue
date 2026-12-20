import { Router } from 'express';
import { z } from 'zod';
import { CreateAssessment, EditAssessment } from '@tsuqueue/shared';
import { asyncHandler } from '../../lib/async-handler.js';
import { identity, requireAuth } from '../auth/http.js';
import type { AssessmentService } from './service.js';
import type { QueueService } from '../queue/service.js';

const uuid = (value: unknown) => z.string().uuid().parse(value);
export function assessmentRoutes(service: AssessmentService, queue: QueueService) {
  const router = Router(); router.use(requireAuth);
  router.get('/subjects/:id/assessments', asyncHandler(async (req, res) => { res.json(await service.list(uuid(req.params.id), identity(res)!.userId)); }));
  router.post('/subjects/:id/assessments', asyncHandler(async (req, res) => { res.status(201).json(await service.create(uuid(req.params.id), CreateAssessment.parse(req.body), identity(res)!.userId)); }));
  router.get('/assessments/:id', asyncHandler(async (req, res) => { res.json(await service.get(uuid(req.params.id), identity(res)!.userId)); }));
  router.patch('/assessments/:id', asyncHandler(async (req, res) => { res.json(await service.edit(uuid(req.params.id), EditAssessment.parse(req.body), identity(res)!.userId)); }));
  for (const [path, action] of [['publish', 'publish'], ['start', 'start'], ['window/close', 'close-window'], ['finish', 'finish'], ['cancel', 'cancel']] as const) {
    router.post(`/assessments/:id/${path}`, asyncHandler(async (req, res) => { await service.transition(uuid(req.params.id), identity(res)!.userId, action); res.status(204).end(); }));
  }
  router.post('/assessments/:id/teachers', asyncHandler(async (req, res) => { await service.addTeacher(uuid(req.params.id), identity(res)!.userId, z.object({ userId: z.string().uuid() }).strict().parse(req.body).userId); res.status(204).end(); }));
  router.delete('/assessments/:id/teachers/:userId', asyncHandler(async (req, res) => { await service.removeTeacher(uuid(req.params.id), identity(res)!.userId, uuid(req.params.userId)); res.status(204).end(); }));
  router.get('/assessments/:id/queue', asyncHandler(async (req, res) => { res.json(await queue.snapshot(uuid(req.params.id), identity(res)!.userId)); }));
  router.get('/assessments/:id/me', asyncHandler(async (req, res) => { const data = await queue.snapshot(uuid(req.params.id), identity(res)!.userId); res.json({ entry: data.myEntry, swaps: data.swaps }); }));
  router.post('/assessments/:id/entries', asyncHandler(async (req, res) => { res.status(201).json(await queue.enroll(uuid(req.params.id), identity(res)!.userId, z.object({ teacherId: z.string().uuid().optional() }).strict().parse(req.body ?? {}).teacherId)); }));
  router.delete('/entries/:id', asyncHandler(async (req, res) => { await queue.cancel(uuid(req.params.id), identity(res)!.userId); res.status(204).end(); }));
  router.post('/entries/:id/change-teacher', asyncHandler(async (req, res) => { await queue.changeTeacher(uuid(req.params.id), identity(res)!.userId, z.object({ teacherId: z.string().uuid() }).strict().parse(req.body).teacherId); res.status(204).end(); }));
  router.post('/assessments/:id/call-next', asyncHandler(async (req, res) => { res.json(await queue.callNext(uuid(req.params.id), identity(res)!.userId)); }));
  for (const action of ['call', 'start', 'skip', 'no-show', 'complete'] as const) {
    router.post(`/entries/:id/${action}`, asyncHandler(async (req, res) => {
      const input = z.object({ result: z.enum(['passed', 'failed']).optional() }).strict().parse(req.body ?? {});
      await queue.teacherAction(uuid(req.params.id), identity(res)!.userId, action, input.result); res.status(204).end();
    }));
  }
  router.post('/entries/:id/swap-requests', asyncHandler(async (req, res) => { res.status(201).json(await queue.requestSwap(uuid(req.params.id), identity(res)!.userId, z.object({ targetEntryId: z.string().uuid() }).strict().parse(req.body).targetEntryId)); }));
  for (const action of ['accept', 'decline', 'cancel'] as const) {
    router.post(`/swap-requests/:id/${action}`, asyncHandler(async (req, res) => { await queue.resolveSwap(uuid(req.params.id), identity(res)!.userId, action); res.status(204).end(); }));
  }
  return router;
}
