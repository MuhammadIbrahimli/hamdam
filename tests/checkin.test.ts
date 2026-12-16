import { describe, expect, it } from 'vitest';
import { mainConversation, storedMessages } from '../src/chat/store.ts';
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
    expect(storedMessages(mainConversation(user.id)).every((m) => m.hidden)).toBe(true);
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

describe('check-in safety on a shared conversation', () => {
  it('preserves a waiting owner approval and releases the slot without running the model', async () => {
    const { pendingApprovals } = await import('../src/chat/store.ts');
    const user = await makeUser();
    const script = scriptModel([
      { calls: [{ name: 'sendEmail', id: 'checkin-note', input: { to: 'fixture@example.test', subject: 'Fixture', body: 'Not sent' } }] },
      { text: NOTHING },
    ]);
    const { events, fakeMailer } = await import('./helpers.ts');
    const sent = fakeMailer();
    const app = client(user);
    await events(await app.postJson('/chat', { text: 'Fixture only' }));
    const convo = mainConversation(user.id);
    const approval = pendingApprovals(convo)[0];
    expect(approval).toBeDefined();
    const baseline = storedMessages(convo).length;
    const now = new Date('2026-12-15T09:00:00Z');
    expect(await runCheckIn(user, 'check_in', 'fixture-approval', now)).toEqual({ skipped: 'approval-pending' });
    expect(storedMessages(convo)).toHaveLength(baseline);
    expect(pendingApprovals(convo)).toEqual([approval]);
    expect(script.calls()).toBe(1);
    await events(await app.postJson(`/approvals/${approval.approvalId}`, { approved: false }));
    expect(sent).toHaveLength(0);
    expect(await runCheckIn(user, 'check_in', 'fixture-approval', now)).toEqual({ posted: null });
    expect(await runCheckIn(user, 'check_in', 'fixture-approval', now)).toEqual({ skipped: 'done' });
  });

  it('allows a busy slot to retry after the active turn releases its lock', async () => {
    const { runTurn } = await import('../src/chat/turn.ts');
    const user = await makeUser();
    const script = scriptModel([{ text: 'Visible owner reply' }, { text: NOTHING }]);
    const now = new Date('2026-12-15T09:00:00Z');
    const turn = runTurn(user, { kind: 'text', text: 'My task' });
    try {
      expect((await turn.next()).done).toBe(false);
      expect(await runCheckIn(user, 'check_in', 'fixture-busy', now)).toEqual({ skipped: 'busy' });
      expect(script.calls()).toBe(1);
    } finally {
      for await (const _event of turn) { /* let the owner turn finish */ }
    }
    expect(await runCheckIn(user, 'check_in', 'fixture-busy', now)).toEqual({ posted: null });
    expect(await runCheckIn(user, 'check_in', 'fixture-busy', now)).toEqual({ skipped: 'done' });
    expect(script.calls()).toBe(2);
  });

  it('does not re-run a claimed slot when the provider already attempted the turn', async () => {
    const { useModel } = await import('../src/ai/model.ts');
    const { MockLanguageModelV4 } = await import('ai/test');
    const user = await makeUser();
    let attempts = 0;
    useModel(() => new MockLanguageModelV4({ doStream: async () => {
      attempts++;
      throw Error('fixture provider interruption');
    } }));
    const now = new Date('2026-12-15T09:00:00Z');
    await runCheckIn(user, 'check_in', 'fixture-unknown', now);
    expect(await runCheckIn(user, 'check_in', 'fixture-unknown', now)).toEqual({ skipped: 'done' });
    expect(attempts).toBe(1);
  });

  it('retries the original slot within a bounded owner-time window', async () => {
    const { scheduledSlots } = await import('../src/scheduler/checkIn.ts');
    expect(scheduledSlots(new Date('2026-12-15T09:09:00Z'))).toContainEqual({ kind: 'check_in', slot: '2026-12-15 13:00' });
    expect(scheduledSlots(new Date('2026-12-15T09:10:00Z'))).toEqual([]);
    expect(scheduledSlots(new Date('2026-12-15T06:59:00Z'))).toContainEqual({ kind: 'brief', slot: '2026-12-15 09:00' });
    expect(scheduledSlots(new Date('2026-12-15T08:00:00Z'))).toEqual([]);
  });
});
