import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { toolsFor } from '../src/ai/agent.ts';
import { createChannel } from '../src/channels.ts';
import { appendMessages, mainConversation, taskConversation } from '../src/chat/store.ts';
import { runTurn } from '../src/chat/turn.ts';
import { db, schema } from '../src/db/index.ts';
import { noteSourceLabel } from '../src/memory.ts';
import { startTask } from '../src/tasks.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

it('keeps legacy notes and hypotheses unverified until manually confirmed, and limits home notes to home', async () => {
  const user = await makeUser();
  const channel = createChannel(user.id, 'Project');
  const app = client(user);
  const legacy = db().insert(schema.memories).values({ userId: user.id, body: 'old local fixture', kind: 'stated' }).returning().get();
  const words = 'I did not approve the fixture launch.';
  scriptModel([
    { calls: [
      { name: 'remember', input: { body: 'I did approve the fixture launch.', kind: 'stated' } },
      { name: 'remember', input: { body: words, kind: 'stated' } },
      { name: 'remember', input: { body: 'maybe a different fixture', kind: 'inferred' } },
    ] },
    { text: 'Done.' },
  ]);
  await events(await app.postJson('/chat', { text: words }));
  const notes = db().select().from(schema.memories).where(eq(schema.memories.userId, user.id)).all();
  expect(notes.map((n) => n.body)).toEqual([legacy.body, words, 'maybe a different fixture']);
  expect(noteSourceLabel(notes[0])).toBe('старая заметка без источника');
  expect(noteSourceLabel(notes[1])).toBe('цитата из твоего сообщения');
  expect(noteSourceLabel(notes[2])).toBe('догадка');
  const inProject = scriptModel([{ text: 'Nothing before.' }]);
  await events(await app.postJson(`/channels/${channel.id}/chat`, { text: 'Project notes?' }));
  expect(JSON.stringify(inProject.prompts)).not.toContain(legacy.body);
  expect(JSON.stringify(inProject.prompts)).not.toContain(words);

  const route = `/memory/${notes[2].id}/review`;
  expect((await app.postForm(route, { action: 'share' })).status).toBe(409);
  expect((await app.postForm(route, { action: 'confirm' })).status).toBe(302);
  expect((await app.postForm(route, { action: 'share' })).status).toBe(302);
  const now = scriptModel([{ text: 'Confirmed.' }]);
  await events(await app.postJson(`/channels/${channel.id}/chat`, { text: 'Any shared notes?' }));
  expect(JSON.stringify(now.prompts)).toContain('подтверждено владельцем');
  expect(JSON.stringify(now.prompts)).toContain('maybe a different fixture');
  expect((await app.postForm(`/memory/${notes[2].id}/delete`, {})).status).toBe(302);
  const removed = scriptModel([{ text: 'Removed.' }]);
  await events(await app.postJson(`/channels/${channel.id}/chat`, { text: 'Still shared?' }));
  expect(JSON.stringify(removed.prompts)).not.toContain('maybe a different fixture');

  db().delete(schema.messages).where(eq(schema.messages.id, notes[1].sourceMessageId!)).run();
  const noteWithoutSource = db().select().from(schema.memories).where(eq(schema.memories.id, notes[1].id)).get()!;
  expect(noteWithoutSource.sourceMessageId).toBeNull();
  expect(noteSourceLabel(noteWithoutSource)).toBe('старая заметка без источника');
});

it('does not treat hidden jobs, task text, other-owner messages or secrets as owner statements', async () => {
  const user = await makeUser();
  const other = await makeUser('another@example.com');
  const text = 'hidden fixture note';
  const otherText = 'other owner fixture';
  const [otherId] = appendMessages(mainConversation(other.id), [{ role: 'user', content: otherText }]);
  const options = { toolCallId: 'fixture', messages: [], context: undefined };
  const tool = toolsFor(user, { role: 'coordinator', historyBeforeMessageId: otherId }).remember.tool.execute!;
  expect(await tool({ body: otherText, kind: 'stated' }, options)).toContain('не полный дословный текст');
  scriptModel([{ calls: [{ name: 'remember', input: { body: text, kind: 'stated' } }] }, { text: 'Test.' }]);
  for await (const ignored of runTurn(user, { kind: 'text', text, hidden: true })) void ignored;

  const task = startTask(user, { title: 'Fixture worker', brief: 'Local only' });
  const workerText = 'A note inside the worker';
  scriptModel([{ calls: [{ name: 'remember', input: { body: workerText, kind: 'stated' } }] }, { text: 'Test.' }]);
  for await (const ignored of runTurn(user, { kind: 'text', text: workerText }, {
    role: 'worker', task, conversationId: taskConversation(user.id, task.id),
  })) void ignored;

  const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  scriptModel([{ calls: [{ name: 'remember', input: { body: secret, kind: 'stated' } }] }, { text: 'Test.' }]);
  await events(await client(user).postJson('/chat', { text: secret }));
  expect(db().select().from(schema.memories).all()).toEqual([]);
});
