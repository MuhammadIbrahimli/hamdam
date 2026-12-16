import { and, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { db, schema } from '../db/index.ts';
import type { User } from '../db/schema.ts';
import { ownerDayStart, spendByModel, spendByTask, spentSince, type Spend } from '../usage.ts';
import { registerModule, type Env } from './app.tsx';
import { Layout } from './views/layout.tsx';

const dollars = (n: number) => (n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(2)}`);
const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} млн` : n >= 1000 ? `${Math.round(n / 1000)} тыс.` : String(n));

function Unpriced(props: { spend: Spend }) {
  if (!props.spend.unpriced.length) return null;
  return <p class="muted">Без цены (токены посчитаны, деньги нет): {props.spend.unpriced.join(', ')}. Цену можно вписать в src/ai/prices.ts.</p>;
}

function UsagePage(props: { user: User; saved?: boolean; error?: string }) {
  const { user } = props;
  const today = spentSince(user.id, ownerDayStart());
  const week = spentSince(user.id, ownerDayStart(new Date(), 6));
  const month = spentSince(user.id, ownerDayStart(new Date(), 29));
  const models = spendByModel(user.id, ownerDayStart(new Date(), 29));
  const tasks = spendByTask(user.id, ownerDayStart(new Date(), 6)).slice(0, 10);
  const routines = db()
    .select()
    .from(schema.routines)
    .where(and(eq(schema.routines.userId, user.id), eq(schema.routines.active, true)))
    .all();
  return (
    <Layout title="Расходы" user={user} active="usage">
      <h1>Расходы на модели</h1>
      {props.saved && <p class="ok">Сохранено.</p>}
      {props.error && <p class="error">{props.error}</p>}
      <div class="card row">
        <span>
          Сегодня <strong>{dollars(today.dollars)}</strong>
        </span>
        <span>
          7 дней <strong>{dollars(week.dollars)}</strong>
        </span>
        <span>
          30 дней <strong>{dollars(month.dollars)}</strong>
        </span>
      </div>
      {week.requests > 0 ? <p class="muted">
        Haiku за 7 дней: {week.requests} запросов, в среднем {tokens(Math.round(week.measuredInputTokens / week.requests))} входных токенов;
        из кэша {week.measuredInputTokens ? (100 * week.measuredCacheRead / week.measuredInputTokens).toFixed(1) : '0'}%.
      </p> : <p class="muted">Ещё нет измеренных запросов Haiku; доля кэша неизвестна.</p>}
      <Unpriced spend={month} />
      <p class="muted">Считаю по ценам из src/ai/prices.ts; точная сумма в кабинете провайдера.</p>

      <h2>Дневной лимит</h2>
      <form method="post" action="/usage/limit" class="card">
        <label>
          Дневной бюджет прямого Haiku 5.5 (чат и фон), $
          <input name="limit" inputmode="decimal" placeholder="платный Haiku выключен" value={user.dailyLimitUsd ?? ''} />
        </label>
        <p class="muted">Пусто или $0: платные запросы Haiku не отправляются. Перед запросом временно резервируется до $0.631 по максимально дорогому тарифу; это не цена запроса. Неизрасходованная часть освобождается после подтверждённого ответа. Без подтверждения резерв остаётся. Другие модели и сервисы этот лимит не покрывает.</p>
        <button class="primary">Сохранить</button>
      </form>

      <h2>По моделям, 30 дней</h2>
      {models.length === 0 && <p class="muted">Пока ничего.</p>}
      {models.map((m) => (
        <div class="card row">
          <strong>{m.model}</strong>
          <span>{m.unpriced.length ? 'цены нет' : dollars(m.dollars)}</span>
          <span class="muted">
            вход {tokens(m.inputTokens)} (из кэша {tokens(m.cachedInputTokens)}, запись в кэш {tokens(m.cacheWriteTokens)}), выход {tokens(m.outputTokens)}
          </span>
        </div>
      ))}

      <h2>Самые дорогие задачи, 7 дней</h2>
      {tasks.length === 0 && <p class="muted">Пока ничего.</p>}
      {tasks.map((t) => (
        <div class="card row">
          {t.taskId === null ? <span>{t.title}</span> : <a href={`/tasks/${t.taskId}`}>{t.title}</a>}
          <strong>{dollars(t.dollars)}</strong>
        </div>
      ))}

      <h2>Что работает по расписанию</h2>
      {routines.length === 0 && <p class="muted">Ничего.</p>}
      {routines.map((r) => (
        <div class="card row">
          <span>
            <a href={`/tasks/${r.taskId}`}>{r.title}</a> <span class="muted">({r.cron}{r.endsAt ? `, до ${r.endsAt.toLocaleDateString('ru-RU')}` : ''})</span>
          </span>
          <form method="post" action={`/routines/${r.id}/off`}>
            <button class="link">Выключить</button>
          </form>
        </div>
      ))}
    </Layout>
  );
}

function usageModule(app: Hono<Env>): void {
  app.get('/usage', (c) => c.html(<UsagePage user={c.get('user')} saved={c.req.query('saved') === '1'} />));

  app.post('/usage/limit', async (c) => {
    const user = c.get('user');
    const form = await c.req.parseBody();
    const raw = String(form.limit ?? '').trim().replace(',', '.').replace('$', '');
    const limit = raw === '' ? null : Number(raw);
    if (limit !== null && (!Number.isFinite(limit) || limit < 0 || limit > 10_000)) {
      return c.html(<UsagePage user={user} error="Лимит: число долларов от 0 до 10000, или пусто." />, 400);
    }
    db().update(schema.users).set({ dailyLimitUsd: limit }).where(eq(schema.users.id, user.id)).run();
    return c.redirect('/usage?saved=1');
  });
}

registerModule(usageModule);
