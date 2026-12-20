import { apiRequest } from '../../shared/api/client';

export const supportsPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export async function worker() {
  if (!('serviceWorker' in navigator)) throw new Error('Браузер не поддерживает Service Worker');
  let timer: ReturnType<typeof setTimeout>;
  try { return await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Service Worker пока не готов. Обновите приложение и попробуйте ещё раз.')), 8000);
  })]); } finally { clearTimeout(timer!); }
}
async function message(registration: ServiceWorkerRegistration, data: unknown): Promise<unknown> {
  const active = registration.active;
  if (!active) throw new Error('Service Worker ещё не активен');
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => { channel.port1.close(); reject(new Error('Обновите приложение, чтобы включить push.')); }, 4000);
    channel.port1.onmessage = (event) => { clearTimeout(timeout); channel.port1.close(); resolve(event.data); };
    active.postMessage(data, [channel.port2]);
  });
}
let operations = Promise.resolve<unknown>(undefined);
function serial<T>(operation: () => Promise<T>): Promise<T> {
  const result = operations.then(operation); operations = result.catch(() => {}); return result;
}
export function clearPushDevice() {
  return serial(async () => {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (!registration?.active) return;
    await message(registration, { type: 'CLEAR_PRIVATE_STATE' });
    const subscription = await registration.pushManager?.getSubscription();
    if (subscription) await subscription.unsubscribe();
  });
}
export function syncPushDevice(publicKey: string, create: boolean) {
  return serial(async () => {
    const registration = await worker();
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription && create) {
      const binary = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'));
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(binary, (char) => char.charCodeAt(0)) });
    }
    if (!subscription) return null;
    const data = subscription.toJSON();
    const result = await apiRequest<{ id: string }>('/api/push-subscriptions', { method: 'POST', body: { endpoint: data.endpoint, keys: data.keys } });
    await message(registration, { type: 'PUSH_BINDING', id: result.id });
    return result.id;
  });
}
export async function disablePushDevice(id: string | null) {
  await clearPushDevice();
  if (id) await apiRequest(`/api/push-subscriptions/${id}`, { method: 'DELETE' });
}
