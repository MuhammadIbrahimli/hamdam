import { and, desc, eq } from 'drizzle-orm';
import { config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import type { User } from '../db/schema.ts';
import { mainConversation } from '../chat/store.ts';
import { runTurn, TurnDeferred } from '../chat/turn.ts';
import { notify } from '../notify.ts';
import { overDailyLimit } from '../usage.ts';
import { inQuietHours, ownerClock } from './time.ts';
import { warnHaikuBudget } from './haikuBrief.ts';

export const CHECK_IN_PREFIX = '[Плановая проверка]';
export const NOTHING = 'NOTHING';

export type CheckInKind = 'brief' | 'check_in';

const prompts: Record<CheckInKind, string> = {
  brief: `${CHECK_IN_PREFIX} Утренний бриф. Посмотри открытые задачи и память. Напиши владельцу коротко: что ждёт его сегодня и что ты сделаешь сам. Если сказать нечего, ответь одним словом ${NOTHING}.`,
  check_in: `${CHECK_IN_PREFIX} Проверка в течение дня. Продвинь задачи, которые можешь сделать сам. Пиши владельцу, только если что-то ждёт его решения или есть новость, которая меняет его планы. Иначе ответь одним словом ${NOTHING}.`,
};

/**
 * Runs a brief or a check-in once per slot. Skips quiet hours, and records
 * the slot first. Only a proven preflight rejection releases the claim.
 */
export async function runCheckIn(user: User, kind: CheckInKind, slot: string, now = new Date()) {
  if (kind === 'check_in' && inQuietHours(now)) return { skipped: 'quiet' as const };
  if (overDailyLimit(user, now)) {
    if ((user.dailyLimitUsd ?? 0) > 0) await warnHaikuBudget(user, now);
    return { skipped: 'limit' as const };
  }

  const claimed = db()
    .insert(schema.schedulerRuns)
    .values({ userId: user.id, kind, slot })
    .onConflictDoNothing()
    .returning()
    .get();
  if (!claimed) return { skipped: 'done' as const };

  let text = '';
  try {
    for await (const event of runTurn(user, { kind: 'text', text: prompts[kind], hidden: true }, { model: kind === 'check_in' ? 'fast' : 'main' })) {
      if (event.type === 'done') text = event.text.trim();
    }
  } catch (error) {
    if (!(error instanceof TurnDeferred)) throw error;
    db().delete(schema.schedulerRuns).where(eq(schema.schedulerRuns.id, claimed.id)).run();
    return { skipped: error.reason };
  }

  if (text && text !== NOTHING) {
    revealLastReply(user.id);
    await notify(user, { title: config.HAMDAM_NAME, body: text.slice(0, 180), url: '/' });
    return { posted: text };
  }
  return { posted: null };
}

/** A check-in's reply is shown only when it has something to say. */
function revealLastReply(userId: number): void {
  const conversationId = mainConversation(userId);
  const last = db()
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.role, 'assistant')))
    .orderBy(desc(schema.messages.id))
    .get();
  if (last) db().update(schema.messages).set({ hidden: false }).where(eq(schema.messages.id, last.id)).run();
}

/** Which slot, if any, is due at this minute in the owner's time zone. */
export function dueSlot(now = new Date()): { kind: CheckInKind; slot: string } | undefined {
  const { hour, minute, date } = ownerClock(now);
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  if (hhmm === config.HAMDAM_MORNING_BRIEF_AT) return { kind: 'brief', slot: `${date} ${hhmm}` };
  if (config.HAMDAM_CHECK_INS_AT.includes(hhmm)) return { kind: 'check_in', slot: `${date} ${hhmm}` };
  return undefined;
}

/** After the laptop was off: today's missed brief, if it is still before noon. */
export function missedBrief(now = new Date()): { kind: CheckInKind; slot: string } | undefined {
  const { hour, minute, date } = ownerClock(now);
  const current = hour * 60 + minute;
  const [h, m] = config.HAMDAM_MORNING_BRIEF_AT.split(':').map(Number);
  if (current > h * 60 + m && hour < 12) return { kind: 'brief', slot: `${date} ${config.HAMDAM_MORNING_BRIEF_AT}` };
  return undefined;
}

export const CHECK_IN_RETRY_MINUTES = 10;

/** Retry unclaimed recent check-ins and today's missed brief; each successful
 * claim still uses its original slot ID. Don't backfill old days or hours. */
export function scheduledSlots(now = new Date()): { kind: CheckInKind; slot: string }[] {
  const today = ownerClock(now).date;
  const slots: { kind: CheckInKind; slot: string }[] = [];
  const exact = dueSlot(now);
  if (exact) slots.push(exact);
  const brief = missedBrief(now);
  if (brief) slots.push(brief);
  for (let back = 1; back < CHECK_IN_RETRY_MINUTES; back++) {
    const wait = dueSlot(new Date(now.getTime() - back * 60_000));
    if (wait?.kind === 'check_in' && wait.slot.startsWith(today) && !slots.some((x) => x.slot === wait.slot)) {
      slots.push(wait);
    }
  }
  return slots;
}
