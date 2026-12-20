import { useQuery } from '@tanstack/react-query';
import type { ApiErrorBody } from '@tsuqueue/shared';

// ---------- HTTP-клиент с контрактом ошибок API.md ----------

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function parseError(res: Response): Promise<ApiClientError> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    return new ApiClientError(body.error.code, body.error.message, res.status);
  } catch {
    return new ApiClientError('INTERNAL', `HTTP ${res.status}`, res.status);
  }
}

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(path, { credentials: 'include' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

// ---------- Системное состояние ----------

export interface HealthResponse {
  status: 'ok' | 'degraded';
  db: 'up' | 'down';
}

export function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: () => apiGet<HealthResponse>('/api/health'),
    refetchInterval: 15_000,
  });
}
