import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { createChannel } from '../src/channels.ts';
import { channelConversation, mainConversation, storedMessages } from '../src/chat/store.ts';
import { db, schema } from '../src/db/index.ts';
import { findTask, startTask } from '../src/tasks.ts';
import { findAgentTask } from '../src/ai/tools/taskScope.ts';
import { drain } from '../src/workers/runner.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

const jobs = (taskId: number) => db().select().from(schema.jobs).where(eq(schema.jobs.taskId, taskId)).all();

it('limits agent task tools to the current channel, while keeping the owner task dashboard', async () => {
  const user = await makeUser();
  const other = await makeUser('other@example.com');
  const work = createChannel(user.id, 'Work');
  const personal = createChannel(user.id, 'Personal');
  const foreign = createChannel(other.id, 'Other owner');
  const allowed = startTask(user, { channelId: work.id, title: 'Allowed report', brief: 'public fixture' });
  const blocked = [
    startTask(user, { channelId: personal.id, title: 'SYNTHETIC_PERSONAL_ONLY', brief: 'fixture' }),
    startTask(user, { title: 'SYNTHETIC_MAIN_ONLY', brief: 'fixture' }),
    startTask(other, { channelId: foreign.id, title: 'SYNTHETIC_OTHER_OWNER_ONLY', brief: 'fixture' }),
  ];
  const attempts = (taskId: number) => [
    { name: 'readTask', input: { taskId } },
    { name: 'updateSteps', input: { taskId, addSteps: 'change fixture' } },
    { name: 'messageTask', input: { taskId, text: 'change fixture' } },
    { name: 'scheduleFollowUp', input: { taskId, inMinutes: 15, note: 'change fixture' } },
  ];
  const app = client(user);
  // Keep separate model runs for each group so all four tool results are observed.
  for (const target of [...blocked, allowed]) {
    const s = scriptModel([{ calls: attempts(target.id) }, { text: 'Test.' }]);
    await events(await app.postJson(`/channels/${work.id}/chat`, { text: 'Run fixture tools' }));
    const result = JSON.stringify(s.prompts[1]);
    if (target.id !== allowed.id) {
      expect(result).not.toContain(target.title);
      expect(result.match(/Такой задачи нет\./g)).toHaveLength(4);
      expect(findTask(target.userId, target.id)?.steps).toEqual([]);
      expect(jobs(target.id)).toHaveLength(1);
    } else {
      expect(result).toContain(allowed.title);
      expect(findTask(user.id, allowed.id)?.steps[0]?.text).toBe('change fixture');
      expect(jobs(allowed.id)).toHaveLength(3);
    }
  }
  const main = scriptModel([{ calls: [{ name: 'readTask', input: { taskId: allowed.id } }] }, { text: 'Test.' }]);
  await events(await app.postJson('/chat', { text: 'Fixture main chat' }));
  expect(JSON.stringify(main.prompts[1])).toContain('Такой задачи нет.');
  expect(JSON.stringify(main.prompts[1])).not.toContain(allowed.title);
  expect((await app.get(`/tasks/${blocked[0].id}`)).status).toBe(200);
  expect((await app.get(`/tasks/${blocked[2].id}`)).status).toBe(404);
  expect(findAgentTask(user, { role: 'worker' }, allowed.id)).toBeUndefined();
  expect(findAgentTask(user, { role: 'coordinator', channel: foreign }, blocked[2].id)).toBeUndefined();
  expect(findAgentTask(user, { role: 'worker', task: blocked[2] }, blocked[2].id)).toBeUndefined();
});

it('keeps model-created routines, their subtasks and worker reports in the original channel', async () => {
  const user = await makeUser();
  const channel = createChannel(user.id, 'Project');
  const personal = createChannel(user.id, 'Personal');
  scriptModel([
    { calls: [{ name: 'createRoutine', input: { title: 'Daily check', cron: '0 9 * * *', prompt: 'Local fixture only' } }] },
    { text: 'Created.' },
  ]);
  await events(await client(user).postJson(`/channels/${channel.id}/chat`, { text: 'Create local routine' }));
  const routine = db().select().from(schema.routines).get()!;
  const root = findTask(user.id, routine.taskId)!;
  expect(root.channelId).toBe(channel.id);
  const unrelated = startTask(user, { channelId: personal.id, title: 'Unrelated', brief: 'No action' });
  db().delete(schema.jobs).where(eq(schema.jobs.taskId, unrelated.id)).run();
  const worker = scriptModel([
    { calls: [
      { name: 'updateSteps', input: { taskId: unrelated.id, addSteps: 'must not change' } },
      { name: 'scheduleFollowUp', input: { taskId: unrelated.id, inMinutes: 15, note: 'must not schedule' } },
      { name: 'startTask', input: { title: 'Child', brief: 'Local fixture only' } },
    ] },
    { calls: [{ name: 'report', input: { text: 'Local root report', state: 'done' } }] },
    { text: 'Finished.' },
    { calls: [{ name: 'report', input: { text: 'Local child report', state: 'done' } }] },
    { text: 'Finished.' },
  ]);
  await drain();
  await drain();
  expect(JSON.stringify(worker.prompts[1]).match(/Такой задачи нет\./g)).toHaveLength(2);
  expect(findTask(user.id, root.id)?.steps).toEqual([]);
  expect(findTask(user.id, unrelated.id)?.steps).toEqual([]);
  expect(jobs(unrelated.id)).toHaveLength(0);
  const child = db().select().from(schema.tasks).where(eq(schema.tasks.parentId, root.id)).get();
  expect(child?.channelId).toBe(channel.id);
  const history = (id: number) => JSON.stringify(storedMessages(id));
  expect(history(channelConversation(user.id, channel.id))).toContain('Local child report');
  expect(history(channelConversation(user.id, personal.id))).not.toContain('Local child report');
  expect(history(mainConversation(user.id))).not.toContain('Local root report');
  expect(history(mainConversation(user.id))).not.toContain('Local child report');
});
