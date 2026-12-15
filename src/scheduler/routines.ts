import { Cron } from 'croner';
import { eq } from 'drizzle-orm';
import { config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import { enqueue } from '../workers/jobs.ts';

/** Queues a run for every routine whose next time has come; ends watches past their end. */
export function runDueRoutines(now = new Date()): number {
  let queued = 0;
  for (const routine of db().select().from(schema.routines).where(eq(schema.routines.active, true)).all()) {
    if (routine.endsAt && routine.endsAt <= now) {
      db().update(schema.routines).set({ active: false }).where(eq(schema.routines.id, routine.id)).run();
      continue;
    }
    const since = routine.lastRunAt ?? routine.createdAt;
    const next = new Cron(routine.cron, { timezone: config.HAMDAM_TIMEZONE, paused: true }).nextRun(since);
    if (!next || next > now) continue;

    db().update(schema.routines).set({ lastRunAt: now }).where(eq(schema.routines.id, routine.id)).run();
    enqueue(routine.userId, routine.taskId, { kind: 'text', text: `[Рутина «${routine.title}»] ${routine.prompt}` }, now);
    queued++;
  }
  return queued;
}
