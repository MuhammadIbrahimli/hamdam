import type { Child } from 'hono/jsx';
import { config } from '../../config.ts';

export function Layout(props: { title?: string; user?: { name: string }; active?: string; children: Child }) {
  const nav = [
    ['/', 'Чат', 'chat'],
    ['/channels', 'Каналы', 'channels'],
    ['/tasks', 'Задачи', 'tasks'],
    ['/memory', 'Память', 'memory'],
    ['/vault', 'Сайты и логины', 'vault'],
    ['/connections', 'Почта и уведомления', 'connections'],
    ['/usage', 'Расходы', 'usage'],
    ['/settings', 'Настройки', 'settings'],
  ] as const;
  return (
    <html lang="ru">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#1f2933" />
        <title>{props.title ? `${props.title} · ${config.HAMDAM_NAME}` : config.HAMDAM_NAME}</title>
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="stylesheet" href="/app.css" />
        <script src="/app.js" defer></script>
      </head>
      <body>
        {props.user && (
          <header class="top">
            <strong>{config.HAMDAM_NAME}</strong>
            <nav>
              {nav.map(([href, label, key]) => (
                <a href={href} class={props.active === key ? 'active' : ''}>
                  {label}
                </a>
              ))}
            </nav>
            <form method="post" action="/logout">
              <button class="link">Выйти</button>
            </form>
          </header>
        )}
        <main>{props.children}</main>
      </body>
    </html>
  );
}
