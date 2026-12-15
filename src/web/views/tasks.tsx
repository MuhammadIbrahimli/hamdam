import type { Task } from '../../db/schema.ts';
import { Layout } from './layout.tsx';

const sections = [
  ['needs_you', 'Ждут тебя'],
  ['working', 'В работе'],
  ['stopped', 'Остановлены'],
  ['done', 'Готово'],
] as const;

export function TasksPage(props: { user: { name: string }; tasks: Task[] }) {
  return (
    <Layout title="Задачи" user={props.user} active="tasks">
      {sections.map(([state, label]) => {
        const list = props.tasks.filter((t) => t.state === state);
        if (!list.length) return null;
        return (
          <section>
            <h2>{label}</h2>
            {list.map((task) => (
              <article class="card task">
                <h3>
                  <a href={`/tasks/${task.id}`}>{task.title}</a>
                </h3>
                {task.summary && <p>{task.summary}</p>}
                {task.question && <p class="question">{task.question}</p>}
                {task.report && <p class="muted">{task.report.slice(0, 240)}</p>}
                {task.steps.length > 0 && (
                  <ul class="steps">
                    {task.steps.map((s) => (
                      <li class={s.done ? 'done' : ''}>
                        {s.done ? '✓ ' : '○ '}
                        {s.text}
                        {s.outcome ? `: ${s.outcome}` : ''}
                      </li>
                    ))}
                  </ul>
                )}
                {task.state !== 'done' && (
                  <form method="post" action={`/tasks/${task.id}`}>
                    <input type="hidden" name="state" value="done" />
                    <button>Отметить готовой</button>
                  </form>
                )}
              </article>
            ))}
          </section>
        );
      })}
      {props.tasks.length === 0 && <p class="muted">Задач пока нет.</p>}
    </Layout>
  );
}
