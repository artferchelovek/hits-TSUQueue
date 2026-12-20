import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AssessmentDto, CreateAssessment, type SubjectMemberDto, type SubjectSummary } from '@tsuqueue/shared';
import { apiRequest } from '../../shared/api/client';
import { Icon } from '../auth/AuthPage';
import { localDate, statusNames, time, useAssessments } from './api';
import ui from '../auth/auth.module.css';
import styles from './queue.module.css';

function CreateForm({ subjectId, teachers, close }: { subjectId: string; teachers: SubjectMemberDto[]; close: () => void }) {
  const navigate = useNavigate(); const cache = useQueryClient();
  const now = new Date();
  const [title, setTitle] = useState(''); const [description, setDescription] = useState('');
  const [windowStart, setWindowStart] = useState(localDate(now.toISOString()));
  const [windowEnd, setWindowEnd] = useState(localDate(new Date(now.getTime() + 86400_000).toISOString()));
  const [examStart, setExamStart] = useState(localDate(new Date(now.getTime() + 90000_000).toISOString()));
  const [mode, setMode] = useState<'common' | 'individual'>('common');
  const [teacherIds, setTeacherIds] = useState(teachers.map((teacher) => teacher.userId));
  const [error, setError] = useState('');
  const create = useMutation({ mutationFn: (input: CreateAssessment) => apiRequest(`/api/subjects/${subjectId}/assessments`, { method: 'POST', body: input }), onSuccess: async (data) => {
    await cache.invalidateQueries({ queryKey: ['assessments'] }); navigate(`/assessments/${AssessmentDto.parse(data).id}`);
  } });
  function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    const parsed = CreateAssessment.safeParse({ title, description, mode, teacherIds, windowStart: new Date(windowStart).toISOString(), windowEnd: new Date(windowEnd).toISOString(), examStart: new Date(examStart).toISOString() });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? 'Проверьте поля и принимающих'); return; }
    create.mutate(parsed.data);
  }
  return <form className={`${ui.form} ${styles.createForm}`} onSubmit={submit}>
    <label className={ui.field}>Название<input value={title} onChange={(e) => setTitle(e.target.value)} minLength={2} maxLength={200} required placeholder="Коллоквиум №1 — пределы" /></label>
    <label className={ui.field}>Описание<textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={3} /></label>
    <div className={styles.times}>
      <label className={ui.field}>Открытие записи<input type="datetime-local" value={windowStart} onChange={(e) => setWindowStart(e.target.value)} required /></label>
      <label className={ui.field}>Закрытие записи<input type="datetime-local" value={windowEnd} onChange={(e) => setWindowEnd(e.target.value)} required /></label>
      <label className={ui.field}>Начало сдачи<input type="datetime-local" value={examStart} onChange={(e) => setExamStart(e.target.value)} required /></label>
    </div>
    <fieldset className={styles.modePicker}><legend>Режим очереди</legend>
      <label><input type="radio" name="mode" checked={mode === 'common'} onChange={() => setMode('common')} /><span><b>Общая очередь</b><small>Любой принимающий вызывает следующего</small></span></label>
      <label><input type="radio" name="mode" checked={mode === 'individual'} onChange={() => setMode('individual')} /><span><b>Индивидуальные очереди</b><small>Студенты выбирают преподавателя</small></span></label>
    </fieldset>
    <fieldset className={styles.teacherPicker}><legend>Принимающие</legend>{teachers.map((teacher) => <label key={teacher.userId}>
      <input type="checkbox" checked={teacherIds.includes(teacher.userId)} onChange={(e) => setTeacherIds(e.target.checked ? [...teacherIds, teacher.userId] : teacherIds.filter((id) => id !== teacher.userId))} />
      <span><b>{teacher.fullName}</b><small>{teacher.role === 'responsible' ? 'Ответственный' : 'Преподаватель'}</small></span>
    </label>)}</fieldset>
    {(error || create.error) && <div className={ui.message} role="alert">{error || create.error?.message}</div>}
    <div className={styles.actions}><button className={ui.primaryButton} disabled={create.isPending || !teachers.length}>Создать черновик</button><button type="button" className={ui.secondaryButton} onClick={close}>Отмена</button></div>
  </form>;
}

export function AssessmentList({ subject, members }: { subject: SubjectSummary; members: SubjectMemberDto[] }) {
  const [creating, setCreating] = useState(false);
  const list = useAssessments(subject.id, !!subject.role);
  if (!subject.role) return null;
  return <section className={ui.panel}>
    <div className={styles.sectionHeading}><h2>Коллоквиумы</h2>{subject.role === 'responsible' && !creating && <button className={ui.primaryButton} onClick={() => setCreating(true)}><Icon name="add" />Создать</button>}</div>
    {creating && <CreateForm subjectId={subject.id} teachers={members.filter((member) => member.role !== 'student')} close={() => setCreating(false)} />}
    {list.isPending && <p role="status">Загружаем коллоквиумы…</p>}
    {list.error && <div className={ui.message} role="alert">{list.error.message}</div>}
    {!list.data?.length && !list.isPending && <p className={styles.hint}>Пока нет коллоквиумов{subject.role === 'responsible' ? '. Создайте первый черновик.' : '.'}</p>}
    <div className={styles.assessmentList}>{list.data?.map((assessment) => <Link key={assessment.id} to={`/assessments/${assessment.id}`}>
      <div><strong>{assessment.title}</strong><span>{time(assessment.examStart)} · {assessment.mode === 'common' ? 'Общая очередь' : 'Индивидуальные очереди'}</span></div>
      <span className={styles.badge}>{statusNames[assessment.status]}</span><Icon name="chevron_right" />
    </Link>)}</div>
  </section>;
}
