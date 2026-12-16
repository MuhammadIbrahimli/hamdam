import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { declinePendingApprovals, taskConversation } from '../chat/store.ts';
import { db, schema } from '../db/index.ts';
import type { Task, User } from '../db/schema.ts';
import { findTask, messageTask } from '../tasks.ts';
import { forgetSnapshot, tabKey } from './index.ts';

const busy = new Set<string>();
export const BROWSER_BUSY = 'Другая операция в браузере ещё выполняется. Попробуй снова.';
export const BROWSER_MANUAL = 'Вкладка у владельца. Дождись, когда он вернёт управление.';

const activeTask = (task: Task | undefined): task is Task => !!task && task.state !== 'done' && task.state !== 'stopped';

/** The lock covers the whole browser operation, not just the first call to the driver. */
export function lockBrowser(userId: number, taskId: number): (() => void) | undefined {
  const key = tabKey(userId, `task-${taskId}`);
  if (busy.has(key)) return undefined;
  busy.add(key);
  return () => void busy.delete(key);
}

export async function workerBrowser<T>(userId: number, taskId: number, operation: () => Promise<T>): Promise<T | string> {
  const release = lockBrowser(userId, taskId);
  if (!release) return BROWSER_BUSY;
  try {
    const task = findTask(userId, taskId);
    if (!activeTask(task)) return 'Задача закрыта. Сессия браузера не открыта.';
    if (task.browserOwnerToken) return BROWSER_MANUAL;
    return await operation();
  } finally { release(); }
}

function runningJob(taskId: number): boolean {
  return !!db().select({ id: schema.jobs.id }).from(schema.jobs)
    .where(and(eq(schema.jobs.taskId, taskId), eq(schema.jobs.status, 'running'))).get();
}

/** Call with the browser lock. The browser token is an epoch, not a login. */
export function beginOwnerBrowser(userId: number, taskId: number, fromWorker: boolean): boolean {
  const task = findTask(userId, taskId);
  if (!activeTask(task) || (!fromWorker && runningJob(taskId))) return false;
  if (task.browserOwnerToken) return false;
  db().update(schema.tasks).set({ browserOwnerToken: randomUUID() })
    .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.userId, userId))).run();
  forgetSnapshot(userId, `task-${taskId}`);
  return true;
}

/** Call with the browser lock. Release + cancel stale decisions + queue resume atomically. */
export function finishOwnerBrowser(user: User, taskId: number, token: string): boolean {
  const returned = db().transaction(() => {
    const task = findTask(user.id, taskId);
    if (!activeTask(task) || !task.browserOwnerToken || task.browserOwnerToken !== token || runningJob(taskId)) return false;
    const reason = 'Владелец вернул управление браузером. Старое подтверждение отменено; запроси его заново после проверки.';
    declinePendingApprovals(taskConversation(user.id, taskId), reason);
    const queued = db().select().from(schema.jobs)
      .where(and(eq(schema.jobs.taskId, taskId), eq(schema.jobs.status, 'queued'))).all();
    for (const job of queued) {
      if (job.input.kind === 'approval') db().update(schema.jobs).set({ status: 'failed', error: reason })
        .where(eq(schema.jobs.id, job.id)).run();
    }
    db().update(schema.tasks).set({ browserOwnerToken: null, state: 'working', question: null })
      .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.userId, user.id))).run();
    messageTask(user, { ...task, state: 'working' }, 'Владелец вернул управление браузером. Заново проверь вкладку и запроси новое подтверждение перед любым прежним действием.', 'owner');
    return true;
  }, { behavior: 'immediate' });
  if (returned) forgetSnapshot(user.id, `task-${taskId}`);
  return returned;
}
