import { describe, expect, it } from 'vitest';
import type { Assessment } from '@prisma/client';
import { lifecycle, registrationOpen } from '../src/modules/assessments/lifecycle.js';

const now = new Date('2026-12-10T12:00:00Z');
const sample = { id: 'test', subjectId: 'subject', title: 'Тест', description: null, mode: 'COMMON', status: 'AWAITING', createdById: 'user', createdAt: now,
  windowStart: new Date('2026-12-10T10:00:00Z'), windowEnd: new Date('2026-12-10T14:00:00Z'), examStart: new Date('2026-12-10T11:00:00Z'),
  startedAt: null, windowClosedAt: null, windowOpenedAt: null, registrationCounter: 0,
} satisfies Assessment;

describe('Независимые окно записи и сдача', () => {
  it('сдача начинается, пока запись ещё открыта', () => {
    expect(lifecycle(sample, now).status).toBe('RUNNING'); expect(registrationOpen(sample, now)).toBe(true);
  });
  it('после закрытия окна сдача остаётся RUNNING', () => {
    const later = new Date('2026-12-10T15:00:00Z');
    expect(lifecycle(sample, later)).toMatchObject({ status: 'RUNNING', windowClosedAt: sample.windowEnd });
    expect(registrationOpen(sample, later)).toBe(false);
  });
  it('ручное раннее закрытие не открывается снова', () => {
    const closed = { ...sample, windowClosedAt: new Date('2026-12-10T09:00:00Z'), examStart: new Date('2026-12-10T18:00:00Z') };
    expect(lifecycle(closed, now).status).toBe('CLOSED'); expect(registrationOpen(closed, now)).toBe(false);
  });
  it('ручное начало не откатывается планировщиком', () => {
    expect(lifecycle({ ...sample, startedAt: now, examStart: new Date('2026-12-11T18:00:00Z') }, now).status).toBe('RUNNING');
  });
  it('черновики и терминальные состояния не запускаются автоматически', () => {
    for (const status of ['DRAFT', 'FINISHED', 'CANCELLED'] as const) {
      expect(lifecycle({ ...sample, status }, now).status).toBe(status);
      expect(registrationOpen({ ...sample, status }, now)).toBe(false);
    }
  });
});
