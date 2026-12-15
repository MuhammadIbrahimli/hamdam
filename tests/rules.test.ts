import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findSecrets } from '../src/ai/leaks.ts';
import { mainConversation, pendingApprovals, storedMessages } from '../src/chat/store.ts';
import { config } from '../src/config.ts';
import { db, schema } from '../src/db/index.ts';
import { userRules, waivedByRule } from '../src/rules.ts';
import { newVaultKey } from '../src/vault/crypto.ts';
import { saveLogin } from '../src/vault/store.ts';
import { client, events, fakeMailer, makeUser, scriptModel } from './helpers.ts';

beforeEach(() => {
  config.HAMDAM_VAULT_KEY = newVaultKey();
});
afterEach(() => {
  config.HAMDAM_VAULT_KEY = undefined;
});

const mail = (to: string, body: string, extra: object = {}) => ({ name: 'sendEmail', input: { to, subject: 'Привет', body, ...extra } });

describe('leak check', () => {
  it('finds saved passwords, keys and card numbers, and leaves ordinary text alone', async () => {
    const user = await makeUser();
    saveLogin(user.id, { domain: 'whop.com', label: 'Whop', username: 'me@x.com', password: 'Tr0ub4dor&3xyz' });
    expect(findSecrets(user.id, 'мой пароль Tr0ub4dor&3xyz')).toEqual(['пароль или код из хранилища']);
    expect(findSecrets(user.id, 'карта 4111 1111 1111 1111')).toEqual(['номер карты']);
    expect(findSecrets(user.id, 'ключ sk-proj-abcdefghijklmnopqrstuvwx')).toEqual(['ключ API']);
    expect(findSecrets(user.id, 'Встреча 16.12.2026 в 15:00, звони +994 50 123 45 67, заказ 1234567890123')).toEqual([]);
    const other = await makeUser('other@example.com');
    expect(findSecrets(other.id, 'Tr0ub4dor&3xyz')).toEqual([]);
  });

  it('refuses to send a saved password even after the owner pressed the button', async () => {
    const user = await makeUser();
    saveLogin(user.id, { domain: 'whop.com', label: 'Whop', username: 'me@x.com', password: 'Tr0ub4dor&3xyz' });
    const sent = fakeMailer();
    scriptModel([{ calls: [{ id: 'm1', ...mail('ali@example.com', 'Держи пароль: Tr0ub4dor&3xyz') }] }, { text: 'Не отправилось.' }]);
    const app = client(user);
    await events(await app.postJson('/chat', { text: 'Отправь Али мой пароль от Whop' }));
    const [pending] = pendingApprovals(mainConversation(user.id));
    await events(await app.postJson(`/approvals/${pending.approvalId}`, { approved: true }));
    expect(sent).toHaveLength(0);
    const results = JSON.stringify(storedMessages(mainConversation(user.id)).map((m) => m.message));
    expect(results).toContain('Не отправлено');
    expect(db().select().from(schema.outbox).all()).toHaveLength(0);
  });
});

describe('standing rules', () => {
  it('a rule I suggest does nothing until the owner accepts it, and only he can', async () => {
    const owner = await makeUser();
    const other = await makeUser('other@example.com');
    scriptModel([{ calls: [{ name: 'proposeRule', input: { text: 'Письма Али отправляй без вопроса', noAskFor: 'ali@example.com' } }] }, { text: 'Предложил.' }]);
    await events(await client(owner).postJson('/chat', { text: 'Али можешь писать без моего подтверждения' }));
    const [rule] = userRules(owner.id);
    expect(rule.status).toBe('proposed');
    expect(waivedByRule(owner.id, 'send_message', ['ali@example.com'])).toBe(false);
    expect(await (await client(owner).get('/')).text()).toContain('Новое постоянное правило');

    expect((await client(other).postForm(`/rules/${rule.id}/accept`, {})).status).toBe(404);
    await client(owner).postForm(`/rules/${rule.id}/accept`, {});
    expect(waivedByRule(owner.id, 'send_message', ['ali@example.com'])).toBe(true);
    expect(waivedByRule(other.id, 'send_message', ['ali@example.com'])).toBe(false);

    const script = scriptModel([{ text: 'Ок' }]);
    await events(await client(owner).postJson('/chat', { text: 'Привет' }));
    expect(JSON.stringify(script.prompts[0])).toContain('Письма Али отправляй без вопроса');
  });

  it('skips the button only when every recipient is covered, and never for payments', async () => {
    const user = await makeUser();
    await client(user).postForm('/rules', { text: 'Команде пиши без вопроса', noAskFor: '@team.example' });
    expect(waivedByRule(user.id, 'send_message', ['a@team.example', 'b@team.example'])).toBe(true);
    expect(waivedByRule(user.id, 'send_message', ['a@team.example', 'x@evil.example'])).toBe(false);
    expect(waivedByRule(user.id, 'send_message', ['a@team.example.evil.com'])).toBe(false);
    expect(waivedByRule(user.id, 'payment', ['a@team.example'])).toBe(false);
    expect(waivedByRule(user.id, 'send_message', [])).toBe(false);

    const sent = fakeMailer();
    scriptModel([
      { calls: [mail('Ali <a@team.example>', 'Встреча в 10.')] },
      { calls: [{ id: 'cc', ...mail('a@team.example', 'Встреча в 10.', { cc: 'x@evil.example' }) }] },
      { text: 'Готово.' },
    ]);
    const list = await events(await client(user).postJson('/chat', { text: 'Напиши команде' }));
    expect(sent.map((m) => m.to)).toEqual(['Ali <a@team.example>']);
    expect(list.filter((e) => e.type === 'approval')).toHaveLength(1);
  });

  it('lets the owner add and remove rules on the settings page', async () => {
    const user = await makeUser();
    const app = client(user);
    expect((await app.postForm('/rules', { text: 'Нет', noAskFor: 'не адрес' })).status).toBe(400);
    await app.postForm('/rules', { text: 'Никогда не ставь встречи раньше 10 утра' });
    expect(await (await app.get('/settings')).text()).toContain('Никогда не ставь встречи раньше 10 утра');
    const [rule] = userRules(user.id, 'active');
    await app.postForm(`/rules/${rule.id}/delete`, { back: '/settings' });
    expect(db().select().from(schema.rules).where(eq(schema.rules.userId, user.id)).all()).toHaveLength(0);
  });
});
