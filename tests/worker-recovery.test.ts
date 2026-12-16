import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { appendMessages, pendingApprovals, storedMessages, taskConversation } from '../src/chat/store.ts';
import { db, openDb, schema, useDb } from '../src/db/index.ts';
import { messageTask, startTask } from '../src/tasks.ts';
import { claim, enqueue, finish, recoverInterruptedJobs, INTERRUPTED, queuedFor } from '../src/workers/jobs.ts';
import { drain } from '../src/workers/runner.ts';
import { client, events, fakeMailer, makeUser, scriptModel } from './helpers.ts';

const sqlite = (database: ReturnType<typeof openDb>) => (database as ReturnType<typeof openDb> & { $client: { open: boolean; close(): void } }).$client;
const jobRow = (id: number) => db().select().from(schema.jobs).where(eq(schema.jobs.id, id)).get()!;
const taskRow = (id: number) => db().select().from(schema.tasks).where(eq(schema.tasks.id, id)).get()!;
const approval = (user: Awaited<ReturnType<typeof makeUser>>, taskId: number) =>
  pendingApprovals(taskConversation(user.id, taskId))[0].approvalId;
const mailCall = { calls: [{ name: 'sendEmail', id: 'mail', input: { to: 'test@example.test', subject: 'Fixture', body: 'Not sent' } }] };

it('does not replay a partly applied approval on SQLite reopen, but processes an unrelated queued task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hamdam-test-crash-'));
  const file = join(dir, 'state.sqlite');
  const previous = db();
  const first = openDb(file);
  let reopened: typeof first | undefined;
  try {
    useDb(first);
    const user = await makeUser();
    const sending = startTask(user, { title: 'Send', brief: 'Fixture only' });
    scriptModel([mailCall]);
    const sent = fakeMailer();
    await drain();
    const id = approval(user, sending.id);
    const app = client(user);
    expect((await events(await app.postJson(`/approvals/${id}`, { approved: true })))[0].type).toBe('queued');
    const job = queuedFor(sending.id)[0];
    expect(claim(job)).toBe(true);
    const conversation = taskConversation(user.id, sending.id);
    // Fixture snapshot: decision persisted but no receipt. In a real crash
    // the provider may already have acted. Do not issue a real request here.
    appendMessages(conversation, [{ role: 'tool', content: [{ type: 'tool-approval-response', approvalId: id, approved: true }] }]);
    const followup = enqueue(user.id, sending.id, { kind: 'text', text: 'repeat' });
    const unrelated = startTask(user, { title: 'Other', brief: 'Should still work' });
    sqlite(first).close();
    reopened = openDb(file);
    useDb(reopened);

    expect(recoverInterruptedJobs()).toBe(1);
    expect(recoverInterruptedJobs()).toBe(0);
    expect(jobRow(job.id)).toMatchObject({ status: 'failed', error: 'interrupted; outcome unknown' });
    expect(jobRow(followup.id).status).toBe('failed');
    expect(taskRow(sending.id)).toMatchObject({ state: 'stopped', question: INTERRUPTED });
    expect(JSON.stringify(storedMessages(conversation).at(-1)?.message)).toContain('error-text');
    expect((await app.postJson(`/approvals/${id}`, { approved: true })).status).toBe(404);
    messageTask(user, taskRow(sending.id), 'Try later', 'coordinator');
    expect(queuedFor(sending.id)).toHaveLength(0);
    const script = scriptModel([{ text: 'Unrelated result' }, { text: 'Reviewed; continue without repeating' }]);
    await drain();
    expect(taskRow(unrelated.id).report).toBe('Unrelated result');
    expect(taskRow(sending.id).state).toBe('stopped');
    expect(script.calls()).toBe(1);
    await app.postForm(`/tasks/${sending.id}`, { state: 'working' });
    await drain();
    expect(script.calls()).toBe(2);
    expect(sent).toHaveLength(0);
  } finally {
    if (reopened) sqlite(reopened).close();
    if (sqlite(first).open) sqlite(first).close();
    useDb(previous);
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['stopped', 'done'])('rejects approvals when the owner sets the task to %s', async (state) => {
  const user = await makeUser();
  const sending = startTask(user, { title: 'Send', brief: 'Fixture only' });
  const sent = fakeMailer();
  const script = scriptModel([mailCall]);
  await drain();
  const id = approval(user, sending.id);
  const app = client(user);
  expect((await events(await app.postJson(`/approvals/${id}`, { approved: true })))[0].type).toBe('queued');
  const job = queuedFor(sending.id)[0];
  expect((await app.postJson(`/approvals/${id}`, { approved: false })).status).toBe(404);
  await app.postForm(`/tasks/${sending.id}`, { state });
  expect(jobRow(job.id).status).toBe('failed');
  expect((await app.postJson(`/approvals/${id}`, { approved: true })).status).toBe(404);
  await drain();
  expect(taskRow(sending.id).state).toBe(state);
  expect(script.calls()).toBe(1);
  expect(sent).toHaveLength(0);
});

it('serializes different jobs of the same task at claim time', async () => {
  const user = await makeUser();
  const task = startTask(user, { title: 'FIFO', brief: 'Fixture only' });
  const first = queuedFor(task.id)[0];
  const second = enqueue(user.id, task.id, { kind: 'text', text: 'later' });
  expect(claim(first)).toBe(true);
  expect(claim(second)).toBe(false);
  finish(first);
  expect(claim(second)).toBe(true);
});

it('commits the schedule and its queue entry together and does not enqueue twice per tick', async () => {
  const { runDueRoutines } = await import('../src/scheduler/routines.ts');
  const user = await makeUser();
  const task = startTask(user, { title: 'Scheduled task', brief: 'Fixture only' });
  const routine = db().insert(schema.routines).values({
    userId: user.id, taskId: task.id, title: 'Every day', prompt: 'Review', cron: '0 9 * * *',
  }).returning().get();
  const now = new Date(routine.createdAt.getTime() + 25 * 3600_000);
  // Inject a database write failure without touching any external service.
  const connection = (db() as ReturnType<typeof openDb> & { $client: { exec(sql: string): void } }).$client;
  connection.exec("CREATE TRIGGER fail_fixture BEFORE UPDATE OF last_run_at ON routines BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
  expect(() => runDueRoutines(now)).toThrow('fixture failure');
  expect(queuedFor(task.id)).toHaveLength(1);
  expect(db().select().from(schema.routines).get()?.lastRunAt).toBeNull();
  connection.exec('DROP TRIGGER fail_fixture');
  expect(runDueRoutines(now)).toBe(1);
  expect(runDueRoutines(now)).toBe(0);
  expect(queuedFor(task.id)).toHaveLength(2);
});

it('does not let a due routine discard an owner approval', async () => {
  const { runDueRoutines } = await import('../src/scheduler/routines.ts');
  const user = await makeUser();
  const task = startTask(user, { title: 'Wait for approval', brief: 'Fixture only' });
  fakeMailer();
  scriptModel([mailCall]);
  await drain();
  const id = approval(user, task.id);
  const routine = db().insert(schema.routines).values({
    userId: user.id, taskId: task.id, title: 'Every day', prompt: 'Review', cron: '0 9 * * *',
  }).returning().get();
  const now = new Date(routine.createdAt.getTime() + 25 * 3600_000);
  expect(runDueRoutines(now)).toBe(0);
  expect(approval(user, task.id)).toBe(id);
  await client(user).postJson(`/approvals/${id}`, { approved: false });
  expect(taskRow(task.id).state).toBe('working');
  expect(runDueRoutines(now)).toBe(0);
  expect(queuedFor(task.id)).toHaveLength(1);
});

it('leaves no orphan task or brief if the initial enqueue fails', async () => {
  const user = await makeUser();
  const connection = (db() as ReturnType<typeof openDb> & { $client: { exec(sql: string): void } }).$client;
  connection.exec("CREATE TRIGGER reject_job BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'job unavailable'); END");
  expect(() => startTask(user, { title: 'Fixture', brief: 'Must roll back' })).toThrow('job unavailable');
  expect(db().select().from(schema.tasks).all()).toHaveLength(0);
  expect(db().select().from(schema.conversations).all()).toHaveLength(0);
  expect(db().select().from(schema.messages).all()).toHaveLength(0);
});
