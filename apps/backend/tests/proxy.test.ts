import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import pino from 'pino';
import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AuthService } from '../src/modules/auth/service.js';

it('за двумя reverse proxy лимит входа использует реального клиента, а не NPM или поддельный левый XFF', async () => {
  const auth = new AuthService({} as PrismaClient, { secret: 'proxy-test-secret-0123456789', origin: 'https://queue.example.test', secure: false, sessionTtlDays: 7 });
  const app = createApp({ db: { $queryRaw: async () => [] }, logger: pino({ enabled: false }), auth, trustProxyHops: 2 });
  const agent = request.agent(app);
  const csrf = await agent.get('/api/auth/csrf').expect(200);
  for (let attempt = 0; attempt < 30; attempt++) {
    await agent.post('/api/auth/login').set('X-CSRF-Token', csrf.body.csrfToken)
      .set('X-Forwarded-For', `203.0.113.${attempt + 1}, 198.51.100.10, 172.20.0.2`)
      .send({ email: 'invalid' }).expect(400);
  }
  await agent.post('/api/auth/login').set('X-CSRF-Token', csrf.body.csrfToken)
    .set('X-Forwarded-For', '203.0.113.250, 198.51.100.10, 172.20.0.2').send({ email: 'invalid' }).expect(429);
  await agent.post('/api/auth/login').set('X-CSRF-Token', csrf.body.csrfToken)
    .set('X-Forwarded-For', '203.0.113.250, 198.51.100.20, 172.20.0.2').send({ email: 'invalid' }).expect(400);
});
