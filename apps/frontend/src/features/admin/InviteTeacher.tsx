import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { InvitationResponse, TeacherInvitationRequest } from '@tsuqueue/shared';
import { apiRequest } from '../../shared/api/client';
import { Icon } from '../auth/AuthPage';
import styles from '../auth/auth.module.css';

export function InviteTeacher() {
  const cache = useQueryClient();
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [validation, setValidation] = useState('');
  const [last, setLast] = useState<InvitationResponse | null>(null);
  const invitation = useMutation({
    mutationFn: async (resend: boolean) => InvitationResponse.parse(await apiRequest(
      resend && last ? `/api/users/${last.userId}/invitation/resend` : '/api/users/teachers',
      { method: 'POST', body: resend ? undefined : TeacherInvitationRequest.parse({ email, fullName }) },
    )),
    onSuccess: async (data) => {
      setLast(data);
      await cache.invalidateQueries({ queryKey: ['teachers'] });
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); invitation.reset(); setValidation(''); setLast(null);
    if (!TeacherInvitationRequest.safeParse({ email, fullName }).success) { setValidation('Укажите ФИО и корректный email.'); return; }
    invitation.mutate(false);
  }
  return <section className={styles.panel}>
    <div className={styles.sectionHeading}><Icon name="person_add" /><h2>Преподаватели</h2></div>
    <p className={styles.subtitle}>Зарегистрируйте преподавателя, чтобы назначить его в предмет. Новому аккаунту отправим ссылку активации.</p>
    <form className={styles.form} onSubmit={submit}>
      <label className={styles.field}>ФИО<input required minLength={2} maxLength={200} value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="off" placeholder="Фамилия Имя Отчество" /></label>
      <label className={styles.field}>Email<input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" placeholder="teacher@example.ru" /></label>
      {(validation || invitation.error) && <div className={styles.message} role="alert">{validation || invitation.error?.message}</div>}
      <button className={styles.primaryButton} disabled={invitation.isPending} type="submit"><Icon name="person_add" />{invitation.isPending ? 'Регистрируем…' : 'Зарегистрировать преподавателя'}</button>
    </form>
    {last && !invitation.isError && <div className={styles.success} role="status">
      <Icon name={last.delivery === 'not_needed' ? 'how_to_reg' : 'mark_email_read'} /><div>
        <strong>{last.delivery === 'not_needed' ? 'Преподаватель зарегистрирован' : 'Письмо отправлено'}</strong>
        <p>{last.delivery === 'not_needed' ? 'Аккаунт уже активирован. Пароль и данные сохранены.' : `Ссылка действует до ${new Date(last.expiresAt).toLocaleString('ru-RU')}.`}</p>
        {last.delivery !== 'not_needed' && <button className={styles.textButton} type="button" disabled={invitation.isPending} onClick={() => invitation.mutate(true)}>Отправить новую ссылку</button>}
      </div>
    </div>}
  </section>;
}
