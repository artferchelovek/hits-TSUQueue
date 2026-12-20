import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AssessmentDto, QueueSnapshot } from '@tsuqueue/shared';
import { apiRequest } from '../../shared/api/client';
import { useSocket } from '../../app/providers';

export const statusNames = { draft: 'Черновик', awaiting: 'Запись скоро', open: 'Запись открыта', closed: 'Запись закрыта', running: 'Сдача идёт', finished: 'Завершён', cancelled: 'Отменён' };
export const entryNames = { waiting: 'Ожидает', called: 'Вызван', in_progress: 'На сдаче', completed: 'Завершена', cancelled: 'Отменена', no_show: 'Неявка' };
export const time = (value: string) => new Date(value).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function localDate(value: string) {
  const date = new Date(value); return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function useAssessments(subjectId: string, enabled: boolean) {
  return useQuery({ queryKey: ['assessments', subjectId], enabled, queryFn: async () => AssessmentDto.array().parse(await apiRequest(`/api/subjects/${subjectId}/assessments`)), refetchInterval: 15_000 });
}
export function useQueue(id: string) {
  const cache = useQueryClient(); const socket = useSocket();
  useEffect(() => {
    if (!socket) return;
    const join = () => { socket.emit('join', { kind: 'assessment', id }); void cache.invalidateQueries({ queryKey: ['queue', id] }); };
    socket.on('connect', join); if (socket.connected) join();
    const update = () => { void cache.invalidateQueries({ queryKey: ['queue', id] }); };
    socket.on('entry:updated', update).on('swap:updated', update).on('assessment:status', update);
    return () => { socket.off('connect', join).off('entry:updated', update).off('swap:updated', update).off('assessment:status', update); socket.emit('leave', { kind: 'assessment', id }); };
  }, [socket, id, cache]);
  return useQuery({ queryKey: ['queue', id], queryFn: async () => QueueSnapshot.parse(await apiRequest(`/api/assessments/${id}/queue`)), refetchInterval: 15_000 });
}
export type Command = { path: string; method?: string; body?: unknown };
export function useAssessmentCommand() {
  const cache = useQueryClient();
  return useMutation({ mutationFn: (command: Command) => apiRequest(command.path, { ...command, method: command.method ?? 'POST' }), onSettled: async () => {
    await Promise.all(['queue', 'assessments', 'subjects'].map((key) => cache.invalidateQueries({ queryKey: [key] })));
  } });
}
