import type { Task, TaskState } from '../../db/schema.ts';
import { Icon } from './icons.tsx';
import { Layout } from './layout.tsx';

export const stateLabels: Record<TaskState, string> = { working: 'В работе', needs_you: 'Ждёт тебя', stopped: 'Остановлена', done: 'Готово' };

const sections = [
  ['needs_you', 'Ждут тебя'],
  ['working', 'В работе'],
  ['stopped', 'Остановлены'],
  ['done', 'Готово'],
] as const;

export const Ring = (props: { state: TaskState }) => <span class={`ring ${props.state}`} aria-hidden="true"></span>;

/** One task as a row: status ring, title, coloured status and the line that matters now. */
export function TaskRow(props: { task: Task }) {
  const t = props.task;
  const done = t.steps.filter((s) => s.done).length;
  const line = t.question ?? t.summary ?? t.report?.slice(0, 200);
  return (
    <a class="task-row" href={`/tasks/${t.id}`}>
      <Ring state={t.state} />
      <span class="grow">
        <strong>{t.title}</strong>
        <span class={`status ${t.state}`}>{stateLabels[t.state]}</span>
        {t.steps.length > 0 && t.state !== 'done' && (
          <span class="faint small">
            {' '}
            · шаг {Math.min(done + 1, t.steps.length)} из {t.steps.length}
          </span>
        )}
        {line && <span class="line">{line}</span>}
      </span>
    </a>
  );
}

export function TasksPage(props: { user: { name: string }; tasks: Task[] }) {
  return (
    <Layout title="Задачи" user={props.user} active="tasks">
      <h1>Задачи</h1>
      <form class="add-task" method="get" action="/">
        <input name="task" placeholder="Добавить задачу…" required maxLength={500} />
        <button class="primary">Добавить</button>
      </form>
      {props.tasks.length > 3 && (
        <div class="search">
          <Icon name="search" size={20} />
          <input type="search" placeholder="Поиск по задачам" data-filter=".task-row" />
        </div>
      )}
      {sections.map(([state, label]) => {
        const list = props.tasks.filter((t) => t.state === state);
        if (!list.length) return null;
        return (
          <section>
            <h2>
              {label} · {list.length}
            </h2>
            <div class="group">
              {list.map((task) => (
                <TaskRow task={task} />
              ))}
            </div>
          </section>
        );
      })}
      {props.tasks.length === 0 && (
        <div class="card center">
          <p>Задач пока нет.</p>
          <p class="muted">Напиши в чат, что нужно сделать, или добавь задачу выше. Я разберу её на шаги и буду вести сам.</p>
        </div>
      )}
    </Layout>
  );
}
