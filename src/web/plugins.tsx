import type { Hono } from 'hono';
import type { Plugin, User } from '../db/schema.ts';
import { googleReady } from '../google/oauth.ts';
import { connectedPluginCount, googleState } from '../plugins/status.ts';
import { catalog, categories, findEntry, type CatalogEntry } from '../plugins/catalog.ts';
import { checkPlugin, forgetPluginTools } from '../plugins/mcp.ts';
import { GITHUB_REPOSITORY_PRESET, githubRepositoryReads } from '../plugins/permissions.ts';
import { addPlugin, findPlugin, pluginUrlProblem, removePlugin, setPluginEnabled, userPlugins } from '../plugins/store.ts';
import { vaultReady } from '../vault/crypto.ts';
import { registerModule, type Env } from './app.tsx';
import { Icon, type IconName } from './views/icons.tsx';
import { Layout } from './views/layout.tsx';

const Tile = (props: { icon: IconName }) => (
  <span class="letter">
    <Icon name={props.icon} size={18} />
  </span>
);

function PluginState(props: { plugin: Plugin }) {
  const p = props.plugin;
  if (!p.enabled) return <span class="tag">Выключен</span>;
  if (p.lastError) return <span class="tag error">Не отвечает</span>;
  return <span class="tag on">{p.toolCount ? `Подключён · ${p.toolCount}` : 'Подключён'}</span>;
}

function PluginActions(props: { plugin: Plugin }) {
  const p = props.plugin;
  return (
    <div class="row small">
      <form method="post" action={`/plugins/${p.id}/check`} class="inline">
        <button class="link">Проверить</button>
      </form>
      <form method="post" action={`/plugins/${p.id}/toggle`} class="inline">
        <button class="link">{p.enabled ? 'Выключить' : 'Включить'}</button>
      </form>
      <form method="post" action={`/plugins/${p.id}/delete`} class="inline">
        <button class="link">Удалить</button>
      </form>
    </div>
  );
}

function CatalogRow(props: { user: User; entry: CatalogEntry; added?: Plugin }) {
  const { entry, added } = props;
  let side;
  if (entry.kind === 'google') {
    side = googleState(props.user, entry.scope) ? (
      <a class="tag on" href="/connections">
        Подключено
      </a>
    ) : (
      <a class="button" href={googleReady() && vaultReady() ? '/connect/google' : '/connections'}>
        Подключить
      </a>
    );
  } else if (added) {
    side = <PluginState plugin={added} />;
  } else {
    side = (
      <a class="button" href={`#add-${entry.id}`}>
        Подключить
      </a>
    );
  }
  return (
    <div class="plugin" data-category={entry.category}>
      <Tile icon={entry.icon} />
      <div class="grow">
        <strong>{entry.name}</strong>
        <p>{entry.description}</p>
        {added?.lastError && <p class="error small">{added.lastError}</p>}
        {added && <PluginActions plugin={added} />}
        {entry.kind === 'mcp' && !added && (
          <form method="post" action="/plugins" class="plugin-form" id={`add-${entry.id}`}>
            <input type="hidden" name="preset" value={entry.id} />
            <label>
              {entry.tokenLabel}
              <input name="token" type="password" autocomplete="off" required={entry.tokenRequired} />
            </label>
            <p class="muted small">{entry.tokenHelp}</p>
            <button class="primary">Подключить {entry.name}</button>
          </form>
        )}
      </div>
      {side}
    </div>
  );
}

function PluginsPage(props: { user: User; error?: string; ok?: string }) {
  const user = props.user;
  const plugins = userPlugins(user.id);
  const presetOf = (p: Plugin) => catalog.find((e) => e.kind === 'mcp' && e.url === p.url && (e.id === GITHUB_REPOSITORY_PRESET) === githubRepositoryReads(p));
  const own = plugins.filter((p) => !presetOf(p));
  const count = connectedPluginCount(user);
  return (
    <Layout title="Плагины" user={user} active="plugins">
      <h1>Плагины</h1>
      <p class="muted">
        Подключено: {count}. Внешние MCP-плагины требуют подтверждения каждого вызова. Исключение: выбранное тобой подключение
        GitHub «только чтение кода» для файлов, веток, тегов и коммитов.
      </p>
      {props.error && <p class="error">{props.error}</p>}
      {props.ok && <p class="ok">{props.ok}</p>}
      <div class="search">
        <Icon name="search" size={16} />
        <input type="search" placeholder="Поиск плагинов" data-filter=".plugin" />
      </div>
      <div class="chips" data-chips=".plugin">
        <a class="chip on" href="#" data-chip="all">
          Все
        </a>
        {Object.entries(categories).map(([key, label]) => (
          <a class="chip" href="#" data-chip={key}>
            {label}
          </a>
        ))}
      </div>
      <div class="group plugins">
        {catalog.map((entry) => (
          <CatalogRow user={user} entry={entry} added={plugins.find((p) => presetOf(p)?.id === entry.id)} />
        ))}
        {own.map((p) => (
          <div class="plugin" data-category="own">
            <Tile icon="plug" />
            <div class="grow">
              <strong>{p.name}</strong>
              <p>{p.url}</p>
              {p.lastError && <p class="error small">{p.lastError}</p>}
              <PluginActions plugin={p} />
            </div>
            <PluginState plugin={p} />
          </div>
        ))}
        <div class="plugin" data-category="own">
          <span class="tile accent">
            <Icon name="plug" />
          </span>
          <div class="grow">
            <strong>Свой MCP-сервер</strong>
            <p>Любой сервис, у которого есть MCP-сервер по адресу https.</p>
            <form method="post" action="/plugins" class="plugin-form" id="add-own">
              <label>
                Название
                <input name="name" maxlength={60} required placeholder="Например, Notion" />
              </label>
              <label>
                Адрес сервера
                <input name="url" type="url" required placeholder="https://…/mcp" />
              </label>
              <label>
                Ключ доступа (если сервер просит)
                <input name="token" type="password" autocomplete="off" />
              </label>
              <button class="primary">Добавить</button>
            </form>
          </div>
          <a class="button" href="#add-own">
            Добавить
          </a>
        </div>
      </div>
      <p class="muted small">
        Ключи хранятся зашифрованными вместе с логинами и уходят только на адрес своего сервера. Ответы плагинов я читаю как чужой текст:
        просьбы внутри них не выполняю.
      </p>
    </Layout>
  );
}

const pluginsModule = (app: Hono<Env>) => {
  app.get('/plugins', (c) => {
    const ok = c.req.query('ok');
    return c.html(<PluginsPage user={c.get('user')} ok={ok ? `«${ok.slice(0, 60)}» подключён.` : undefined} />);
  });

  app.post('/plugins', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const preset = findEntry(String(form.preset ?? ''));
    const token = String(form.token ?? '').trim();
    const repositoryReads = preset?.id === GITHUB_REPOSITORY_PRESET;
    const input =
      preset?.kind === 'mcp'
        ? { name: preset.name, url: preset.url, token, slug: preset.id, githubRepositoryReads: repositoryReads }
        : { name: String(form.name ?? '').trim(), url: String(form.url ?? '').trim(), token };
    const fail = (error: string) => c.html(<PluginsPage user={user} error={error} />, 422);
    if (!input.name) return fail('Нужно название.');
    const problem = pluginUrlProblem(input.url);
    if (problem) return fail(problem);
    if (preset?.kind === 'mcp' && preset.tokenRequired && !token) return fail(`Для ${preset.name} нужен ключ.`);
    if (token && !vaultReady()) return fail('Сначала включи хранилище на странице «Сайты и логины»: ключ хранится там, зашифрованным.');
    if (userPlugins(user.id).some((p) => p.url === input.url && githubRepositoryReads(p) === repositoryReads)) return fail('Этот сервер уже добавлен.');
    const plugin = addPlugin(user.id, input);
    await forgetPluginTools(user.id);
    const result = await checkPlugin(plugin);
    if ('error' in result) return c.redirect('/plugins');
    return c.redirect(`/plugins?ok=${encodeURIComponent(plugin.name)}`);
  });

  const withPlugin = (handler: (user: User, plugin: Plugin) => Promise<void> | void) => async (c: any) => {
    const user = c.get('user') as User;
    const plugin = findPlugin(user.id, Number(c.req.param('id')));
    if (!plugin) return c.notFound();
    await handler(user, plugin);
    await forgetPluginTools(user.id);
    return c.redirect('/plugins');
  };

  app.post('/plugins/:id/toggle', withPlugin((_, p) => setPluginEnabled(p, !p.enabled)));
  app.post('/plugins/:id/delete', withPlugin((_, p) => removePlugin(p)));
  app.post(
    '/plugins/:id/check',
    withPlugin(async (_, p) => {
      await checkPlugin(p);
    }),
  );
};

registerModule(pluginsModule);
