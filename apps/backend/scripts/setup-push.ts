import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';
import webPush from 'web-push';

// Однократная локальная настройка. Ключи не печатаются и не меняются при
// повторном запуске: смена пары сделала бы существующие подписки недействительными.
const path = new URL('../.env', import.meta.url);
const text = readFileSync(path, 'utf8');
const env = parse(text);
if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
  console.log('VAPID уже настроен; ключи сохранены без изменений.');
} else if (env.VAPID_PUBLIC_KEY || env.VAPID_PRIVATE_KEY) {
  throw new Error('В .env задан только один VAPID-ключ. Укажите целую пару или очистите оба поля.');
} else {
  const keys = webPush.generateVAPIDKeys();
  let updated = text;
  for (const [name, value] of [['VAPID_PUBLIC_KEY', keys.publicKey], ['VAPID_PRIVATE_KEY', keys.privateKey]]) {
    const pattern = new RegExp(`^${name}=.*$`, 'm');
    updated = pattern.test(updated) ? updated.replace(pattern, `${name}=${value}`) : `${updated}\n${name}=${value}\n`;
  }
  writeFileSync(path, updated, { mode: 0o600 });
  console.log('VAPID-ключи записаны в локальный .env (игнорируется Git). Секреты не выводятся.');
}
