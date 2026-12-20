import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { CreateSubject, SubjectSummary, type AuthUser } from '@tsuqueue/shared';
import { Icon } from '../auth/AuthPage';
import { InviteTeacher } from '../admin/InviteTeacher';
import { apiRequest } from '../../shared/api/client';
import { useSubjects, useRefreshSubjects } from './api';
import ui from '../auth/auth.module.css';
import styles from './subjects.module.css';

export function SubjectForm({ initial, save, cancel }: {
  initial?: { title: string; description: string | null }; save: (input: CreateSubject) => Promise<unknown>; cancel: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const mutation = useMutation({ mutationFn: () => save(CreateSubject.parse({ title, description })) });
  function submit(event: FormEvent) { event.preventDefault(); mutation.mutate(); }
  return <form className={`${ui.panel} ${ui.form}`} onSubmit={submit}>
    <h2 className={styles.formTitle}>{initial ? 'Редактировать предмет' : 'Новый предмет'}</h2>
    <label className={ui.field}>Название<input required minLength={2} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Например, математический анализ" /></label>
    <label className={ui.field}>Описание<textarea maxLength={2000} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
    {mutation.error && <div className={ui.message} role="alert">{mutation.error.message}</div>}
    <div className={styles.actions}><button type="submit" className={ui.primaryButton} disabled={mutation.isPending}>{mutation.isPending ? 'Сохраняем…' : 'Сохранить'}</button><button type="button" className={ui.secondaryButton} onClick={cancel} disabled={mutation.isPending}>Отмена</button></div>
  </form>;
}

export function SubjectsPage({ user }: { user: AuthUser }) {
  const subjects = useSubjects();
  const refresh = useRefreshSubjects();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  return <div className={styles.listGrid}>
    <section className={styles.subjectSection}>
      <div className={styles.sectionHeader}><h2>{user.isAdmin ? 'Предметы' : 'Мои предметы'}</h2>
        {user.isAdmin && !creating && <button className={ui.primaryButton} onClick={() => setCreating(true)}><Icon name="add" />Новый предмет</button>}
      </div>
      {creating && <SubjectForm cancel={() => setCreating(false)} save={async (input) => {
        const subject = SubjectSummary.parse(await apiRequest('/api/subjects', { method: 'POST', body: input }));
        await refresh(); navigate(`/subjects/${subject.id}`);
      }} />}
      {subjects.isPending && <p role="status">Загружаем предметы…</p>}
      {subjects.error && <div className={ui.message} role="alert">{subjects.error.message}<button className={ui.textButton} onClick={() => void subjects.refetch()}>Повторить</button></div>}
      {subjects.data?.length === 0 && <div className={`${ui.panel} ${ui.emptyState}`}><Icon name="menu_book" /><h3>Пока нет предметов</h3><p>{user.isAdmin ? 'Создайте первый предмет, назначьте ответственного и загрузите список студентов.' : 'Предметы появятся здесь, когда организатор добавит вас в состав.'}</p></div>}
      {!!subjects.data?.length && <div className={styles.subjectList}>
        <div className={styles.listLabels}><span>Предмет</span><span>Ответственные</span><span>Участники</span><span /></div>
        {subjects.data.map((subject) => <Link className={styles.subjectRow} to={`/subjects/${subject.id}`} key={subject.id}>
          <div className={styles.titleCell}><strong>{subject.title}</strong><span>{subject.description || (subject.activeAssessments ? `Активных коллоквиумов: ${subject.activeAssessments}` : 'Нет активных коллоквиумов')}</span></div>
          <div className={styles.responsibles}>{subject.responsibles.length ? subject.responsibles.map((person) => <span key={person.userId}>{person.fullName}</span>) : <span>Не назначен</span>}</div>
          <div className={styles.counts}><span><b>{subject.students}</b> студентов</span><span><b>{subject.teachers}</b> преподавателей</span></div>
          <Icon name="chevron_right" />
        </Link>)}
      </div>}
    </section>
    {user.isAdmin && <aside><InviteTeacher /></aside>}
  </div>;
}
