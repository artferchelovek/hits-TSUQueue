import { useQuery } from '@tanstack/react-query';
import { AuthResponse, type LoginRequest, type ActivateRequest } from '@tsuqueue/shared';
import { apiRequest, ApiClientError } from '../../shared/api/client';

export const authKey = ['auth', 'me'] as const;

export function useAuth() {
  return useQuery({
    queryKey: authKey,
    queryFn: async () => {
      try { return AuthResponse.parse(await apiRequest('/api/auth/me')); }
      catch (err) {
        if (err instanceof ApiClientError && err.status === 401) return null;
        throw err;
      }
    },
    retry: false,
  });
}

export async function login(input: LoginRequest) {
  return AuthResponse.parse(await apiRequest('/api/auth/login', { method: 'POST', body: input }));
}

export async function activate(input: ActivateRequest) {
  return AuthResponse.parse(await apiRequest('/api/auth/activate', { method: 'POST', body: input }));
}

export function logout() {
  return apiRequest<void>('/api/auth/logout', { method: 'POST' });
}

export function broadcastAuthChange() {
  if (!('BroadcastChannel' in window)) return;
  const channel = new BroadcastChannel('tsuqueue-auth');
  channel.postMessage('changed');
  channel.close();
}
