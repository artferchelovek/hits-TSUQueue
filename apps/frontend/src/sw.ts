/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: { url: string; revision: string | null }[] };
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api(?:\/|$)/, /^\/socket.io(?:\/|$)/] }));
// API и персональные данные не кешируются. Здесь сохраняется только
// непрозрачный id текущей push-подписки и последние id для подавления повторов.
const cacheName = 'tsuqueue-push-state-v1';
const key = new URL('/__push-state', self.location.origin).href;
type State = { binding: string | null; seen: string[] };
async function state(): Promise<State> {
  return await (await caches.open(cacheName)).match(key).then(async (response) => response ? await response.json() as State : { binding: null, seen: [] });
}
async function save(value: State) { await (await caches.open(cacheName)).put(key, new Response(JSON.stringify(value))); }
let operations = Promise.resolve();
function serial(operation: () => Promise<void>) { operations = operations.then(operation).catch(() => {}); return operations; }
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') { void self.skipWaiting(); return; }
  event.waitUntil(serial(async () => {
    if (event.data?.type === 'PUSH_BINDING' && typeof event.data.id === 'string') {
      const previous = await state(); await save({ binding: event.data.id, seen: previous.binding === event.data.id ? previous.seen : [] });
    } else if (event.data?.type === 'CLEAR_PRIVATE_STATE') {
      await caches.delete(cacheName);
      for (const notification of await self.registration.getNotifications()) notification.close();
    } else if (event.data?.type === 'GET_BINDING') { event.ports[0]?.postMessage((await state()).binding); return; }
    event.ports[0]?.postMessage({ ok: true });
  }));
});
self.addEventListener('push', (event) => {
  event.waitUntil(serial(async () => {
    let data: { id?: string; subscriptionId?: string; title?: string; body?: string; url?: string };
    try { data = event.data?.json() ?? {}; } catch { return; }
    const current = await state();
    if (!data.id || current.binding !== data.subscriptionId || !current.binding || current.seen.includes(data.id)) return;
    const url = new URL(data.url ?? '/notifications', self.location.origin);
    if (url.origin !== self.location.origin || !/^\/(?:notifications|assessments\/[a-f0-9-]{36})$/i.test(url.pathname)) return;
    await save({ binding: current.binding, seen: [...current.seen.slice(-99), data.id] });
    await self.registration.showNotification(data.title ?? 'TSUQueue', {
      body: data.body ?? 'В приложении есть обновления.', tag: `tsuqueue:${data.id}`,
      icon: '/icon-192.png', badge: '/icon-192.png',
      data: { url: url.href, subscriptionId: current.binding },
    });
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(serial(async () => {
    if ((await state()).binding !== event.notification.data?.subscriptionId) return;
    const url = new URL(event.notification.data?.url ?? '/notifications', self.location.origin);
    if (url.origin !== self.location.origin) return;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows[0];
    if (existing) { await existing.navigate(url.href); await existing.focus(); }
    else await self.clients.openWindow(url.href);
  }));
});
