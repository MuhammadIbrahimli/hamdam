import { expect, it } from 'vitest';
import { toolsFor } from '../src/ai/agent.ts';
import { appendMessages, channelConversation, mainConversation, taskConversation } from '../src/chat/store.ts';
import { searchChatHistory } from '../src/chat/search.ts';
import { db, schema } from '../src/db/index.ts';
import { startTask } from '../src/tasks.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

it('searches visible history in the same owner and chat, with a source anchor', async () => {
  const user = await makeUser();
  const stranger = await makeUser('stranger@example.test');
  const channel = db().insert(schema.channels).values({ userId: user.id, title: 'Channel' }).returning().get();
  const task = startTask(user, { title: 'Task', brief: 'Fixture' });
  const main = mainConversation(user.id);
  const [id] = appendMessages(main, [{ role: 'user', content: 'Смета для калькулятора: 240 AZN' }]);
  appendMessages(main, [{ role: 'assistant', content: [{ type: 'text', text: 'Смета: hidden internal' }] }], true);
  appendMessages(channelConversation(user.id, channel.id), [{ role: 'user', content: 'Смета другого канала' }]);
  appendMessages(mainConversation(stranger.id), [{ role: 'user', content: 'Смета чужого владельца' }]);
  appendMessages(taskConversation(user.id, task.id), [{ role: 'user', content: 'Смета исполнителя' }]);
  const scope = searchChatHistory(user.id, undefined, 'СМЕТА');
  expect(scope).toHaveLength(1);
  expect(scope[0]).toMatchObject({ id, excerpt: 'Смета для калькулятора: 240 AZN', href: `/#message-${id}` });
  expect(searchChatHistory(user.id, channel.id, 'смета').map((m) => m.excerpt)).toEqual(['Смета другого канала']);
  expect(toolsFor(user, { role: 'worker', task })).not.toHaveProperty('searchChatHistory');
  expect(await (await client(user).get('/')).text()).toContain(`id="message-${id}"`);

  const script = scriptModel([
    { calls: [{ name: 'searchChatHistory', input: { query: 'смета' } }] },
    { text: 'Нашёл старое сообщение' },
  ]);
  await events(await client(user).postJson('/chat', { text: 'Где смета? Вопрос текущего сообщения.' }));
  const sent = JSON.stringify(script.prompts[1]);
  const payload = sent.slice(sent.indexOf('Архивные выдержки'));
  expect(payload).toContain('240 AZN');
  expect(payload).not.toContain('Вопрос текущего сообщения');
  expect(payload).not.toContain('hidden internal');
  expect(payload).not.toContain('другого канала');
});
