import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ImportReport } from '@tsuqueue/shared';
import { apiRequest } from '../../shared/api/client';
import { useRefreshSubjects } from './api';
import { Icon } from '../auth/AuthPage';
import ui from '../auth/auth.module.css';
import styles from './subjects.module.css';

const rowNames = { created: 'Новый аккаунт', linked: 'Привязка аккаунта', already_member: 'Уже в предмете', error: 'Ошибка' };

export function ImportStudents({ id }: { id: string }) {
  const refresh = useRefreshSubjects();
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [page, setPage] = useState(0);
  const [validation, setValidation] = useState('');
  const mutation = useMutation({ mutationFn: async (preview: boolean) => {
    const form = new FormData(); form.set('file', file!); form.set('preview', String(preview));
    return ImportReport.parse(await apiRequest(`/api/subjects/${id}/import`, { method: 'POST', form }));
  }, onSuccess: async (result) => { setReport(result); setPage(0); if (!result.preview) await refresh(); } });

  function preview(event: FormEvent) {
    event.preventDefault(); setValidation('');
    if (!file) { setValidation('Выберите CSV-файл'); return; }
    if (file.size > 1_048_576) { setValidation('Размер файла — до 1 МБ'); return; }
    mutation.mutate(true);
  }
  return <section className={ui.panel}>
    <div className={ui.sectionHeading}><Icon name="upload_file" /><h2>Импорт студентов</h2></div>
    <p className={ui.subtitle}>CSV из Google Forms: ФИО, Email и необязательная Группа. UTF-8, до 500 строк и 1 МБ. Повторный импорт не создаёт дубликаты.</p>
    <form onSubmit={preview} className={styles.uploadForm}>
      <label className={styles.fileField}><Icon name="upload_file" /><span>{file?.name ?? 'Выберите CSV-файл'}</span>
        <input aria-label="CSV со студентами" type="file" accept=".csv,text/csv" disabled={mutation.isPending} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setReport(null); setValidation(''); mutation.reset(); }} />
      </label>
      <div className={styles.actions}><button type="submit" className={ui.secondaryButton} disabled={!file || mutation.isPending}>{mutation.isPending ? 'Обрабатываем…' : 'Предпросмотр'}</button>
        <a className={ui.textButton} download="students.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent('\uFEFFФИО,Email,Группа\nТестовый Студент Первый,student.one@example.test,431\nТестовый Студент Второй,student.two@example.test,432\n')}`}>Скачать образец</a>
      </div>
    </form>
    {(validation || mutation.error) && <div className={ui.message} role="alert">{validation || mutation.error?.message}</div>}
    {report && <div className={styles.report}>
      <div className={report.preview ? styles.previewNotice : ui.success} role="status"><Icon name={report.preview ? 'visibility' : 'task_alt'} /><div>
        <strong>{report.preview ? 'Предпросмотр — данные ещё не добавлены' : 'Импорт завершён'}</strong>
        <p>Новых: {report.created} · Привязок: {report.linked} · Уже в предмете: {report.skipped} · Ошибок: {report.rows.filter((row) => row.status === 'error').length}</p>
        {!report.preview && <p>Приглашений отправлено: {report.invited}{report.mailFailed > 0 ? ` · Не доставлено: ${report.mailFailed}. Повторите отправку в списке участников.` : ''}</p>}
      </div></div>
      {report.preview && <button className={ui.primaryButton} disabled={mutation.isPending || report.created + report.linked === 0} onClick={() => mutation.mutate(false)}><Icon name="person_add" />Импортировать корректные строки ({report.created + report.linked})</button>}
      <ul className={styles.reportRows}>{report.rows.slice(page * 20, page * 20 + 20).map((row) => <li key={row.line}>
        <span className={styles.lineNumber}>Стр. {row.line}</span><div className={styles.reportPerson}><strong>{row.fullName || 'Без ФИО'}</strong><span>{row.email || 'Без email'}{row.group ? ` · ${row.group}` : ''}</span>
          {row.message && <span className={row.status === 'error' || row.mailStatus === 'failed' ? styles.errorText : ''}>{row.message}</span>}
        </div><span className={row.status === 'error' ? styles.errorBadge : styles.badge}>{rowNames[row.status]}</span>
      </li>)}</ul>
      {report.rows.length > 20 && <nav className={styles.pagination} aria-label="Строки отчёта"><button className={ui.secondaryButton} onClick={() => setPage(page - 1)} disabled={page === 0}>Назад</button><span>{page + 1} / {Math.ceil(report.rows.length / 20)}</span><button className={ui.secondaryButton} onClick={() => setPage(page + 1)} disabled={(page + 1) * 20 >= report.rows.length}>Далее</button></nav>}
    </div>}
  </section>;
}
