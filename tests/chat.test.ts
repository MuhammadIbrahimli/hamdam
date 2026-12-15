import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { mainConversation, pendingApprovals, storedMessages } from '../src/chat/store.ts';
import { db, schema } from '../src/db/index.ts';
import { client, events, fakeMailer, makeUser, scriptModel } from './helpers.ts';

const emailCall = { name: 'sendEmail', id: 'mail_1', input: { to: 'ali@example.com', subject: 'Привет', body: 'Встреча в 10.' } };

describe('chat', () => {
  it('streams the reply and saves both sides of the conversation', async () => {
    const user = await makeUser();
    scriptModel([{ text: 'Привет! Чем помочь?' }]);
    const list = await events(await client(user).postJson('/chat', { text: 'Привет' }));
    expect(list.filter((e) => e.type === 'text').map((e) => e.delta).join('')).toBe('Привет! Чем помочь?');
    const saved = storedMessages(mainConversation(user.id)).map((m) => m.message.role);
    expect(saved).toEqual(['user', 'assistant']);
    expect(await (await client(user).get('/')).text()).toContain('Привет! Чем помочь?');
  });

  it('puts the owner name and open tasks into the instructions', async () => {
    const user = await makeUser();
    db().insert(schema.tasks).values({ userId: user.id, title: 'Купить билеты' }).run();
    const script = scriptModel([{ text: 'Ок' }]);
    await events(await client(user).postJson('/chat', { text: 'Что у меня?' }));
    const system = JSON.stringify(script.prompts[0]);
    expect(system).toContain('Muhammad');
    expect(system).toContain('Купить билеты');
  });
});

describe('approvals', () => {
  it('holds an email until the owner presses the button, then sends it once', async () => {
    const user = await makeUser();
    const sent = fakeMailer();
    scriptModel([{ calls: [emailCall] }, { text: 'Отправил.' }]);
    const app = client(user);

    const first = await events(await app.postJson('/chat', { text: 'Напиши Али про встречу' }));
    expect(first.some((e) => e.type === 'approval')).toBe(true);
    expect(sent).toHaveLength(0);

    const page = await (await app.get('/')).text();
    expect(page).toContain('Отправить сообщение или письмо');
    expect(page).toContain('ali@example.com');

    const [pending] = pendingApprovals(mainConversation(user.id));
    const second = await events(await app.postJson(`/approvals/${pending.approvalId}`, { approved: true }));
    expect(second.map((e) => e.delta).join('')).toContain('Отправил.');
    expect(sent).toEqual([{ to: 'ali@example.com', subject: 'Привет', body: 'Встреча в 10.' }]);
    expect(db().select().from(schema.outbox).all()).toHaveLength(1);

    // A second press of the same button does nothing.
    expect((await app.postJson(`/approvals/${pending.approvalId}`, { approved: true })).status).toBe(404);

    // Later turns do not run the approved call again.
    scriptModel([{ text: 'Пожалуйста' }]);
    await events(await app.postJson('/chat', { text: 'Спасибо' }));
    expect(sent).toHaveLength(1);
  });

  it('does not send when the owner says no', async () => {
    const user = await makeUser();
    const sent = fakeMailer();
    scriptModel([{ calls: [emailCall] }, { text: 'Хорошо, не отправляю.' }]);
    const app = client(user);
    await events(await app.postJson('/chat', { text: 'Напиши Али' }));
    const [pending] = pendingApprovals(mainConversation(user.id));
    await events(await app.postJson(`/approvals/${pending.approvalId}`, { approved: false }));
    expect(sent).toHaveLength(0);
    expect(pendingApprovals(mainConversation(user.id))).toHaveLength(0);
  });

  it('never lets one owner answer another owner approval', async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    const sent = fakeMailer();
    scriptModel([{ calls: [emailCall] }, { text: 'Ок' }]);
    await events(await client(owner).postJson('/chat', { text: 'Напиши Али' }));
    const [pending] = pendingApprovals(mainConversation(owner.id));
    const res = await client(other).postJson(`/approvals/${pending.approvalId}`, { approved: true });
    expect(res.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it('sends without asking only after the owner switched that kind off', async () => {
    const user = await makeUser();
    const sent = fakeMailer();
    const app = client(user);
    await app.postForm('/settings/approvals', { auto: ['send_message', 'payment'] });
    const saved = db().select().from(schema.users).where(eq(schema.users.id, user.id)).get();
    expect(saved?.autoApprove).toEqual(['send_message']);
    const page = await (await app.get('/settings')).text();
    expect(page).toMatch(/role="switch"[^>]*value="send_message"[^>]*checked/);
    expect(page).toMatch(/role="switch"[^>]*value="payment"[^>]*disabled/);

    scriptModel([{ calls: [emailCall] }, { text: 'Отправил.' }]);
    await events(await app.postJson('/chat', { text: 'Напиши Али' }));
    expect(sent).toHaveLength(1);
  });
});
