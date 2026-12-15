import { describe, expect, it } from 'vitest';
import { costOf } from '../src/ai/prices.ts';
import { runTurn } from '../src/chat/turn.ts';
import { db, schema } from '../src/db/index.ts';
import { makeUser, scriptModel } from './helpers.ts';

const haiku = 'claude-haiku-5-5';
const usage = (inputTokens: number, meteredRequest = true) => ({
  inputTokens, cachedInputTokens: 60_000, cacheWriteTokens: 20_000,
  outputTokens: 1_000, meteredRequest,
});

describe('per-request model billing', () => {
  it('counts 5-minute writes and reads and applies the premium tier only above 100k', () => {
    expect(costOf(haiku, usage(100_000))).toBeCloseTo(0.0056, 9);
    expect(costOf(haiku, usage(100_001))).toBeCloseTo(0.0280005, 9);
    expect(costOf(haiku, usage(100_001, false))).toBeCloseTo(0.0051001, 9);
    expect(costOf('unknown', usage(100_001))).toBeNull();
  });

  it('records completed provider steps independently in a live turn with a fake model', async () => {
    const user = await makeUser();
    const fake = scriptModel([{ calls: [{ name: 'remember', input: {
      body: 'Synthetic audit fixture', kind: 'inferred',
    } }] }, { text: 'Готово' }]);
    for await (const _ of runTurn(user, { kind: 'text', text: 'Audit fixture' })) { /* drain */ }
    expect(fake.calls()).toBe(2);
    const rows = db().select().from(schema.usage).all();
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.meteredRequest && row.inputTokens === 10)).toBe(true);
  });
});
