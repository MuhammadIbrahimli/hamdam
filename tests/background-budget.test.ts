import { eq } from 'drizzle-orm';
import { streamText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import {
  guardBackgroundModel, MAX_OUTPUT_TOKENS, REQUEST_HOLD_MICROS, reserveBackgroundRequest, settleBackgroundRequest,
} from '../src/ai/backgroundBudget.ts';
import { db, openDb, schema, useDb } from '../src/db/index.ts';
import { makeUser } from './helpers.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const closeDb = (opened: ReturnType<typeof openDb>) => (opened as ReturnType<typeof openDb> & { $client: { close(): void } }).$client.close();

const spec = { provider: 'anthropic', id: 'claude-haiku-5-5' } as const;
const withLimit = async (limit: number | null) => {
  const user = await makeUser();
  db().update(schema.users).set({ dailyLimitUsd: limit }).where(eq(schema.users.id, user.id)).run();
  return user;
};

function cloneFake(onCall = () => {}) {
  return new MockLanguageModelV4({
    modelId: spec.id,
    doStream: async (options) => {
      onCall();
      expect(options.maxOutputTokens).toBe(MAX_OUTPUT_TOKENS);
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'text-start', id: 't' });
            controller.enqueue({ type: 'text-delta', id: 't', delta: 'fixture' });
            controller.enqueue({ type: 'text-end', id: 't' });
            controller.enqueue({ type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: {
              inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 10, text: 10, reasoning: 0 },
            } });
            controller.close();
          },
        }),
      };
    },
  });
}

async function run(lm: ReturnType<typeof guardBackgroundModel>) {
  const result = streamText({ model: lm, prompt: 'Synthetic test only', maxOutputTokens: 10_000, maxRetries: 0 });
  for await (const ev of result.fullStream) if (ev.type === 'error') throw ev.error;
  return await result.text;
}

describe('atomic automatic model budget', () => {
  it('sends no provider call at zero, unset, or under the required reserve', async () => {
    const user = await withLimit(null);
    const call = vi.fn();
    const guarded = guardBackgroundModel(cloneFake(call), spec, user.id);
    await expect(run(guarded)).rejects.toThrow('Платный фон выключен');
    db().update(schema.users).set({ dailyLimitUsd: 0 }).where(eq(schema.users.id, user.id)).run();
    await expect(run(guarded)).rejects.toThrow('Платный фон выключен');
    db().update(schema.users).set({ dailyLimitUsd: 0.5 }).where(eq(schema.users.id, user.id)).run();
    await expect(run(guarded)).rejects.toThrow('Недостаточно дневного бюджета');
    expect(call).not.toHaveBeenCalled();
  });

  it('rejects an oversized final provider prompt before reserving or calling', async () => {
    const user = await withLimit(1);
    const call = vi.fn();
    const guarded = guardBackgroundModel(cloneFake(call), spec, user.id);
    const result = streamText({ model: guarded, prompt: 'x'.repeat(241_000), maxRetries: 0 });
    await expect((async () => {
      for await (const event of result.fullStream) if (event.type === 'error') throw event.error;
    })()).rejects.toThrow('Контекст фона слишком большой');
    expect(call).not.toHaveBeenCalled();
    expect(db().select().from(schema.modelBudgetHolds).all()).toHaveLength(0);
  });

  it('does not call an unpriced provider', async () => {
    const user = await withLimit(10);
    const call = vi.fn();
    const guarded = guardBackgroundModel(cloneFake(call), { provider: 'custom', id: spec.id }, user.id);
    await expect(run(guarded)).rejects.toThrow('только прямой Claude Haiku');
    expect(call).not.toHaveBeenCalled();
  });

  it('records usage from the actual model stream and returns unused reserve', async () => {
    const user = await withLimit(0.7);
    const call = vi.fn();
    const guarded = guardBackgroundModel(cloneFake(call), spec, user.id);
    await expect(run(guarded)).resolves.toBe('fixture');
    await expect(run(guarded)).resolves.toBe('fixture');
    expect(call).toHaveBeenCalledTimes(2);
    expect(db().select().from(schema.modelBudgetHolds).all().map(x => x.actualMicros)).toEqual([105, 105]);
  });

  it('admits only one competing reservation and does not settle twice', async () => {
    const user = await withLimit(1);
    const admitted = await Promise.allSettled([0, 1].map(async () => reserveBackgroundRequest(user.id, REQUEST_HOLD_MICROS)));
    expect(admitted.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    expect(admitted.filter(x => x.status === 'rejected')).toHaveLength(1);
    const id = db().select().from(schema.modelBudgetHolds).get()!.id;
    settleBackgroundRequest(user.id, id, 500);
    settleBackgroundRequest(user.id, id, 0);
    expect(db().select().from(schema.modelBudgetHolds).get()!.actualMicros).toBe(500);
  });

  it('retains a missing bill across restart and midnight without crossing owners', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hamdam-budget-'));
    const file = join(dir, 'test.sqlite');
    const previous = db();
    try {
      const first = openDb(file); useDb(first);
      const owner = await withLimit(1);
      const other = await makeUser('other-budget@example.test');
      db().update(schema.users).set({ dailyLimitUsd: 1 }).where(eq(schema.users.id, other.id)).run();
      reserveBackgroundRequest(owner.id, REQUEST_HOLD_MICROS, new Date('2026-12-16T19:55:00Z'));
      closeDb(first);
      const second = openDb(file); useDb(second);
      try {
        const next = new Date('2026-12-16T20:05:00Z');
        expect(() => reserveBackgroundRequest(owner.id, REQUEST_HOLD_MICROS, next)).toThrow('Недостаточно');
        expect(() => reserveBackgroundRequest(other.id, REQUEST_HOLD_MICROS, next)).not.toThrow();
      } finally { closeDb(second); }
    } finally {
      useDb(previous); rmSync(dir, { recursive: true, force: true });
    }
  });
});
