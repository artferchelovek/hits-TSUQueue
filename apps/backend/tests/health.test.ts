import request from 'supertest';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { ApiErrorBody } from '@tsuqueue/shared';
import { createApp } from '../src/app.js';

const logger = pino({ enabled: false });

const okDb = {
  $queryRaw: async () => [{ ok: 1 }],
};

const downDb = {
  $queryRaw: async () => {
    throw new Error('нет соединения');
  },
};

describe('health', () => {
  it('отвечает ok при доступной базе', async () => {
    const app = createApp({ db: okDb, logger });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'up' });
  });

  it('отвечает 503 degraded при недоступной базе', async () => {
    const app = createApp({ db: downDb, logger });
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', db: 'down' });
  });
});

describe('контракт ошибок', () => {
  it('неизвестный маршрут — ApiErrorBody с кодом NOT_FOUND', async () => {
    const app = createApp({ db: okDb, logger });
    const res = await request(app).get('/api/no-such-route');
    expect(res.status).toBe(404);
    expect(ApiErrorBody.safeParse(res.body).success).toBe(true);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('некорректный JSON — 400 VALIDATION', async () => {
    const app = createApp({ db: okDb, logger });
    const res = await request(app)
      .post('/api/nothing')
      .set('Content-Type', 'application/json')
      .send('{ не json');
    expect(res.status).toBe(400);
  });
});
