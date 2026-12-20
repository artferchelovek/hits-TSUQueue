import express, { Router } from 'express';
import { z } from 'zod';
import { CreateSubject, UpdateSubject, AssignResponsible, AssignTeacher } from '@tsuqueue/shared';
import { asyncHandler } from '../../lib/async-handler.js';
import { ApiError } from '../../lib/api-error.js';
import { identity, requireAuth } from '../auth/http.js';
import { SubjectService } from './service.js';

const uuid = (value: unknown) => z.string().uuid().parse(value);

export function subjectRoutes(service: SubjectService): Router {
  const router = Router();
  router.use(requireAuth);
  router.get('/users/teachers', asyncHandler(async (req, res) => {
    res.json(await service.candidates(identity(res)!.userId, req.query.subjectId ? uuid(req.query.subjectId) : undefined));
  }));
  router.get('/subjects', asyncHandler(async (_req, res) => { res.json(await service.list(identity(res)!.userId)); }));
  router.post('/subjects', asyncHandler(async (req, res) => {
    res.status(201).json(await service.create(CreateSubject.parse(req.body), identity(res)!.userId));
  }));
  router.get('/subjects/:id', asyncHandler(async (req, res) => { res.json(await service.get(uuid(req.params.id), identity(res)!.userId)); }));
  router.patch('/subjects/:id', asyncHandler(async (req, res) => {
    res.json(await service.update(uuid(req.params.id), UpdateSubject.parse(req.body), identity(res)!.userId));
  }));
  router.delete('/subjects/:id', asyncHandler(async (req, res) => {
    await service.remove(uuid(req.params.id), identity(res)!.userId); res.status(204).end();
  }));
  router.get('/subjects/:id/members', asyncHandler(async (req, res) => { res.json(await service.members(uuid(req.params.id), identity(res)!.userId)); }));
  router.post('/subjects/:id/teachers', asyncHandler(async (req, res) => {
    await service.assign(uuid(req.params.id), AssignTeacher.parse(req.body).userId, identity(res)!.userId); res.status(204).end();
  }));
  router.put('/subjects/:id/responsible', asyncHandler(async (req, res) => {
    const body = AssignResponsible.parse(req.body);
    await service.assign(uuid(req.params.id), body.userId, identity(res)!.userId, body.enabled); res.status(204).end();
  }));
  router.delete('/subjects/:id/teachers/:userId', asyncHandler(async (req, res) => {
    await service.removeTeacher(uuid(req.params.id), uuid(req.params.userId), identity(res)!.userId); res.status(204).end();
  }));
  router.delete('/subjects/:id/students/:userId', asyncHandler(async (req, res) => {
    await service.removeStudent(uuid(req.params.id), uuid(req.params.userId), identity(res)!.userId); res.status(204).end();
  }));
  router.post('/subjects/:id/import', express.raw({ type: 'multipart/form-data', limit: '1100kb' }), asyncHandler(async (req, res) => {
    const subjectId = uuid(req.params.id);
    // Проверяем полномочия до разбора и до отправки персональных данных в отчёт.
    const subject = await service.get(subjectId, identity(res)!.userId);
    if (!subject.canManage) throw ApiError.forbidden();
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(req.body), { headers: { 'Content-Type': req.get('content-type') ?? '' } }).formData();
    } catch { throw new ApiError('VALIDATION', 'Передайте CSV как multipart/form-data в поле file'); }
    const file = form.get('file');
    if (!file || typeof file === 'string' || form.getAll('file').length !== 1 || file.size > 1_048_576) {
      throw new ApiError('VALIDATION', 'Выберите один CSV-файл размером до 1 МБ');
    }
    const preview = z.enum(['true', 'false']).default('false').parse(form.get('preview') ?? undefined) === 'true';
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
    catch { throw new ApiError('VALIDATION', 'Файл должен быть сохранён в UTF-8'); }
    res.json(await service.importCsv(subjectId, identity(res)!.userId, text, preview));
  }));
  return router;
}
