import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { db, openDb, useDb } from '../src/db/index.ts';
import { listTaskArtifacts, readTaskArtifact, saveTaskArtifact } from '../src/taskArtifacts.ts';
import { startTask } from '../src/tasks.ts';
import { drain } from '../src/workers/runner.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

it('runs from the owner chat to downloadable artifacts, retaining separate owner and task scopes', async () => {
  const owner = await makeUser();
  const other = await makeUser('another@example.test');
  scriptModel([
    { calls: [{ name: 'startTask', input: { title: 'Pilot', brief: 'Create downloadable result only' } }] },
    { text: 'Начал.' },
    { calls: [{ name: 'saveArtifact', input: { name: 'pilot.html', content: '<html><h1>Fixture prototype</h1></html>' } }] },
    { calls: [{ name: 'report', input: { text: 'Результат в pilot.html', state: 'done' } }] },
    { text: 'Готово.' },
  ]);
  const app = client(owner);
  await events(await app.postJson('/chat', { text: 'Сделай учебный результат' }));
  await drain();
  expect(await (await app.get('/tasks/1')).text()).toContain('/tasks/1/artifacts/pilot.html');
  const result = await app.get('/tasks/1/artifacts/pilot.html');
  expect(result.status).toBe(200);
  expect(result.headers.get('content-disposition')).toBe('attachment; filename="pilot.html"');
  expect(result.headers.get('content-type')).toMatch(/^text\/plain/);
  expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await result.text()).toContain('<h1>Fixture prototype</h1>');
  expect((await client(other).get('/tasks/1/artifacts/pilot.html')).status).toBe(404);
  const second = startTask(owner, { title: 'Other task', brief: '.' });
  expect(readTaskArtifact(owner.id, second.id, 'pilot.html')).toBeUndefined();
  expect(saveTaskArtifact(owner.id, 1, 'new.md', 'too late').ok).toBe(false);
});

it('refuses malformed names, byte overflows, duplicate names, extra files and another owner', async () => {
  const owner = await makeUser();
  const other = await makeUser('other-scope@example.test');
  const task = startTask(owner, { title: 'Limits', brief: '.' });
  expect(saveTaskArtifact(other.id, task.id, 'x.md', 'no').ok).toBe(false);
  expect(saveTaskArtifact(owner.id, task.id, '../x.md', 'no').ok).toBe(false);
  expect(saveTaskArtifact(owner.id, task.id, 'x.md', 'я'.repeat(6001)).ok).toBe(false);
  for (let i = 0; i < 12; i++) expect(saveTaskArtifact(owner.id, task.id, `v${i}.md`, 'data').ok).toBe(true);
  expect(saveTaskArtifact(owner.id, task.id, 'overflow.md', 'no').ok).toBe(false);
  expect(saveTaskArtifact(owner.id, task.id, 'v0.md', 'overwrite').ok).toBe(false);
  expect(readTaskArtifact(owner.id, task.id, 'v0.md')?.content).toBe('data');
  expect(listTaskArtifacts(other.id, task.id)).toEqual([]);
});

it('keeps files available after reopening SQLite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hamdam-artifact-test-'));
  const file = join(dir, 'state.sqlite');
  const prior = db();
  const close = (value: typeof prior) => (value as typeof value & { $client: { close(): void } }).$client.close();
  let handle: typeof prior | undefined = openDb(file);
  try {
    useDb(handle);
    const user = await makeUser();
    const task = startTask(user, { title: 'Persistence', brief: '.' });
    expect(saveTaskArtifact(user.id, task.id, 'report.md', 'Fixture report survives').ok).toBe(true);
    close(handle);
    handle = undefined;
    handle = openDb(file); useDb(handle);
    expect(readTaskArtifact(user.id, task.id, 'report.md')?.content).toBe('Fixture report survives');
  } finally {
    if (handle) close(handle);
    useDb(prior);
    rmSync(dir, { recursive: true, force: true });
  }
});
