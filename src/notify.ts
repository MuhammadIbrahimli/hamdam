import type { User } from './db/schema.ts';

export type Notification = { title: string; body: string; url?: string };
export type Notifier = (user: User, notification: Notification) => Promise<void>;

const notifiers: Notifier[] = [];

/** Push channels (web push, later others) register here. */
export function registerNotifier(notifier: Notifier): void {
  notifiers.push(notifier);
}

export async function notify(user: User, notification: Notification): Promise<void> {
  await Promise.allSettled(notifiers.map((n) => n(user, notification)));
}
