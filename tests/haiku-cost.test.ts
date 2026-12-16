import { afterEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { config } from '../src/config.ts';
import { db, schema } from '../src/db/index.ts';
import { ENDPOINT, HAIKU, haikuFetch } from '../src/ai/haikuTransport.ts';

import { client, events, makeUser } from './helpers.ts';
import { submitHaikuBrief, pollHaikuBriefs } from '../src/scheduler/haikuBrief.ts';
import { createChannel } from '../src/channels.ts';
import { startTask } from '../src/tasks.ts';

const setLimit = (id: number, limit: number) => db().update(schema.users).set({ dailyLimitUsd: limit }).where(eq(schema.users.id, id)).run();
const frame = (obj: any) => 'event: ' + obj.type + '\ndata: ' + JSON.stringify(obj) + '\n\n';
const sampleUsage = { input_tokens: 1000, cache_creation_input_tokens: 500, cache_read_input_tokens: 8000, output_tokens: 100 };
function complete() {
  return new Response([
    { type: 'message_start', message: { type: 'message', role: 'assistant', model: HAIKU, id: 'fixture', content: [], stop_reason: null, stop_sequence: null,
      usage: { ...sampleUsage, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Готово.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 100 } },
    { type: 'message_stop' },
  ].map(frame).join(''), { headers: { 'content-type': 'text/event-stream' } });
}

const wire = (messages: unknown[] = [{ role: 'user', content: 'Синтетический запрос' }]) =>
  ({ method: 'POST', body: JSON.stringify({ model: HAIKU, max_tokens: 9999, stream: true, system: 'fixed', messages }) });

afterEach(() => vi.unstubAllGlobals());

it('checks exact wire input, records cache usage once, and displays observed averages through the app', async () => {
  const user = await makeUser();
  setLimit(user.id, 1);
  const previous = config.ANTHROPIC_API_KEY;
  config.ANTHROPIC_API_KEY = 'synthetic-only';
  const requests: Array<{ url: string; body: any }> = [];
  vi.stubGlobal('fetch', async (url: unknown, init: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return String(url).endsWith('/count_tokens') ? Response.json({ input_tokens: 9500 }) : complete();
  });
  try {
    db().update(schema.users).set({ modelMain: 'anthropic:' + HAIKU }).where(eq(schema.users.id, user.id)).run();
    db().insert(schema.memories).values([
      { userId: user.id, kind: 'inferred', ownerConfirmed: true, body: 'Расчёт лицензии: 100 AZN.' },
      { userId: user.id, kind: 'inferred', ownerConfirmed: true, body: 'Нерелевантная продажа: 200 AZN.' },
    ]).run();
    const response = await client(user).postJson('/chat', { text: 'Напомни расчёт лицензии' });
    expect(JSON.stringify(await events(response))).toContain('Готово.');
    expect(requests.map((r) => r.url)).toEqual([ENDPOINT + '/count_tokens', ENDPOINT]);
    const [count, gen] = requests.map((r) => r.body);
    for (const field of Object.keys(count)) expect(count[field]).toEqual(gen[field]);
    expect(gen.max_tokens).toBe(2048);
    expect(gen.output_config.effort).toBe('low');
    expect(gen.tools.map((t: any) => t.name)).toEqual(['searchSavedNotes', 'searchChatHistory']);
    expect(gen.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(gen.system[0].text).not.toContain('100 AZN');
    expect(gen.system[1].text).toContain('100 AZN');
    expect(gen.system[1].text).not.toContain('200 AZN');
    expect(db().select().from(schema.usage).all()).toMatchObject([
      { inputTokens: 9500, outputTokens: 100, cacheWriteTokens: 500, cachedInputTokens: 8000, costMicros: 293, transport: 'direct' },
    ]);
    expect((await (await client(user).get('/usage')).text())).toContain('84.2%');
  } finally { config.ANTHROPIC_API_KEY = previous; }
});

it('recounts a shortened old history; if it cannot fit or the API fails, it never generates', async () => {
  const user = await makeUser();
  setLimit(user.id, 1);
  const calls: string[] = [], messages: unknown[][] = [];
  const fetcher = haikuFetch(user, (async (url: unknown, init: RequestInit) => {
    calls.push(String(url)); messages.push(JSON.parse(String(init.body)).messages);
    return String(url).endsWith('/count_tokens') ? Response.json({ input_tokens: calls.length === 1 ? 72_000 : 12_000 }) : complete();
  }) as typeof fetch);
  const old = Array.from({ length: 16 }, (_, i) => [{ role: 'user', content: 'Old text ' + i }, { role: 'assistant', content: 'Older reply ' + i }]).flat();
  await (await fetcher(ENDPOINT, wire([...old, { role: 'user', content: 'LAST' }]))).text();
  expect(calls).toEqual([ENDPOINT + '/count_tokens', ENDPOINT + '/count_tokens', ENDPOINT]);
  expect(messages[1].length).toBeLessThan(messages[0].length);
  expect(messages[2]).toEqual(messages[1]);
  expect(JSON.stringify(messages[2])).toContain('LAST');
  expect(JSON.stringify(messages[2])).toContain('Сокращённый архив');
  const never = vi.fn(async () => Response.json({ input_tokens: 61_000 }));
  await expect(haikuFetch(user, never as typeof fetch)(ENDPOINT, wire())).rejects.toThrow('60 000');
  expect(never).toHaveBeenCalledTimes(1);
  const unavailable = vi.fn(async () => new Response('', { status: 429 }));
  await expect(haikuFetch(user, unavailable as typeof fetch)(ENDPOINT, wire())).rejects.toThrow('429');
  expect(unavailable).toHaveBeenCalledTimes(1);
});

it('blocks $0, and an ambiguous paid call retains the budget across competing turns', async () => {
  const user = await makeUser();
  setLimit(user.id, 0);
  const mock = vi.fn(async (url: unknown) => {
    if (String(url).endsWith('/count_tokens')) return Response.json({ input_tokens: 9500 });
    throw new Error('lost transport');
  });
  const guarded = haikuFetch(user, mock as typeof fetch);
  await expect(guarded(ENDPOINT, wire())).rejects.toThrow('$0');
  expect(mock).not.toHaveBeenCalled();
  setLimit(user.id, 1);
  const results = await Promise.allSettled([guarded(ENDPOINT, wire()), guarded(ENDPOINT, wire())]);
  expect(results.every((x) => x.status === 'rejected')).toBe(true);
  expect(mock.mock.calls.filter(([url]) => url === ENDPOINT)).toHaveLength(1);
  expect(db().select().from(schema.modelBudgetHolds).all()).toMatchObject([{ actualMicros: null }]);
});

it('batches only opted-in local brief data, then posts exactly once and bills at half rate', async () => {
  const user = await makeUser();
  setLimit(user.id, 1);
  startTask(user, { title: 'Main task', brief: 'fixture' });
  const channel = createChannel(user.id, 'Private');
  startTask(user, { title: 'Private task', brief: 'fixture', channelId: channel.id });
  const previous = { flag: config.HAMDAM_BATCH_MORNING_BRIEF, key: config.ANTHROPIC_API_KEY };
  config.ANTHROPIC_API_KEY = 'synthetic-only';
  const calls: Array<{ url: string; body: any }> = [];
  const fake = (async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (String(url).endsWith('/count_tokens')) return Response.json({ input_tokens: 1000 });
    if (String(url).endsWith('/batches')) return Response.json({ id: 'msgbatch_Test123' });
    if (String(url).endsWith('/results')) return Response.json({ custom_id: 'brief-1', result: {
      type: 'succeeded', message: { content: [{ type: 'text', text: 'Main task в работе.' }], usage: { input_tokens: 1000, output_tokens: 100 } },
    } });
    return Response.json({ processing_status: 'ended' });
  }) as typeof fetch;
  const now = new Date('2026-12-16T05:00:00Z'), slot = '2026-12-16 09:00';
  try {
    config.HAMDAM_BATCH_MORNING_BRIEF = '0';
    await submitHaikuBrief(user, slot, now, fake);
    expect(calls).toHaveLength(0);
    config.HAMDAM_BATCH_MORNING_BRIEF = '1';
    await submitHaikuBrief(user, slot, now, fake);
    await submitHaikuBrief(user, slot, now, fake);
    expect(calls.map(r => r.url)).toEqual([ENDPOINT + '/count_tokens', ENDPOINT + '/batches']);
    expect(JSON.stringify(calls)).not.toContain('Private task');
    expect(JSON.stringify(calls)).toContain('Main task');
    await pollHaikuBriefs(now, fake);
    await pollHaikuBriefs(now, fake);
    expect(calls).toHaveLength(4);
    expect(db().select().from(schema.usage).all()).toMatchObject([{ costMicros: 75, transport: 'batch' }]);
    expect((await (await client(user).get('/')).text()).match(/Main task в работе/g)).toHaveLength(1);
  } finally {
    config.HAMDAM_BATCH_MORNING_BRIEF = previous.flag;
    config.ANTHROPIC_API_KEY = previous.key;
  }
});

it('does not resubmit an ambiguous batch and retains its shared-budget hold', async () => {
  const user = await makeUser();
  setLimit(user.id, 1);
  startTask(user, { title: 'Fixture task', brief: 'fixture' });
  const keep = [config.HAMDAM_BATCH_MORNING_BRIEF, config.ANTHROPIC_API_KEY] as const;
  config.HAMDAM_BATCH_MORNING_BRIEF = '1';
  config.ANTHROPIC_API_KEY = 'synthetic-only';
  const transport = vi.fn(async (url: unknown) => {
    if (String(url).endsWith('/count_tokens')) return Response.json({ input_tokens: 1000 });
    throw new Error('ambiguous POST');
  });
  try {
    const date = new Date('2026-12-16T05:00:00Z');
    for (let i = 0; i < 2; i++) await submitHaikuBrief(user, '2026-12-16 09:00', date, transport as typeof fetch);
    await pollHaikuBriefs(date, transport as typeof fetch);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(db().select().from(schema.haikuBriefs).all()).toMatchObject([{ state: 'unknown' }]);
    expect(db().select().from(schema.modelBudgetHolds).all()).toMatchObject([{ actualMicros: null }]);
  } finally {
    config.HAMDAM_BATCH_MORNING_BRIEF = keep[0];
    config.ANTHROPIC_API_KEY = keep[1];
  }
});

it('keeps signed thinking during a live tool cycle and compresses only its large result text', async () => {
  const user = await makeUser();
  setLimit(user.id, 1);
  const messages = [
    { role: 'user', content: 'previous question' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'old', signature: 'old-signed' }, { type: 'text', text: 'reply' }] },
    { role: 'user', content: 'current question' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'current', signature: 'current-signed' }, { type: 'tool_use', id: 'tool-1', name: 'test', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: [{ type: 'text', text: 'Z'.repeat(12_000) }, { type: 'image', source: { data: 'fixture-image' } }] }] },
  ];
  const payloads: any[] = [];
  const fake = (async (url: unknown, init: RequestInit) => {
    payloads.push(JSON.parse(String(init.body)));
    return String(url).endsWith('/count_tokens') ? Response.json({ input_tokens: 1000 }) : complete();
  }) as typeof fetch;
  await (await haikuFetch(user, fake)(ENDPOINT, wire(messages))).text();
  expect(JSON.stringify(payloads[0])).not.toMatch(/fixture-image|old-signed/);
  expect(JSON.stringify(payloads[0])).toContain('current-signed');
  expect(JSON.stringify(payloads[0])).toContain('опущена');
  expect(payloads[0].messages.at(-1).content[0].tool_use_id).toBe('tool-1');
  expect(Buffer.byteLength(payloads[0].messages.at(-1).content[0].content)).toBeLessThan(6_001);
});
