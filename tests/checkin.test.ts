import { describe, expect, it } from 'vitest';
import { currentConversation, storedMessages } from '../src/chat/store.ts';
import { registerNotifier, type Notification } from '../src/notify.ts';
import { dueSlot, NOTHING, runCheckIn } from '../src/scheduler/checkIn.ts';
import { client, makeUser, scriptModel } from './helpers.ts';

const notified: Notification[] = [];
registerNotifier(async (_user, n) => void notified.push(n));

describe('check-ins', () => {
  it('stays silent when there is nothing to say', async () => {
    const user = await makeUser();
    scriptModel([{ text: NOTHING }]);
    const result = await runCheckIn(user, 'check_in', '2026-12-15 13:00', new Date('2026-12-15T09:00:00Z'));
    expect(result).toEqual({ posted: null });
    expect(storedMessages(currentConversation(user.id)).every((m) => m.hidden)).toBe(true);
    expect(await (await client(user).get('/')).text()).not.toContain(NOTHING);
  });

  it('shows the reply and sends a notification when something needs the owner', async () => {
    const user = await makeUser();
    notified.length = 0;
    scriptModel([{ text: 'Али ответил про встречу.' }]);
    await runCheckIn(user, 'check_in', '2026-12-15 13:00', new Date('2026-12-15T09:00:00Z'));
    const page = await (await client(user).get('/')).text();
    expect(page).toContain('Али ответил про встречу.');
    expect(page).not.toContain('Плановая проверка');
    expect(notified[0].body).toBe('Али ответил про встречу.');
  });

  it('runs each slot once and skips quiet hours', async () => {
    const user = await makeUser();
    const script = scriptModel([{ text: NOTHING }]);
    const noon = new Date('2026-12-15T09:00:00Z');
    await runCheckIn(user, 'check_in', 'slot', noon);
    expect(await runCheckIn(user, 'check_in', 'slot', noon)).toEqual({ skipped: 'done' });
    expect(await runCheckIn(user, 'check_in', 'night', new Date('2026-12-15T20:00:00Z'))).toEqual({ skipped: 'quiet' });
    expect(script.calls()).toBe(1);
  });

  it('finds the due slot in the owner time zone', () => {
    expect(dueSlot(new Date('2026-12-15T05:00:00Z'))).toEqual({ kind: 'brief', slot: '2026-12-15 09:00' });
    expect(dueSlot(new Date('2026-12-15T09:00:00Z'))).toEqual({ kind: 'check_in', slot: '2026-12-15 13:00' });
    expect(dueSlot(new Date('2026-12-15T09:01:00Z'))).toBeUndefined();
  });
});
