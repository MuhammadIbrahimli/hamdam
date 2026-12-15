import { Cron } from 'croner';
import { db, schema } from '../db/index.ts';
import { dueSlot, missedBrief, runCheckIn } from './checkIn.ts';
import { runDueRoutines } from './routines.ts';

/** Checks every minute whether a brief or check-in is due, for every user. */
export function startScheduler(): Cron {
  const tick = async (slotFor: typeof dueSlot) => {
    const due = slotFor(new Date());
    if (!due) return;
    for (const user of db().select().from(schema.users).all()) {
      try {
        await runCheckIn(user, due.kind, due.slot);
      } catch (error) {
        console.error(`[scheduler] ${due.kind} for user ${user.id} failed`, error);
      }
    }
  };

  void tick(missedBrief);
  return new Cron('* * * * *', { protect: true }, async () => {
    runDueRoutines(new Date());
    await tick(dueSlot);
  });
}
