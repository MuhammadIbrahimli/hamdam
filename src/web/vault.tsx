import type { Hono } from 'hono';
import { beginOwnerBrowser, BROWSER_BUSY, finishOwnerBrowser, lockBrowser } from '../browser/control.ts';
import { currentDriver } from '../browser/index.ts';
import { siteRights, type SiteRights } from '../db/schema.ts';
import { findTask } from '../tasks.ts';
import { vaultReady } from '../vault/crypto.ts';
import { deleteLogin, deleteSite, loginSummaries, normalizeDomain, saveLogin, saveSite, userSites } from '../vault/store.ts';
import { validTotpSecret } from '../vault/totp.ts';
import { registerModule, type Env } from './app.tsx';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { Icon } from './views/icons.tsx';
import { Layout } from './views/layout.tsx';
import { Ring } from './views/tasks.tsx';

const rightsLabel: Record<SiteRights, string> = { read: 'только смотреть', act: 'действовать (рискованное спросит)' };

function VaultPage(props: { user: { id: number; name: string }; error?: string; saved?: boolean }) {
  const ready = vaultReady();
  const sites = userSites(props.user.id);
  const logins = loginSummaries(props.user.id);
  const busy = db()
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.userId, props.user.id), inArray(schema.tasks.state, ['working', 'needs_you'])))
    .orderBy(desc(schema.tasks.updatedAt))
    .limit(6)
    .all();
  return (
    <Layout title="Компьютер" user={props.user} active="vault">
      <h1>Компьютер</h1>
      <p class="muted">Браузер, в котором я работаю за тебя, и сайты, куда мне можно заходить.</p>
      <h2>Окна браузера</h2>
      <div class="group">
        {busy.map((t) => (
          <a class="item" href={`/browser/${t.id}`}>
            <Ring state={t.state} />
            <span class="grow">
              <strong>{t.title}</strong>
              <span class="muted small">Посмотреть, что я делаю, или помочь со входом</span>
            </span>
            <Icon name="computer" size={20} />
          </a>
        ))}
        {busy.length === 0 && <p class="item muted">Сейчас я ничего не делаю в браузере.</p>}
      </div>
      <h2>Сайты и логины</h2>
      <p class="muted">
        Пароли зашифрованы ключом из .env и никогда не показываются: ни тебе здесь, ни модели. Модель видит только название и
        сайт, а входит браузер сам и только на сайте этого логина.
      </p>
      {props.error && <p class="error">{props.error}</p>}
      {props.saved && <p class="ok">Сохранено.</p>}
      {!ready && (
        <div class="card">
          <strong>Хранилище не включено.</strong>
          <p>
            На ноутбуке выполни <code>npm run vault:key</code>, впиши строку HAMDAM_VAULT_KEY в .env, сохрани её копию в менеджере
            паролей и перезапусти Hamdam.
          </p>
        </div>
      )}

      <h2>Сайты</h2>
      {sites.length === 0 && <p class="muted">Пока нет. На сайтах не из списка я только смотрю и ищу.</p>}
      {sites.map((site) => (
        <div class="card row site">
          <strong>{site.domain}</strong>
          <form method="post" action={`/vault/sites/${site.id}`}>
            <select name="rights">
              {siteRights.map((r) => (
                <option value={r} selected={site.rights === r}>
                  {rightsLabel[r]}
                </option>
              ))}
            </select>
            <button>Сохранить</button>
          </form>
          <form method="post" action={`/vault/sites/${site.id}/delete`}>
            <button class="link">Убрать сайт и его логины</button>
          </form>
        </div>
      ))}
      <form method="post" action="/vault/sites" class="card">
        <label>
          Сайт
          <input name="domain" placeholder="whop.com" required />
        </label>
        <select name="rights">
          {siteRights.map((r) => (
            <option value={r}>{rightsLabel[r]}</option>
          ))}
        </select>
        <button>Добавить сайт</button>
      </form>

      <h2>Логины</h2>
      {logins.map((l) => (
        <div class="card row">
          <span>
            <strong>{l.label}</strong> · {l.domain}
            {l.hasTwoFactor ? ' · код 2FA' : ''}
            {l.lastUsedAt ? ` · входил ${l.lastUsedAt.toLocaleDateString('ru-RU')}` : ''}
          </span>
          <form method="post" action={`/vault/logins/${l.id}/delete`}>
            <button class="link">Удалить</button>
          </form>
        </div>
      ))}
      {ready && (
        <form method="post" action="/vault/logins" class="card" autocomplete="off">
          <label>
            Сайт
            <input name="domain" placeholder="whop.com" required />
          </label>
          <label>
            Название (как ты его назовёшь в чате)
            <input name="label" placeholder="Whop" />
          </label>
          <label>
            Логин или почта
            <input name="username" required autocomplete="off" />
          </label>
          <label>
            Пароль
            <input name="password" type="password" required autocomplete="new-password" />
          </label>
          <label>
            Секрет 2FA (необязательно: строка из «не могу отсканировать QR»)
            <input name="totp" autocomplete="off" />
          </label>
          <button class="primary">Сохранить логин</button>
        </form>
      )}
    </Layout>
  );
}

function LivePage(props: { user: { name: string }; taskId: number; title: string; open: boolean; token: string | null }) {
  return (
    <Layout title="Окно браузера" user={props.user} active="browser" back={`/tasks/${props.taskId}`}>
      <p class="crumbs">
        <a href={`/tasks/${props.taskId}`}>{props.title}</a> · окно браузера
      </p>
      {props.token ? (
        <div>
          {props.open ? (
            <>
              <p class="muted">Управление у тебя. Исполнитель ждёт. Нажимай на картинку или вводи текст ниже.</p>
              <img id="live" class="live" data-task={String(props.taskId)} data-control={props.token} src={`/browser/${props.taskId}/screen.jpg`} alt="Окно браузера" />
              <form id="live-type" class="row">
                <input name="text" placeholder="Текст или код" autocomplete="off" />
                <button>Ввести</button>
                <button type="button" data-key="Enter">Enter</button>
                <button type="button" data-key="Tab">Tab</button>
              </form>
              <p id="live-status" class="muted" role="status"></p>
            </>
          ) : (
            <p>Прежняя вкладка недоступна. Проверь, выполнен ли твой шаг. Если продолжишь, исполнитель начнёт с новой вкладки.</p>
          )}
          <form method="post" action={`/browser/${props.taskId}/done`}>
            <input type="hidden" name="control" value={props.token} />
            <button class="primary">Готово, продолжай</button>
          </form>
          <p class="muted">При возврате управления старые подтверждения этой задачи отменяются.</p>
        </div>
      ) : props.open ? (
        <form method="post" action={`/browser/${props.taskId}/take`}>
          <p>Чтобы нажимать кнопки и вводить текст, сначала возьми управление.</p>
          <button class="primary">Взять управление</button>
        </form>
      ) : (
        <p>Браузер этой задачи сейчас не открыт.</p>
      )}
    </Layout>
  );
}

const KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'ArrowDown', 'ArrowUp']);

export function vaultModule(app: Hono<Env>): void {
  app.get('/vault', (c) => c.html(<VaultPage user={c.get('user')} saved={c.req.query('saved') === '1'} />));

  app.post('/vault/sites', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const domain = normalizeDomain(String(form.domain ?? ''));
    const rights = String(form.rights) as SiteRights;
    if (!domain || !siteRights.includes(rights)) return c.html(<VaultPage user={user} error="Не понял адрес сайта." />, 400);
    saveSite(user.id, domain, rights);
    return c.redirect('/vault?saved=1');
  });

  app.post('/vault/sites/:id', async (c) => {
    const user = c.get('user');
    const site = userSites(user.id).find((s) => s.id === Number(c.req.param('id')));
    const rights = String((await c.req.parseBody()).rights) as SiteRights;
    if (!site || !siteRights.includes(rights)) return c.notFound();
    saveSite(user.id, site.domain, rights);
    return c.redirect('/vault?saved=1');
  });

  app.post('/vault/sites/:id/delete', (c) => {
    deleteSite(c.get('user').id, Number(c.req.param('id')));
    return c.redirect('/vault');
  });

  app.post('/vault/logins', async (c) => {
    const user = c.get('user');
    if (!vaultReady()) return c.html(<VaultPage user={user} error="Сначала включи хранилище." />, 400);
    const form = await c.req.parseBody();
    const domain = normalizeDomain(String(form.domain ?? ''));
    const username = String(form.username ?? '').trim();
    const password = String(form.password ?? '');
    const totp = String(form.totp ?? '').replace(/\s/g, '');
    if (!domain) return c.html(<VaultPage user={user} error="Не понял адрес сайта." />, 400);
    if (!username || !password) return c.html(<VaultPage user={user} error="Нужны логин и пароль." />, 400);
    if (totp && !validTotpSecret(totp)) return c.html(<VaultPage user={user} error="Секрет 2FA не похож на настоящий." />, 400);
    saveLogin(user.id, { domain, label: String(form.label ?? ''), username, password, totp: totp || undefined });
    return c.redirect('/vault?saved=1');
  });

  app.post('/vault/logins/:id/delete', (c) => {
    deleteLogin(c.get('user').id, Number(c.req.param('id')));
    return c.redirect('/vault');
  });

  // The owner's live view of a task's browser, to pass a captcha or a code.
  const liveTab = (userId: number, taskId: number) => currentDriver()?.openTab(userId, `task-${taskId}`);

  app.get('/browser/:taskId', (c) => {
    const user = c.get('user');
    const task = findTask(user.id, Number(c.req.param('taskId')));
    if (!task) return c.notFound();
    c.header('Cache-Control', 'no-store');
    const active = task.state !== 'done' && task.state !== 'stopped';
    return c.html(<LivePage user={user} taskId={task.id} title={task.title} open={active && !!liveTab(user.id, task.id)} token={active ? task.browserOwnerToken : null} />);
  });

  app.post('/browser/:taskId/take', (c) => {
    const user = c.get('user');
    const task = findTask(user.id, Number(c.req.param('taskId')));
    if (!task || task.state === 'done' || task.state === 'stopped' || !liveTab(user.id, task.id)) return c.notFound();
    const release = lockBrowser(user.id, task.id);
    if (!release) return c.text(BROWSER_BUSY, 409);
    try {
      if (!beginOwnerBrowser(user.id, task.id, false)) return c.text('Исполнитель ещё работает или управление уже передано. Обнови окно.', 409);
      return c.redirect(`/browser/${task.id}`);
    } finally { release(); }
  });

  app.get('/browser/:taskId/screen.jpg', async (c) => {
    const user = c.get('user');
    const task = findTask(user.id, Number(c.req.param('taskId')));
    const tab = task && liveTab(user.id, task.id);
    if (!tab || task.state === 'done' || task.state === 'stopped' || !task.browserOwnerToken) return c.notFound();
    const image = await tab.screenshot();
    return c.body(new Uint8Array(image), 200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
  });

  app.post('/browser/:taskId/input', async (c) => {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown> | null;
    const task = findTask(user.id, Number(c.req.param('taskId')));
    const tab = task && liveTab(user.id, task.id);
    if (!tab || task.state === 'done' || task.state === 'stopped') return c.notFound();
    if (!task.browserOwnerToken || body?.control !== task.browserOwnerToken) return c.json({ ok: false }, 409);
    const release = lockBrowser(user.id, task.id);
    if (!release) return c.json({ ok: false }, 409);
    try {
      if (typeof body.x === 'number' && typeof body.y === 'number') {
        const { width, height } = tab.viewport();
        if (body.x < 0 || body.y < 0 || body.x > 1 || body.y > 1) return c.json({ ok: false }, 400);
        await tab.mouseClick(body.x * width, body.y * height);
      } else if (typeof body.text === 'string' && body.text.length <= 2000) {
        await tab.keyboardType(body.text);
      } else if (typeof body.key === 'string' && KEYS.has(body.key)) {
        await tab.press(body.key);
      } else {
        return c.json({ ok: false }, 400);
      }
      return c.json({ ok: true });
    } finally { release(); }
  });

  app.post('/browser/:taskId/done', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const task = findTask(user.id, Number(c.req.param('taskId')));
    if (!task || task.state === 'done' || task.state === 'stopped') return c.notFound();
    const release = lockBrowser(user.id, task.id);
    if (!release) return c.text(BROWSER_BUSY, 409);
    try {
      if (typeof form.control !== 'string' || !finishOwnerBrowser(user, task.id, form.control)) return c.text('Управление уже вернули или операция ещё идёт. Обнови окно.', 409);
      return c.redirect(`/tasks/${task.id}`);
    } finally { release(); }
  });
}

registerModule(vaultModule);
