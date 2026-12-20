import { ApiErrorBody } from '@tsuqueue/shared';

export class ApiClientError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) { super(message); }
}

export async function apiRequest<T>(path: string, options: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  if (!navigator.onLine) throw new ApiClientError('NETWORK', 'Нет сети. Действие не отправлено. Повторите после подключения.', 0);
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    // Токен привязан к текущей сессии. После login/logout он меняется;
    // не сохраняем его в localStorage и не повторяем мутацию автоматически.
    const csrf = await apiRequest<{ csrfToken: string }>('/api/auth/csrf');
    headers['X-CSRF-Token'] = csrf.csrfToken;
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method, headers, credentials: 'include', cache: 'no-store',
      body: options.form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
  } catch {
    throw new ApiClientError('NETWORK', 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.', 0);
  }
  if (!res.ok) {
    const body = ApiErrorBody.safeParse(await res.json().catch(() => null));
    throw new ApiClientError(body.success ? body.data.error.code : 'INTERNAL',
      body.success ? body.data.error.message : 'Не удалось выполнить запрос', res.status);
  }
  return res.status === 204 ? undefined as T : await res.json() as T;
}
