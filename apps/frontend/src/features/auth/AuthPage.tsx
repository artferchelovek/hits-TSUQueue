import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ActivateRequest, LoginRequest } from '@tsuqueue/shared';
import { activate, authKey, broadcastAuthChange, login } from './api';
import styles from './auth.module.css';

export function Icon({ name }: { name: string }) {
  return <span className="material-symbols-outlined" aria-hidden="true">{name}</span>;
}

export function AuthPage({ activation = false }: { activation?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const cache = useQueryClient();
  const [token] = useState(() => activation ? new URLSearchParams(location.hash.slice(1)).get('token') ?? '' : '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [visible, setVisible] = useState(false);
  const [validation, setValidation] = useState('');
  const [help, setHelp] = useState(false);

  useEffect(() => {
    if (activation && location.hash) navigate('/activate', { replace: true });
  }, [activation, location.hash, navigate]);

  const mutation = useMutation({
    mutationFn: async () => activation
      ? activate(ActivateRequest.parse({ token, password }))
      : login(LoginRequest.parse({ email, password })),
    onSuccess: async (data) => {
      await cache.cancelQueries();
      cache.clear();
      cache.setQueryData(authKey, data);
      broadcastAuthChange();
      navigate('/', { replace: true });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation('');
    mutation.reset();
    if (activation && password !== repeat) { setValidation('Пароли не совпадают'); return; }
    const result = activation ? ActivateRequest.safeParse({ token, password }) : LoginRequest.safeParse({ email, password });
    if (!result.success) { setValidation('Проверьте email и пароль: от 8 до 128 символов.'); return; }
    mutation.mutate();
  }

  return <main className={styles.authLayout}>
    <aside className={styles.intro}>
      <div className={styles.eyebrow}>ТОМСКИЙ ГОСУДАРСТВЕННЫЙ УНИВЕРСИТЕТ</div>
      <h1>Ваша очередь.<br />Всё по порядку.</h1>
      <p>Запись на коллоквиумы, обмен местами и актуальная очередь — в одном приложении.</p>
      <div className={styles.queueIllustration} aria-hidden="true">
        <div><span>01</span><i /><Icon name="check" /></div>
        <div><span>02</span><i /><Icon name="record_voice_over" /></div>
        <div><span>03</span><i /><Icon name="schedule" /></div>
      </div>
      <span className={styles.introFoot}>Меньше ожидания. Больше ясности.</span>
    </aside>
    <section className={styles.authCard} aria-labelledby="auth-title">
      <div className={styles.formBrand}><span className={styles.brandMark}><Icon name="format_list_numbered" /></span>
        <div><strong>TSUQueue</strong><span>очереди на коллоквиумы</span></div>
      </div>
      <h2 id="auth-title">{activation ? 'Активация аккаунта' : 'С возвращением'}</h2>
      <p className={styles.subtitle}>{activation
        ? 'Установите пароль, чтобы войти в TSUQueue. Ссылка из приглашения действует 72 часа.'
        : 'Войдите с email, который указали при записи на предмет.'}</p>

      {activation && !token ? <div className={styles.message} role="alert">
        <Icon name="link_off" /><div>Не хватает ссылки из приглашения. Откройте её из письма или попросите организатора отправить новую.</div>
      </div> : <form onSubmit={submit} className={styles.form}>
        {!activation && <label className={styles.field}>Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.ru" />
        </label>}
        <label className={styles.field}>{activation ? 'Придумайте пароль' : 'Пароль'}
          <span className={styles.passwordField}>
            <input type={visible ? 'text' : 'password'} required minLength={8} maxLength={128}
              autoComplete={activation ? 'new-password' : 'current-password'} value={password}
              onChange={(e) => setPassword(e.target.value)} placeholder={activation ? 'От 8 символов' : 'Введите пароль'} />
            <button type="button" className={styles.iconButton} aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'} onClick={() => setVisible(!visible)}>
              <Icon name={visible ? 'visibility_off' : 'visibility'} />
            </button>
          </span>
        </label>
        {activation && <label className={styles.field}>Повторите пароль
          <input type={visible ? 'text' : 'password'} required autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        </label>}
        {(validation || mutation.error) && <div className={styles.message} role="alert"><Icon name="error" /><div>{validation || mutation.error?.message}</div></div>}
        <button type="submit" className={styles.primaryButton} disabled={mutation.isPending}>
          {mutation.isPending ? 'Подождите…' : activation ? 'Установить пароль и войти' : 'Войти'}<Icon name="arrow_forward" />
        </button>
      </form>}
      <div className={styles.help}>
        {activation ? <Link to="/login">Вернуться ко входу</Link> : <>
          <p>Первый раз здесь? Аккаунт создаёт организатор предмета.</p>
          <button type="button" onClick={() => setHelp(!help)} aria-expanded={help}>Не получается войти?</button>
          {help && <p className={styles.helpDetails}>Для активации откройте ссылку из письма. Если письмо не пришло, ссылка устарела или вы забыли пароль, обратитесь к организатору. Автоматическое восстановление пароля ещё не подключено.</p>}
        </>}
      </div>
    </section>
  </main>;
}
