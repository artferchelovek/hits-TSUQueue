import { EventEmitter } from 'node:events';

// Доменные события. Публикуются ТОЛЬКО после успешного коммита транзакции
// (инвариант BUSINESS_RULES). Gateway транслирует их в комнаты Socket.IO,
// notifications слушает и рассылает push/email.

export type DomainEvent =
  | { type: 'subjects:changed'; userId: string }
  | { type: 'queue:changed'; assessmentId: string; queueKey: string | null }
  | { type: 'entry:updated'; entryId: string }
  | { type: 'assessment:status'; assessmentId: string; status: string }
  | { type: 'swap:updated'; swapRequestId: string; requesterEntryId: string; targetEntryId: string; status: string }
  | { type: 'notification:new'; userId: string; notificationId: string };

export const bus = new EventEmitter();
bus.setMaxListeners(50);

export function publish(event: DomainEvent): void {
  bus.emit('event', event);
}
