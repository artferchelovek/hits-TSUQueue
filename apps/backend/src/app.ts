import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import { makeErrorHandler, notFoundHandler } from './middleware/error.js';
import { healthRoutes, type MinimalDb } from './modules/health/routes.js';
import type { AuthService } from './modules/auth/service.js';
import type { InvitationService } from './modules/invitations/service.js';
import { authRoutes } from './modules/auth/routes.js';
import { invitationRoutes } from './modules/invitations/routes.js';
import { csrfProtection, sessionMiddleware } from './modules/auth/http.js';
import { subjectRoutes } from './modules/subjects/routes.js';
import { SubjectService } from './modules/subjects/service.js';
import { AssessmentService } from './modules/assessments/service.js';
import { QueueService } from './modules/queue/service.js';
import { assessmentRoutes } from './modules/assessments/routes.js';
import { NotificationService } from './modules/notifications/service.js';
import { notificationRoutes } from './modules/notifications/routes.js';

export interface AppDeps {
  db: MinimalDb;
  logger: Logger;
  auth?: AuthService;
  invitations?: InvitationService;
  onSessionRevoked?: (id: string) => void;
  notifications?: NotificationService;
  trustProxyHops?: number;
}

export function createApp({ db, logger, auth, invitations, notifications, trustProxyHops = 0, onSessionRevoked = () => {} }: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  // Два доверенных hop в deployment: NPM и внутренний frontend Nginx.
  // Backend не публикуется на хосте, напрямую из интернета недоступен.
  app.set('trust proxy', trustProxyHops);
  app.use(pinoHttp({
    logger, autoLogging: { ignore: (req) => req.url === '/api/health' },
    serializers: { req: (req) => ({ id: req.id, method: req.method, url: req.url?.split('?')[0] }) },
    redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
  }));
  app.use((_req, res, next) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.use('/api', healthRoutes(db));

  if (auth) {
    app.use('/api', sessionMiddleware(auth), csrfProtection(auth.config));
    app.use('/api/auth', authRoutes(auth, onSessionRevoked));
    app.use('/api', notificationRoutes(notifications ?? new NotificationService(auth.db, null)));
    app.use('/api', assessmentRoutes(new AssessmentService(auth.db), new QueueService(auth.db)));
    if (invitations) {
      app.use('/api', invitationRoutes(auth, invitations));
      app.use('/api', subjectRoutes(new SubjectService(auth.db, invitations)));
    }
  }

  app.use(notFoundHandler);
  app.use(makeErrorHandler(logger));

  return app;
}
