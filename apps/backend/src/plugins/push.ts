import webPush from 'web-push';

export interface PushMessage { endpoint: string; p256dh: string; auth: string }
export interface PushSender {
  publicKey: string;
  send(subscription: PushMessage, payload: string, ttl: number): Promise<void>;
}
export function createPushSender(config: { publicKey?: string; privateKey?: string; subject: string }): PushSender | null {
  if (!config.publicKey && !config.privateKey) return null;
  if (!config.publicKey || !config.privateKey || Buffer.from(config.publicKey, 'base64url').length !== 65 || Buffer.from(config.privateKey, 'base64url').length !== 32) {
    throw new Error('Проверьте пару VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY');
  }
  const { publicKey, privateKey, subject } = config;
  return { publicKey, async send(subscription, payload, ttl) {
    await webPush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, payload, {
      TTL: ttl, urgency: ttl <= 60 ? 'high' : 'normal', timeout: 10_000,
      vapidDetails: { subject, publicKey, privateKey },
    });
  } };
}
