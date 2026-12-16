import { serveStatic } from '@hono/node-server/serve-static';
import { and, desc, eq, sql } from 'drizzle-orm';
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
import { approvalCards, routeDecision } from '../chat/approvals.ts';
import { runTurn, TurnError, type TurnInput, type TurnOptions } from '../chat/turn.ts';
import { reviewMemory } from '../memory.ts';
import { actionKinds, config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import { taskStates, type User } from '../db/schema.ts';
import { listTaskArtifacts, readTaskArtifact } from '../taskArtifacts.ts';
import { findTask, messageTask, setTaskState } from '../tasks.ts';
import { findChannel } from '../channels.ts';
import { abortWorkerRun } from '../workers/cancellation.ts';
import { enqueue, queuedFor } from '../workers/jobs.ts';
import { TaskPage } from './views/task.tsx';
import { ChatPage } from './views/chat.tsx';
import { LoginPage } from './views/login.tsx';
import { MemoryPage } from './views/memory.tsx';
import { SettingsPage } from './views/settings.tsx';
import { keyStatus, parseModelSpec } from '../ai/model.ts';
import { TasksPage } from './views/tasks.tsx';
import { MiniAppStart } from './views/miniapp.tsx';
import { telegramToken } from '../telegram/api.ts';
import { verifyInitData } from '../telegram/miniapp.ts';

export type Env = { Variables: { user: User } };
export type AppModule = (app: Hono<Env>) => void;

const COOKIE = 'hamdam_session';
const modules: AppModule[] = [];

/** Feature modules (vault, Gmail, push...) add their pages here. */
export function registerModule(module: AppModule): void {
  if (!modules.includes(module)) modules.push(module);
}

export { approvalCards } from '../chat/approvals.ts';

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

  // Telegram Web shows the Mini App in a frame on web.telegram.org.
  app.use(secureHeaders({ xFrameOptions: false, contentSecurityPolicy: { frameAncestors: ["'self'", 'https://web.telegram.org'] } }));
  // Forms may come from this server's own address or its public one (the Mini App).
  const trusted = [config.APP_URL, config.HAMDAM_PUBLIC_URL].filter(Boolean).map((url) => new URL(url!).origin);
  app.use(csrf({ origin: (origin, c) => origin === new URL(c.req.url).origin || trusted.includes(origin) }));
  // Unauthenticated transport/storage readiness probe. Only disclose a bit,
  // never accounts, model setup or database errors; don't call any provider.
  app.get('/healthz', (c) => {
    c.header('Cache-Control', 'no-store');
    try {
      db().get(sql`select 1 from tasks limit 1`);
      return c.json({ ok: true }, 200);
    } catch {
      return c.json({ ok: false }, 503);
    }
  });
  app.use('/*', serveStatic({ root: './public' }));

  // The Mini App's door: Telegram's signed data stands in for the password,
  // and only for the Telegram account linked in the settings.
  app.get('/tg', (c) => c.html(<MiniAppStart />));
  app.post('/tg/auth', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const token = telegramToken();
    const telegramId = token && typeof body.initData === 'string' ? verifyInitData(body.initData, token) : undefined;
    const user = telegramId
      ? db().select().from(schema.users).where(eq(schema.users.telegramId, String(telegramId))).get()
      : undefined;
    if (!user) return c.json({ error: 'not-owner' }, 403);
    const { token: session, expiresAt } = createSession(user.id);
    const https = c.req.header('x-forwarded-proto') === 'https' || c.req.url.startsWith('https://') || !!config.HAMDAM_PUBLIC_URL;
    setCookie(c, COOKIE, session, {
      httpOnly: true,
      // Inside Telegram Web the app sits in a frame, where only SameSite=None cookies are sent.
      sameSite: https ? 'None' : 'Lax',
      secure: https,
      expires: expiresAt,
      path: '/',
    });
    return c.json({ ok: true });
  });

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
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const approved = body.approved === true;
    const decision = routeDecision(user, approvalId, approved);
    if (decision.kind === 'not-pending') return c.json({ error: 'not-pending' }, 404);
    if (decision.kind === 'turn') {
      return stream(c, user, { kind: 'approval', approvalId, approved }, { conversationId: decision.conversationId, channel: decision.channel });
    }
    // A task's worker applies the decision in the background and reports back.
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

  app.get('/tasks/:id/artifacts/:name', (c) => {
    const user = c.get('user');
    const artifact = readTaskArtifact(user.id, Number(c.req.param('id')), c.req.param('name'));
    if (!artifact) return c.notFound();
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "sandbox; default-src 'none'");
    c.header('Content-Disposition', `attachment; filename="${artifact.name}"`);
    return c.text(artifact.content, 200, { 'Content-Type': 'text/plain; charset=utf-8' });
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
        artifacts={listTaskArtifacts(user.id, task.id)}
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
      const interrupted = (state === 'stopped' || state === 'done') && abortWorkerRun(task.id);
      const question = interrupted ? 'Исполнитель остановлен. Действие, уже отправленное во внешний сервис, могло выполниться. Проверь его результат перед повтором.' : null;
      setTaskState(task, state as (typeof taskStates)[number], question);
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

  app.post('/memory/:id/review', async (c) => {
    const user = c.get('user');
    const action = (await c.req.parseBody()).action;
    if (action !== 'confirm' && action !== 'share' && action !== 'unshare') return c.text('Неизвестное действие.', 400);
    const result = reviewMemory(user.id, Number(c.req.param('id')), action);
    if (result === 'missing') return c.notFound();
    if (result === 'blocked') return c.text('Сначала проверь заметку. Секреты нельзя подтверждать или делать общими.', 409);
    return c.redirect('/memory');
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
