import type { ApiErrorCode } from '@tsuqueue/shared';

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  INTERNAL: 500,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  CONFLICT: 409,
  ENTRY_GONE: 409,
  POSITION_CHANGED: 409,
  NOT_FREE: 409,
  WINDOW_CLOSED: 409,
  ALREADY_ENROLLED: 409,
  QUEUE_NOT_YOURS: 403,
  INVALID_INVITATION: 400,
  RATE_LIMITED: 429,
  MAIL_UNAVAILABLE: 503,
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.status = STATUS_BY_CODE[code] ?? 500;
    this.details = details;
  }

  static unauthorized(message = 'Требуется вход'): ApiError {
    return new ApiError('UNAUTHORIZED', message);
  }

  static forbidden(message = 'Недостаточно прав'): ApiError {
    return new ApiError('FORBIDDEN', message);
  }

  static notFound(message = 'Не найдено'): ApiError {
    return new ApiError('NOT_FOUND', message);
  }

  static validation(details?: unknown): ApiError {
    return new ApiError('VALIDATION', 'Некорректные данные запроса', details);
  }
}
