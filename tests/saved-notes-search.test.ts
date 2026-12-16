import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { toolsFor } from '../src/ai/agent.ts';
import { createChannel } from '../src/channels.ts';
import { appendMessages, channelConversation, mainConversation, storedMessages } from '../src/chat/store.ts';
import { config } from '../src/config.ts';
import { db, schema } from '../src/db/index.ts';
import { searchSavedNotes } from '../src/memory.ts';
import { startTask } from '../src/tasks.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

it('finds an older channel decision from the actual chat without searching other owners or unverified notes', async () => {
  const owner = await makeUser();
  const other = await makeUser('other@example.test');
  const local = createChannel(owner.id, 'Project');
  const privateChannel = createChannel(owner.id, 'Private');
  const older = 'Скидка на запуск: 30 процентов.';
  const id = appendMessages(channelConversation(owner.id, local.id), [{ role: 'user', content: older }])[0];
  db().insert(schema.memories).values([
    { userId: owner.id, channelId: local.id, body: older, kind: 'stated', sourceMessageId: id },
    { userId: owner.id, channelId: local.id, body: 'Скидка запуск: LEGACY', kind: 'stated' },
    { userId: owner.id, channelId: local.id, body: 'Скидка запуск: GUESS', kind: 'inferred', shared: true },
    { userId: owner.id, channelId: privateChannel.id, body: 'Скидка запуск: PRIVATE', ownerConfirmed: true, kind: 'inferred' },
    { userId: other.id, body: 'Скидка запуск: STRANGER', ownerConfirmed: true, shared: true, kind: 'inferred' },
  ]).run();
  for (let i = 0; i <= config.HAMDAM_MEMORY_LIMIT; i++) {
    db().insert(schema.memories).values({ userId: owner.id, channelId: local.id, body: 'Новое ' + i, kind: 'inferred' }).run();
  }
  expect(searchSavedNotes(owner.id, local.id, 'ЗАПУСК СКИДКА')).toMatchObject([
    { quote: older, href: `/channels/${local.id}#message-${id}`, source: 'дословная цитата владельца' },
  ]);
  expect(searchSavedNotes(owner.id, local.id, '% _')).toEqual([]);
  const task = startTask(owner, { title: 'Worker', brief: 'Fixture' });
  expect(toolsFor(owner, { role: 'worker', task })).not.toHaveProperty('searchSavedNotes');

  const before = scriptModel([{ calls: [{ name: 'searchSavedNotes', input: { query: 'ЗАПУСК СКИДКА' } }] }, { text: 'Нашёл.' }]);
  const app = client(owner);
  await events(await app.postJson(`/channels/${local.id}/chat`, { text: 'Что решили про акцию?' }));
  expect(JSON.stringify((before.prompts[0] as Array<{ role: string }>).filter((m) => m.role === 'system'))).not.toContain(older);
  const secondRequest = JSON.stringify(before.prompts[1]);
  const result = secondRequest.slice(secondRequest.indexOf('Сохранённые заметки для справки'));
  expect(result).toContain(older);
  expect(result).toContain(`/channels/${local.id}#message-${id}`);
  for (const marker of ['LEGACY', 'GUESS', 'PRIVATE', 'STRANGER']) expect(result).not.toContain(marker);
});

it('links shared notes to the owner card, respects unshare and removes raw tool output from stored history', async () => {
  const owner = await makeUser();
  const app = client(owner);
  const privateChannel = createChannel(owner.id, 'Private');
  const body = 'Режим приватного пилота: банановый протокол.';
  const id = appendMessages(channelConversation(owner.id, privateChannel.id), [{ role: 'user', content: body }])[0];
  const note = db().insert(schema.memories).values({ userId: owner.id, channelId: privateChannel.id,
    body, kind: 'stated', sourceMessageId: id }).returning().get();
  expect(searchSavedNotes(owner.id, null, 'пилота')).toEqual([]);
  expect((await app.postForm(`/memory/${note.id}/review`, { action: 'share' })).status).toBe(302);
  expect(await (await app.get('/memory')).text()).toContain(`id="memory-${note.id}"`);
  const script = scriptModel([{ calls: [{ name: 'searchSavedNotes', input: { query: 'пилота' } }] }, { text: 'Нашёл.' }]);
  await events(await app.postJson('/chat', { text: 'Найди запись.' }));
  const secondRequest = JSON.stringify(script.prompts[1]);
  const result = secondRequest.slice(secondRequest.indexOf('Сохранённые заметки для справки'));
  expect(result).toContain(body);
  expect(result).toContain(`/memory#memory-${note.id}`);
  expect(secondRequest).not.toContain(`/channels/${privateChannel.id}`);
  expect(JSON.stringify(storedMessages(mainConversation(owner.id)))).not.toContain(body);
  expect((await app.postForm(`/memory/${note.id}/review`, { action: 'unshare' })).status).toBe(302);
  const later = scriptModel([{ calls: [{ name: 'searchSavedNotes', input: { query: 'пилота' } }] }, { text: 'Не нашёл.' }]);
  await events(await app.postJson('/chat', { text: 'Проверь повторно.' }));
  const prompts = JSON.stringify(later.prompts);
  expect(prompts).toContain('matches');
  expect(prompts).not.toContain(body);
  expect(searchSavedNotes(owner.id, privateChannel.id, 'пилота')).toHaveLength(1);
  db().delete(schema.messages).where(eq(schema.messages.id, id)).run();
  expect(searchSavedNotes(owner.id, privateChannel.id, 'пилота')).toEqual([]);
});

it('prefers a whole phrase over scattered words, caps output and does not expose forged or secret legacy notes', async () => {
  const owner = await makeUser();
  const [otherMessage] = appendMessages(mainConversation(owner.id), [{ role: 'user', content: 'Другое решение.' }]);
  const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const save = (body: string) => db().insert(schema.memories).values({
    userId: owner.id, body, ownerConfirmed: true, kind: 'inferred',
  }).run();
  save('Тестовый расчёт готов 1.');
  for (let i = 0; i < 8; i++) save('Расчет будет тестовый ' + i);
  save('Тестовый расчет ' + secret);
  db().insert(schema.memories).values({ userId: owner.id, body: 'Тестовый расчет FORGED',
    sourceMessageId: otherMessage, kind: 'stated' }).run();
  const matches = searchSavedNotes(owner.id, null, 'Тестовый расчет');
  expect(matches).toHaveLength(6);
  expect(matches[0].quote).toBe('Тестовый расчёт готов 1.');
  expect(JSON.stringify(matches)).not.toMatch(/FORGED|ghp_/);
});
