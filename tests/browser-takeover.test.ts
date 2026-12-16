import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { toolsFor } from '../src/ai/agent.ts';
import { browser, useBrowser } from '../src/browser/index.ts';
import { BROWSER_BUSY, BROWSER_MANUAL } from '../src/browser/control.ts';
import { pendingApprovals, taskConversation } from '../src/chat/store.ts';
import { openDb, useDb } from '../src/db/index.ts';
import { findTask, startTask } from '../src/tasks.ts';
import { saveSite } from '../src/vault/store.ts';
import { enqueue, queuedFor } from '../src/workers/jobs.ts';
import { drain } from '../src/workers/runner.ts';
import { fakeBrowser } from './fakeBrowser.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

const site = 'https://fixture.example/';
const pages = { [site]: { elements: [{ ref: 'e1', role: 'button', name: 'Отправить' }] } };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
};

it('serializes in-flight worker and owner operations; stale tabs and duplicate returns do nothing', async () => {
  const user = await makeUser();
  const task = startTask(user, { title: 'Fixture', brief: 'Local only' });
  const app = client(user);
  const fixture = fakeBrowser(pages);
  await (await browser()).tab(user.id, `task-${task.id}`);
  const tab = fixture.tab(user.id, `task-${task.id}`);
  const tools = toolsFor(user, { role: 'worker', task });
  const tabPath = `/browser/${task.id}`;
  const opts = { toolCallId: 'fixture', messages: [], context: undefined };
  const navigating = deferred();
  const go = deferred();
  const goto = tab.goto.bind(tab);
  tab.goto = async (url) => { navigating.resolve(); await go.promise; await goto(url); };
  const opening = tools.browserOpen.tool.execute!({ url: site }, opts);
  await navigating.promise;
  try {
    expect((await app.postForm(tabPath + '/take', {})).status).toBe(409);
    expect(await tools.browserHandOver.tool.execute!({ reason: 'test' }, opts)).toBe(BROWSER_BUSY);
    expect((await app.postJson(tabPath + '/input', { key: 'Enter' })).status).toBe(409);
    expect(tab.log).toEqual([]);
  } finally { go.resolve(); }
  await opening;

  expect((await app.postForm(tabPath + '/take', {})).status).toBe(302);
  const control = findTask(user.id, task.id)!.browserOwnerToken!;
  expect(await tools.browserRead.tool.execute!({}, opts)).toBe(BROWSER_MANUAL);
  expect(await tools.browserOpen.tool.execute!({ url: site }, opts)).toBe(BROWSER_MANUAL);
  expect(await tools.browserClick.tool.execute!({ ref: 'e1' }, opts)).toBe(BROWSER_MANUAL);
  expect(await tools.report.tool.execute!({ state: 'done', text: 'fixture' }, opts)).toContain('Управление браузером у владельца');
  expect(findTask(user.id, task.id)?.browserOwnerToken).toBe(control);
  const heldJob = queuedFor(task.id)[0]?.id;
  await drain();
  expect(queuedFor(task.id).map((j) => j.id)).toEqual([heldJob]);

  const typing = deferred();
  const finishTyping = deferred();
  const type = tab.keyboardType.bind(tab);
  tab.keyboardType = async (text) => { typing.resolve(); await finishTyping.promise; await type(text); };
  const input = app.postJson(tabPath + '/input', { text: 'manual fixture', control });
  await typing.promise;
  try {
    expect((await app.postForm(tabPath + '/done', { control })).status).toBe(409);
    expect((await app.postJson(tabPath + '/input', { key: 'Enter', control })).status).toBe(409);
    expect(await tools.browserRead.tool.execute!({}, opts)).toBe(BROWSER_BUSY);
  } finally { finishTyping.resolve(); }
  expect((await input).status).toBe(200);
  expect((await app.postForm(tabPath + '/done', { control })).status).toBe(302);
  expect((await app.postForm(tabPath + '/done', { control })).status).toBe(409);
  expect(queuedFor(task.id)).toHaveLength(2); // Initial + exactly one owner return.
  expect((await app.postForm(tabPath + '/take', {})).status).toBe(302);
  expect(findTask(user.id, task.id)?.browserOwnerToken).not.toBe(control);
  expect((await app.postJson(tabPath + '/input', { key: 'Enter', control })).status).toBe(409);
  expect(tab.log).toEqual([`goto ${site}`, 'keys manual fixture']);
  await app.postForm(`/tasks/${task.id}`, { state: 'done' });
  expect(findTask(user.id, task.id)?.browserOwnerToken).toBeNull();
  expect((await app.postForm(tabPath + '/done', { control })).status).toBe(404);
});

it('does not execute a pre-handoff approval after a fresh snapshot has reused the same fixture ref', async () => {
  const user = await makeUser();
  saveSite(user.id, 'fixture.example', 'act');
  const fixture = fakeBrowser(pages);
  const task = startTask(user, { title: 'Fixture', brief: 'Local fixture' });
  scriptModel([
    { calls: [{ name: 'browserOpen', input: { url: site } }] },
    { calls: [{ name: 'browserClick', id: 'send_fixture', input: { ref: 'e1' } }] },
    { text: 'Waiting.' },
  ]);
  await drain();
  const conversation = taskConversation(user.id, task.id);
  const approvalId = pendingApprovals(conversation)[0]!.approvalId;
  const app = client(user);
  const url = `/browser/${task.id}`;
  const approval = `/approvals/${approvalId}`;
  expect((await events(await app.postJson(approval, { approved: true })))[0].type).toBe('queued');
  expect((await app.postForm(url + '/take', {})).status).toBe(302);
  const control = findTask(user.id, task.id)!.browserOwnerToken!;
  await drain();
  expect(fixture.tab(user.id, `task-${task.id}`).log).not.toContain('click e1');
  expect((await app.postForm(url + '/done', { control })).status).toBe(302);
  expect(pendingApprovals(conversation)).toHaveLength(0);
  expect(queuedFor(task.id).every((j) => j.input.kind !== 'approval')).toBe(true);
  const tools = toolsFor(user, { role: 'worker', task });
  expect(await tools.browserRead.tool.execute!({}, { toolCallId: 'fresh', messages: [], context: undefined })).toContain('e1');
  expect((await app.postJson(approval, { approved: true })).status).toBe(404);
  expect(fixture.tab(user.id, `task-${task.id}`).log).not.toContain('click e1');
});

it('keeps the task paused when SQLite is reopened without its former browser', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'hamdam-takeover-'));
  const path = join(directory, 'test.sqlite');
  const first = openDb(path);
  let second: ReturnType<typeof openDb> | undefined;
  try {
    useDb(first);
    const user = await makeUser();
    const task = startTask(user, { title: 'Fixture', brief: '.' });
    fakeBrowser(pages);
    await (await browser()).tab(user.id, `task-${task.id}`);
    const app = client(user);
    const url = `/browser/${task.id}`;
    expect((await app.postForm(url + '/take', {})).status).toBe(302);
    const control = findTask(user.id, task.id)!.browserOwnerToken!;
    first.$client.close();
    useBrowser(undefined);
    second = openDb(path);
    useDb(second);
    expect(await (await app.get(url)).text()).toContain('Прежняя вкладка недоступна');
    expect((await app.postJson(url + '/input', { key: 'Enter', control })).status).toBe(404);
    enqueue(user.id, task.id, { kind: 'text', text: 'Due while held' });
    await drain();
    expect(queuedFor(task.id)).toHaveLength(2);
    expect((await app.postForm(url + '/done', { control })).status).toBe(302);
    expect(findTask(user.id, task.id)?.browserOwnerToken).toBeNull();
  } finally {
    if (first.$client.open) first.$client.close();
    second?.$client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
