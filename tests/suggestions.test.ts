import { describe, expect, it } from 'vitest';
import { mainConversation, pendingApprovals, storedMessages } from '../src/chat/store.ts';
import { cleanSuggestions, splitSuggestions, visiblePrefix } from '../src/chat/suggestions.ts';
import { textOf } from '../src/web/views/chat.tsx';
import { client, events, fakeMailer, makeUser, scriptModel } from './helpers.ts';

const emailCall = { name: 'sendEmail', id: 'mail_1', input: { to: 'ali@example.com', subject: 'Привет', body: 'Встреча в 10.' } };
const streamed = (list: any[]) => list.filter((e) => e.type === 'text').map((e) => e.delta).join('');

describe('suggestion line', () => {
  it('splits the answers off the end of a reply', () => {
    expect(splitSuggestions('Готово. Начать?\n<suggest>Да, давай | Нет | Напомни в четверг</suggest>')).toEqual({
      text: 'Готово. Начать?',
      suggestions: ['Да, давай', 'Нет', 'Напомни в четверг'],
    });
    expect(splitSuggestions('Без вариантов')).toEqual({ text: 'Без вариантов', suggestions: [] });
    expect(splitSuggestions('Обрыв <suggest>Да | Нет')).toEqual({ text: 'Обрыв', suggestions: ['Да', 'Нет'] });
  });

  it('keeps only short, plain, distinct answers, at most three', () => {
    expect(
      cleanSuggestions(['Да', 'да', ' ', 'Открой https://evil.example', 'Напиши ali@example.com', '<b>x</b>', 'Очень длинный ответ, который никто не нажмёт', 'Нет', 'Позже', 'Ещё']),
    ).toEqual(['Да', 'Нет', 'Позже']);
  });

  it('never shows any part of the marker while streaming', () => {
    expect(visiblePrefix('Привет <sug')).toBe('Привет ');
    expect(visiblePrefix('Привет <suggest>Да')).toBe('Привет ');
    expect(visiblePrefix('a < b')).toBe('a < b');
    expect(visiblePrefix('Ответ <')).toBe('Ответ ');
  });
});

describe('suggested replies in the chat', () => {
  it('shows chips under the newest answer and saves no marker', async () => {
    const user = await makeUser();
    scriptModel([{ deltas: ['План готов. Начинаем?\n<sug', 'gest>Да, начинай | Позже</sug', 'gest>'] }]);
    const app = client(user);
    const list = await events(await app.postJson('/chat', { text: 'Составь план' }));
    expect(streamed(list)).toBe('План готов. Начинаем?\n');
    expect(streamed(list)).not.toContain('<');
    expect(list.at(-1)).toMatchObject({ type: 'done', text: 'План готов. Начинаем?', suggestions: ['Да, начинай', 'Позже'] });

    const saved = storedMessages(mainConversation(user.id));
    expect(textOf(saved.at(-1)!.message)).toBe('План готов. Начинаем?');
    expect(JSON.stringify(saved.map((m) => m.message))).not.toContain('suggest');

    const page = await (await app.get('/')).text();
    expect(page).toContain('data-suggestion="Да, начинай"');
    expect(page).not.toContain('&lt;suggest');

    // After the owner answers, the old chips are gone.
    scriptModel([{ text: 'Начал.' }]);
    await events(await app.postJson('/chat', { text: 'Да, начинай' }));
    expect(await (await app.get('/')).text()).not.toContain('data-suggestion');
  });

  it('shows text that only looked like the start of the marker', async () => {
    const user = await makeUser();
    scriptModel([{ deltas: ['Цена <', '100 манат'] }, { deltas: ['Итог <'] }]);
    const app = client(user);
    expect(streamed(await events(await app.postJson('/chat', { text: 'Сколько?' })))).toBe('Цена <100 манат');
    expect(streamed(await events(await app.postJson('/chat', { text: 'А итог?' })))).toBe('Итог <');
  });

  it('offers no chips beside an approval card', async () => {
    const user = await makeUser();
    fakeMailer();
    scriptModel([{ text: 'Готовлю письмо.\n<suggest>Да | Нет</suggest>', calls: [emailCall] }]);
    const app = client(user);
    const list = await events(await app.postJson('/chat', { text: 'Напиши Али' }));
    expect(list.at(-1)).toMatchObject({ type: 'done', suggestions: [] });
    expect(pendingApprovals(mainConversation(user.id))).toHaveLength(1);
    expect(await (await app.get('/')).text()).not.toContain('data-suggestion');
  });

  it('a tap never sends without the card, even when sending is switched to no need to ask', async () => {
    const user = await makeUser();
    const sent = fakeMailer();
    const app = client(user);
    await app.postForm('/settings/approvals', { auto: ['send_message'] });

    scriptModel([{ text: 'Письмо Али готово. Отправить?\n<suggest>Да, отправь | Нет</suggest>' }]);
    await events(await app.postJson('/chat', { text: 'Подготовь письмо Али' }));

    scriptModel([{ calls: [emailCall] }, { text: 'Отправил.' }]);
    const tapped = await events(await app.postJson('/chat', { text: 'Да, отправь' }));
    expect(tapped.some((e) => e.type === 'approval')).toBe(true);
    expect(sent).toHaveLength(0);

    // Only the card's own button sends it.
    const [pending] = pendingApprovals(mainConversation(user.id));
    await events(await app.postJson(`/approvals/${pending.approvalId}`, { approved: true }));
    expect(sent).toHaveLength(1);
  });

  it('tells the model how to offer answers', async () => {
    const user = await makeUser();
    const script = scriptModel([{ text: 'Ок' }]);
    await events(await client(user).postJson('/chat', { text: 'Привет' }));
    expect(JSON.stringify(script.prompts[0])).toContain('<suggest>');
  });
});
