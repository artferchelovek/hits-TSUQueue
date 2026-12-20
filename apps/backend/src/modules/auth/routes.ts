import { Router } from 'express';
import { ActivateRequest, LoginRequest } from '@tsuqueue/shared';
import { asyncHandler } from '../../lib/async-handler.js';
import { identity, requireAuth, sendCsrfToken, setSessionCookie, clearSessionCookie, authRateLimit } from './http.js';
import type { AuthService } from './service.js';

export function authRoutes(auth: AuthService, onSessionRevoked: (id: string) => void): Router {
  const router = Router();
  const limit = authRateLimit();

  router.get('/csrf', (req, res) => sendCsrfToken(req, res, auth.config));
  router.get('/me', requireAuth, asyncHandler(async (_req, res) => {
    res.json(await auth.me(identity(res)!));
  }));

  router.post('/login', limit, asyncHandler(async (req, res) => {
    const previous = identity(res);
    const issued = await auth.login(LoginRequest.parse(req.body), previous);
    if (previous) onSessionRevoked(previous.id);
    setSessionCookie(res, issued, auth.config);
    res.json(issued.response);
  }));

  router.post('/activate', limit, asyncHandler(async (req, res) => {
    const previous = identity(res);
    const issued = await auth.activate(ActivateRequest.parse(req.body), previous);
    if (previous) onSessionRevoked(previous.id);
    setSessionCookie(res, issued, auth.config);
    res.json(issued.response);
  }));

  router.post('/logout', requireAuth, asyncHandler(async (_req, res) => {
    const session = identity(res)!;
    await auth.logout(session);
    onSessionRevoked(session.id);
    clearSessionCookie(res, auth.config);
    res.status(204).end();
  }));
  return router;
}
