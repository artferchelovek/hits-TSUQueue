import { describe, expect, it } from 'vitest';
import {
  ACTIVE_ENTRY_STATUSES,
  ApiErrorBody,
  AssessmentStatus,
  LoginRequest,
  QueueEntryStatus,
} from '../src/index.js';

describe('shared contract', () => {
  it('статусы записи соответствуют BUSINESS_RULES', () => {
    expect(QueueEntryStatus.options).toEqual([
      'waiting',
      'called',
      'in_progress',
      'completed',
      'cancelled',
      'no_show',
    ]);
    expect(ACTIVE_ENTRY_STATUSES).toEqual(['waiting', 'called', 'in_progress']);
  });

  it('статусы коллоквиума соответствуют BUSINESS_RULES', () => {
    expect(AssessmentStatus.options).toContain('running');
    expect(AssessmentStatus.options).toHaveLength(7);
  });

  it('LoginRequest валидирует email и пароль', () => {
    expect(LoginRequest.safeParse({ email: 'a@b.ru', password: '12345678' }).success).toBe(true);
    expect(LoginRequest.safeParse({ email: 'не-почта', password: '12345678' }).success).toBe(false);
    expect(LoginRequest.safeParse({ email: 'a@b.ru', password: 'коротко' }).success).toBe(false);
  });

  it('ApiErrorBody соответствует контракту ошибок', () => {
    const body = {
      error: { code: 'ENTRY_GONE', message: 'Студент уже ушёл из этой очереди' },
    };
    expect(ApiErrorBody.parse(body).error.code).toBe('ENTRY_GONE');
    expect(ApiErrorBody.safeParse({ error: { code: 'UNKNOWN', message: '' } }).success).toBe(false);
  });
});
