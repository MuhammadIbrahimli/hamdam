import type { StoredMessage } from '../../chat/store.ts';
import type { Routine, Task } from '../../db/schema.ts';
import { ApprovalCards, textOf, type ApprovalCard } from './chat.tsx';
import { Icon } from './icons.tsx';
import { Layout } from './layout.tsx';
import { Ring, stateLabels, TaskRow } from './tasks.tsx';

export function TaskPage(props: {
  user: { name: string };
  task: Task;
  messages: StoredMessage[];
  approvals: ApprovalCard[];
  routines: Routine[];
  subtasks: Task[];
  artifacts: { name: string; byteLength: number }[];
}) {
  const { task } = props;
  const back = `/tasks/${task.id}`;
  const visible = props.messages.filter((m) => !m.hidden && m.message.role !== 'tool' && textOf(m.message).trim());
  return (
    <Layout title={task.title} user={props.user} active="tasks" back="/tasks">
      <p class="crumbs">
        <Ring state={task.state} />
        <span class={`status ${task.state}`}>{stateLabels[task.state]}</span>
        <span>·</span>
        <a href={`/browser/${task.id}`} class="row">
          <Icon name="computer" size={16} /> Окно браузера
        </a>
      </p>
      <h1>{task.title}</h1>
      {task.question && <div class="card question">{task.question}</div>}
      {task.report && (
        <div class="card">
          <p class="muted small">Последний отчёт</p>
          <p class="pre">{task.report}</p>
        </div>
      )}
      <ApprovalCards approvals={props.approvals} />
      {props.artifacts.length > 0 && (
        <section>
          <h2>Файлы задачи</h2>
          <ul class="card">
            {props.artifacts.map((file) => (
              <li><a href={`${back}/artifacts/${encodeURIComponent(file.name)}`} download>{file.name}</a> <span class="muted">{file.byteLength} Б</span></li>
            ))}
          </ul>
        </section>
      )}
      {task.steps.length > 0 && (
        <ul class="steps card">
          {task.steps.map((s) => (
            <li class={s.done ? 'done' : ''}>
              {s.text}
              {s.outcome ? `: ${s.outcome}` : ''}
            </li>
          ))}
        </ul>
      )}
      {props.subtasks.length > 0 && (
        <section>
          <h2>Подзадачи</h2>
          <div class="group">
            {props.subtasks.map((s) => (
              <TaskRow task={s} />
            ))}
          </div>
        </section>
      )}
      {props.routines.length > 0 && (
        <section>
          <h2>По расписанию</h2>
          {props.routines.map((r) => (
            <div class="card row between">
              <span>
                {r.title} <span class="muted">({r.cron}{r.active ? '' : ', выключена'})</span>
              </span>
              {r.active && (
                <form method="post" action={`/routines/${r.id}/off`}>
                  <button class="link">Выключить</button>
                </form>
              )}
            </div>
          ))}
        </section>
      )}
      <details>
        <summary>Ход работы</summary>
        <section class="messages">
          {visible.map((m) => (
            <div class={`bubble ${m.message.role}`}>{textOf(m.message)}</div>
          ))}
        </section>
      </details>
      <form method="post" action={`/tasks/${task.id}/message`} class="card">
        <textarea name="text" rows={2} placeholder="Ответ или указание исполнителю" required></textarea>
        <div class="row end">
          <button class="primary">Отправить исполнителю</button>
        </div>
      </form>
      <div class="row">
        {task.state !== 'done' && (
          <form method="post" action={`/tasks/${task.id}`}>
            <input type="hidden" name="state" value="done" />
            <input type="hidden" name="back" value={back} />
            <button>Отметить готовой</button>
          </form>
        )}
        {task.state === 'working' && (
          <form method="post" action={`/tasks/${task.id}`}>
            <input type="hidden" name="state" value="stopped" />
            <input type="hidden" name="back" value={back} />
            <button>Остановить</button>
          </form>
        )}
        {(task.state === 'stopped' || task.state === 'done') && (
          <form method="post" action={`/tasks/${task.id}`}>
            <input type="hidden" name="state" value="working" />
            <input type="hidden" name="back" value={back} />
            <button>Продолжить</button>
          </form>
        )}
      </div>
    </Layout>
  );
}
