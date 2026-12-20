import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SubjectSummary, SubjectMemberDto, TeacherCandidate } from '@tsuqueue/shared';
import { apiRequest } from '../../shared/api/client';
import { authKey } from '../auth/api';

export function useSubjects() {
  return useQuery({ queryKey: ['subjects'], queryFn: async () => SubjectSummary.array().parse(await apiRequest('/api/subjects')) });
}
export function useSubject(id: string) {
  return useQuery({ queryKey: ['subjects', id], queryFn: async () => SubjectSummary.parse(await apiRequest(`/api/subjects/${id}`)) });
}
export function useMembers(id: string) {
  return useQuery({ queryKey: ['subjects', id, 'members'], queryFn: async () => SubjectMemberDto.array().parse(await apiRequest(`/api/subjects/${id}/members`)) });
}
export function useTeacherCandidates(id: string, enabled: boolean) {
  return useQuery({ queryKey: ['teachers', id], enabled, queryFn: async () => TeacherCandidate.array().parse(await apiRequest(`/api/users/teachers?subjectId=${id}`)) });
}
export function useRefreshSubjects() {
  const cache = useQueryClient();
  return async () => { await Promise.all([
    cache.invalidateQueries({ queryKey: ['subjects'] }), cache.invalidateQueries({ queryKey: authKey }),
  ]); };
}
