import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { NotificationsResponse, NotificationPreferences, type NotificationItem } from '@tsuqueue/shared';
import { apiRequest } from '../../shared/api/client';
import { useAuth } from '../auth/api';
import { Icon } from '../auth/AuthPage';
import { disablePushDevice, supportsPush, syncPushDevice } from './device';
import ui from '../auth/auth.module.css';
import styles from './notifications.module.css';

export function NotificationsPage() {
  const cache = useQueryClient(); const auth = useAuth();
  const [binding, setBinding] = useState<string | null>(null);
  const [deviceError, setDeviceError] = useState('');
  const [working, setWorking] = useState(false);
  const [permission, setPermission] = useState(supportsPush() ? Notification.permission : 'unsupported');
  const list = useInfiniteQuery({ queryKey: ['notifications'], initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => NotificationsResponse.parse(await apiRequest(`/api/notifications${pageParam ? `?cursor=${pageParam}` : ''}`)),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const config = useQuery({ queryKey: ['push-config'], queryFn: () => apiRequest<{ enabled: boolean; publicKey: string | null }>('/api/push/config') });
  const preferences = useQuery({ queryKey: ['notification-settings'], queryFn: async () => NotificationPreferences.parse(await apiRequest('/api/notification-settings')) });
  const settings = useMutation({ mutationFn: (input: NotificationPreferences) => apiRequest('/api/notification-settings', { method: 'PUT', body: input }), onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['notification-settings'] }); } });
  const read = useMutation({ mutationFn: (id: string) => apiRequest(`/api/notifications/${id}/read`, { method: 'PATCH' }), onSuccess: async () => { await cache.invalidateQueries({ queryKey: ['notifications'] }); } });
  useEffect(() => {
    if (!config.data?.enabled || !config.data.publicKey || !supportsPush() || Notification.permission !== 'granted') return;
    let cancelled = false;
    void syncPushDevice(config.data.publicKey, false).then((id) => { if (!cancelled) setBinding(id); }).catch((error: unknown) => { if (!cancelled) setDeviceError(error instanceof Error ? error.message : 'Не удалось проверить подписку'); });
    return () => { cancelled = true; };
  }, [config.data?.publicKey, config.data?.enabled, auth.data?.expiresAt]);
  async function enable() {
    if (!config.data?.publicKey || !supportsPush()) return;
    setDeviceError(''); setWorking(true);
    try {
      // Запрос разрешения вызывается только явной кнопкой пользователя.
      const granted = await Notification.requestPermission(); setPermission(granted);
      if (granted !== 'granted') { setDeviceError('Разрешение не выдано. Уведомления остаются доступны здесь.'); return; }
      setBinding(await syncPushDevice(config.data.publicKey, true));
    } catch (error) { setDeviceError(error instanceof Error ? error.message : 'Не удалось включить push'); }
    finally { setWorking(false); }
  }
  async function disable() {
    setDeviceError(''); setWorking(true);
    try { await disablePushDevice(binding); setBinding(null); }
    catch (error) { setDeviceError(error instanceof Error ? error.message : 'Не удалось отключить push'); }
    finally { setWorking(false); }
  }
  const names = { opening: 'Открытие записи', approaching: 'Приближение очереди', swap: 'Запросы и результаты обмена', statuses: 'Изменения расписания и статусов' };
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  function notice(item: NotificationItem) {
    return <li key={item.id} data-unread={!item.readAt}>
      <Icon name={item.readAt ? 'notifications_none' : 'notifications_active'} />
      <div><Link to={item.url} onClick={() => { if (!item.readAt) read.mutate(item.id); }}>{item.title}</Link><p>{item.body}</p><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('ru-RU')}</time></div>
      {!item.readAt && <button className={ui.iconButton} aria-label="Отметить прочитанным" disabled={read.isPending} onClick={() => read.mutate(item.id)}><Icon name="done" /></button>}
    </li>;
  }
  return <main className={ui.dashboard}>
    <Link to="/" className={ui.textButton}>К предметам</Link>
    <div className={ui.pageHeading}><h1>Уведомления</h1><span>{list.data?.pages[0]?.unread ?? 0} непрочитанных</span></div>
    <div className={styles.layout}>
      <section className={ui.panel}>
        {list.isPending && <p role="status">Загружаем уведомления…</p>}
        {list.error && <div className={ui.message} role="alert">{list.error.message}</div>}
        {!list.isPending && !items.length && <div className={ui.emptyState}><Icon name="notifications_none" /><h3>Пока тихо</h3><p>Здесь появятся вызовы, обмены и изменения коллоквиумов.</p></div>}
        <ul className={styles.list}>{items.map(notice)}</ul>
        {read.error && <div className={ui.message} role="alert">{read.error.message}</div>}
        {list.hasNextPage && <button className={ui.secondaryButton} onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>Показать ещё</button>}
      </section>
      <aside className={ui.panel}>
        <h2>Push на этом устройстве</h2>
        <p className={styles.hint}>{binding ? 'Включены. Работают и при закрытом приложении, если браузер поддерживает фоновую доставку.' : 'Разрешите браузеру присылать уведомления, чтобы не пропустить вызов.'}</p>
        {!supportsPush() && <p className={styles.hint}>Push недоступен. На iPhone/iPad установите PWA через «Поделиться» — «На экран Домой» (iOS/iPadOS 16.4+).</p>}
        {permission === 'denied' && <p className={styles.hint}>Уведомления заблокированы браузером. Измените разрешение в настройках сайта.</p>}
        {config.data && !config.data.enabled && <p className={styles.hint}>Web Push не настроен на сервере. Центр уведомлений работает.</p>}
        {config.error && <div className={ui.message} role="alert">{config.error.message}</div>}
        <button className={ui.primaryButton} disabled={working || !supportsPush() || !config.data?.enabled || permission === 'denied'} onClick={() => void (binding ? disable() : enable())}>{working ? 'Подождите…' : binding ? 'Отключить на устройстве' : 'Включить push'}</button>
        {deviceError && <div className={ui.message} role="alert">{deviceError}</div>}
        <h2 className={styles.settingsTitle}>Какие push присылать</h2>
        <p className={styles.hint}>Вызов, недоступность преподавателя и отмена коллоквиума всегда включены. Настройки ниже влияют только на push, не на историю.</p>
        {preferences.error && <div className={ui.message} role="alert">{preferences.error.message}</div>}
        {preferences.data && Object.entries(names).map(([key, title]) => <label className={styles.preference} key={key}>
          <input type="checkbox" checked={preferences.data[key as keyof NotificationPreferences]} disabled={settings.isPending} onChange={(event) => settings.mutate({ ...preferences.data!, [key]: event.target.checked })} /><span>{title}</span>
        </label>)}
        {settings.error && <div className={ui.message} role="alert">{settings.error.message}</div>}
      </aside>
    </div>
  </main>;
}
