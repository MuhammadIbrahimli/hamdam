import { eq } from 'drizzle-orm';
import * as webpushModule from 'web-push';
import { config } from './config.ts';
import { db, schema } from './db/index.ts';
import { registerNotifier, type Notification } from './notify.ts';

// web-push is CommonJS: Node gives it as default, some loaders as the namespace.
const webpush = ((webpushModule as any).default ?? webpushModule) as typeof import('web-push');

type Keys = { publicKey: string; privateKey: string };
let keys: Keys | undefined;

/** The push keys are made once and kept in the database, so phones stay subscribed across restarts. */
export function pushKeys(): Keys {
  if (keys) return keys;
  const stored = db().select().from(schema.appValues).where(eq(schema.appValues.key, 'vapid')).get();
  if (stored) keys = JSON.parse(stored.value) as Keys;
  else {
    keys = webpush.generateVAPIDKeys();
    db().insert(schema.appValues).values({ key: 'vapid', value: JSON.stringify(keys) }).run();
  }
  return keys;
}

export function resetPushKeys(): void {
  keys = undefined;
}

export type Sender = (subscription: import('web-push').PushSubscription, payload: string) => Promise<unknown>;
let sender: Sender | undefined;

/** Tests plug in a fake push service here. */
export function usePushSender(next: Sender | undefined): void {
  sender = next;
}

function send(subscription: import('web-push').PushSubscription, payload: string) {
  if (sender) return sender(subscription, payload);
  const { publicKey, privateKey } = pushKeys();
  return webpush.sendNotification(subscription, payload, {
    vapidDetails: { subject: config.PUSH_CONTACT, publicKey, privateKey },
    TTL: 60 * 60 * 12,
  });
}

export function saveSubscription(userId: number, input: { endpoint: string; keys: { p256dh: string; auth: string } }): void {
  db()
    .insert(schema.pushSubscriptions)
    .values({ userId, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth })
    .onConflictDoUpdate({ target: schema.pushSubscriptions.endpoint, set: { userId, p256dh: input.keys.p256dh, auth: input.keys.auth } })
    .run();
}

export function removeSubscription(userId: number, endpoint: string): void {
  const row = db().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.endpoint, endpoint)).get();
  if (row?.userId === userId) db().delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, row.id)).run();
}

export function subscriptionCount(userId: number): number {
  return db().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, userId)).all().length;
}

registerNotifier(async (user, notification: Notification) => {
  const rows = db().select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, user.id)).all();
  const payload = JSON.stringify({ title: notification.title, body: notification.body.slice(0, 300), url: notification.url ?? '/' });
  await Promise.all(
    rows.map(async (row) => {
      try {
        await send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload);
      } catch (error: any) {
        // The phone unsubscribed or the browser was reset: forget it.
        if (error?.statusCode === 404 || error?.statusCode === 410) {
          db().delete(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.id, row.id)).run();
        }
      }
    }),
  );
});
