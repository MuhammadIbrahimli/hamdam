import { and, asc, eq, inArray, isNotNull, lte, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { declinePendingApprovals, markUncertainApproval } from '../chat/store.ts';
import { db, schema } from '../db/index.ts';
import type { Job, JobInput } from '../db/schema.ts';

/** Queues a run of a task's worker, now or later. */
export function enqueue(userId: number, taskId: number, input: JobInput, runAfter = new Date()): Job {
  return db().insert(schema.jobs).values({ userId, taskId, input, runAfter }).returning().get();
}

/** Due jobs, oldest first, at most one per task, skipping tasks that are running now. */
export function dueJobs(now = new Date(), limit = 10): Job[] {
  const running = new Set(
    db()
      .select({ taskId: schema.jobs.taskId })
      .from(schema.jobs)
      .where(eq(schema.jobs.status, 'running'))
      .all()
      .map((j) => j.taskId),
  );
  const held = new Set(db().select({ id: schema.tasks.id }).from(schema.tasks)
    .where(isNotNull(schema.tasks.browserOwnerToken)).all().map((task) => task.id));
  const seen = new Set<number>();
  return db()
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.status, 'queued'), lte(schema.jobs.runAfter, now)))
    .orderBy(asc(schema.jobs.runAfter), asc(schema.jobs.id))
    .all()
    .filter((job) => {
      if (held.has(job.taskId) || running.has(job.taskId) || seen.has(job.taskId)) return false;
      seen.add(job.taskId);
      return true;
    })
    .slice(0, limit);
}

/** Marks a queued job as running; false if another loop took it first. */
export function claim(job: Job): boolean {
  const competing = alias(schema.jobs, 'competing');
  const active = db().select({ id: competing.id }).from(competing)
    .where(and(eq(competing.taskId, schema.jobs.taskId), eq(competing.status, 'running')));
  const result = db()
    .update(schema.jobs)
    .set({ status: 'running' })
    .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.status, 'queued'), notExists(active)))
    .run();
  return result.changes === 1;
}

export function finish(job: Job, error?: string): void {
  db()
    .update(schema.jobs)
    .set({ status: error ? 'failed' : 'done', error: error ?? null })
    .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.status, 'running')))
    .run();
}

export const INTERRUPTED = 'Hamdam перезапустился. Результат прерванного шага неизвестен. Проверь, успел ли он выполниться, прежде чем продолжать.';

/** Run once at startup, on the only Hamdam server using this database. A
 * running job might already have made an external change. Never replay it. */
export function recoverInterruptedJobs(): number {
  return db().transaction((tx) => {
    const interrupted = tx.select().from(schema.jobs).where(eq(schema.jobs.status, 'running')).all();
    for (const job of interrupted) {
      const conversation = tx.select({ id: schema.conversations.id }).from(schema.conversations)
        .where(and(eq(schema.conversations.userId, job.userId), eq(schema.conversations.taskId, job.taskId))).get();
      if (conversation) {
        if (job.input.kind === 'approval') markUncertainApproval(conversation.id, job.input.approvalId, INTERRUPTED);
        declinePendingApprovals(conversation.id, INTERRUPTED);
      }
      tx.update(schema.tasks).set({ state: 'stopped', question: INTERRUPTED, browserOwnerToken: null })
        .where(and(eq(schema.tasks.id, job.taskId), eq(schema.tasks.userId, job.userId),
          inArray(schema.tasks.state, ['working', 'needs_you']))).run();
      tx.update(schema.jobs).set({ status: 'failed', error: 'cancelled after interruption' })
        .where(and(eq(schema.jobs.taskId, job.taskId), eq(schema.jobs.status, 'queued'))).run();
      tx.update(schema.jobs).set({ status: 'failed', error: 'interrupted; outcome unknown' })
        .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.status, 'running'))).run();
    }
    return interrupted.length;
  }, { behavior: 'immediate' });
}

/** Don't execute queued work or old owner decisions after the task is closed. */
export function cancelQueued(taskId: number): void {
  db().update(schema.jobs).set({ status: 'failed', error: 'cancelled' })
    .where(and(eq(schema.jobs.taskId, taskId), eq(schema.jobs.status, 'queued'))).run();
}

export function queuedFor(taskId: number): Job[] {
  return db()
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.taskId, taskId), eq(schema.jobs.status, 'queued')))
    .orderBy(asc(schema.jobs.runAfter))
    .all();
}
