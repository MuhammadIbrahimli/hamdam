import { and, eq } from 'drizzle-orm';
import { appendMessages, homeConversation, taskConversation } from './chat/store.ts';
import { config } from './config.ts';
import { db, schema } from './db/index.ts';
import type { Task, TaskState, User } from './db/schema.ts';
import { notify } from './notify.ts';
import { parseSteps } from './ai/tools/tasks.ts';
import { cancelQueued, enqueue } from './workers/jobs.ts';

export const MAX_DEPTH = 2;
export const MAX_OPEN_SUBTASKS = 5;

export function findTask(userId: number, taskId: number): Task | undefined {
  return db()
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.userId, userId)))
    .get();
}

export function depthOf(task: Task | undefined): number {
  let depth = 0;
  let current = task;
  while (current?.parentId) {
    depth++;
    current = findTask(current.userId, current.parentId);
  }
  return depth;
}

/**
 * Creates a task and hands it to a background worker. The brief is the
 * worker's first message; the worker starts on the next loop tick.
 */
export function startTask(
  user: User,
  input: { title: string; brief: string; steps?: string; parentId?: number; channelId?: number | null },
): Task {
  const parent = input.parentId ? findTask(user.id, input.parentId) : undefined;
  const task = db()
    .insert(schema.tasks)
    .values({
      userId: user.id,
      parentId: input.parentId,
      channelId: input.channelId ?? parent?.channelId ?? null,
      title: input.title,
      brief: input.brief,
      steps: parseSteps(input.steps),
    })
    .returning()
    .get();
  const conversationId = taskConversation(user.id, task.id);
  appendMessages(conversationId, [{ role: 'user', content: `Бриф задачи «${task.title}»:\n${input.brief}` }]);
  enqueue(user.id, task.id, { kind: 'text', text: 'Начни работу по брифу.' });
  return task;
}

/** A message for a task's worker, from the owner or the coordinator. Wakes the worker. */
export function messageTask(user: User, task: Task, text: string, from: 'owner' | 'coordinator'): void {
  const conversationId = taskConversation(user.id, task.id);
  const content = from === 'owner' ? text : `[Сообщение от координатора] ${text}`;
  appendMessages(conversationId, [{ role: 'user', content }], from === 'coordinator');
  if (task.state !== 'working') setTaskState(task, 'working', null);
  enqueue(user.id, task.id, { kind: 'text', text: 'Прочитай новое сообщение выше и продолжай.' });
}

export function setTaskState(task: Task, state: TaskState, question: string | null): void {
  db().update(schema.tasks).set({ state, question }).where(eq(schema.tasks.id, task.id)).run();
  if (state === 'done' || state === 'stopped') cancelQueued(task.id);
}

/**
 * The worker's report: saved on the task, posted to the main chat under the
 * task's title, and pushed to the owner's phone.
 */
export async function postReport(
  user: User,
  task: Task,
  report: { text: string; state: TaskState; question?: string | null },
): Promise<void> {
  db()
    .update(schema.tasks)
    .set({
      report: report.text,
      state: report.state,
      question: report.state === 'needs_you' ? (report.question ?? report.text.slice(0, 200)) : null,
    })
    .where(eq(schema.tasks.id, task.id))
    .run();
  if (report.state === 'done') cancelQueued(task.id);

  appendMessages(homeConversation(user.id, task.channelId), [
    { role: 'assistant', content: [{ type: 'text', text: `«${task.title}»: ${report.text}` }] },
  ]);
  await notify(user, { title: task.title, body: report.text.slice(0, 180), url: task.channelId ? `/channels/${task.channelId}` : `/tasks/${task.id}` });
}

/** Counts a worker run against the task's daily budget. False when the budget is spent. */
export function takeRun(task: Task, day: string): boolean {
  const runs = task.runsDay === day ? task.runsToday : 0;
  if (runs >= config.HAMDAM_TASK_RUNS_PER_DAY) return false;
  db()
    .update(schema.tasks)
    .set({ runsToday: runs + 1, runsDay: day })
    .where(eq(schema.tasks.id, task.id))
    .run();
  return true;
}
