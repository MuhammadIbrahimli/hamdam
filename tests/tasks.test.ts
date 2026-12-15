import { describe, expect, it } from 'vitest';
import { parseSteps } from '../src/ai/tools/tasks.ts';
import { db, schema } from '../src/db/index.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

describe('tasks and memory', () => {
  it('reads steps one per line and drops list marks', () => {
    expect(parseSteps('1. Найти рейсы\n- Сравнить цены\n\n✓ Купить').map((s) => s.text)).toEqual([
      'Найти рейсы',
      'Сравнить цены',
      'Купить',
    ]);
  });

  it('does not duplicate a plan that the assistant adds again', async () => {
    const user = await makeUser();
    db().insert(schema.tasks).values({ userId: user.id, title: 'Платформы', steps: parseSteps('Собрать платформы\nСравнить условия') }).run();
    scriptModel([
      { calls: [{ name: 'updateSteps', input: { taskId: 1, addSteps: 'собрать  платформы\nСравнить условия\nВыбрать топ-3' } }] },
      { text: 'Готово.' },
    ]);
    await events(await client(user).postJson('/chat', { text: 'Продолжай' }));

    const [task] = db().select().from(schema.tasks).all();
    expect(task.steps.map((s) => s.text)).toEqual(['Собрать платформы', 'Сравнить условия', 'Выбрать топ-3']);
  });

  it('lets the assistant mark a step and remember a fact', async () => {
    const user = await makeUser();
    db().insert(schema.tasks).values({ userId: user.id, title: 'Билеты в Стамбул', state: 'needs_you', question: 'Какой рейс?', steps: parseSteps('Найти рейсы\nСравнить цены') }).run();
    scriptModel([
      { calls: [{ name: 'updateSteps', input: { taskId: 1, finishedStep: 'Найти рейсы: три варианта' } }] },
      { calls: [{ name: 'remember', input: { body: 'Любит место у прохода', kind: 'inferred' } }] },
      { text: 'Нашёл три рейса.' },
    ]);
    await events(await client(user).postJson('/chat', { text: 'Найди билеты' }));

    const [task] = db().select().from(schema.tasks).all();
    expect(task.steps[0]).toEqual({ text: 'Найти рейсы', done: true, outcome: 'три варианта' });

    const page = await (await client(user).get('/tasks')).text();
    expect(page).toContain('Ждут тебя');
    expect(page).toContain('Какой рейс?');

    const memory = await (await client(user).get('/memory')).text();
    expect(memory).toContain('Любит место у прохода');
    expect(memory).toContain('догадка');
  });

  it('keeps each owner data to themselves', async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    const task = db().insert(schema.tasks).values({ userId: owner.id, title: 'Секрет' }).returning().get();
    const memory = db().insert(schema.memories).values({ userId: owner.id, body: 'Личное', kind: 'stated' }).returning().get();

    expect(await (await client(other).get('/tasks')).text()).not.toContain('Секрет');
    expect((await client(other).postForm(`/tasks/${task.id}`, { state: 'done' })).status).toBe(404);
    expect((await client(other).get(`/tasks/${task.id}`)).status).toBe(404);
    await client(other).postForm(`/memory/${memory.id}/delete`, {});
    expect(db().select().from(schema.memories).all()).toHaveLength(1);
  });

  it('cannot update a task that belongs to someone else through the model', async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    db().insert(schema.tasks).values({ userId: owner.id, title: 'Чужая' }).run();
    scriptModel([{ calls: [{ name: 'updateSteps', input: { taskId: 1, finishedStep: 'Взлом' } }] }, { text: 'Ок' }]);
    await events(await client(other).postJson('/chat', { text: 'Отметь шаг в задаче 1' }));
    expect(db().select().from(schema.tasks).get()?.steps).toEqual([]);
  });
});
