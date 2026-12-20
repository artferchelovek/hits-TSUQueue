import 'dotenv/config';
import { createServer } from 'node:http';
import { env } from './env.js';
import { logger } from './lib/logger.js';
import { prisma } from './plugins/db.js';
import { createApp } from './app.js';
import { initGateway } from './modules/events/gateway.js';
import { startScheduler } from './modules/scheduler/index.js';
import { AuthService } from './modules/auth/service.js';
import { InvitationService } from './modules/invitations/service.js';
import { createMailer } from './plugins/mailer.js';
import { bus } from './modules/events/bus.js';
import { NotificationService } from './modules/notifications/service.js';
import { createPushSender } from './plugins/push.js';

const auth = new AuthService(prisma, {
  secret: env.SESSION_SECRET, origin: env.APP_URL,
  secure: env.NODE_ENV === 'production', sessionTtlDays: env.SESSION_TTL_DAYS,
});
const mailer = createMailer({
  host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE,
  user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM,
  tlsServername: env.SMTP_TLS_SERVERNAME || undefined,
});
const invitations = new InvitationService(prisma, mailer, env.APP_URL);
const notifications = new NotificationService(prisma, createPushSender({ publicKey: env.VAPID_PUBLIC_KEY || undefined, privateKey: env.VAPID_PRIVATE_KEY || undefined, subject: env.VAPID_SUBJECT }));
const notificationWorker = notifications.start();
const app = createApp({ db: prisma, logger, auth, invitations, notifications, trustProxyHops: env.TRUST_PROXY_HOPS,
  onSessionRevoked: (id) => bus.emit('session:revoked', id),
});
const httpServer = createServer(app);
const io = initGateway(httpServer, auth);
const scheduler = startScheduler(prisma);

async function main(): Promise<void> {
  logger.info({ pushEnabled: notifications.config().enabled }, 'Web Push configuration');
  try {
    await prisma.$queryRaw`SELECT 1`;
    logger.info('база данных доступна');
  } catch (err) {
    logger.warn({ err }, 'база данных недоступна (docker compose up?) — сервер стартует, /api/health покажет degraded');
  }

  httpServer.listen(env.PORT, () => {
    logger.info(`TSUQueue backend: http://localhost:${env.PORT} (${env.NODE_ENV})`);
  });
}

function shutdown(signal: string): void {
  logger.info({ signal }, 'завершение работы');
  scheduler.stop();
  io.close();
  httpServer.close(() => {
    void notificationWorker.stop().then(() => prisma.$disconnect()).then(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

void main();
