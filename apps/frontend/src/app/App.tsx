import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import type { AuthUser } from '@tsuqueue/shared';
import { authKey, broadcastAuthChange, logout, useAuth } from '../features/auth/api';
import { AuthPage, Icon } from '../features/auth/AuthPage';
import { SubjectsPage } from '../features/subjects/SubjectsPage';
import { SubjectPage } from '../features/subjects/SubjectPage';
import { AssessmentPage } from '../features/assessments/AssessmentPage';
import { NotificationsPage } from '../features/notifications/NotificationsPage';
import { PwaTools } from './PwaTools';
import { Link } from 'react-router-dom';
import { useSocketStatus } from './providers';
import styles from '../features/auth/auth.module.css';

function AccountHome({ user }: { user: AuthUser }) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const status = useSocketStatus();
  const exit = useMutation({ mutationFn: logout, onSuccess: async () => {
    await cache.cancelQueries(); cache.clear(); cache.setQueryData(authKey, null);
    broadcastAuthChange(); navigate('/login', { replace: true });
  } });
  return <main className={styles.dashboard}>
    <div className={styles.pageHeading}><div><span className={styles.kicker}>ЛИЧНЫЙ КАБИНЕТ</span><h1>{user.fullName}</h1><p>{user.email}</p></div>
      <button className={styles.secondaryButton} onClick={() => exit.mutate()} disabled={exit.isPending}><Icon name="logout" />Выйти</button>
    </div>
    {exit.error && <div className={styles.message} role="alert">{exit.error.message}</div>}
    <div className={styles.accountMeta}>
      <span className={styles.roleChip}><Icon name={user.isAdmin ? 'admin_panel_settings' : 'account_circle'} />{user.isAdmin ? 'Администратор' : 'Участник'}</span>
      <span className={styles.connection}><i data-online={status === 'connected'} />{status === 'connected' ? 'Подключено к real-time' : 'Подключение к real-time…'}</span>
    </div>
    <SubjectsPage user={user} />
  </main>;
}

export function App() {
  const auth = useAuth();
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('tsuqueue-theme') ?? 'system'; } catch { return 'system'; }
  });
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const dark = theme === 'dark' || theme === 'system' && systemDark;
  function toggleTheme() {
    const next = dark ? 'light' : 'dark'; setTheme(next);
    try { localStorage.setItem('tsuqueue-theme', next); } catch { /* Тема остаётся в памяти. */ }
  }
  function protectedPage(page: ReactNode) {
    if (auth.isPending) return <div className={styles.loading} role="status">Проверяем сессию…</div>;
    if (auth.isError) return <div className={styles.recovery} role="alert"><h1>Не удалось подключиться</h1><p>{auth.error.message}</p><button className={styles.primaryButton} onClick={() => void auth.refetch()}>Повторить</button></div>;
    return auth.data ? page : <Navigate to="/login" replace />;
  }
  return <div className={styles.root} data-theme={dark ? 'dark' : 'light'}>
    <header className={styles.topbar}><a href="/" className={styles.logo}>TSU<span>Queue</span></a>
      {auth.data && <Link to="/notifications" className={styles.iconButton} aria-label="Уведомления"><Icon name="notifications" /></Link>}
      <button className={styles.iconButton} type="button" aria-label={dark ? 'Светлая тема' : 'Тёмная тема'} onClick={toggleTheme}><Icon name={dark ? 'light_mode' : 'dark_mode'} /></button>
    </header>
    <PwaTools />
    <Routes>
      <Route path="/activate" element={<AuthPage activation />} />
      <Route path="/login" element={auth.data ? <Navigate to="/" replace /> : <AuthPage />} />
      <Route path="/" element={protectedPage(auth.data && <AccountHome user={auth.data.user} />)} />
      <Route path="/subjects/:id" element={protectedPage(auth.data && <SubjectPage user={auth.data.user} />)} />
      <Route path="/assessments/:id" element={protectedPage(auth.data && <AssessmentPage user={auth.data.user} />)} />
      <Route path="/notifications" element={protectedPage(<NotificationsPage />)} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    <footer className={styles.footer}>TSUQueue <span>Очереди на коллоквиумы</span></footer>
  </div>;
}
