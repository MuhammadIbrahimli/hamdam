import { eq } from 'drizzle-orm';
import { markUncertainApproval, taskConversation } from '../chat/store.ts';
import { runTurn } from '../chat/turn.ts';
import { config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import type { Job } from '../db/schema.ts';
import { notify } from '../notify.ts';
import { ownerClock } from '../scheduler/time.ts';
import { findTask, postReport, setTaskState, takeRun } from '../tasks.ts';
import { claim, dueJobs, enqueue, finish, recoverInterruptedJobs } from './jobs.ts';
import { overDailyLimit } from '../usage.ts';
import { beginWorkerRun, WorkerDeadline } from './cancellation.ts';

const CONTINUE = 'Продолжай с того места, где остановился.';

/**
 * Runs one job: one turn of a task's worker. Afterwards it decides what the
 * task needs next: wait for the owner's button, continue, or nothing.
 */
export async function runJob(job: Job): Promise<void> {
  const user = db().select().from(schema.users).where(eq(schema.users.id, job.userId)).get();
  const task = user && findTask(user.id, job.taskId);
  if (!user || !task) return finish(job, 'missing');

  if (task.state === 'done' || task.state === 'stopped') {
    return finish(job, 'task closed');
  }

  if (overDailyLimit(user)) {
    setTaskState(task, 'stopped', `Дневной лимит расходов $${user.dailyLimitUsd} исчерпан. Нажми «Продолжить» завтра или подними лимит на странице «Расходы».`);
    await notify(user, { title: task.title, body: 'Задача ждёт: дневной лимит расходов исчерпан.', url: '/usage' });
    return finish(job, 'spend limit');
  }

  if (!takeRun(task, ownerClock().date)) {
    setTaskState(task, 'stopped', 'Исполнитель сделал дневной лимит запусков. Продолжить завтра или сейчас?');
    await notify(user, { title: task.title, body: 'Задача остановлена: дневной лимит запусков исчерпан.', url: `/tasks/${task.id}` });
    return finish(job, 'budget');
  }

  if (task.state !== 'working') setTaskState(task, 'working', null);
  const reportsBefore = task.report;

  let done: { text: string; stepLimited: boolean; approvals: number } | undefined;
  let failure: string | undefined;
  const fresh = findTask(user.id, task.id)!;
  const conversationId = taskConversation(user.id, task.id);
  const timeoutMessage = 'Время фонового запуска истекло. Проверь результат уже отправленного внешнего действия перед повтором.';
  const run = beginWorkerRun(task.id, config.HAMDAM_WORKER_TIMEOUT_MS, () => {
    try {
      const current = findTask(user.id, task.id);
      if (current && !current.browserOwnerToken && (current.state === 'working' || current.state === 'needs_you')) {
        setTaskState(current, 'stopped', timeoutMessage);
      }
    } catch (error) {
      // The abort remains in force even when the database is temporarily busy.
      console.error(`[worker] Could not record deadline for job ${job.id}`, error);
    }
  });
  try {
    try {
      for await (const event of runTurn(user, job.input, {
        conversationId,
        signal: run.signal,
        role: 'worker',
        task: fresh,
      })) {
        if (event.type === 'done') done = event;
        if (event.type === 'error') failure = event.message;
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }

    run.stopClock();
    if (run.signal.aborted) {
      const timedOut = run.signal.reason instanceof WorkerDeadline;
      if (job.input.kind === 'approval') {
        const reason = timedOut ? timeoutMessage : 'Задачу остановили. Проверь результат действия перед повтором.';
        markUncertainApproval(conversationId, job.input.approvalId, reason);
      }
      return finish(job, timedOut ? 'deadline exceeded; outcome unknown' : 'stopped by owner');
    }

    const after = findTask(user.id, task.id)!;
    if (after.browserOwnerToken) return finish(job, failure);
    if (done?.approvals) {
      setTaskState(after, 'needs_you', 'Ждёт твою кнопку подтверждения.');
      await notify(user, { title: after.title, body: 'Нужна твоя кнопка, чтобы продолжить.', url: `/tasks/${after.id}` });
    } else if (failure && !done?.text) {
      setTaskState(after, 'stopped', `Ошибка: ${failure.slice(0, 200)}`);
    } else if (after.state === 'working' && done?.stepLimited) {
      enqueue(user.id, after.id, { kind: 'text', text: CONTINUE });
    } else if (after.state === 'working' && after.report === reportsBefore && !hasQueued(after.id)) {
      // The worker stopped without a report: pass its last words on, so nothing gets lost.
      await postReport(user, after, {
        text: done?.text?.trim() || 'Исполнитель остановился без отчёта.',
        state: 'needs_you',
      });
    }
    finish(job, failure);
  } finally {
    run.release();
  }
}

function hasQueued(taskId: number): boolean {
  return db()
    .select()
    .from(schema.jobs)
    .where(eq(schema.jobs.taskId, taskId))
    .all()
    .some((j) => j.status === 'queued');
}

let active = 0;

/** Starts due jobs up to the worker limit. */
export async function tick(now = new Date(), wait = true): Promise<number> {
  let started = 0;
  const running: Promise<void>[] = [];
  for (const job of dueJobs(now)) {
    if (active >= config.HAMDAM_WORKERS) break;
    if (!claim(job)) continue;
    active++;
    started++;
    running.push(
      runJob(job)
        .catch((error) => finish(job, String(error)))
        .finally(() => void active--),
    );
  }
  if (wait) await Promise.all(running);
  return started;
}

/** Runs jobs until nothing more is due. Tests and the CLI use this. */
export async function drain(now = () => new Date(), maxRounds = 50): Promise<void> {
  for (let i = 0; i < maxRounds; i++) {
    if ((await tick(now())) === 0) return;
  }
}

export function startWorkers(): NodeJS.Timeout {
  recoverInterruptedJobs();
  return setInterval(() => void tick(new Date(), false), 2000);
}
