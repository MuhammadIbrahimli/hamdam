import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { config } from '../config.ts';
import { authorizeUrl, hasCalendar, disconnectGoogle, finishConnect, googleConnection, googleReady, redirectUri } from '../google/oauth.ts';
import { pushKeys, removeSubscription, saveSubscription, subscriptionCount } from '../push.ts';
import { vaultReady } from '../vault/crypto.ts';
import { registerModule, type Env } from './app.tsx';
import { Layout } from './views/layout.tsx';

const STATE_COOKIE = 'hamdam_google_state';

function ConnectionsPage(props: { user: { id: number; name: string }; error?: string; ok?: string }) {
  const google = googleConnection(props.user.id);
  const phones = subscriptionCount(props.user.id);
  return (
    <Layout title="Почта и уведомления" user={props.user} active="connections">
      <h1>Почта и уведомления</h1>
      {props.error && <p class="error">{props.error}</p>}
      {props.ok && <p class="ok">{props.ok}</p>}

      <h2>Gmail</h2>
      {google ? (
        <div class="card row">
          <span>
            Подключён <strong>{google.account}</strong>. Я читаю почту, кладу черновики и отправляю письма только после твоей
            кнопки. Календарь: {hasCalendar(google) ? 'подключён' : 'нет доступа (подключи заново и оставь галочку календаря)'}.
          </span>
          <form method="post" action="/connect/google/disconnect">
            <button class="link">Отключить</button>
          </form>
        </div>
      ) : !googleReady() ? (
        <div class="card">
          <strong>Gmail ещё не настроен.</strong>
          <p>
            Нужны GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET в .env. Как их получить, написано в README, раздел «Gmail». Адрес для
            возврата: <code>{redirectUri()}</code>
          </p>
        </div>
      ) : !vaultReady() ? (
        <div class="card">
          <strong>Сначала включи хранилище</strong> на странице «Сайты и логины»: доступ к почте хранится там же, зашифрованным.
        </div>
      ) : (
        <form method="get" action="/connect/google" class="card">
          <p>Google спросит разрешение читать почту, делать черновики и отправлять письма, и видеть и менять календарь (галочку календаря можно снять).</p>
          <button>Подключить Gmail</button>
        </form>
      )}

      <h2>Уведомления на телефон</h2>
      <div class="card" id="push" data-key={pushKeys().publicKey}>
        <p>
          {phones > 0 ? `Включены на устройствах: ${phones}.` : 'Пока нигде не включены.'} Я пишу, когда задача готова, ждёт твоей
          кнопки или нашлось что-то важное.
        </p>
        <button type="button" data-push="on">
          Включить на этом устройстве
        </button>{' '}
        <button type="button" class="link" data-push="off">
          Выключить здесь
        </button>
        <p class="muted" data-push-status></p>
        <p class="muted">
          На iPhone сначала открой Hamdam в Safari, нажми «Поделиться» → «На экран Домой», запусти с экрана и включи отсюда.
        </p>
      </div>
    </Layout>
  );
}

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function connectionsModule(app: Hono<Env>): void {
  app.get('/connections', (c) =>
    c.html(<ConnectionsPage user={c.get('user')} ok={c.req.query('ok') === 'google' ? 'Gmail подключён.' : undefined} />),
  );

  app.get('/connect/google', (c) => {
    if (!googleReady() || !vaultReady()) return c.redirect('/connections');
    const state = randomBytes(24).toString('base64url');
    setCookie(c, STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: config.APP_URL.startsWith('https://'),
      maxAge: 600,
      path: '/connect/google',
    });
    return c.redirect(authorizeUrl(state));
  });

  app.get('/connect/google/callback', async (c) => {
    const user = c.get('user');
    const expected = getCookie(c, STATE_COOKIE) ?? '';
    deleteCookie(c, STATE_COOKIE, { path: '/connect/google' });
    const state = c.req.query('state') ?? '';
    const code = c.req.query('code');
    if (!expected || !sameText(state, expected)) {
      return c.html(<ConnectionsPage user={user} error="Подключение не совпало с тем, что начинали здесь. Нажми «Подключить» ещё раз." />, 400);
    }
    if (!code) return c.html(<ConnectionsPage user={user} error="Google не дал доступ. Если передумал, всё в порядке." />);
    try {
      await finishConnect(user.id, code);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'ошибка';
      return c.html(<ConnectionsPage user={user} error={`Gmail не подключился: ${message}`} />, 400);
    }
    return c.redirect('/connections?ok=google');
  });

  app.post('/connect/google/disconnect', async (c) => {
    await disconnectGoogle(c.get('user').id);
    return c.redirect('/connections');
  });

  app.get('/push/key', (c) => c.json({ key: pushKeys().publicKey }));

  app.post('/push/subscribe', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as any;
    const endpoint = body?.endpoint;
    const keys = body?.keys;
    const valid =
      typeof endpoint === 'string' &&
      endpoint.startsWith('https://') &&
      endpoint.length <= 1000 &&
      typeof keys?.p256dh === 'string' &&
      typeof keys?.auth === 'string' &&
      keys.p256dh.length <= 200 &&
      keys.auth.length <= 100;
    if (!valid) return c.json({ ok: false }, 400);
    saveSubscription(c.get('user').id, { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
    return c.json({ ok: true });
  });

  app.post('/push/unsubscribe', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as any;
    if (typeof body?.endpoint !== 'string') return c.json({ ok: false }, 400);
    removeSubscription(c.get('user').id, body.endpoint);
    return c.json({ ok: true });
  });
}

registerModule(connectionsModule);
