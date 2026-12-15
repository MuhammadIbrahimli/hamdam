import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { Hono } from 'hono';
import { userChannels } from '../channels.ts';
import { db, schema } from '../db/index.ts';
import type { User } from '../db/schema.ts';
import { registerModule, type Env } from './app.tsx';
import { Icon, type IconName } from './views/icons.tsx';
import { Layout } from './views/layout.tsx';
import { TaskRow } from './views/tasks.tsx';

/** Starting points: each opens the chat with a ready request to finish and send. */
const templates: [IconName, string, string, string][] = [
  ['sun', 'План на день', 'Календарь, почта и что горит', 'Составь мне план на сегодня: что в календаре, какие письма ждут ответа и что горит по задачам.'],
  ['inbox', 'Разобрать почту', 'Что важно и черновики ответов', 'Разбери мою почту за последние сутки: что важно, на что ответить, и подготовь черновики ответов.'],
  ['eye', 'Следить за сайтом', 'Цена, наличие, новый ответ', 'Следи за сайтом … и напиши мне, когда '],
  ['search', 'Найти и сравнить', 'Варианты с ценами и выводом', 'Найди и сравни варианты: … Дай короткий вывод, что лучше и почему.'],
  ['pen', 'Черновик письма', 'В моём стиле, отправка по кнопке', 'Подготовь черновик письма для … о том, что '],
  ['target', 'Большая цель', 'Сам разобьёт на шаги и поведёт', 'Цель: … Разбей на шаги, начни делать сам и спрашивай меня только то, что без меня нельзя.'],
];

function CreatePage(props: { user: User }) {
  const user = props.user;
  const recent = db()
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.userId, user.id), isNotNull(schema.tasks.report)))
    .orderBy(desc(schema.tasks.updatedAt))
    .limit(5)
    .all();
  const channels = userChannels(user.id).slice(0, 4);
  return (
    <Layout title="Создать" user={user} active="create">
      <h1>Создать</h1>
      <div class="templates">
        {templates.map(([icon, title, hint, draft]) => (
          <a class="template" href={`/?draft=${encodeURIComponent(draft)}`}>
            <span class="tile accent">
              <Icon name={icon} />
            </span>
            <strong>{title}</strong>
            <span>{hint}</span>
          </a>
        ))}
        <a class="template" href="/channels#new">
          <span class="tile accent">
            <Icon name="hash" />
          </span>
          <strong>Новый канал</strong>
          <span>Отдельный чат для одной темы</span>
        </a>
      </div>
      {recent.length > 0 && (
        <section>
          <h2>Недавние результаты</h2>
          <div class="group">
            {recent.map((t) => (
              <TaskRow task={t} />
            ))}
          </div>
        </section>
      )}
      {channels.length > 0 && (
        <section>
          <h2>Каналы</h2>
          <div class="group">
            {channels.map((c) => (
              <a class="item" href={`/channels/${c.id}`}>
                <span class="tile">
                  <Icon name="hash" />
                </span>
                <span class="grow">
                  <strong>{c.title}</strong>
                  {c.topic && <span class="muted small">{c.topic}</span>}
                </span>
                <Icon name="chevron" size={18} />
              </a>
            ))}
          </div>
        </section>
      )}
    </Layout>
  );
}

registerModule((app: Hono<Env>) => {
  app.get('/create', (c) => c.html(<CreatePage user={c.get('user')} />));
});
