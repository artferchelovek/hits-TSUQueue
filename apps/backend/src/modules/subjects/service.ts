import { Prisma, type PrismaClient } from '@prisma/client';
import type { CreateSubject, ImportReport, SubjectSummary, SubjectMemberDto, TeacherCandidate } from '@tsuqueue/shared';
import { ApiError } from '../../lib/api-error.js';
import type { InvitationService } from '../invitations/service.js';
import { publish } from '../events/bus.js';
import { cancelStudentEntries } from '../queue/repository.js';
import { parseStudentCsv } from './csv.js';

const activeAssessments = ['AWAITING', 'OPEN', 'CLOSED', 'RUNNING'] as const;
const subjectInclude = {
  members: { include: { user: { select: { id: true, fullName: true } } } },
  _count: { select: { assessments: { where: { status: { in: [...activeAssessments] } } } } },
} satisfies Prisma.SubjectInclude;
type SubjectRow = Prisma.SubjectGetPayload<{ include: typeof subjectInclude }>;
type Db = Prisma.TransactionClient;

export class SubjectService {
  constructor(private db: PrismaClient, private invitations: InvitationService) {}

  private async access(tx: Db, id: string, actor: string, manage = false, adminOnly = false) {
    if (!await tx.subject.findUnique({ where: { id }, select: { id: true } })) throw ApiError.notFound('Предмет не найден');
    const user = await tx.user.findUniqueOrThrow({ where: { id: actor }, select: { isAdmin: true } });
    const member = await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId: id, userId: actor } } });
    if (!user.isAdmin && (!member || adminOnly || manage && member.role !== 'RESPONSIBLE')) throw ApiError.forbidden();
    return { isAdmin: user.isAdmin, member };
  }

  private async locked(tx: Db, id: string, actor: string, adminOnly = false) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Subject" WHERE "id" = ${id} FOR UPDATE`;
    if (!rows.length) throw ApiError.notFound('Предмет не найден');
    return this.access(tx, id, actor, true, adminOnly);
  }

  private summary(row: SubjectRow, actor: string, admin: boolean): SubjectSummary {
    const role = row.members.find((member) => member.userId === actor)?.role ?? null;
    return {
      id: row.id, title: row.title, description: row.description,
      role: role?.toLowerCase() as SubjectSummary['role'] ?? null,
      canManage: admin || role === 'RESPONSIBLE',
      students: row.members.filter((member) => member.role === 'STUDENT').length,
      teachers: row.members.filter((member) => member.role !== 'STUDENT').length,
      activeAssessments: row._count.assessments,
      responsibles: row.members.filter((member) => member.role === 'RESPONSIBLE').map((member) => ({ userId: member.userId, fullName: member.user.fullName })),
    };
  }

  async list(actor: string): Promise<SubjectSummary[]> {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: actor }, select: { isAdmin: true } });
    const rows = await this.db.subject.findMany({
      where: user.isAdmin ? {} : { members: { some: { userId: actor } } },
      include: subjectInclude, orderBy: [{ title: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => this.summary(row, actor, user.isAdmin));
  }

  async get(id: string, actor: string): Promise<SubjectSummary> {
    const access = await this.access(this.db, id, actor);
    const row = await this.db.subject.findUnique({ where: { id }, include: subjectInclude });
    if (!row) throw ApiError.notFound('Предмет не найден');
    return this.summary(row, actor, access.isAdmin);
  }

  async members(id: string, actor: string): Promise<SubjectMemberDto[]> {
    const access = await this.access(this.db, id, actor);
    const staff = access.isAdmin || access.member?.role !== 'STUDENT';
    const rows = await this.db.subjectMember.findMany({ where: { subjectId: id },
      include: { user: { select: { fullName: true, email: true, activatedAt: true } } },
      orderBy: [{ role: 'asc' }, { user: { fullName: 'asc' } }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      userId: row.userId, fullName: row.user.fullName, role: row.role.toLowerCase() as SubjectMemberDto['role'], group: row.groupName,
      ...(staff ? { email: row.user.email, activated: !!row.user.activatedAt } : {}),
    }));
  }

  async candidates(actor: string, subjectId?: string): Promise<TeacherCandidate[]> {
    if (subjectId) await this.access(this.db, subjectId, actor, true);
    else if (!(await this.db.user.findUniqueOrThrow({ where: { id: actor } })).isAdmin) throw ApiError.forbidden();
    const users = await this.db.user.findMany({ where: { teacherRegisteredAt: { not: null } }, orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
      select: { id: true, fullName: true, email: true, activatedAt: true },
    });
    return users.map((user) => ({ userId: user.id, fullName: user.fullName, email: user.email, activated: !!user.activatedAt }));
  }

  private async changed(id: string, actor: string, additional: string[] = []) {
    const members = await this.db.subjectMember.findMany({ where: { subjectId: id }, select: { userId: true } });
    for (const userId of new Set([actor, ...additional, ...members.map((member) => member.userId)])) publish({ type: 'subjects:changed', userId });
  }

  async create(input: CreateSubject, actor: string): Promise<SubjectSummary> {
    if (!(await this.db.user.findUniqueOrThrow({ where: { id: actor } })).isAdmin) throw ApiError.forbidden();
    const row = await this.db.subject.create({ data: input, include: subjectInclude });
    publish({ type: 'subjects:changed', userId: actor });
    return this.summary(row, actor, true);
  }

  async update(id: string, input: Partial<CreateSubject>, actor: string) {
    await this.db.$transaction(async (tx) => {
      await this.locked(tx, id, actor);
      await tx.subject.update({ where: { id }, data: input });
    });
    await this.changed(id, actor);
    return this.get(id, actor);
  }

  async assign(id: string, userId: string, actor: string, responsible?: boolean) {
    await this.db.$transaction(async (tx) => {
      await this.locked(tx, id, actor, responsible !== undefined);
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user?.teacherRegisteredAt) throw new ApiError('CONFLICT', 'Сначала зарегистрируйте преподавателя через администратора');
      const member = await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId: id, userId } } });
      if (member?.role === 'STUDENT') throw new ApiError('CONFLICT', 'Студент не может одновременно быть преподавателем этого предмета');
      if (responsible === false && !member) throw ApiError.notFound('Преподаватель не найден в предмете');
      const role = responsible === true ? 'RESPONSIBLE' : responsible === false ? 'TEACHER' : member?.role ?? 'TEACHER';
      await tx.subjectMember.upsert({ where: { subjectId_userId: { subjectId: id, userId } },
        create: { subjectId: id, userId, role }, update: { role },
      });
    });
    await this.changed(id, actor, [userId]);
  }

  async removeTeacher(id: string, userId: string, actor: string) {
    await this.db.$transaction(async (tx) => {
      const access = await this.locked(tx, id, actor);
      const member = await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId: id, userId } } });
      if (!member || member.role === 'STUDENT') throw ApiError.notFound('Преподаватель не найден');
      if (member.role === 'RESPONSIBLE' && !access.isAdmin) throw ApiError.forbidden('Менять состав ответственных может только администратор');
      const receiving = await tx.sessionTeacher.count({ where: { userId, assessment: { subjectId: id, status: { notIn: ['FINISHED', 'CANCELLED'] } } } });
      if (receiving) throw new ApiError('CONFLICT', 'Сначала уберите преподавателя из принимающих незавершённых коллоквиумов');
      await tx.subjectMember.delete({ where: { id: member.id } });
    });
    await this.changed(id, actor, [userId]);
  }

  async removeStudent(id: string, userId: string, actor: string) {
    const events = await this.db.$transaction(async (tx) => {
      await this.locked(tx, id, actor);
      const member = await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId: id, userId } }, include: { user: { select: { email: true } } } });
      if (member?.role !== 'STUDENT') throw ApiError.notFound('Студент не найден');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${member.user.email}, 0))`;
      const result = await cancelStudentEntries(tx, id, userId);
      await tx.invitation.updateMany({ where: { email: member.user.email, subjectId: id, usedAt: null }, data: { usedAt: new Date() } });
      await tx.subjectMember.delete({ where: { id: member.id } });
      return result;
    });
    events.forEach(publish);
    await this.changed(id, actor, [userId]);
  }

  async remove(id: string, actor: string) {
    const affected = await this.db.$transaction(async (tx) => {
      await this.locked(tx, id, actor, true);
      if (await tx.assessment.count({ where: { subjectId: id, status: { in: [...activeAssessments] } } })) {
        throw new ApiError('CONFLICT', 'Нельзя удалить предмет с активными коллоквиумами');
      }
      const members = await tx.subjectMember.findMany({ where: { subjectId: id }, select: { userId: true } });
      const assessments = await tx.assessment.findMany({ where: { subjectId: id }, select: { id: true } });
      const entries = await tx.queueEntry.findMany({ where: { assessment: { subjectId: id } }, select: { id: true } });
      await tx.auditLog.updateMany({ where: { entityId: { in: [id, ...assessments.map((row) => row.id), ...entries.map((row) => row.id)] } },
        data: { before: Prisma.DbNull, after: Prisma.DbNull, actorUserId: null },
      });
      await tx.subject.delete({ where: { id } });
      return members.map((member) => member.userId);
    });
    for (const userId of new Set([actor, ...affected])) publish({ type: 'subjects:changed', userId });
  }

  async importCsv(id: string, actor: string, text: string, preview: boolean): Promise<ImportReport> {
    const rows = parseStudentCsv(text);
    const pending: { row: number; userId: string; prepared: Awaited<ReturnType<InvitationService['prepare']>> }[] = [];
    await this.db.$transaction(async (tx) => {
      await this.locked(tx, id, actor);
      // Общий порядок email-locks исключает взаимную блокировку пересекающихся импортов.
      for (const email of [...new Set(rows.filter((row) => row.status !== 'error').map((row) => row.email))].sort()) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${email}, 0))`;
      }
      for (const [index, row] of rows.entries()) {
        if (row.status === 'error') continue;
        const existing = await tx.user.findUnique({ where: { email: row.email } });
        const member = existing ? await tx.subjectMember.findUnique({ where: { subjectId_userId: { subjectId: id, userId: existing.id } } }) : null;
        if (member && member.role !== 'STUDENT') {
          row.status = 'error'; row.message = 'Участник уже преподаватель или ответственный этого предмета'; continue;
        }
        if (member) { row.status = 'already_member'; row.message = 'Уже в предмете, данные сохранены'; continue; }
        row.status = existing ? 'linked' : 'created';
        const needsMail = !existing?.activatedAt && !await tx.invitation.findFirst({ where: { email: row.email, usedAt: null, expiresAt: { gt: new Date() } } });
        row.mailStatus = needsMail ? 'pending' : 'not_needed';
        if (preview) continue;
        const user = existing ?? await tx.user.create({ data: { email: row.email, fullName: row.fullName } });
        await tx.subjectMember.create({ data: { subjectId: id, userId: user.id, role: 'STUDENT', groupName: row.group } });
        if (needsMail) pending.push({ row: index, userId: user.id, prepared: await this.invitations.prepare(tx, row.email, 'STUDENT', id) });
      }
    }, { timeout: 30_000, maxWait: 10_000 });
    // SMTP — после коммита, максимум 5 писем параллельно. Его сбой не теряет
    // добавленных студентов: в отчёте видна ошибка, есть явная переотправка.
    for (let offset = 0; offset < pending.length; offset += 5) {
      await Promise.all(pending.slice(offset, offset + 5).map(async (item) => {
        try { await this.invitations.deliver(item.prepared, item.userId); rows[item.row]!.mailStatus = 'sent'; }
        catch { rows[item.row]!.mailStatus = 'failed'; rows[item.row]!.message = 'Участник добавлен, письмо не доставлено. Отправьте приглашение повторно.'; }
      }));
    }
    if (!preview) await this.changed(id, actor);
    return { preview, total: rows.length, rows,
      created: rows.filter((row) => row.status === 'created').length,
      linked: rows.filter((row) => row.status === 'linked').length,
      skipped: rows.filter((row) => row.status === 'already_member').length,
      invited: rows.filter((row) => row.mailStatus === 'sent').length,
      mailFailed: rows.filter((row) => row.mailStatus === 'failed').length,
    };
  }
}
