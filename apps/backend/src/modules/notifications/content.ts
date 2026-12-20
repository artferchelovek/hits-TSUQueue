import type { Notification, Prisma } from '@prisma/client';
import type { NotificationItem, NotificationPreferences } from '@tsuqueue/shared';

const messages: Record<string, [string, string]> = {
  'entry:called': ['Вас вызывают', 'Подойдите к преподавателю. Подробности — в очереди.'],
  'teacher:unavailable': ['Преподаватель недоступен', 'Откройте очередь и проверьте свою запись.'],
  'assessment:cancelled': ['Коллоквиум отменён', 'Организатор отменил сдачу. Активные записи закрыты.'],
  'assessment:finished': ['Коллоквиум завершён', 'Результат и состояние записи доступны в приложении.'],
  'assessment:opened': ['Запись открылась', 'Можно записаться на коллоквиум.'],
  'assessment:updated': ['Изменения коллоквиума', 'Проверьте расписание и состояние очереди.'],
  'entry:approaching': ['Ваша очередь приближается', 'Вы среди трёх ближайших ожидающих. Не уходите далеко.'],
  'swap:requested': ['Предлагают обмен местами', 'Откройте очередь, чтобы принять или отклонить запрос.'],
  'swap:resolved': ['Ответ на обмен', 'Состояние запроса обновилось. Подробности — в очереди.'],
  'entry:transferred': ['Вызванный студент перешёл', 'Студент выбрал другого преподавателя. Можно вызвать следующего.'],
  'entry:cancelled': ['Запись отменена', 'Организатор исключил участника из предмета.'],
  'entry:updated': ['Запись обновилась', 'Проверьте состояние своей записи в очереди.'],
};
export function notificationContent(row: Pick<Notification, 'id' | 'type' | 'payload' | 'createdAt' | 'readAt'>): NotificationItem {
  const [title, body] = messages[row.type] ?? ['TSUQueue', 'В приложении есть обновления.'];
  const id = (row.payload as Prisma.JsonObject | null)?.assessmentId;
  const url = typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id) ? `/assessments/${id}` : '/notifications';
  return { id: row.id, type: row.type, title, body, url, createdAt: row.createdAt.toISOString(), readAt: row.readAt?.toISOString() ?? null };
}
export function preferenceFor(type: string): keyof NotificationPreferences | null {
  if (['entry:called', 'teacher:unavailable', 'assessment:cancelled'].includes(type)) return null;
  if (type === 'assessment:opened') return 'opening';
  if (type === 'entry:approaching') return 'approaching';
  if (type.startsWith('swap:')) return 'swap';
  return 'statuses';
}
