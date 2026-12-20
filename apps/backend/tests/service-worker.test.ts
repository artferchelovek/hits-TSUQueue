import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Выполняем настоящий SW-код с моделью browser API: никаких внешних push-сервисов.
function harness() {
  const handlers = new Map<string, (event: unknown) => void>();
  const stored = new Map<string, Response>();
  const shown: { title: string; options: NotificationOptions; closed: boolean; close(): void }[] = [];
  const opened: string[] = [];
  const code = ts.transpileModule(readFileSync(new URL('../../frontend/src/sw.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const sandbox = createContext({ URL, Response, console, exports: {},
    require: () => ({ precacheAndRoute() {}, cleanupOutdatedCaches() {}, registerRoute() {}, createHandlerBoundToURL() { return () => {}; }, NavigationRoute: class {} }),
    caches: { async open() { return { async match(key: string) { return stored.get(key)?.clone(); }, async put(key: string, response: Response) { stored.set(key, response); } }; }, async delete() { stored.clear(); } },
    self: {
      __WB_MANIFEST: [], location: { origin: 'https://queue.example.test' },
      addEventListener(type: string, handler: (event: unknown) => void) { handlers.set(type, handler); },
      registration: { async getNotifications() { return shown; }, async showNotification(title: string, options: NotificationOptions) { shown.push({ title, options, closed: false, close() { this.closed = true; } }); } },
      clients: { async claim() {}, async matchAll() { return []; }, async openWindow(url: string) { opened.push(url); } },
    },
  });
  runInContext(code, sandbox);
  async function emit(type: string, input: object) {
    let task: Promise<void> = Promise.resolve();
    handlers.get(type)!({ ...input, waitUntil(promise: Promise<void>) { task = promise; } }); await task;
  }
  return { shown, opened, emit, payload: { id: 'notice-1', subscriptionId: 'binding-1', title: 'Вас вызывают', body: 'Проверьте очередь', url: '/notifications' } };
}

describe('Service Worker: push и выход', () => {
  it('без активной привязки ничего не показывает, повторный push не дублирует уведомление', async () => {
    const h = harness();
    await h.emit('push', { data: { json: () => h.payload } }); expect(h.shown).toHaveLength(0);
    await h.emit('message', { data: { type: 'PUSH_BINDING', id: 'binding-1' } });
    await h.emit('push', { data: { json: () => h.payload } }); await h.emit('push', { data: { json: () => h.payload } });
    expect(h.shown).toHaveLength(1);
  });
  it('выход закрывает уведомления и блокирует отложенные push старого аккаунта', async () => {
    const h = harness(); await h.emit('message', { data: { type: 'PUSH_BINDING', id: 'binding-1' } });
    await h.emit('push', { data: { json: () => h.payload } });
    await h.emit('message', { data: { type: 'CLEAR_PRIVATE_STATE' } }); expect(h.shown[0]?.closed).toBe(true);
    await h.emit('push', { data: { json: () => ({ ...h.payload, id: 'notice-2' }) } }); expect(h.shown).toHaveLength(1);
    await h.emit('notificationclick', { notification: { data: h.shown[0]!.options.data, close() {} } }); expect(h.opened).toHaveLength(0);
  });
  it('чужая привязка, внешний URL и повреждённый payload игнорируются', async () => {
    const h = harness(); await h.emit('message', { data: { type: 'PUSH_BINDING', id: 'binding-1' } });
    for (const change of [{ subscriptionId: 'another-binding' }, { url: 'https://evil.example/notifications' }, { url: '/api/auth/logout' }]) {
      await h.emit('push', { data: { json: () => ({ ...h.payload, ...change }) } });
    }
    await h.emit('push', { data: { json() { throw new Error('bad JSON'); } } }); expect(h.shown).toHaveLength(0);
  });
  it('клик открывает внутренний адрес уведомления', async () => {
    const h = harness(); await h.emit('message', { data: { type: 'PUSH_BINDING', id: 'binding-1' } });
    await h.emit('push', { data: { json: () => h.payload } });
    await h.emit('notificationclick', { notification: { data: h.shown[0]!.options.data, close() {} } });
    expect(h.opened).toEqual(['https://queue.example.test/notifications']);
  });
});
