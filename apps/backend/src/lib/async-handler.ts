import type { Request, Response, NextFunction, RequestHandler } from 'express';

// Express 4 не передаёт отклонённые Promise в error middleware автоматически.
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => { void handler(req, res, next).catch(next); };
}
