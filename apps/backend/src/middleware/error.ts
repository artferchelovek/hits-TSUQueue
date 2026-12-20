import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { ApiError } from '../lib/api-error.js';
import type { Logger } from 'pino';

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Маршрут не найден' } });
}

export function makeErrorHandler(logger: Logger) {
  return function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
    if (err && typeof err === 'object' && 'type' in err && err.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'VALIDATION', message: 'Слишком большой файл или запрос' } });
      return;
    }
    if (err instanceof SyntaxError && 'type' in err && err.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'VALIDATION', message: 'Некорректный JSON' } });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({
        error: { code: 'VALIDATION', message: 'Некорректные данные запроса', details: err.issues },
      });
      return;
    }

    if (err instanceof ApiError) {
      res.status(err.status).json({
        error: { code: err.code, message: err.message, details: err.details },
      });
      return;
    }

    logger.error({ err, url: req.url }, 'необработанная ошибка');
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Внутренняя ошибка сервера' } });
  };
}
