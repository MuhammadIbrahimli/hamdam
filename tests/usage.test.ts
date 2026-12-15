import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db, schema } from '../src/db/index.ts';
import { runCheckIn } from '../src/scheduler/checkIn.ts';
import { startTask } from '../src/tasks.ts';
import { ownerDayStart, spendByTask, spentSince, spentToday } from '../src/usage.ts';
import { drain } from '../src/workers/runner.ts';
import { client, makeUser, scriptModel } from './helpers.ts';

const spend = (userId: number, model: string, input: number, output: number, at = new Date(), taskId?: number) =>
  db().insert(schema.usage).values({ userId, model, inputTokens: input, cachedInputTokens: 0, outputTokens: output, taskId, createdAt: at }).run();

describe('usage and spend limit', () => {
  it('adds up dollars by model price and keeps owners apart', async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    spend(owner.id, 'gpt-6.2-sol', 1_000_000, 100_000); // $2 + $1
    spend(owner.id, 'claude-haiku-5-5', 1_000_000, 0); // $0.10
    spend(owner.id, 'mystery-model', 500, 500);
    spend(owner.id, 'gpt-6.2-sol', 1_000_000, 0, new Date(Date.now() - 40 * 86_400_000));
    spend(other.id, 'gpt-6.2-sol', 5_000_000, 0);
    const month = spentSince(owner.id, ownerDayStart(new Date(), 29));
    expect(month.dollars).toBeCloseTo(3.1, 5);
    expect(month.unpriced).toEqual(['mystery-model']);
    expect(spentToday(owner.id)).toBeCloseTo(3.1, 5);

    const page = await (await client(owner).get('/usage')).text();
    expect(page).toContain('$3.10');
    expect(page).toContain('mystery-model');
    expect(page).not.toContain('$10.00');
  });

  it('groups spend by task', async () => {
    const user = await makeUser();
    const task = startTask(user, { title: 'Найти партнёров', brief: '...' });
    spend(user.id, 'gpt-6.2-sol', 1_000_000, 0, new Date(), task.id);
    spend(user.id, 'gpt-6.2-sol', 500_000, 0);
    const rows = spendByTask(user.id, ownerDayStart(new Date(), 6));
    expect(rows.map((r) => [r.title, r.dollars])).toEqual([
      ['Найти партнёров', 2],
      ['Чат, бриф и проверки', 1],
    ]);
  });

  it('stops background work and check-ins once the daily limit is spent, chat still works', async () => {
    const user = await makeUser();
    const app = client(user);
    expect((await app.postForm('/usage/limit', { limit: 'много' })).status).toBe(400);
    expect((await app.postForm('/usage/limit', { limit: '2,5' })).status).toBe(302);
    const fresh = () => db().select().from(schema.users).where(eq(schema.users.id, user.id)).get()!;
    expect(fresh().dailyLimitUsd).toBe(2.5);

    spend(user.id, 'gpt-6.2-sol', 1_000_000, 100_000); // $3
    startTask(fresh(), { title: 'Дорогая', brief: '...' });
    const script = scriptModel([{ text: 'Ок' }]);
    await drain();
    const task = db().select().from(schema.tasks).get()!;
    expect(task.state).toBe('stopped');
    expect(task.question).toContain('лимит');
    expect(script.calls()).toBe(0);
    expect(await runCheckIn(fresh(), 'check_in', 'slot-1', new Date(new Date().setHours(12)))).toEqual({ skipped: 'limit' });

    expect((await app.postForm('/usage/limit', { limit: '' })).status).toBe(302);
    expect(fresh().dailyLimitUsd).toBeNull();
  });
});
