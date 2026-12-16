import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { mainConversation, storedMessages, taskConversation } from '../src/chat/store.ts';
import { config } from '../src/config.ts';
import { db, schema } from '../src/db/index.ts';
import { registerNotifier, type Notification } from '../src/notify.ts';
import { runDueRoutines } from '../src/scheduler/routines.ts';
import { startTask } from '../src/tasks.ts';
import { queuedFor } from '../src/workers/jobs.ts';
import { drain } from '../src/workers/runner.ts';
import { client, events, fakeMailer, makeUser, scriptModel } from './helpers.ts';

const notified: Notification[] = [];
registerNotifier(async (_user, n) => void notified.push(n));

const task = (id = 1) => db().select().from(schema.tasks).where(eq(schema.tasks.id, id)).get()!;
const mainTexts = (userId: number) =>
  storedMessages(mainConversation(userId))
    .filter((m) => !m.hidden && m.message.role === 'assistant')
    .map((m) => JSON.stringify(m.message.content));

beforeEach(() => {
  notified.length = 0;
  config.HAMDAM_WORKERS = 1;
  config.HAMDAM_WORKER_STEPS = 30;
  config.HAMDAM_TASK_RUNS_PER_DAY = 12;
});

describe('a broad goal becomes background work', () => {
  it('hands the goal to a worker that works it through and reports to the main chat', async () => {
    const user = await makeUser();
    scriptModel([
      {
        calls: [
          {
            name: 'startTask',
            input: { title: 'Первые продажи', brief: 'Найти первых покупателей для GizliXerc.', steps: 'Найти площадки\nНаписать пост' },
          },
        ],
      },
      { text: 'Начал, исполнитель пришлёт отчёт.' },
      // The worker's run:
      { calls: [{ name: 'updateSteps', input: { finishedStep: 'Найти площадки: три подходят' } }] },
      { calls: [{ name: 'report', input: { text: 'Нашёл три площадки. Пост готов, выбери площадку.', state: 'needs_you', question: 'Где публикуем?' } }] },
      { text: 'Отчёт отправлен.' },
    ]);

    const reply = await events(await client(user).postJson('/chat', { text: 'Заработай мне денег на GizliXerc' }));
    expect(reply.map((e) => e.delta).join('')).toContain('Начал');
    expect(task().brief).toContain('GizliXerc');
    expect(queuedFor(1)).toHaveLength(1);

    await drain();

    expect(task().state).toBe('needs_you');
    expect(task().question).toBe('Где публикуем?');
    expect(task().steps[0]).toMatchObject({ done: true, outcome: 'три подходят' });
    expect(mainTexts(user.id).join()).toContain('«Первые продажи»: Нашёл три площадки');
    expect(notified[0]).toMatchObject({ title: 'Первые продажи', url: '/tasks/1' });

    const page = await (await client(user).get('/tasks/1')).text();
    expect(page).toContain('Нашёл три площадки');
    expect(page).toContain('Найти первых покупателей');
  });

  it('keeps going after the step limit until the worker reports', async () => {
    const user = await makeUser();
    config.HAMDAM_WORKER_STEPS = 1;
    startTask(user, { title: 'Длинная работа', brief: 'Много шагов.' });
    scriptModel([
      { calls: [{ name: 'updateSteps', input: { addSteps: 'Шаг А' } }] },
      { calls: [{ name: 'updateSteps', input: { finishedStep: 'Шаг А: готово' } }] },
      { calls: [{ name: 'report', input: { text: 'Всё сделал.', state: 'done' } }] },
    ]);
    await drain();
    expect(task().state).toBe('done');
    expect(task().runsToday).toBe(3);
  });

  it('waits for the owner button inside a task and sends only after it', async () => {
    const user = await makeUser();
    const sent = fakeMailer();
    startTask(user, { title: 'Письмо Али', brief: 'Договориться о встрече.' });
    scriptModel([
      { calls: [{ name: 'sendEmail', id: 'm1', input: { to: 'ali@example.com', subject: 'Встреча', body: 'Удобно в 10?' } }] },
      { calls: [{ name: 'report', input: { text: 'Письмо Али отправил.', state: 'done' } }] },
    ]);
    await drain();
    expect(sent).toHaveLength(0);
    expect(task().state).toBe('needs_you');

    const app = client(user);
    const page = await (await app.get('/')).text();
    expect(page).toContain('Задача «Письмо Али»');
    const approvalId = page.match(/data-approval="([^"]+)"/)![1];

    const res = await events(await app.postJson(`/approvals/${approvalId}`, { approved: true }));
    expect(res[0].type).toBe('queued');
    expect((await app.postJson(`/approvals/${approvalId}`, { approved: true })).status).toBe(404);
    await drain();

    expect(sent).toEqual([{ to: 'ali@example.com', subject: 'Встреча', body: 'Удобно в 10?' }]);
    expect(task().state).toBe('done');
  });

  it('passes on the worker last words when it forgets to report', async () => {
    const user = await makeUser();
    startTask(user, { title: 'Справка', brief: 'Узнать часы работы.' });
    scriptModel([{ text: 'Открыто с 9 до 18.' }]);
    await drain();
    expect(task().state).toBe('needs_you');
    expect(mainTexts(user.id).join()).toContain('Открыто с 9 до 18.');
  });

  it('stops a task that spent its daily runs', async () => {
    const user = await makeUser();
    config.HAMDAM_TASK_RUNS_PER_DAY = 2;
    config.HAMDAM_WORKER_STEPS = 1;
    startTask(user, { title: 'Цикл', brief: 'Бесконечно.' });
    const script = scriptModel([{ calls: [{ name: 'updateSteps', input: { addSteps: 'Ещё' } }] }]);
    await drain();
    expect(task().state).toBe('stopped');
    expect(script.calls()).toBe(2);
  });

  it('wakes the worker later for a follow-up', async () => {
    const user = await makeUser();
    startTask(user, { title: 'Ждём ответ', brief: 'Ждать ответа поставщика.' });
    scriptModel([
      { calls: [{ name: 'scheduleFollowUp', input: { inMinutes: 60, note: 'Проверить ответ поставщика' } }] },
      { calls: [{ name: 'report', input: { text: 'Жду ответа, проверю через час.', state: 'working' } }] },
      { text: 'Жду.' },
      { calls: [{ name: 'report', input: { text: 'Поставщик ответил: цена 40.', state: 'done' } }] },
    ]);
    await drain();
    expect(task().state).toBe('working');
    expect(queuedFor(1)).toHaveLength(1);

    await drain(() => new Date(Date.now() + 61 * 60_000));
    expect(task().state).toBe('done');
    const conversation = storedMessages(taskConversation(user.id, 1)).map((m) => JSON.stringify(m.message.content));
    expect(conversation.join()).toContain('[Повторная проверка] Проверить ответ поставщика');
  });

  it('wakes the worker when the owner writes on the task page', async () => {
    const user = await makeUser();
    startTask(user, { title: 'Пост', brief: 'Написать пост.' });
    scriptModel([
      { calls: [{ name: 'report', input: { text: 'Где публикуем?', state: 'needs_you', question: 'Где публикуем?' } }] },
      { calls: [{ name: 'report', input: { text: 'Опубликую в Instagram, черновик готов.', state: 'done' } }] },
    ]);
    await drain();
    await client(user).postForm('/tasks/1/message', { text: 'В Instagram' });
    expect(task().state).toBe('working');
    await drain();
    expect(task().state).toBe('done');
  });
});

describe('routines and limits', () => {
  it('refuses a schedule that runs too often and runs a valid one when due', async () => {
    const user = await makeUser();
    startTask(user, { title: 'Цены', brief: 'Следить за ценами.' });
    scriptModel([
      { calls: [{ name: 'createRoutine', input: { title: 'Цены', cron: '* * * * *', prompt: 'Проверь цены' } }] },
      { calls: [{ name: 'createRoutine', input: { title: 'Цены', cron: '0 9 * * *', prompt: 'Проверь цены', endsInDays: 7 } }] },
      { calls: [{ name: 'report', input: { text: 'Слежу за ценами каждый день в 9:00.', state: 'working' } }] },
      { text: 'Жду следующей проверки.' },
    ]);
    await drain();
    const routines = db().select().from(schema.routines).all();
    expect(routines).toHaveLength(1);
    expect(routines[0].cron).toBe('0 9 * * *');

    const created = routines[0].createdAt.getTime();
    expect(runDueRoutines(new Date(created + 1000))).toBe(0);
    expect(runDueRoutines(new Date(created + 25 * 3600_000))).toBe(1);
    expect(queuedFor(1)[0].input).toMatchObject({ text: expect.stringContaining('Проверь цены') });
  });

  it('limits how deep subtasks go', async () => {
    const user = await makeUser();
    const root = startTask(user, { title: 'Корень', brief: '.' });
    const child = startTask(user, { title: 'Ребёнок', brief: '.', parentId: root.id });
    startTask(user, { title: 'Внук', brief: '.', parentId: child.id });
    db().update(schema.jobs).set({ status: 'done' }).run();
    const { enqueue } = await import('../src/workers/jobs.ts');
    enqueue(user.id, 3, { kind: 'text', text: 'Разбей дальше' });
    scriptModel([
      { calls: [{ name: 'startTask', input: { title: 'Правнук', brief: '.' } }] },
      { calls: [{ name: 'report', input: { text: 'Сделал сам.', state: 'done' } }] },
    ]);
    await drain();
    expect(db().select().from(schema.tasks).all()).toHaveLength(3);
  });
});
