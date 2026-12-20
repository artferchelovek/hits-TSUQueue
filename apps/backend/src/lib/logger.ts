import { pino } from 'pino';
import { env, isTest } from '../env.js';

export const logger = pino({
  enabled: !isTest,
  level: env.NODE_ENV === 'development' ? 'debug' : 'info',
});
