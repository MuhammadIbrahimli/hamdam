import { and, desc, eq } from 'drizzle-orm';
import { db, schema } from './db/index.ts';
import type { Channel } from './db/schema.ts';

/** The owner's channels, newest first; archived ones only when asked. */
export function userChannels(userId: number, withArchived = false): Channel[] {
  const rows = db().select().from(schema.channels).where(eq(schema.channels.userId, userId)).orderBy(desc(schema.channels.id)).all();
  return withArchived ? rows : rows.filter((c) => !c.archived);
}

/** One channel, only if it belongs to this owner. */
export function findChannel(userId: number, channelId: number): Channel | undefined {
  if (!Number.isInteger(channelId)) return undefined;
  return db()
    .select()
    .from(schema.channels)
    .where(and(eq(schema.channels.id, channelId), eq(schema.channels.userId, userId)))
    .get();
}

export function createChannel(userId: number, title: string, topic?: string): Channel {
  return db()
    .insert(schema.channels)
    .values({ userId, title: title.trim().slice(0, 80), topic: topic?.trim().slice(0, 500) || null })
    .returning()
    .get();
}

export function setChannelArchived(channel: Channel, archived: boolean): void {
  db().update(schema.channels).set({ archived, updatedAt: new Date() }).where(eq(schema.channels.id, channel.id)).run();
}
