import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { channelConversation, mainConversation, pendingApprovals, storedMessages } from '../src/chat/store.ts';
import { createChannel, findChannel } from '../src/channels.ts';
import { config } from '../src/config.ts';
import { db, schema } from '../src/db/index.ts';
import { drain } from '../src/workers/runner.ts';
import { client, events, fakeMailer, makeUser, scriptModel } from './helpers.ts';

const texts = (conversationId: number) =>
  storedMessages(conversationId)
    .filter((m) => !m.hidden && m.message.role === 'assistant')
    .map((m) => JSON.stringify(m.message.content))
    .join();

beforeEach(() => {
  config.HAMDAM_WORKERS = 1;
  config.HAMDAM_WORKER_STEPS = 30;
  config.HAMDAM_TASK_RUNS_PER_DAY = 12;
});

describe('channels', () => {
  it('creates a channel from the page and keeps its chat apart from the main one', async () => {
    const user = await makeUser();
    const app = client(user);
    const created = await app.postForm('/channels', { title: 'Запуск Kassa', topic: 'Продажи и отзывы Kassa' });
    expect(created.status).toBe(302);
    const channel = findChannel(user.id, 1)!;
    expect(channel.title).toBe('Запуск Kassa');

    const script = scriptModel([{ text: 'Принял, держу тему Kassa.' }]);
    await events(await app.postJson(`/channels/${channel.id}/chat`, { text: 'Что дальше по запуску?' }));
    expect(JSON.stringify(script.prompts[0])).toContain('Сейчас ты в канале «Запуск Kassa»');
    expect(texts(channelConversation(user.id, channel.id))).toContain('держу тему Kassa');
    expect(texts(mainConversation(user.id))).not.toContain('держу тему Kassa');

    const page = await (await app.get(`/channels/${channel.id}`)).text();
    expect(page).toContain('Что дальше по запуску?');
    expect(page).toContain(`data-url="/channels/${channel.id}/chat"`);
    expect(await (await app.get('/')).text()).not.toContain('Что дальше по запуску?');
  });

  it('keeps a verbatim note in the originating channel until the owner shares it from Memory', async () => {
    const user = await makeUser();
    const anotherOwner = await makeUser('other@example.com');
    const channel = createChannel(user.id, 'Переезд');
    const otherChannel = createChannel(user.id, 'Личное');
    const phrase = 'Переезд назначен на 20 января.';
    const script = scriptModel([
      { calls: [
        { name: 'remember', input: { body: phrase, kind: 'stated', everywhere: true } },
        { name: 'remember', input: { body: 'Переезд назначен на 15 января.', kind: 'stated' } },
        { name: 'remember', input: { body: phrase, kind: 'stated' } },
      ] },
      { text: 'Записал.' },
    ]);
    const app = client(user);
    await events(await app.postJson(`/channels/${channel.id}/chat`, { text: phrase }));
    const [note, ...rest] = db().select().from(schema.memories).all();
    expect(rest).toHaveLength(0);
    expect(note.body).toBe(phrase);
    expect(note.channelId).toBe(channel.id);
    expect(note.shared).toBe(false);
    expect(note.sourceMessageId).toBeTruthy();
    const result = JSON.stringify(script.prompts[1]);
    expect(result).toContain('Я не могу сделать заметку общей');
    expect(result).toContain('Это не полный дословный текст');
    const memory = await (await app.get('/memory')).text();
    expect(memory).toContain('цитата из твоего сообщения');
    expect(memory).toContain(`/channels/${channel.id}#message-${note.sourceMessageId}`);

    const before = scriptModel([{ text: 'Привет.' }]);
    await events(await app.postJson('/chat', { text: 'Привет' }));
    await events(await app.postJson(`/channels/${otherChannel.id}/chat`, { text: 'Что знаешь?' }));
    expect(JSON.stringify(before.prompts)).not.toContain(phrase);
    const route = `/memory/${note.id}/review`;
    expect((await client(anotherOwner).postForm(route, { action: 'share' })).status).toBe(404);
    expect((await app.postForm(route, { action: 'share' })).status).toBe(302);
    const shared = scriptModel([{ text: 'Вижу.' }]);
    await events(await app.postJson(`/channels/${otherChannel.id}/chat`, { text: 'Какая дата?' }));
    expect(JSON.stringify(shared.prompts)).toContain(phrase);
    expect((await app.postForm(route, { action: 'unshare' })).status).toBe(302);
    const hiddenAgain = scriptModel([{ text: 'Не вижу.' }]);
    await events(await app.postJson('/chat', { text: 'Сейчас видишь?' }));
    expect(JSON.stringify(hiddenAgain.prompts)).not.toContain(phrase);
  });

  it('a task started in a channel reports back to that channel', async () => {
    const user = await makeUser();
    const channel = createChannel(user.id, 'Запуск Kassa');
    scriptModel([
      { calls: [{ name: 'startTask', input: { title: 'Отзывы', brief: 'Собрать первые отзывы о Kassa.' } }] },
      { text: 'Начал.' },
      { calls: [{ name: 'report', input: { text: 'Собрал три отзыва.', state: 'done' } }] },
      { text: 'Готово.' },
    ]);
    await events(await client(user).postJson(`/channels/${channel.id}/chat`, { text: 'Собери отзывы' }));
    const task = db().select().from(schema.tasks).get()!;
    expect(task.channelId).toBe(channel.id);
    await drain();
    expect(texts(channelConversation(user.id, channel.id))).toContain('Собрал три отзыва');
    expect(texts(mainConversation(user.id))).not.toContain('Собрал три отзыва');
  });

  it('asks for the button in the channel and sends only after it', async () => {
    const user = await makeUser();
    const channel = createChannel(user.id, 'Клиенты');
    const sent = fakeMailer();
    scriptModel([
      { calls: [{ id: 'm1', name: 'sendEmail', input: { to: 'ali@example.com', subject: 'Привет', body: 'Как дела?' } }] },
      { text: 'Отправил.' },
    ]);
    const app = client(user);
    await events(await app.postJson(`/channels/${channel.id}/chat`, { text: 'Напиши Али' }));
    expect(sent).toHaveLength(0);
    const [pending] = pendingApprovals(channelConversation(user.id, channel.id));
    expect(await (await app.get(`/channels/${channel.id}`)).text()).toContain(pending.approvalId);
    await events(await app.postJson(`/approvals/${pending.approvalId}`, { approved: true }));
    expect(sent).toHaveLength(1);
    expect(texts(channelConversation(user.id, channel.id))).toContain('Отправил');
  });

  it("another owner can't see, post to or archive a channel", async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    const channel = createChannel(owner.id, 'Личное');
    expect((await client(other).get(`/channels/${channel.id}`)).status).toBe(404);
    expect((await client(other).postJson(`/channels/${channel.id}/chat`, { text: 'привет' })).status).toBe(404);
    expect((await client(other).postForm(`/channels/${channel.id}/archive`, {})).status).toBe(404);
    expect(await (await client(other).get('/channels')).text()).not.toContain('Личное');

    await client(owner).postForm(`/channels/${channel.id}/archive`, {});
    expect(db().select().from(schema.channels).where(eq(schema.channels.id, channel.id)).get()!.archived).toBe(true);
    expect((await client(owner).postJson(`/channels/${channel.id}/chat`, { text: 'привет' })).status).toBe(404);
  });
});
