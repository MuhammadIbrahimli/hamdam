import { Cron } from 'croner';
import { and, eq } from 'drizzle-orm';
import { pendingApprovals } from '../chat/store.ts';
import { config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import { enqueue } from '../workers/jobs.ts';

/** Queues a run for every due routine, committing the schedule and job together. */
export function runDueRoutines(now = new Date()): number {
  let queued = 0;
  const candidates = db().select({ id: schema.routines.id }).from(schema.routines).where(eq(schema.routines.active, true)).all();
  for (const { id } of candidates) {
    const scheduled = db().transaction((tx) => {
      const routine = tx.select().from(schema.routines)
        .where(and(eq(schema.routines.id, id), eq(schema.routines.active, true))).get();
      if (!routine) return false;
      if (routine.endsAt && routine.endsAt <= now) {
        tx.update(schema.routines).set({ active: false }).where(eq(schema.routines.id, id)).run();
        return false;
      }
      const since = routine.lastRunAt ?? routine.createdAt;
      const next = new Cron(routine.cron, { timezone: config.HAMDAM_TIMEZONE, paused: true }).nextRun(since);
      if (!next || next > now) return false;
      const task = tx.select().from(schema.tasks)
        .where(and(eq(schema.tasks.id, routine.taskId), eq(schema.tasks.userId, routine.userId))).get();
      if (!task || task.browserOwnerToken || task.state !== 'working') return false;
      const conversation = tx.select({ id: schema.conversations.id }).from(schema.conversations)
        .where(and(eq(schema.conversations.userId, task.userId), eq(schema.conversations.taskId, task.id))).get();
      if (conversation && pendingApprovals(conversation.id).length) return false;

      enqueue(routine.userId, task.id, { kind: 'text', text: `[Рутина «${routine.title}»] ${routine.prompt}` }, now);
      tx.update(schema.routines).set({ lastRunAt: now }).where(eq(schema.routines.id, id)).run();
      return true;
    }, { behavior: 'immediate' });
    if (scheduled) queued++;
  }
  return queued;
}
