import { serveStatic } from '@hono/node-server/serve-static';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { csrf } from 'hono/csrf';
import { secureHeaders } from 'hono/secure-headers';
import { streamSSE } from 'hono/streaming';
import { actionFor, approvalReasonFor, toolsFor } from '../ai/agent.ts';
import { relaxableKinds } from '../ai/policy.ts';
import { attemptLogin, createSession, destroySession, userForSession } from '../auth/session.ts';
import { currentConversation, pendingApprovals, storedMessages } from '../chat/store.ts';
import { runTurn, TurnError, type TurnInput } from '../chat/turn.ts';
import { actionKinds, config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import { taskStates, type User } from '../db/schema.ts';
import { ChatPage, type ApprovalCard } from './views/chat.tsx';
import { LoginPage } from './views/login.tsx';
import { MemoryPage } from './views/memory.tsx';
import { SettingsPage } from './views/settings.tsx';
import { TasksPage } from './views/tasks.tsx';

export type Env = { Variables: { user: User } };
export type AppModule = (app: Hono<Env>) => void;

const COOKIE = 'hamdam_session';
const modules: AppModule[] = [];

/** Feature modules (vault, Gmail, push...) add their pages here. */
export function registerModule(module: AppModule): void {
  if (!modules.includes(module)) modules.push(module);
}

export function approvalCards(user: User): ApprovalCard[] {
  const entries = toolsFor(user);
  return pendingApprovals(currentConversation(user.id)).map((p) => {
    const kind = actionFor(entries[p.toolName], p.input);
    return {
      ...p,
      label: kind ? actionKinds[kind] : p.toolName,
      reason: approvalReasonFor(entries[p.toolName], p.input),
    };
  });
}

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
    const messages = storedMessages(currentConversation(user.id));
    return c.html(<ChatPage user={user} messages={messages} approvals={approvalCards(user)} />);
  });

  const stream = (c: any, user: User, input: TurnInput) =>
    streamSSE(c, async (sse) => {
      try {
        for await (const event of runTurn(user, input)) {
          await sse.writeSSE({ data: JSON.stringify(event) });
        }
      } catch (error) {
        const message = error instanceof TurnError ? error.message : 'internal';
        await sse.writeSSE({ data: JSON.stringify({ type: 'error', message }) });
      }
    });

  app.post('/chat', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 20000) return c.json({ error: 'text' }, 422);
    return stream(c, c.get('user'), { kind: 'text', text });
  });

  app.post('/approvals/:approvalId', async (c) => {
    const user = c.get('user');
    const approvalId = c.req.param('approvalId');
    if (!pendingApprovals(currentConversation(user.id)).some((p) => p.approvalId === approvalId)) {
      return c.json({ error: 'not-pending' }, 404);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return stream(c, user, { kind: 'approval', approvalId, approved: body.approved === true });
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

  app.post('/tasks/:id', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const state = String(form.state);
    if (!(taskStates as readonly string[]).includes(state)) return c.text('Bad state', 422);
    const updated = db()
      .update(schema.tasks)
      .set({ state: state as (typeof taskStates)[number], question: null })
      .where(and(eq(schema.tasks.id, Number(c.req.param('id'))), eq(schema.tasks.userId, user.id)))
      .returning()
      .get();
    return updated ? c.redirect('/tasks') : c.notFound();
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

  app.get('/settings', (c) => c.html(<SettingsPage user={c.get('user')} saved={c.req.query('saved') === '1'} />));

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
