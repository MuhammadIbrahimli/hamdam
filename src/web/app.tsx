import { serveStatic } from '@hono/node-server/serve-static';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { csrf } from 'hono/csrf';
import { secureHeaders } from 'hono/secure-headers';
import { streamSSE } from 'hono/streaming';
import { actionFor, allToolEntries, approvalReasonFor, toolsFor } from '../ai/agent.ts';
import { relaxableKinds } from '../ai/policy.ts';
import { attemptLogin, createSession, destroySession, userForSession } from '../auth/session.ts';
import {
  findPendingApproval,
  mainConversation,
  pendingApprovals,
  storedMessages,
  taskConversation,
  userConversations,
} from '../chat/store.ts';
import { runTurn, TurnError, type TurnInput, type TurnOptions } from '../chat/turn.ts';
import { actionKinds, config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import { taskStates, type User } from '../db/schema.ts';
import { findTask, messageTask, setTaskState } from '../tasks.ts';
import { findChannel } from '../channels.ts';
import { enqueue, queuedFor } from '../workers/jobs.ts';
import { TaskPage } from './views/task.tsx';
import { ChatPage, type ApprovalCard } from './views/chat.tsx';
import { LoginPage } from './views/login.tsx';
import { MemoryPage } from './views/memory.tsx';
import { SettingsPage } from './views/settings.tsx';
import { keyStatus, parseModelSpec } from '../ai/model.ts';
import { TasksPage } from './views/tasks.tsx';

export type Env = { Variables: { user: User } };
export type AppModule = (app: Hono<Env>) => void;

const COOKIE = 'hamdam_session';
const modules: AppModule[] = [];

/** Feature modules (vault, Gmail, push...) add their pages here. */
export function registerModule(module: AppModule): void {
  if (!modules.includes(module)) modules.push(module);
}

/** Open approval requests in all of this owner's conversations, main chat first. */
export function approvalCards(user: User, onlyTaskId?: number, onlyChannelId?: number): ApprovalCard[] {
  const tasks = new Map(db().select().from(schema.tasks).where(eq(schema.tasks.userId, user.id)).all().map((t) => [t.id, t]));
  const mainEntries = allToolEntries(user);
  return userConversations(user.id)
    .filter((c) => onlyTaskId === undefined || c.taskId === onlyTaskId)
    .filter((c) => onlyChannelId === undefined || (c.channelId === onlyChannelId && c.taskId === null))
    .sort((a, b) => (a.taskId ?? 0) - (b.taskId ?? 0))
    .flatMap((conversation) => {
      // A task's tools (the browser) know their own tab, so label its cards with them.
      const task = conversation.taskId ? tasks.get(conversation.taskId) : undefined;
      const entries = task ? { ...mainEntries, ...toolsFor(user, { role: 'worker', task }) } : mainEntries;
      return pendingApprovals(conversation.id).map((p) => {
        const kind = actionFor(entries[p.toolName], p.input);
        return {
          ...p,
          label: kind ? actionKinds[kind] : p.toolName,
          reason: approvalReasonFor(entries[p.toolName], p.input),
          taskTitle: task?.title,
        };
      });
    });
}

/** Streams one chat turn to the browser as server-sent events. */
export const chatStream = (c: any, user: User, input: TurnInput, options: TurnOptions = {}) =>
  streamSSE(c, async (sse) => {
    try {
      for await (const event of runTurn(user, input, options)) {
        await sse.writeSSE({ data: JSON.stringify(event) });
      }
    } catch (error) {
      const message = error instanceof TurnError ? error.message : 'internal';
      await sse.writeSSE({ data: JSON.stringify({ type: 'error', message }) });
    }
  });

export function createApp(): Hono<Env> {
  const app = new Hono<Env>();

  app.use(secureHeaders());
  app.use(csrf());
  app.use('/*', serveStatic({ root: './public' }));

  app.get('/login', (c) => c.html(<LoginPage />));
  app.post('/login', async (c) => {
    const form = await c.req.parseBody();
    const email = String(form.email ?? '');
    const result = await attemptLogin(email, String(form.password ?? ''));
    if (!result.ok) {
      const error = result.reason === 'locked' ? 'Слишком много попыток. Подожди 5 минут.' : 'Неверная почта или пароль.';
      return c.html(<LoginPage error={error} email={email} />, 401);
    }
    const { token, expiresAt } = createSession(result.user.id);
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.APP_URL.startsWith('https://'),
      expires: expiresAt,
      path: '/',
    });
    return c.redirect('/');
  });

  // Everything below needs a signed-in owner.
  app.use('*', async (c, next) => {
    const user = userForSession(getCookie(c, COOKIE));
    if (!user) return c.req.method === 'GET' ? c.redirect('/login') : c.text('Unauthorized', 401);
    c.set('user', user);
    await next();
  });

  app.post('/logout', (c) => {
    destroySession(getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: '/' });
    return c.redirect('/login');
  });

  app.get('/', (c) => {
    const user = c.get('user');
    const messages = storedMessages(mainConversation(user.id));
    const asked = c.req.query('task')?.trim();
    const draft = (asked ? `Новая задача: ${asked}` : (c.req.query('draft') ?? '')).slice(0, 2000) || undefined;
    return c.html(<ChatPage user={user} messages={messages} approvals={approvalCards(user)} draft={draft} />);
  });

  const stream = chatStream;

  app.post('/chat', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 20000) return c.json({ error: 'text' }, 422);
    return stream(c, c.get('user'), { kind: 'text', text });
  });

  app.post('/approvals/:approvalId', async (c) => {
    const user = c.get('user');
    const approvalId = c.req.param('approvalId');
    const found = findPendingApproval(user.id, approvalId);
    if (!found) return c.json({ error: 'not-pending' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const approved = body.approved === true;

    if (found.taskId === null) {
      const channel = found.channelId ? findChannel(user.id, found.channelId) : undefined;
      if (found.channelId && !channel) return c.json({ error: 'not-pending' }, 404);
      return stream(c, user, { kind: 'approval', approvalId, approved }, { conversationId: found.conversationId, channel });
    }

    // A task's worker applies the decision in the background and reports back.
    if (queuedFor(found.taskId).some((j) => j.input.kind === 'approval' && j.input.approvalId === approvalId)) {
      return c.json({ error: 'not-pending' }, 404);
    }
    enqueue(user.id, found.taskId, { kind: 'approval', approvalId, approved });
    const task = findTask(user.id, found.taskId);
    if (task) setTaskState(task, 'working', null);
    return streamSSE(c, async (sse) => {
      await sse.writeSSE({ data: JSON.stringify({ type: 'queued' }) });
    });
  });

  app.get('/tasks', (c) => {
    const user = c.get('user');
    const tasks = db()
      .select()
      .from(schema.tasks)
      .where(eq(schema.tasks.userId, user.id))
      .orderBy(desc(schema.tasks.updatedAt))
      .all();
    return c.html(<TasksPage user={user} tasks={tasks} />);
  });

  app.get('/tasks/:id', (c) => {
    const user = c.get('user');
    const task = findTask(user.id, Number(c.req.param('id')));
    if (!task) return c.notFound();
    const messages = storedMessages(taskConversation(user.id, task.id));
    const routines = db().select().from(schema.routines).where(eq(schema.routines.taskId, task.id)).all();
    const subtasks = db().select().from(schema.tasks).where(eq(schema.tasks.parentId, task.id)).all();
    return c.html(
      <TaskPage
        user={user}
        task={task}
        messages={messages}
        approvals={approvalCards(user, task.id)}
        routines={routines}
        subtasks={subtasks}
      />,
    );
  });

  app.post('/tasks/:id/message', async (c) => {
    const user = c.get('user');
    const task = findTask(user.id, Number(c.req.param('id')));
    if (!task) return c.notFound();
    const form = await c.req.parseBody();
    const text = String(form.text ?? '').trim();
    if (text) messageTask(user, task, text, 'owner');
    return c.redirect(`/tasks/${task.id}`);
  });

  app.post('/routines/:id/off', (c) => {
    const user = c.get('user');
    const routine = db()
      .update(schema.routines)
      .set({ active: false })
      .where(and(eq(schema.routines.id, Number(c.req.param('id'))), eq(schema.routines.userId, user.id)))
      .returning()
      .get();
    return routine ? c.redirect(`/tasks/${routine.taskId}`) : c.notFound();
  });

  app.post('/tasks/:id', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const state = String(form.state);
    if (!(taskStates as readonly string[]).includes(state)) return c.text('Bad state', 422);
    const task = findTask(user.id, Number(c.req.param('id')));
    if (!task) return c.notFound();
    if (state === 'working') {
      messageTask(user, task, 'Продолжай работу.', 'owner');
    } else {
      setTaskState(task, state as (typeof taskStates)[number], null);
    }
    return c.redirect(String(form.back ?? '/tasks').startsWith('/') ? String(form.back ?? '/tasks') : '/tasks');
  });

  app.get('/memory', (c) => {
    const user = c.get('user');
    const memories = db()
      .select()
      .from(schema.memories)
      .where(eq(schema.memories.userId, user.id))
      .orderBy(desc(schema.memories.id))
      .all();
    return c.html(<MemoryPage user={user} memories={memories} />);
  });

  app.post('/memory/:id/delete', (c) => {
    const user = c.get('user');
    db()
      .delete(schema.memories)
      .where(and(eq(schema.memories.id, Number(c.req.param('id'))), eq(schema.memories.userId, user.id)))
      .run();
    return c.redirect('/memory');
  });

  const modelDefaults = { main: config.AI_MODEL_MAIN, fast: config.AI_MODEL_FAST };
  app.get('/settings', (c) =>
    c.html(<SettingsPage user={c.get('user')} defaults={modelDefaults} saved={c.req.query('saved') === '1'} />),
  );

  app.post('/settings/model', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const pickFor = (role: 'main' | 'fast') => {
      const value = String(form[role] ?? '').trim();
      if (value === 'own') return String(form[`${role}Own`] ?? '').trim() || null;
      return value || null;
    };
    const pick = { modelMain: pickFor('main'), modelFast: pickFor('fast') };
    const keys = keyStatus();
    for (const spec of [pick.modelMain, pick.modelFast]) {
      if (!spec) continue;
      let parsed;
      try {
        parsed = parseModelSpec(spec);
      } catch {
        return c.html(<SettingsPage user={user} defaults={modelDefaults} error={`«${spec}» не похоже на provider:model.`} />, 400);
      }
      if (parsed.provider !== 'test' && !keys[parsed.provider]) {
        return c.html(<SettingsPage user={user} defaults={modelDefaults} error={`Для ${parsed.provider} нет ключа в .env. Добавь его и перезапусти.`} />, 400);
      }
    }
    db().update(schema.users).set(pick).where(eq(schema.users.id, user.id)).run();
    return c.redirect('/settings?saved=1');
  });

  app.post('/settings/approvals', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody({ all: true });
    const picked = ([] as unknown[]).concat(form.auto ?? []).map(String);
    const allowed = relaxableKinds().filter((kind) => picked.includes(kind));
    db().update(schema.users).set({ autoApprove: allowed }).where(eq(schema.users.id, user.id)).run();
    return c.redirect('/settings?saved=1');
  });

  for (const module of modules) module(app);

  return app;
}
