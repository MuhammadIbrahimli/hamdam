import { and, asc, eq, lte } from 'drizzle-orm';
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
  const seen = new Set<number>();
  return db()
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.status, 'queued'), lte(schema.jobs.runAfter, now)))
    .orderBy(asc(schema.jobs.runAfter), asc(schema.jobs.id))
    .all()
    .filter((job) => {
      if (running.has(job.taskId) || seen.has(job.taskId)) return false;
      seen.add(job.taskId);
      return true;
    })
    .slice(0, limit);
}

/** Marks a queued job as running; false if another loop took it first. */
export function claim(job: Job): boolean {
  const result = db()
    .update(schema.jobs)
    .set({ status: 'running' })
    .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.status, 'queued')))
    .run();
  return result.changes === 1;
}

export function finish(job: Job, error?: string): void {
  db()
    .update(schema.jobs)
    .set({ status: error ? 'failed' : 'done', error: error ?? null })
    .where(eq(schema.jobs.id, job.id))
    .run();
}

/** After a crash, jobs left "running" go back to the queue. */
export function requeueStale(): void {
  db().update(schema.jobs).set({ status: 'queued' }).where(eq(schema.jobs.status, 'running')).run();
}

/** Drops queued text runs of a task (approval decisions are kept). */
export function cancelQueued(taskId: number): void {
  for (const job of queuedFor(taskId)) {
    if (job.input.kind === 'text') finish(job, 'cancelled');
  }
}

export function queuedFor(taskId: number): Job[] {
  return db()
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.taskId, taskId), eq(schema.jobs.status, 'queued')))
    .orderBy(asc(schema.jobs.runAfter))
    .all();
}
