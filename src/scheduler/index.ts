import { Cron } from 'croner';
import { config } from '../config.ts';
import { pollHaikuBriefs, submitHaikuBrief } from './haikuBrief.ts';
import { db, schema } from '../db/index.ts';
import { runCheckIn, scheduledSlots } from './checkIn.ts';
import { runDueRoutines } from './routines.ts';

/** Check current/retry slots every minute and catch up on startup. */
export function startScheduler(): Cron {
  let checking = false;
  const tick = async (now: Date) => {
    if (checking) return;
    checking = true;
    try {
      if (now.getUTCMinutes() % 5 === 0) await pollHaikuBriefs(now);
      const slots = scheduledSlots(now);
      if (!slots.length) return;
      for (const user of db().select().from(schema.users).all()) {
        for (const due of slots) {
          try {
            if (due.kind === 'brief' && config.HAMDAM_BATCH_MORNING_BRIEF === '1')
              await submitHaikuBrief(user, due.slot, now);
            else await runCheckIn(user, due.kind, due.slot, now);
          } catch (error) {
            console.error(`[scheduler] ${due.kind} for user ${user.id} failed`, error);
          }
        }
      }
    } finally {
      checking = false;
    }
  };

  void tick(new Date());
  return new Cron('* * * * *', { protect: true }, async () => {
    const now = new Date();
    runDueRoutines(now);
    await tick(now);
  });
}
