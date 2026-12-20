import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { ApiError } from '../../lib/api-error.js';
import { isToken, newToken } from './tokens.js';
import type { AuthConfig, AuthService, IssuedSession, SessionIdentity } from './service.js';

export function sessionCookieName(config: AuthConfig): string {
  return config.secure ? '__Host-tq-session' : 'tq-session';
}

function csrfCookieName(config: AuthConfig): string {
  return config.secure ? '__Host-tq-csrf' : 'tq-csrf';
}

function cookieOptions(config: AuthConfig): CookieOptions {
  return { httpOnly: true, secure: config.secure, sameSite: 'lax', path: '/' };
}

export function readSessionCookie(header: string | undefined, config: AuthConfig): string | undefined {
  const prefix = `${sessionCookieName(config)}=`;
  return header?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

export function identity(res: Response): SessionIdentity | undefined {
  return res.locals.session as SessionIdentity | undefined;
}

export function sessionMiddleware(auth: AuthService): RequestHandler {
  return asyncHandler(async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const raw = req.cookies?.[sessionCookieName(auth.config)] as unknown;
    const session = await auth.resolveSession(raw);
    if (session) res.locals.session = session;
    else if (raw) clearSessionCookie(res, auth.config);
    next();
  });
}

export const requireAuth: RequestHandler = (_req, res, next) => {
  if (!identity(res)) return next(ApiError.unauthorized());
  next();
};

export function setSessionCookie(res: Response, issued: IssuedSession, config: AuthConfig): void {
  res.cookie(sessionCookieName(config), issued.token, { ...cookieOptions(config), expires: issued.session.expiresAt });
}

export function clearSessionCookie(res: Response, config: AuthConfig): void {
  res.clearCookie(sessionCookieName(config), cookieOptions(config));
}

function csrfToken(seed: string, config: AuthConfig): string {
  return createHmac('sha256', config.secret).update(`csrf:${seed}`).digest('hex');
}

export function sendCsrfToken(req: Request, res: Response, config: AuthConfig): void {
  let seed = identity(res)?.tokenHash;
  if (!seed) {
    const cookie = req.cookies?.[csrfCookieName(config)] as unknown;
    seed = isToken(cookie) ? cookie : newToken();
    res.cookie(csrfCookieName(config), seed, { ...cookieOptions(config), maxAge: 3600_000 });
  }
  res.json({ csrfToken: csrfToken(seed, config) });
}

export function csrfProtection(config: AuthConfig): RequestHandler {
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.get('origin');
    if (origin && origin !== new URL(config.origin).origin) return next(ApiError.forbidden('Недопустимый источник запроса'));
    const seed = identity(res)?.tokenHash ?? req.cookies?.[csrfCookieName(config)] as unknown;
    const token = req.get('x-csrf-token');
    if (!isToken(seed) || !isToken(token) || !timingSafeEqual(Buffer.from(token), Buffer.from(csrfToken(seed, config)))) {
      return next(ApiError.forbidden('Проверка CSRF не пройдена. Обновите страницу.'));
    }
    next();
  };
}

export function authRateLimit(): RequestHandler {
  const attempts = new Map<string, { count: number; reset: number }>();
  return (req, res, next) => {
    const now = Date.now();
    // Удаляем просроченные ключи, не создавая вечный фоновый таймер.
    for (const [key, value] of attempts) if (value.reset <= now) attempts.delete(key);
    const key = req.ip ?? 'unknown';
    const value = attempts.get(key) ?? { count: 0, reset: now + 15 * 60_000 };
    if (value.count >= 30 || (!attempts.has(key) && attempts.size >= 10_000)) {
      res.setHeader('Retry-After', Math.max(1, Math.ceil((value.reset - now) / 1000)));
      return next(new ApiError('RATE_LIMITED', 'Слишком много попыток. Попробуйте позже.'));
    }
    value.count += 1;
    attempts.set(key, value);
    next();
  };
}
