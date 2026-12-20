import { useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { useAuth } from '../features/auth/api';
import { clearPushDevice } from '../features/notifications/device';
import ui from '../features/auth/auth.module.css';
import styles from '../features/notifications/notifications.module.css';

interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
export function PwaTools() {
  const auth = useAuth(); const previous = useRef<string | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [install, setInstall] = useState<InstallEvent | null>(null);
  const [update, setUpdate] = useState(false);
  const updater = useRef<((reload?: boolean) => Promise<void>) | null>(null);
  useEffect(() => {
    updater.current = registerSW({ immediate: true, onNeedRefresh: () => setUpdate(true) });
    const connectivity = () => setOnline(navigator.onLine);
    const offer = (event: Event) => { event.preventDefault(); setInstall(event as InstallEvent); };
    const installed = () => setInstall(null);
    window.addEventListener('online', connectivity); window.addEventListener('offline', connectivity);
    window.addEventListener('beforeinstallprompt', offer); window.addEventListener('appinstalled', installed);
    return () => { window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity); window.removeEventListener('beforeinstallprompt', offer); window.removeEventListener('appinstalled', installed); };
  }, []);
  useEffect(() => {
    if (!auth.isSuccess) return;
    const current = auth.data?.user.id ?? null;
    if (!current || previous.current && previous.current !== current) void clearPushDevice().catch(() => {});
    previous.current = current;
  }, [auth.isSuccess, auth.data?.user.id]);
  return <div className={styles.banners}>
    {!online && <div role="status">Нет сети. Данные могут устареть. Действия очереди не отправляются и не откладываются.</div>}
    {update && <div><span>Доступно обновление. Примените после завершения текущего действия.</span><button className={ui.secondaryButton} onClick={() => void updater.current?.(true)}>Обновить приложение</button></div>}
    {install && <div><span>TSUQueue можно установить как приложение.</span><button className={ui.secondaryButton} onClick={async () => { await install.prompt(); await install.userChoice; setInstall(null); }}>Установить</button></div>}
  </div>;
}
