// Первый администратор: ADMIN_EMAIL=... npx prisma db seed.
// По умолчанию пароль задаётся через письмо. ADMIN_PASSWORD позволяет
// установить его из окружения при первоначальной настройке без SMTP.
import 'dotenv/config';
import argon2 from 'argon2';
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { env } from './env.js';
import { createMailer } from './plugins/mailer.js';
import { hashToken, newToken } from './modules/auth/tokens.js';

const db = new PrismaClient();

async function main(): Promise<void> {
  const email = z.string().trim().email().transform((value) => value.toLowerCase()).parse(process.env.ADMIN_EMAIL);
  const password = z.string().min(8).max(128).optional().parse(process.env.ADMIN_PASSWORD);
  const passwordHash = password ? await argon2.hash(password, { type: argon2.argon2id }) : null;
  const pending = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('tsuqueue:bootstrap-admin', 0))`;
    const existing = await tx.user.findFirst({ where: { isAdmin: true } });
    if (existing?.activatedAt) return null;
    if (existing && existing.email !== email) throw new Error('Неактивированный администратор уже создан. Укажите его ADMIN_EMAIL для переотправки.');
    if (existing && password) throw new Error('Администратор уже создан: для активации переотправьте письмо без ADMIN_PASSWORD.');
    if (!existing && await tx.user.findUnique({ where: { email } })) {
      throw new Error('Email уже принадлежит обычному аккаунту. Seed не повышает права существующих пользователей.');
    }
    const user = existing ?? await tx.user.create({ data: {
      email, fullName: 'Администратор', isAdmin: true, passwordHash,
      activatedAt: password ? new Date() : null,
    } });
    if (password) return { id: user.id, token: null, invitationId: null, expiresAt: null };
    const token = newToken();
    await tx.invitation.updateMany({ where: { email, usedAt: null }, data: { usedAt: new Date() } });
    const invitation = await tx.invitation.create({ data: {
      email, role: 'TEACHER', tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 72 * 3600_000),
    } });
    return { id: user.id, token, invitationId: invitation.id, expiresAt: invitation.expiresAt };
  });
  if (!pending) { console.log('Активированный администратор уже существует; изменений нет.'); return; }
  if (!pending.token || !pending.expiresAt) { console.log('Администратор создан с паролем из окружения.'); return; }
  const url = new URL('/activate', env.APP_URL);
  url.hash = new URLSearchParams({ token: pending.token }).toString();
  const mailer = createMailer({ host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE,
    user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM,
    tlsServername: env.SMTP_TLS_SERVERNAME || undefined,
  });
  try {
    await mailer.sendInvitation({ to: email, url: url.toString(), expiresAt: pending.expiresAt });
  } catch {
    await db.invitation.updateMany({ where: { id: pending.invitationId!, usedAt: null }, data: { usedAt: new Date() } });
    throw new Error('SMTP недоступен. Повторите seed с тем же ADMIN_EMAIL после настройки почты.');
  }
  console.log('Администратор создан. Ссылка установки пароля отправлена на ADMIN_EMAIL через настроенный SMTP.');
}

main().catch((err: unknown) => {
  console.error(err instanceof z.ZodError ? 'Укажите корректные ADMIN_EMAIL и, при необходимости, ADMIN_PASSWORD (8–128 символов).' : err instanceof Error ? err.message : 'Ошибка инициализации');
  process.exitCode = 1;
}).finally(() => void db.$disconnect());
