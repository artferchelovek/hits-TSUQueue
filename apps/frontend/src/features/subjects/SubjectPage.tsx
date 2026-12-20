import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import type { AuthUser, SubjectMemberDto } from '@tsuqueue/shared';
import { apiRequest } from '../../shared/api/client';
import { Icon } from '../auth/AuthPage';
import { useSubject, useMembers, useTeacherCandidates, useRefreshSubjects } from './api';
import { SubjectForm } from './SubjectsPage';
import { ImportStudents } from './ImportStudents';
import { AssessmentList } from '../assessments/AssessmentList';
import ui from '../auth/auth.module.css';
import styles from './subjects.module.css';

export function SubjectPage({ user }: { user: AuthUser }) {
  const { id = '' } = useParams();
  const subject = useSubject(id);
  const members = useMembers(id);
  const candidates = useTeacherCandidates(id, !!subject.data?.canManage);
  const refresh = useRefreshSubjects();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState('');
  const [responsible, setResponsible] = useState(false);
  const [notice, setNotice] = useState('');
  const mutation = useMutation({
    mutationFn: (command: { path: string; method: string; body?: unknown }) => apiRequest(command.path, command),
    onSuccess: async (_result, command) => {
      setSelected(''); setNotice(command.path.includes('resend') ? 'Приглашение отправлено' : 'Изменения сохранены');
      if (command.method === 'DELETE' && command.path === `/api/subjects/${id}`) navigate('/');
      await refresh();
    },
  });
  function remove(member: SubjectMemberDto) {
    const student = member.role === 'student';
    if (!window.confirm(student ? `Удалить ${member.fullName} из предмета? Его активные записи будут отменены.` : `Убрать ${member.fullName} из преподавателей предмета?`)) return;
    mutation.mutate({ path: `/api/subjects/${id}/${student ? 'students' : 'teachers'}/${member.userId}`, method: 'DELETE' });
  }
  if (subject.isPending) return <main className={ui.dashboard} role="status">Загружаем предмет…</main>;
  if (subject.error || !subject.data) return <main className={ui.dashboard}><Link to="/">← К предметам</Link><div className={ui.message} role="alert">{subject.error?.message ?? 'Предмет не найден'}</div></main>;
  const current = subject.data;
  const staff = user.isAdmin || current.role !== 'student';
  const teachers = members.data?.filter((member) => member.role !== 'student') ?? [];
  const students = members.data?.filter((member) => member.role === 'student') ?? [];
  const available = candidates.data?.filter((candidate) => !members.data?.some((member) => member.userId === candidate.userId)) ?? [];
  return <main className={ui.dashboard}>
    <Link to="/" className={styles.breadcrumb}><Icon name="arrow_back" />Предметы</Link>
    <div className={ui.pageHeading}>
      <div><span className={ui.kicker}>ПРЕДМЕТ</span><h1>{current.title}</h1>{current.description && <p>{current.description}</p>}</div>
      {current.canManage && <div className={styles.actions}>
        <button className={ui.secondaryButton} onClick={() => setEditing(!editing)}><Icon name="edit" />Редактировать</button>
        {user.isAdmin && <button className={styles.dangerButton} disabled={mutation.isPending} onClick={() => {
          if (window.confirm('Удалить предмет, состав и историю коллоквиумов? Аккаунты пользователей сохранятся.')) mutation.mutate({ path: `/api/subjects/${id}`, method: 'DELETE' });
        }}><Icon name="delete" />Удалить</button>}
      </div>}
    </div>
    <div className={styles.stats}><span><b>{current.students}</b> студентов</span><span><b>{current.teachers}</b> преподавателей</span><span><b>{current.activeAssessments}</b> активных коллоквиумов</span></div>
    {notice && !mutation.error && <p className={styles.notice} role="status">{notice}</p>}
    {mutation.error && <div className={ui.message} role="alert">{mutation.error.message}</div>}
    <div className={styles.detailStack}>
      <AssessmentList subject={current} members={members.data ?? []} />
      {editing && <SubjectForm initial={current} cancel={() => setEditing(false)} save={async (input) => {
        await apiRequest(`/api/subjects/${id}`, { method: 'PATCH', body: input }); await refresh(); setEditing(false);
      }} />}
      <section className={ui.panel}>
        <div className={ui.sectionHeading}><Icon name="co_present" /><h2>Преподаватели и ответственные</h2></div>
        {members.error && <div className={ui.message} role="alert">{members.error.message}</div>}
        <ul className={styles.memberList}>{teachers.map((member) => <li key={member.userId}>
          <div className={styles.person}><strong>{member.fullName}</strong><span>{member.role === 'responsible' ? 'Ответственный' : 'Преподаватель'}{member.email ? ` · ${member.email}` : ''}{member.activated === false ? ' · Не активирован' : ''}</span></div>
          <div className={styles.memberActions}>
            {user.isAdmin && <button className={ui.secondaryButton} disabled={mutation.isPending} onClick={() => mutation.mutate({
              path: `/api/subjects/${id}/responsible`, method: 'PUT', body: { userId: member.userId, enabled: member.role !== 'responsible' },
            })}>{member.role === 'responsible' ? 'Снять ответственность' : 'Сделать ответственным'}</button>}
            {user.isAdmin && member.activated === false && <button className={ui.textButton} disabled={mutation.isPending} onClick={() => mutation.mutate({ path: `/api/users/${member.userId}/invitation/resend`, method: 'POST' })}>Отправить ссылку</button>}
            {current.canManage && (user.isAdmin || member.role !== 'responsible') && <button className={styles.iconDanger} disabled={mutation.isPending} aria-label={`Убрать ${member.fullName}`} onClick={() => remove(member)}><Icon name="person_remove" /></button>}
          </div>
        </li>)}</ul>
        {!teachers.length && !members.isPending && <p className={styles.emptyHint}>Преподаватели ещё не назначены.</p>}
        {current.canManage && <form className={styles.assignment} onSubmit={(event) => {
          event.preventDefault(); if (!selected) return;
          mutation.mutate({ path: `/api/subjects/${id}/${responsible && user.isAdmin ? 'responsible' : 'teachers'}`, method: responsible && user.isAdmin ? 'PUT' : 'POST', body: { userId: selected } });
        }}>
          <label className={ui.field}>Добавить из зарегистрированных преподавателей<select required value={selected} onChange={(event) => setSelected(event.target.value)}><option value="">Выберите преподавателя</option>{available.map((candidate) => <option key={candidate.userId} value={candidate.userId}>{candidate.fullName} · {candidate.email}</option>)}</select></label>
          {user.isAdmin && <label className={styles.checkbox}><input type="checkbox" checked={responsible} onChange={(event) => setResponsible(event.target.checked)} />Назначить ответственным за предмет</label>}
          {candidates.error && <div className={ui.message} role="alert">{candidates.error.message}</div>}
          <div className={styles.actions}><button type="submit" className={ui.primaryButton} disabled={!selected || mutation.isPending}><Icon name="add" />Добавить преподавателя</button>
            {user.isAdmin && <Link to="/" className={ui.textButton}>Зарегистрировать нового</Link>}
          </div>
        </form>}
      </section>
      <section className={ui.panel}>
        <div className={ui.sectionHeading}><Icon name="groups" /><h2>Студенты <span className={styles.muted}>· {students.length}</span></h2></div>
        {members.isPending && <p role="status">Загружаем состав…</p>}
        {!students.length && !members.isPending && <p className={styles.emptyHint}>{current.canManage ? 'Загрузите CSV со списком студентов в блоке ниже.' : 'Студенты ещё не добавлены.'}</p>}
        <ul className={styles.memberList}>{students.map((member) => <li key={member.userId}>
          <div className={styles.person}><strong>{member.fullName}</strong><span>{member.group ? `${member.group} группа` : 'Группа не указана'}{member.email ? ` · ${member.email}` : ''}</span></div>
          {staff && <span className={member.activated ? styles.badge : styles.pendingBadge}>{member.activated ? 'Активирован' : 'Ждёт активации'}</span>}
          {current.canManage && <div className={styles.memberActions}>
            {member.activated === false && <button className={ui.textButton} disabled={mutation.isPending} onClick={() => mutation.mutate({ path: `/api/subjects/${id}/invitations/${member.userId}/resend`, method: 'POST' })}>Отправить ссылку</button>}
            <button className={styles.iconDanger} disabled={mutation.isPending} aria-label={`Удалить ${member.fullName} из предмета`} onClick={() => remove(member)}><Icon name="person_remove" /></button>
          </div>}
        </li>)}</ul>
      </section>
      {current.canManage && <ImportStudents id={id} />}
    </div>
  </main>;
}
