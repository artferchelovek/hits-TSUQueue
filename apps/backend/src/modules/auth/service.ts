import argon2 from 'argon2';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { AuthResponse, AuthUser, LoginRequest, ActivateRequest } from '@tsuqueue/shared';
import { ApiError } from '../../lib/api-error.js';
import { hashToken, isToken, newToken } from './tokens.js';

export interface AuthConfig {
  secret: string;
  origin: string;
  secure: boolean;
  sessionTtlDays: number;
}

export interface SessionIdentity {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
}

export interface IssuedSession {
  token: string;
  session: SessionIdentity;
  response: AuthResponse;
}

const userSelect = {
  id: true, email: true, fullName: true, isAdmin: true,
  subjectMembers: {
    select: { subjectId: true, role: true, groupName: true, subject: { select: { title: true } } },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.UserSelect;

type SelectedUser = Prisma.UserGetPayload<{ select: typeof userSelect }>;

function toUser(user: SelectedUser): AuthUser {
  return {
    id: user.id, email: user.email, fullName: user.fullName, isAdmin: user.isAdmin,
    memberships: user.subjectMembers.map((member) => ({
      subjectId: member.subjectId, title: member.subject.title,
      role: member.role.toLowerCase() as AuthUser['memberships'][number]['role'],
      group: member.groupName,
    })),
  };
}

export class AuthService {
  private dummyHash?: Promise<string>;

  constructor(readonly db: PrismaClient, readonly config: AuthConfig) {}

  async resolveSession(token: unknown): Promise<SessionIdentity | null> {
    if (!isToken(token)) return null;
    const session = await this.db.session.findUnique({
      where: { tokenHash: hashToken(token) }, include: { user: { select: { activatedAt: true } } },
    });
    if (!session || session.expiresAt <= new Date() || !session.user.activatedAt) return null;
    return { id: session.id, userId: session.userId, tokenHash: session.tokenHash, expiresAt: session.expiresAt };
  }

  async me(session: SessionIdentity): Promise<AuthResponse> {
    const user = await this.db.user.findUnique({ where: { id: session.userId }, select: userSelect });
    if (!user) throw ApiError.unauthorized();
    return { user: toUser(user), expiresAt: session.expiresAt.toISOString() };
  }

  private async issue(tx: Prisma.TransactionClient, userId: string): Promise<IssuedSession> {
    const token = newToken();
    const session = await tx.session.create({ data: {
      userId, tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + this.config.sessionTtlDays * 86400_000),
    } });
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: userSelect });
    return { token, session, response: { user: toUser(user), expiresAt: session.expiresAt.toISOString() } };
  }

  async login(input: LoginRequest, previous?: SessionIdentity): Promise<IssuedSession> {
    const user = await this.db.user.findUnique({ where: { email: input.email } });
    // У неизвестного и неактивированного аккаунта тоже выполняется Argon2 verify.
    this.dummyHash ??= argon2.hash(newToken(), { type: argon2.argon2id });
    const valid = await argon2.verify(user?.passwordHash ?? await this.dummyHash, input.password);
    if (!valid || !user?.activatedAt) {
      throw ApiError.unauthorized('Неверный email или пароль');
    }
    return this.db.$transaction(async (tx) => {
      if (previous) await tx.session.deleteMany({ where: { id: previous.id } });
      return this.issue(tx, user.id);
    });
  }

  async activate(input: ActivateRequest, previous?: SessionIdentity): Promise<IssuedSession> {
    const invalid = () => new ApiError('INVALID_INVITATION', 'Ссылка недействительна или устарела. Попросите организатора отправить новую.');
    const tokenHash = hashToken(input.token);
    const invitation = await this.db.invitation.findUnique({ where: { tokenHash } });
    if (!invitation || invitation.usedAt || invitation.expiresAt <= new Date()) throw invalid();
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });

    return this.db.$transaction(async (tx) => {
      // Тот же lock используется при переотправке — победит либо активация,
      // либо замена токена. Проверки после ожидания блокировки обязательны.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${invitation.email}, 0))`;
      const current = await tx.invitation.findUnique({ where: { tokenHash } });
      if (!current || current.usedAt || current.expiresAt <= new Date()) throw invalid();
      const user = await tx.user.findUnique({ where: { email: current.email } });
      if (!user || user.activatedAt) throw invalid();
      const activated = await tx.user.updateMany({
        where: { id: user.id, activatedAt: null }, data: { passwordHash, activatedAt: new Date() },
      });
      if (activated.count !== 1) throw invalid();
      await tx.invitation.updateMany({ where: { email: user.email, usedAt: null }, data: { usedAt: new Date() } });
      if (previous) await tx.session.deleteMany({ where: { id: previous.id } });
      return this.issue(tx, user.id);
    });
  }

  async logout(session: SessionIdentity): Promise<void> {
    await this.db.session.deleteMany({ where: { id: session.id } });
  }
}
