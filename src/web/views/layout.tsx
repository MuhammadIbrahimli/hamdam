import type { Child } from 'hono/jsx';
import { config } from '../../config.ts';
import { Icon, Logo, initials, type IconName } from './icons.tsx';

type Tab = 'chat' | 'tasks' | 'create' | 'computer';

/** Which bottom tab a page belongs to. */
const tabOf: Record<string, Tab> = {
  chat: 'chat',
  channels: 'chat',
  tasks: 'tasks',
  create: 'create',
  vault: 'computer',
  browser: 'computer',
};

const tabs: [string, string, Tab, IconName][] = [
  ['/', 'Чат', 'chat', 'chat'],
  ['/tasks', 'Задачи', 'tasks', 'tasks'],
  ['/create', 'Создать', 'create', 'create'],
  ['/vault', 'Компьютер', 'computer', 'computer'],
];

const drawer: [string, string, string, IconName][] = [
  ['/', 'Чат', 'chat', 'chat'],
  ['/channels', 'Каналы', 'channels', 'hash'],
  ['/tasks', 'Задачи', 'tasks', 'tasks'],
  ['/memory', 'Память', 'memory', 'memory'],
  ['/vault', 'Сайты и логины', 'vault', 'key'],
  ['/plugins', 'Плагины', 'plugins', 'plug'],
  ['/connections', 'Почта и уведомления', 'connections', 'mail'],
  ['/usage', 'Расходы', 'usage', 'usage'],
  ['/settings', 'Настройки', 'settings', 'gear'],
];

export function Layout(props: {
  title?: string;
  user?: { name: string };
  active?: string;
  /** Shows a back button to this page in place of the menu. */
  back?: string;
  /** Extra class on <body>, e.g. "chat" for the page with the composer. */
  page?: string;
  children: Child;
}) {
  const tab = props.active ? tabOf[props.active] : undefined;
  const home = props.active === 'chat';
  return (
    <html lang="ru">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#141415" />
        <meta name="color-scheme" content="dark" />
        <title>{props.title ? `${props.title} · ${config.HAMDAM_NAME}` : config.HAMDAM_NAME}</title>
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" href="/icon.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="/app.css" />
        <script src="/app.js" defer></script>
      </head>
      <body class={[props.user ? 'signed' : 'guest', props.page].filter(Boolean).join(' ')}>
        {props.user && (
          <header class="top">
            {props.back ? (
              <a class="round" href={props.back} aria-label="Назад">
                <Icon name="back" />
              </a>
            ) : (
              <details class="drawer">
                <summary class="round" aria-label="Меню">
                  <Icon name="menu" />
                </summary>
                <nav class="drawer-panel">
                  <div class="drawer-head">
                    <Logo size={22} />
                    <strong>{config.HAMDAM_NAME}</strong>
                  </div>
                  {drawer.map(([href, label, key, icon]) => (
                    <a href={href} class={props.active === key ? 'active' : ''}>
                      <Icon name={icon} />
                      {label}
                    </a>
                  ))}
                  <form method="post" action="/logout">
                    <button class="drawer-link">
                      <Icon name="logout" />
                      Выйти
                    </button>
                  </form>
                </nav>
              </details>
            )}
            {/* Each page's own heading names it, so the bar names only the app, on the chat. */}
            {home ? (
              <a class="brand" href="/">
                <Logo />
                <span>{config.HAMDAM_NAME}</span>
              </a>
            ) : (
              <span class="brand"></span>
            )}
            <div class="pill">
              <a href="/plugins" aria-label="Плагины" class={props.active === 'plugins' ? 'on' : ''}>
                <Icon name="apps" size={20} />
              </a>
              <a href="/settings" class="avatar" aria-label="Настройки">
                {initials(props.user.name)}
              </a>
            </div>
          </header>
        )}
        <main>{props.children}</main>
        {props.user && (
          <nav class="tabbar">
            {tabs.map(([href, label, key, icon]) => (
              <a href={href} class={tab === key ? 'active' : ''}>
                <Icon name={icon} />
                <span>{label}</span>
              </a>
            ))}
          </nav>
        )}
      </body>
    </html>
  );
}
