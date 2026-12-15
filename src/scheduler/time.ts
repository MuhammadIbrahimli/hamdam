import { config } from '../config.ts';

/** Hour and minute "now" in the owner's time zone. */
export function ownerClock(at: Date = new Date(), timeZone = config.HAMDAM_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    date: `${get('year')}-${get('month')}-${get('day')}`,
  };
}

/** True during quiet hours, which may wrap past midnight (22 → 9). */
export function inQuietHours(
  at: Date = new Date(),
  start = config.HAMDAM_QUIET_START,
  end = config.HAMDAM_QUIET_END,
): boolean {
  const { hour } = ownerClock(at);
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function formatOwnerTime(at: Date = new Date()): string {
  return new Intl.DateTimeFormat(config.HAMDAM_LOCALE, {
    timeZone: config.HAMDAM_TIMEZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
}

/** "2026-12-16T15:00" read as the owner's wall clock, turned into an instant. */
export function fromOwnerLocal(local: string, timeZone = config.HAMDAM_TIMEZONE): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(local);
  if (!match) throw new Error(`Время «${local}» не в формате ГГГГ-ММ-ДДTЧЧ:ММ.`);
  const [, y, mo, d, h = '00', mi = '00'] = match;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi));
  // Guess the offset at that moment, then correct once for a DST change in between.
  let at = wall - offsetMinutes(new Date(wall), timeZone) * 60_000;
  at = wall - offsetMinutes(new Date(at), timeZone) * 60_000;
  return new Date(at);
}

/** Minutes the zone is ahead of UTC at that instant (Baku: 240). */
export function offsetMinutes(at: Date, timeZone = config.HAMDAM_TIMEZONE): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/** An instant as the owner's wall clock: "2026-12-16 15:00". */
export function toOwnerLocal(at: Date, timeZone = config.HAMDAM_TIMEZONE): string {
  const { date, hour, minute } = ownerClock(at, timeZone);
  return `${date} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
