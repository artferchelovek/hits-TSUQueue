import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { AssessmentDto, AuthUser, QueueEntryDto, QueueSnapshot } from '@tsuqueue/shared';
import { Icon } from '../auth/AuthPage';
import { useMembers } from '../subjects/api';
import { useSocketStatus } from '../../app/providers';
import { entryNames, localDate, statusNames, time, useAssessmentCommand, useQueue, type Command } from './api';
import ui from '../auth/auth.module.css';
import styles from './queue.module.css';

type Run = (command: Command) => void;
const active = (entry: QueueEntryDto | null) => !!entry && ['waiting', 'called', 'in_progress'].includes(entry.status);

function Editor({ assessment, close }: { assessment: AssessmentDto; close: () => void }) {
  const command = useAssessmentCommand();
  const [title, setTitle] = useState(assessment.title); const [description, setDescription] = useState(assessment.description ?? '');
  const [mode, setMode] = useState(assessment.mode);
  const [start, setStart] = useState(localDate(assessment.windowStart)); const [end, setEnd] = useState(localDate(assessment.windowEnd)); const [exam, setExam] = useState(localDate(assessment.examStart));
  return <form className={`${ui.panel} ${ui.form} ${styles.createForm}`} onSubmit={(event) => {
    event.preventDefault(); command.mutate({ path: `/api/assessments/${assessment.id}`, method: 'PATCH', body: {
      title, description, ...(assessment.status === 'draft' ? { mode } : {}),
      ...(assessment.status !== 'running' ? { windowStart: new Date(start).toISOString(), windowEnd: new Date(end).toISOString(), examStart: new Date(exam).toISOString() } : {}),
    } }, { onSuccess: close });
  }}>
    <h2>Редактирование</h2>
    <label className={ui.field}>Название<input value={title} onChange={(e) => setTitle(e.target.value)} minLength={2} maxLength={200} required /></label>
    <label className={ui.field}>Описание<textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} /></label>
    {assessment.status === 'draft' && <label className={ui.field}>Режим<select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}><option value="common">Общая очередь</option><option value="individual">Индивидуальные очереди</option></select></label>}
    {assessment.status !== 'running' && <div className={styles.times}>
      <label className={ui.field}>Открытие записи<input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required /></label>
      <label className={ui.field}>Закрытие записи<input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required /></label>
      <label className={ui.field}>Начало сдачи<input type="datetime-local" value={exam} onChange={(e) => setExam(e.target.value)} required /></label>
    </div>}
    {command.error && <div className={ui.message} role="alert">{command.error.message}</div>}
    <div className={styles.actions}><button className={ui.primaryButton} disabled={command.isPending}>Сохранить</button><button type="button" className={ui.secondaryButton} onClick={close}>Отмена</button></div>
  </form>;
}

function MyEntry({ data, run, pending }: { data: QueueSnapshot; run: Run; pending: boolean }) {
  const { assessment: a, myEntry: entry } = data;
  const [teacherId, setTeacherId] = useState('');
  const target = a.teachers.some((teacher) => teacher.userId === teacherId) ? teacherId : '';
  const choices = <label className={ui.field}>Преподаватель<select value={target} onChange={(e) => setTeacherId(e.target.value)} required>
    <option value="">Выберите принимающего</option>{a.teachers.filter((teacher) => !active(entry) || teacher.userId !== entry?.teacherId).map((teacher) => <option key={teacher.userId} value={teacher.userId}>{teacher.fullName} · ожидают {data.entries.filter((row) => row.teacherId === teacher.userId && row.status === 'waiting').length}</option>)}
  </select></label>;
  if (!active(entry)) return <section className={ui.panel}>
    <h2>Моя запись</h2>
    {entry && <p className={styles.hint}>{entryNames[entry.status]}{entry.result ? ` · ${entry.result === 'passed' ? 'Сдал' : 'Не сдал'}` : ''}</p>}
    {a.registrationOpen ? <form className={styles.enrollForm} onSubmit={(e) => { e.preventDefault(); run({ path: `/api/assessments/${a.id}/entries`, body: a.mode === 'individual' ? { teacherId: target } : {} }); }}>
      {a.mode === 'individual' && choices}<button className={ui.primaryButton} disabled={pending || a.mode === 'individual' && !target}><Icon name="add" />Записаться в конец</button>
    </form> : <p className={styles.hint}>Запись закрыта. Окно: {time(a.windowStart)} — {time(a.windowEnd)}.</p>}
  </section>;
  const current = entry!;
  const teacher = a.teachers.find((person) => person.userId === (current.calledById ?? current.teacherId));
  const live = !['finished', 'cancelled'].includes(a.status);
  const canTransfer = live && a.mode === 'individual' && ['waiting', 'called'].includes(current.status);
  return <section className={`${ui.panel} ${styles.myEntry}`} data-status={current.status}>
    <span className={styles.kicker}>{entryNames[current.status]}</span>
    {current.status === 'waiting' && <><div className={styles.position}>{current.position ?? '—'}<span>{current.queueKey ? 'место в очереди' : 'нужен преподаватель'}</span></div><p>{teacher?.fullName ?? (a.mode === 'common' ? 'Общая очередь' : 'Ваш преподаватель больше не принимает')}</p></>}
    {current.status === 'called' && <><Icon name="record_voice_over" /><h2>Вас вызывает {teacher?.fullName ?? 'преподаватель'}</h2><p className={styles.hint}>Подойдите к преподавателю.</p></>}
    {current.status === 'in_progress' && <><h2>Вы на сдаче</h2><p>{teacher?.fullName}</p></>}
    {canTransfer && <form className={styles.enrollForm} onSubmit={(event) => {
      event.preventDefault(); if (window.confirm('Перейти в конец очереди выбранного преподавателя?')) run({ path: `/api/entries/${current.id}/change-teacher`, body: { teacherId: target } });
    }}>{choices}<button className={ui.secondaryButton} disabled={pending || !target}>Сменить преподавателя</button></form>}
    {current.status === 'waiting' && live && <button className={ui.textButton} disabled={pending} onClick={() => {
      if (window.confirm('Отменить запись? Повторная запись будет в конец и только пока окно открыто.')) run({ path: `/api/entries/${current.id}`, method: 'DELETE' });
    }}>Отменить запись</button>}
  </section>;
}

function NowCard({ entry, run, pending }: { entry: QueueEntryDto; run: Run; pending: boolean }) {
  const [result, setResult] = useState('');
  return <div className={styles.nowCard}>
    <span className={styles.kicker}>Сейчас сдаёт</span><strong>{entry.fullName}</strong><span>{entry.group ? `${entry.group} группа` : 'Группа не указана'}</span>
    <label className={ui.field}>Результат (необязательно)<select value={result} onChange={(e) => setResult(e.target.value)}><option value="">Без отметки</option><option value="passed">Сдал</option><option value="failed">Не сдал</option></select></label>
    <button className={ui.primaryButton} disabled={pending} onClick={() => run({ path: `/api/entries/${entry.id}/complete`, body: result ? { result } : {} })}>Завершить приём</button>
  </div>;
}

function TeacherPanel({ data, actor, run, pending }: { data: QueueSnapshot; actor: string; run: Run; pending: boolean }) {
  const current = data.entries.find((entry) => entry.calledById === actor && entry.status === 'in_progress');
  const called = data.entries.filter((entry) => entry.calledById === actor && entry.status === 'called');
  return <section className={ui.panel}>
    <h2>Приём студентов</h2>
    {current ? <NowCard key={current.id} entry={current} run={run} pending={pending} /> : <p className={styles.hint}>Сейчас никто не сдаёт. Вызовите следующего или начните приём уже вызванного.</p>}
    <button className={`${ui.primaryButton} ${styles.callNext}`} disabled={pending || data.assessment.status !== 'running'} onClick={() => run({ path: `/api/assessments/${data.assessment.id}/call-next` })}><Icon name="record_voice_over" />Вызвать следующего</button>
    {called.length > 0 && <div className={styles.calledList}><h3>Вызваны · {called.length}</h3>{called.map((entry) => <div key={entry.id} className={styles.calledRow}>
      <div className={styles.person}><strong>{entry.fullName}</strong><span>{entry.group ? `${entry.group} группа` : 'Без группы'}</span></div>
      <div className={styles.threeActions}><button className={ui.primaryButton} disabled={pending || !!current} onClick={() => run({ path: `/api/entries/${entry.id}/start` })}>Начать</button>
        <button className={ui.secondaryButton} disabled={pending} onClick={() => run({ path: `/api/entries/${entry.id}/skip` })}>Пропустить</button>
        <button className={styles.dangerText} disabled={pending} onClick={() => { if (window.confirm(`Отметить неявку: ${entry.fullName}?`)) run({ path: `/api/entries/${entry.id}/no-show` }); }}>Неявка</button>
      </div>
    </div>)}</div>}
  </section>;
}

function ManagePanel({ data, run, pending }: { data: QueueSnapshot; run: Run; pending: boolean }) {
  const { assessment: a } = data;
  const members = useMembers(a.subjectId);
  const [teacherId, setTeacherId] = useState('');
  const [editing, setEditing] = useState(false);
  const terminal = ['finished', 'cancelled'].includes(a.status);
  if (terminal) return null;
  return <section className={ui.panel}>
    <h2>Управление коллоквиумом</h2>
    <div className={styles.actions}>
      {a.status === 'draft' ? <button className={ui.primaryButton} disabled={pending} onClick={() => run({ path: `/api/assessments/${a.id}/publish` })}>Опубликовать</button> : <>
        {a.status !== 'running' && <button className={ui.primaryButton} disabled={pending} onClick={() => run({ path: `/api/assessments/${a.id}/start` })}>Начать сдачу</button>}
        {a.registrationOpen && <button className={ui.secondaryButton} disabled={pending} onClick={() => run({ path: `/api/assessments/${a.id}/window/close` })}>Закрыть запись</button>}
        {a.status === 'running' && <button className={ui.secondaryButton} disabled={pending} onClick={() => {
          const count = data.entries.filter((entry) => ['waiting', 'called'].includes(entry.status)).length;
          if (window.confirm(`Завершить коллоквиум? Ожидающие и вызванные (${count}) будут отмечены неявкой.`)) run({ path: `/api/assessments/${a.id}/finish` });
        }}>Завершить</button>}
      </>}
      <button className={ui.secondaryButton} onClick={() => setEditing(!editing)}>Редактировать</button>
      <button className={styles.dangerText} disabled={pending} onClick={() => { if (window.confirm('Отменить коллоквиум и все его активные записи?')) run({ path: `/api/assessments/${a.id}/cancel` }); }}>Отменить коллоквиум</button>
    </div>
    {editing && <Editor assessment={a} close={() => setEditing(false)} />}
    <h3 className={styles.subheading}>Принимающие</h3>
    <ul className={styles.people}>{a.teachers.map((teacher) => <li key={teacher.userId}><span>{teacher.fullName}</span><button className={styles.dangerText} disabled={pending} onClick={() => {
      if (window.confirm(`Убрать ${teacher.fullName}? В индивидуальных очередях его студенты выберут нового преподавателя.`)) run({ path: `/api/assessments/${a.id}/teachers/${teacher.userId}`, method: 'DELETE' });
    }}>Убрать</button></li>)}</ul>
    <form className={styles.addTeacher} onSubmit={(e) => { e.preventDefault(); if (teacherId) run({ path: `/api/assessments/${a.id}/teachers`, body: { userId: teacherId } }); }}>
      <label className={ui.field}>Добавить принимающего<select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}><option value="">Выберите преподавателя</option>{members.data?.filter((member) => member.role !== 'student' && !a.teachers.some((teacher) => teacher.userId === member.userId)).map((member) => <option key={member.userId} value={member.userId}>{member.fullName}</option>)}</select></label>
      <button className={ui.secondaryButton} disabled={pending || !teacherId}>Добавить</button>
    </form>
  </section>;
}

export function AssessmentPage({ user }: { user: AuthUser }) {
  const { id = '' } = useParams(); const query = useQueue(id); const command = useAssessmentCommand();
  const connection = useSocketStatus(); const [selection, setSelection] = useState('');
  const run: Run = (value) => command.mutate(value);
  if (query.isPending) return <main className={ui.dashboard} role="status">Загружаем очередь…</main>;
  if (query.error || !query.data) return <main className={ui.dashboard}><Link to="/">К предметам</Link><div className={ui.message} role="alert">{query.error?.message ?? 'Нет данных'}</div><button className={ui.secondaryButton} onClick={() => void query.refetch()}>Повторить</button></main>;
  const data = query.data, a = data.assessment, entry = data.myEntry;
  const selected = a.mode === 'common' ? 'common' : a.teachers.some((teacher) => `teacher:${teacher.userId}` === selection) ? selection : entry?.teacherId && a.teachers.some((teacher) => teacher.userId === entry.teacherId) ? `teacher:${entry.teacherId}` : `teacher:${a.teachers[0]?.userId}`;
  const waiting = data.entries.filter((row) => row.queueKey === selected && row.status === 'waiting').sort((first, second) => (first.position ?? 0) - (second.position ?? 0));
  const busy = command.isPending || !navigator.onLine;
  const live = !['draft', 'finished', 'cancelled'].includes(a.status);
  const outgoing = data.swaps.some((swap) => swap.status === 'pending' && swap.requesterEntryId === entry?.id);
  return <main className={ui.dashboard}>
    <Link className={styles.back} to={`/subjects/${a.subjectId}`}><Icon name="arrow_back" />К предмету</Link>
    <header className={styles.pageHeading}><div><span className={styles.badge}>{statusNames[a.status]}</span><h1>{a.title}</h1>{a.description && <p>{a.description}</p>}
      <p className={styles.hint}>Начало: {time(a.examStart)} · {a.mode === 'common' ? 'Общая очередь' : 'Индивидуальные очереди'}<br />Запись: {time(a.windowStart)} — {time(a.windowEnd)} · {a.registrationOpen ? 'открыта' : 'закрыта'}</p>
    </div></header>
    {connection !== 'connected' && <p className={styles.offline} role="status">Real-time временно недоступен. Данные обновляются каждые 15 секунд.</p>}
    {command.error && <div className={ui.message} role="alert">{command.error.message}</div>}
    <div className={styles.pageGrid}>
      <aside className={styles.sidebar}>
        {a.role === 'student' && <MyEntry data={data} run={run} pending={busy} />}
        {a.canReceive && a.status === 'running' && <TeacherPanel data={data} actor={user.id} run={run} pending={busy} />}
        {a.canManage && <ManagePanel data={data} run={run} pending={busy} />}
        {!a.canManage && a.canReceive && a.status === 'running' && <button className={ui.secondaryButton} disabled={busy} onClick={() => {
          if (window.confirm(`Завершить коллоквиум? Оставшиеся ожидающие и вызванные (${data.entries.filter((row) => row.status !== 'in_progress').length}) станут неявками.`)) run({ path: `/api/assessments/${id}/finish` });
        }}>Завершить коллоквиум</button>}
      </aside>
      <section className={ui.panel}>
        <div className={styles.sectionHeading}><h2>Очередь</h2><span className={styles.hint}>{query.isFetching ? 'Обновляем…' : 'Актуальные данные'}</span></div>
        {a.mode === 'individual' && <div className={styles.tabs}>{a.teachers.map((teacher) => <button key={teacher.userId} aria-pressed={selected === `teacher:${teacher.userId}`} onClick={() => setSelection(`teacher:${teacher.userId}`)}>
          <span>{teacher.fullName}</span><b>{data.entries.filter((row) => row.teacherId === teacher.userId && row.status === 'waiting').length}</b>
        </button>)}</div>}
        {!waiting.length && <p className={styles.hint}>Нет ожидающих в этой очереди.</p>}
        <ol className={styles.queueList}>{waiting.map((row) => <li key={row.id} data-mine={row.userId === user.id}>
          <span className={styles.rank}>{row.position}</span><div className={styles.person}><strong>{row.fullName}{row.userId === user.id ? ' — вы' : ''}</strong><span>{row.group ? `${row.group} группа` : 'Группа не указана'}</span></div>
          {a.canReceive && a.status === 'running' && (a.mode === 'common' || row.teacherId === user.id) && <button className={styles.smallButton} disabled={busy} onClick={() => run({ path: `/api/entries/${row.id}/call` })}>Вызвать</button>}
          {live && entry?.status === 'waiting' && entry.queueKey === row.queueKey && row.id !== entry.id && !outgoing && <button className={styles.smallButton} disabled={busy} onClick={() => run({ path: `/api/entries/${entry.id}/swap-requests`, body: { targetEntryId: row.id } })}><Icon name="swap_horiz" />Обмен</button>}
        </li>)}</ol>
        {data.entries.some((row) => ['called', 'in_progress'].includes(row.status)) && <><h3 className={styles.subheading}>Вызваны и на сдаче</h3><ul className={styles.people}>{data.entries.filter((row) => ['called', 'in_progress'].includes(row.status)).map((row) => <li key={row.id}><div className={styles.person}><strong>{row.fullName}</strong><span>{entryNames[row.status]} · {a.teachers.find((teacher) => teacher.userId === row.calledById)?.fullName}</span></div></li>)}</ul></>}
        {data.swaps.length > 0 && <><h3 className={styles.subheading}>Обмен местами</h3><ul className={styles.people}>{data.swaps.map((swap) => <li key={swap.id}>
          <div className={styles.person}><strong>{swap.requesterName} / {swap.targetName}</strong><span>{{ pending: 'Ожидает ответа', accepted: 'Принят', declined: 'Отклонён', cancelled: 'Отменён или условия изменились' }[swap.status]}</span></div>
          {live && swap.status === 'pending' && <div className={styles.actions}>{swap.targetEntryId === entry?.id ? <>
            <button className={styles.smallButton} disabled={busy} onClick={() => run({ path: `/api/swap-requests/${swap.id}/accept` })}>Принять</button><button className={ui.textButton} disabled={busy} onClick={() => run({ path: `/api/swap-requests/${swap.id}/decline` })}>Отклонить</button>
          </> : <button className={ui.textButton} disabled={busy} onClick={() => run({ path: `/api/swap-requests/${swap.id}/cancel` })}>Отменить запрос</button>}</div>}
        </li>)}</ul></>}
      </section>
    </div>
  </main>;
}
