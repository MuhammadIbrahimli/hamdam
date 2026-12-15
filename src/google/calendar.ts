import { config } from '../config.ts';
import { http } from '../http.ts';
import { fromOwnerLocal, toOwnerLocal } from '../scheduler/time.ts';
import { accessToken } from './oauth.ts';

const API = 'https://www.googleapis.com/calendar/v3';

async function call<T>(userId: number, path: string, init: RequestInit = {}): Promise<T> {
  const response = await http(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${await accessToken(userId)}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  if (response.status === 204) return {} as T;
  const data = (await response.json().catch(() => ({}))) as any;
  if (!response.ok) throw new Error(`Календарь: ${data?.error?.message ?? response.status}`);
  return data as T;
}

type When = { dateTime?: string; date?: string };
type GEvent = {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  start: When;
  end: When;
  status?: string;
  organizer?: { email?: string; self?: boolean };
  creator?: { email?: string };
  attendees?: { email: string; responseStatus?: string; self?: boolean }[];
  htmlLink?: string;
};

export type CalendarEvent = {
  id: string;
  calendarId: string;
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  notes: string;
  organizer: string;
  ownedByOwner: boolean;
  attendees: { email: string; response: string; self: boolean }[];
};

/** Times always come back on the owner's clock, whatever zone the organizer used. */
const local = (when: When) => (when.dateTime ? toOwnerLocal(new Date(when.dateTime)) : (when.date ?? ''));

function toEvent(event: GEvent, calendarId: string, calendar: string): CalendarEvent {
  return {
    id: event.id,
    calendarId,
    calendar,
    title: event.summary ?? '(без названия)',
    start: local(event.start),
    end: local(event.end),
    allDay: !event.start.dateTime,
    location: event.location ?? '',
    notes: (event.description ?? '').slice(0, 2000),
    organizer: event.organizer?.email ?? '',
    ownedByOwner: event.organizer?.self ?? false,
    attendees: (event.attendees ?? []).map((a) => ({ email: a.email, response: a.responseStatus ?? '', self: a.self ?? false })),
  };
}

export async function listCalendars(userId: number): Promise<{ id: string; name: string; primary: boolean; writable: boolean }[]> {
  const data = await call<{ items?: { id: string; summary?: string; primary?: boolean; accessRole?: string }[] }>(
    userId,
    '/users/me/calendarList?minAccessRole=reader',
  );
  return (data.items ?? []).map((c) => ({
    id: c.id,
    name: c.summary ?? c.id,
    primary: c.primary ?? false,
    writable: c.accessRole === 'owner' || c.accessRole === 'writer',
  }));
}

/** Events between two owner-local times, from every calendar the owner can see. */
export async function listEvents(userId: number, from: string, to: string, query?: string): Promise<CalendarEvent[]> {
  const params = new URLSearchParams({
    timeMin: fromOwnerLocal(from).toISOString(),
    timeMax: fromOwnerLocal(to).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '100',
    timeZone: config.HAMDAM_TIMEZONE,
  });
  if (query) params.set('q', query);
  const calendars = await listCalendars(userId);
  const lists = await Promise.all(
    calendars.map(async (cal) => {
      const data = await call<{ items?: GEvent[] }>(userId, `/calendars/${encodeURIComponent(cal.id)}/events?${params}`);
      return (data.items ?? []).filter((e) => e.status !== 'cancelled').map((e) => toEvent(e, cal.id, cal.name));
    }),
  );
  return lists.flat().sort((a, b) => a.start.localeCompare(b.start));
}

/** Busy times of the owner and of the given people, on the owner's clock. */
export async function freeBusy(userId: number, emails: string[], from: string, to: string) {
  const data = await call<{ calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }> }>(userId, '/freeBusy', {
    method: 'POST',
    body: JSON.stringify({
      timeMin: fromOwnerLocal(from).toISOString(),
      timeMax: fromOwnerLocal(to).toISOString(),
      timeZone: config.HAMDAM_TIMEZONE,
      items: [{ id: 'primary' }, ...emails.map((id) => ({ id }))],
    }),
  });
  return Object.entries(data.calendars ?? {}).map(([id, value]) => ({
    who: id === 'primary' ? 'владелец' : id,
    known: !value.errors?.length,
    busy: (value.busy ?? []).map((b) => `${toOwnerLocal(new Date(b.start))} – ${toOwnerLocal(new Date(b.end))}`),
  }));
}

export type NewEvent = { title: string; start: string; end: string; location?: string; notes?: string; attendees?: string[]; allDay?: boolean };

function body(event: Partial<NewEvent>) {
  const when = (value: string) => (event.allDay ? { date: value.slice(0, 10) } : { dateTime: `${value}:00`, timeZone: config.HAMDAM_TIMEZONE });
  return {
    ...(event.title !== undefined && { summary: event.title }),
    ...(event.start !== undefined && { start: when(event.start) }),
    ...(event.end !== undefined && { end: when(event.end) }),
    ...(event.location !== undefined && { location: event.location }),
    ...(event.notes !== undefined && { description: event.notes }),
    ...(event.attendees !== undefined && { attendees: event.attendees.map((email) => ({ email })) }),
  };
}

const sendUpdates = (attendees?: string[]) => (attendees?.length ? 'all' : 'none');

export async function createEvent(userId: number, event: NewEvent, calendarId = 'primary'): Promise<CalendarEvent> {
  fromOwnerLocal(event.start);
  fromOwnerLocal(event.end);
  const created = await call<GEvent>(userId, `/calendars/${encodeURIComponent(calendarId)}/events?sendUpdates=${sendUpdates(event.attendees)}`, {
    method: 'POST',
    body: JSON.stringify(body(event)),
  });
  return toEvent(created, calendarId, calendarId);
}

export async function getEvent(userId: number, calendarId: string, id: string): Promise<CalendarEvent> {
  const event = await call<GEvent>(userId, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}?timeZone=${config.HAMDAM_TIMEZONE}`);
  return toEvent(event, calendarId, calendarId);
}

export async function updateEvent(userId: number, calendarId: string, id: string, change: Partial<NewEvent>, notify: boolean): Promise<CalendarEvent> {
  const updated = await call<GEvent>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}?sendUpdates=${notify ? 'all' : 'none'}`,
    { method: 'PATCH', body: JSON.stringify(body(change)) },
  );
  return toEvent(updated, calendarId, calendarId);
}

export async function deleteEvent(userId: number, calendarId: string, id: string, notify: boolean): Promise<void> {
  await call(userId, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}?sendUpdates=${notify ? 'all' : 'none'}`, {
    method: 'DELETE',
  });
}
