import { config } from '../../config.ts';
import { Logo } from './icons.tsx';

/**
 * The first page Telegram opens. It hands Telegram's signed data to the
 * server, which checks it and signs the owner in; then the usual app loads.
 */
export function MiniAppStart() {
  return (
    <html lang="ru">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="color-scheme" content="dark" />
        <title>{config.HAMDAM_NAME}</title>
        <link rel="stylesheet" href="/app.css" />
        <script src="https://telegram.org/js/telegram-web-app.js"></script>
        <script src="/miniapp.js" defer></script>
      </head>
      <body class="guest tg-start">
        <main class="narrow center">
          <Logo size={40} />
          <p id="tg-status" class="muted">
            Открываю {config.HAMDAM_NAME}…
          </p>
        </main>
      </body>
    </html>
  );
}
