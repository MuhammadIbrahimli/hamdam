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
