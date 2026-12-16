import { and, eq, gte } from 'drizzle-orm';
import { costOf } from './ai/prices.ts';
import { db, schema } from './db/index.ts';
import type { User } from './db/schema.ts';
import { fromOwnerLocal, ownerClock } from './scheduler/time.ts';

export type Spend = {
  dollars: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  requests: number;
  measuredInputTokens: number;
  measuredCacheRead: number;
  /** Models with no price in prices.ts: their tokens are counted, their cost is not. */
  unpriced: string[];
};

function sum(rows: (typeof schema.usage.$inferSelect)[]): Spend {
  const spend: Spend = { dollars: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, requests: 0, measuredInputTokens: 0, measuredCacheRead: 0, unpriced: [] };
  for (const row of rows) {
    spend.inputTokens += row.inputTokens;
    spend.cachedInputTokens += row.cachedInputTokens;
    spend.outputTokens += row.outputTokens;
    spend.cacheWriteTokens += row.cacheWriteTokens;
    if (row.transport) {
      spend.requests++;
      spend.measuredInputTokens += row.inputTokens;
      spend.measuredCacheRead += row.cachedInputTokens;
    }
    const cost = row.costMicros === null ? costOf(row.model, row) : row.costMicros / 1_000_000;
    if (cost === null) {
      if (!spend.unpriced.includes(row.model)) spend.unpriced.push(row.model);
    } else spend.dollars += cost;
  }
  return spend;
}

function rowsSince(userId: number, since: Date) {
  return db()
    .select()
    .from(schema.usage)
    .where(and(eq(schema.usage.userId, userId), gte(schema.usage.createdAt, since)))
    .all();
}

/** Midnight today, or n days back, on the owner's clock. */
export function ownerDayStart(now = new Date(), daysBack = 0): Date {
  const start = fromOwnerLocal(ownerClock(now).date);
  return new Date(start.getTime() - daysBack * 86_400_000);
}

export function spentSince(userId: number, since: Date): Spend {
  return sum(rowsSince(userId, since));
}

export function spentToday(userId: number, now = new Date()): number {
  return spentSince(userId, ownerDayStart(now)).dollars;
}

/** True when background work has used up the owner's daily dollar limit. */
export function overDailyLimit(user: User, now = new Date()): boolean {
  return user.dailyLimitUsd != null && spentToday(user.id, now) >= user.dailyLimitUsd;
}

export function spendByModel(userId: number, since: Date) {
  const groups = new Map<string, (typeof schema.usage.$inferSelect)[]>();
  for (const row of rowsSince(userId, since)) groups.set(row.model, [...(groups.get(row.model) ?? []), row]);
  return [...groups].map(([model, rows]) => ({ model, ...sum(rows) })).sort((a, b) => b.dollars - a.dollars);
}

export function spendByTask(userId: number, since: Date) {
  const groups = new Map<number | null, (typeof schema.usage.$inferSelect)[]>();
  for (const row of rowsSince(userId, since)) groups.set(row.taskId, [...(groups.get(row.taskId) ?? []), row]);
  const titles = new Map(
    db()
      .select({ id: schema.tasks.id, title: schema.tasks.title })
      .from(schema.tasks)
      .where(eq(schema.tasks.userId, userId))
      .all()
      .map((t) => [t.id, t.title]),
  );
  return [...groups]
    .map(([taskId, rows]) => ({ taskId, title: taskId === null ? 'Чат, бриф и проверки' : (titles.get(taskId) ?? `Задача #${taskId}`), ...sum(rows) }))
    .sort((a, b) => b.dollars - a.dollars);
}
