import type { Hono } from 'hono';
import { channelConversation, storedMessages } from '../chat/store.ts';
import { createChannel, findChannel, setChannelArchived, userChannels } from '../channels.ts';
import { db, schema } from '../db/index.ts';
import type { Channel, User } from '../db/schema.ts';
import { approvalCards, chatStream, registerModule, type Env } from './app.tsx';
import { ChatPage } from './views/chat.tsx';
import { Icon } from './views/icons.tsx';
import { Layout } from './views/layout.tsx';
import { and, eq, ne } from 'drizzle-orm';

function openTasks(userId: number, channelId: number): number {
  return db()
    .select({ id: schema.tasks.id })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.userId, userId), eq(schema.tasks.channelId, channelId), ne(schema.tasks.state, 'done')))
    .all().length;
}

function ChannelsPage(props: { user: User; channels: Channel[]; error?: string }) {
  const active = props.channels.filter((c) => !c.archived);
  const archived = props.channels.filter((c) => c.archived);
  return (
    <Layout title="Каналы" user={props.user} active="channels">
      <h1>Каналы</h1>
      <p class="muted">Отдельный чат для одной долгой темы: запуск, переезд, проект. У канала свои задачи и свои заметки, основной чат остаётся для всего остального.</p>
      {props.error && <p class="error">{props.error}</p>}
      <div class="group">
        {active.map((c) => {
          const open = openTasks(props.user.id, c.id);
          return (
            <a class="item" href={`/channels/${c.id}`}>
              <span class="tile accent">
                <Icon name="hash" />
              </span>
              <span class="grow">
                <strong>{c.title}</strong>
                {c.topic && <span class="muted small">{c.topic}</span>}
              </span>
              {open > 0 && <span class="meta">открытых задач: {open}</span>}
              <Icon name="chevron" size={18} />
            </a>
          );
        })}
        {!active.length && <p class="item muted">Пока нет каналов.</p>}
      </div>
      <form method="post" action="/channels" class="card" id="new">
        <h3>Новый канал</h3>
        <label>
          Название
          <input name="title" maxlength={80} required placeholder="Например, Запуск Kassa" />
        </label>
        <label>
          Для чего он
          <textarea name="topic" rows={2} maxlength={500}></textarea>
        </label>
        <button class="primary">Создать</button>
      </form>
      {archived.length > 0 && (
        <details>
          <summary>В архиве ({archived.length})</summary>
          <div class="group">
            {archived.map((c) => (
              <div class="item">
                <a class="grow" href={`/channels/${c.id}`}>
                  {c.title}
                </a>
                <form method="post" action={`/channels/${c.id}/archive`} class="inline">
                  <input type="hidden" name="archived" value="0" />
                  <button class="link">Вернуть</button>
                </form>
              </div>
            ))}
          </div>
        </details>
      )}
    </Layout>
  );
}

const channelsModule = (app: Hono<Env>) => {
  app.get('/channels', (c) => {
    const user = c.get('user');
    return c.html(<ChannelsPage user={user} channels={userChannels(user.id, true)} />);
  });

  app.post('/channels', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const title = String(form.title ?? '').trim();
    if (!title) return c.html(<ChannelsPage user={user} channels={userChannels(user.id, true)} error="Нужно название." />, 422);
    const channel = createChannel(user.id, title, String(form.topic ?? ''));
    return c.redirect(`/channels/${channel.id}`);
  });

  app.get('/channels/:id', (c) => {
    const user = c.get('user');
    const channel = findChannel(user.id, Number(c.req.param('id')));
    if (!channel) return c.notFound();
    const messages = storedMessages(channelConversation(user.id, channel.id));
    return c.html(
      <ChatPage user={user} messages={messages} approvals={approvalCards(user, undefined, channel.id)} channel={channel} />,
    );
  });

  app.post('/channels/:id/chat', async (c) => {
    const user = c.get('user');
    const channel = findChannel(user.id, Number(c.req.param('id')));
    if (!channel || channel.archived) return c.json({ error: 'channel' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 20000) return c.json({ error: 'text' }, 422);
    return chatStream(c, user, { kind: 'text', text }, { conversationId: channelConversation(user.id, channel.id), channel });
  });

  app.post('/channels/:id/archive', async (c) => {
    const user = c.get('user');
    const channel = findChannel(user.id, Number(c.req.param('id')));
    if (!channel) return c.notFound();
    const form = await c.req.parseBody();
    setChannelArchived(channel, String(form.archived ?? '1') !== '0');
    return c.redirect('/channels');
  });
};

registerModule(channelsModule);
