import type { Hono } from 'hono';
import { config } from '../config.ts';
import { telegramToken } from '../telegram/api.ts';
import { bot, createLinkCode, miniAppUrl, unlinkTelegram } from '../telegram/bot.ts';
import { voiceReady } from '../telegram/voice.ts';
import { registerModule, type Env } from './app.tsx';
import { Layout } from './views/layout.tsx';

function TelegramPage(props: { user: { id: number; name: string; telegramId?: string | null }; code?: string; ok?: string }) {
  const token = !!telegramToken();
  const link = props.code && bot.username ? `https://t.me/${bot.username}?start=${props.code}` : undefined;
  return (
    <Layout title="Telegram" user={props.user} active="telegram" back="/settings">
      <h1>Telegram</h1>
      <p class="muted">Пиши Hamdam с телефона откуда угодно. Ноутбук должен быть включён, сервер не нужен.</p>
      {props.ok && <p class="ok">{props.ok}</p>}

      <h2>Бот</h2>
      {!token ? (
        <div class="card">
          <strong>Бот ещё не создан.</strong>
          <ol class="steps">
            <li>
              В Telegram открой <strong>@BotFather</strong>, отправь <code>/newbot</code>, придумай имя и адрес бота (он должен кончаться
              на «bot»).
            </li>
            <li>BotFather пришлёт токен. Это пароль бота, никому его не показывай.</li>
            <li>
              Вставь его в файл <code>.env</code> на ноутбуке: <code>TELEGRAM_BOT_TOKEN=токен</code>, и перезапусти Hamdam.
            </li>
          </ol>
        </div>
      ) : bot.error ? (
        <p class="error">{bot.error}</p>
      ) : (
        <div class="card row">
          <span class="grow">
            {bot.username ? <>Бот <strong>@{bot.username}</strong> работает.</> : 'Бот запускается.'}
            <span class="hint">Он отвечает только твоему Telegram, остальным пишет, что бот личный.</span>
          </span>
        </div>
      )}

      {token && !bot.error && (
        <>
          <h2>Твой аккаунт</h2>
          {props.user.telegramId ? (
            <div class="card row">
              <span class="grow">
                Подключён.
                <span class="hint">Карточки «Да/Нет», отчёты задач и всё, что ждёт тебя, приходят в бот.</span>
              </span>
              <form method="post" action="/telegram/unlink">
                <button class="link">Отключить</button>
              </form>
            </div>
          ) : props.code ? (
            <div class="card">
              <p>Открой бота на телефоне и нажми «Start». Код работает 10 минут и один раз.</p>
              {link && (
                <a class="button primary" href={link}>
                  Открыть бота
                </a>
              )}
              <p class="hint">
                Или отправь боту: <code>/start {props.code}</code>
              </p>
            </div>
          ) : (
            <form method="post" action="/telegram/link" class="card">
              <p>Свяжу бота с твоим Telegram, чтобы он слушал только тебя.</p>
              <button class="primary">Подключить мой Telegram</button>
            </form>
          )}
        </>
      )}

      <h2>Hamdam внутри Telegram</h2>
      {miniAppUrl() ? (
        <div class="card">
          <p>
            Включено. В чате с ботом кнопка <strong>{config.HAMDAM_NAME}</strong> слева от поля ввода открывает весь Hamdam на весь
            экран, вход только для твоего Telegram.
          </p>
          <p class="hint">Адрес: {config.HAMDAM_PUBLIC_URL}</p>
          <button class="tg-only" data-tg-home hidden>
            Добавить на главный экран
          </button>
        </div>
      ) : (
        <div class="card">
          <strong>Нужен постоянный https-адрес ноутбука.</strong> Бесплатно это делает Tailscale Funnel:
          <ol class="steps">
            <li>Поставь Tailscale на ноутбук с tailscale.com и войди.</li>
            <li>
              В терминале: <code>tailscale funnel --bg {config.PORT}</code>. В первый раз он даст ссылку, чтобы включить Funnel, открой
              её и согласись.
            </li>
            <li>
              Он покажет адрес вида <code>https://имя.tail1234.ts.net</code>. Впиши его в <code>.env</code>:{' '}
              <code>HAMDAM_PUBLIC_URL=адрес</code>, и перезапусти Hamdam.
            </li>
          </ol>
          <p class="hint">
            С этого адреса страница входа Hamdam видна из интернета, поэтому пароль нужен надёжный. Сам Telegram пускает только тебя.
          </p>
        </div>
      )}

      <h2>Голосовые</h2>
      <div class="card">
        {voiceReady() ? (
          <span>Включены: голосовое превращаю в текст и показываю, что услышал.</span>
        ) : (
          <span>Нужен OPENAI_API_KEY в .env: голос в текст переводит модель OpenAI, это стоит доли цента за минуту.</span>
        )}
      </div>
    </Layout>
  );
}

const telegram = (app: Hono<Env>) => {
  app.get('/telegram', (c) => c.html(<TelegramPage user={c.get('user')} ok={c.req.query('ok') ? 'Готово.' : undefined} />));
  app.post('/telegram/link', (c) => {
    const user = c.get('user');
    return c.html(<TelegramPage user={user} code={createLinkCode(user.id)} />);
  });
  app.post('/telegram/unlink', (c) => {
    unlinkTelegram(c.get('user').id);
    return c.redirect('/telegram?ok=1');
  });
};

registerModule(telegram);
