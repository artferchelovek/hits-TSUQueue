import { z } from 'zod';

export const NotificationPreferences = z.object({
  opening: z.boolean(), approaching: z.boolean(), swap: z.boolean(), statuses: z.boolean(),
}).strict();
export type NotificationPreferences = z.infer<typeof NotificationPreferences>;
export const defaultPreferences: NotificationPreferences = { opening: true, approaching: true, swap: true, statuses: true };
export const PushRegistration = z.object({
  endpoint: z.string().url().max(4096),
  keys: z.object({ p256dh: z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).min(80).max(100), auth: z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).min(20).max(30) }).strict(),
}).strict();
export type PushRegistration = z.infer<typeof PushRegistration>;
export const NotificationItem = z.object({
  id: z.string().uuid(), type: z.string(), title: z.string(), body: z.string(), url: z.string(),
  readAt: z.string().datetime().nullable(), createdAt: z.string().datetime(),
});
export type NotificationItem = z.infer<typeof NotificationItem>;
export const NotificationsResponse = z.object({ items: z.array(NotificationItem), unread: z.number(), nextCursor: z.string().nullable() });
export type NotificationsResponse = z.infer<typeof NotificationsResponse>;
