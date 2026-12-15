import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mainConversation, pendingApprovals } from '../src/chat/store.ts';
import { db, schema } from '../src/db/index.ts';
import { useHttp } from '../src/http.ts';
import { notify } from '../src/notify.ts';
import { useTelegramToken } from '../src/telegram/api.ts';
import { createLinkCode, handleUpdate, type Update } from '../src/telegram/bot.ts';
import { splitText, toTelegramHtml } from '../src/telegram/format.ts';
import { signInitData, verifyInitData } from '../src/telegram/miniapp.ts';
import { useTranscriber } from '../src/telegram/voice.ts';
import { eq } from 'drizzle-orm';
import { client, fakeMailer, makeUser, scriptModel } from './helpers.ts';

const TOKEN = '123:test-token';
const OWNER = 5001;
const emailCall = { name: 'sendEmail', id: 'mail_1', input: { to: 'ali@example.com', subject: 'Привет', body: 'Встреча в 10.' } };

type Call = { method: string; params: any };

/** A fake Bot API that records every call. */
function fakeTelegram(options: { draftsFail?: boolean } = {}) {
  const calls: Call[] = [];
  let id = 100;
  useTelegramToken(TOKEN);
  useHttp((async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/file/bot')) return new Response(Buffer.from('voice-bytes'));
    const method = url.split('/').at(-1)!;
    const params = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, params });
    const json = (result: unknown) => new Response(JSON.stringify({ ok: true, result }));
    if (method === 'sendMessageDraft' && options.draftsFail) return new Response(JSON.stringify({ ok: false, error_code: 400, description: 'method not found' }));
    if (method === 'sendMessage') return json({ message_id: ++id });
    if (method === 'getFile') return json({ file_path: 'voice/file_1.oga' });
    return json(true);
  }) as typeof fetch);
  const sent = () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.params);
  const texts = () => sent().map((p) => String(p.text));
  return { calls, sent, texts };
}

let updateId = 1;
const message = (text: string, from = OWNER, extra: object = {}): Update => ({
  update_id: updateId++,
  message: { message_id: updateId, chat: { id: from, type: 'private' }, from: { id: from }, text, ...extra },
});
const press = (data: string, messageId = 1, from = OWNER): Update => ({
  update_id: updateId++,
  callback_query: { id: `q${updateId}`, from: { id: from }, data, message: { message_id: messageId, chat: { id: from, type: 'private' } } },
});

async function linkedOwner() {
  const user = await makeUser();
  return db().update(schema.users).set({ telegramId: String(OWNER) }).where(eq(schema.users.id, user.id)).returning().get();
}

describe('telegram text', () => {
  it('turns Markdown into Telegram HTML and splits long answers', () => {
    expect(toTelegramHtml('**Важно:** <b> & `код`')).toBe('<b>Важно:</b> &lt;b&gt; &amp; <code>код</code>');
    const parts = splitText('абв '.repeat(3000));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 4000)).toBe(true);
  });
});

describe('telegram linking', () => {
  it('ignores strangers and links the owner with a one-time code', async () => {
    const user = await makeUser();
    const tg = fakeTelegram();
    scriptModel([{ text: 'Не должен отвечать' }]);

    await handleUpdate(message('Привет', 999));
    expect(tg.texts().at(-1)).toContain('личный бот');

    const code = createLinkCode(user.id);
    await handleUpdate(message(`/start ${code}`));
    expect(tg.texts().at(-1)).toContain('бот подключён');
    expect(db().select().from(schema.users).get()?.telegramId).toBe(String(OWNER));

    // The same code can't link anyone else.
    await handleUpdate(message(`/start ${code}`, 777));
    expect(tg.texts().at(-1)).toContain('личный бот');
    expect(db().select().from(schema.users).get()?.telegramId).toBe(String(OWNER));
  });

  it('links from the settings page', async () => {
    const user = await makeUser();
    fakeTelegram();
    const page = await (await client(user).postForm('/telegram/link', {})).text();
    expect(page).toMatch(/\/start [\w-]+/);
  });
});

describe('telegram chat', () => {
  it('answers the owner, streams a draft and puts quick replies under the answer', async () => {
    await linkedOwner();
    const tg = fakeTelegram();
    scriptModel([{ deltas: ['Готово. ', 'Начать?'], text: 'x' }, { text: 'Начинаю.' }]);
    // deltas win over text in the script
    await handleUpdate(message('Сделай план'));
    expect(tg.calls.some((c) => c.method === 'sendMessageDraft' && c.params.can_stop === true)).toBe(true);
    expect(tg.texts().at(-1)).toContain('Готово. Начать?');
  });

  it('a quick reply is only words: it never approves an email', async () => {
    await linkedOwner();
    const sentMail = fakeMailer();
    const tg = fakeTelegram();
    scriptModel([{ text: 'Отправить письмо Али?\n<suggest>Да | Нет</suggest>' }, { calls: [emailCall] }, { text: 'Отправил.' }]);

    await handleUpdate(message('Напиши Али'));
    const keyboard = tg.sent().at(-1)!.reply_markup.inline_keyboard[0];
    expect(keyboard.map((b: any) => b.text)).toEqual(['Да', 'Нет']);

    await handleUpdate(press(keyboard[0].callback_data));
    // The model asked for the email; it waits on a card.
    expect(sentMail).toHaveLength(0);
    const card = tg.sent().find((p) => String(p.text).includes('Нужно твоё решение'));
    expect(card).toBeDefined();
    expect(card!.reply_markup.inline_keyboard[0].map((b: any) => b.text)).toEqual(['Да, делай', 'Нет']);
  });

  it('sends the email once after a press of «Да, делай» on the card', async () => {
    const user = await linkedOwner();
    const sentMail = fakeMailer();
    const tg = fakeTelegram();
    scriptModel([{ calls: [emailCall] }, { text: 'Отправил.' }]);

    await handleUpdate(message('Напиши Али про встречу'));
    expect(sentMail).toHaveLength(0);
    const [pending] = pendingApprovals(mainConversation(user.id));
    const key = createHash('sha256').update(pending.approvalId).digest('hex').slice(0, 12);

    await handleUpdate(press(`a:1:${key}`));
    expect(sentMail).toEqual([{ to: 'ali@example.com', subject: 'Привет', body: 'Встреча в 10.' }]);
    expect(tg.texts().at(-1)).toContain('Отправил.');

    await handleUpdate(press(`a:1:${key}`));
    expect(sentMail).toHaveLength(1);
  });

  it('a typed «да» while a card waits sends nothing and closes the card', async () => {
    const user = await linkedOwner();
    const sentMail = fakeMailer();
    fakeTelegram();
    scriptModel([{ calls: [emailCall] }, { text: 'Хорошо.' }]);

    await handleUpdate(message('Напиши Али'));
    expect(pendingApprovals(mainConversation(user.id))).toHaveLength(1);
    await handleUpdate(message('да'));
    expect(sentMail).toHaveLength(0);
    expect(pendingApprovals(mainConversation(user.id))).toHaveLength(0);
  });

  it('falls back to an edited message when drafts are not available', async () => {
    await linkedOwner();
    const tg = fakeTelegram({ draftsFail: true });
    scriptModel([{ text: 'Ответ без черновика' }]);
    await handleUpdate(message('Привет'));
    const first = tg.sent()[0];
    expect(first.reply_markup.inline_keyboard[0][0].callback_data).toBe('x');
    expect(tg.calls.some((c) => c.method === 'editMessageText' && String(c.params.text).includes('Ответ без черновика'))).toBe(true);
  });

  it('turns a voice message into text and answers it', async () => {
    await linkedOwner();
    const tg = fakeTelegram();
    let heardBytes = '';
    useTranscriber(async (audio) => {
      heardBytes = audio.toString();
      return 'Какие у меня задачи';
    });
    const script = scriptModel([{ text: 'Задач нет.' }]);
    await handleUpdate(message('', OWNER, { text: undefined, voice: { file_id: 'v1', mime_type: 'audio/ogg', file_size: 1000 } }));
    expect(heardBytes).toBe('voice-bytes');
    expect(tg.texts().some((t) => t.includes('Ты сказал:') && t.includes('Какие у меня задачи'))).toBe(true);
    expect(JSON.stringify(script.prompts[0])).toContain('Какие у меня задачи');
    expect(tg.texts().at(-1)).toContain('Задач нет.');
  });

  it('sends task notifications to the linked chat with a button', async () => {
    const user = await linkedOwner();
    const tg = fakeTelegram();
    await notify(user, { title: 'Задача готова', body: 'Отчёт **готов**', url: '/tasks/7' });
    const last = tg.sent().at(-1)!;
    expect(last.chat_id).toBe(OWNER);
    expect(last.text).toContain('<b>Задача готова</b>');
    expect(last.reply_markup.inline_keyboard[0][0].callback_data).toBe('t:7');
  });
});

describe('telegram mini app', () => {
  const fields = (id: number, age = 0) => ({ auth_date: String(Math.floor(Date.now() / 1000) - age), user: JSON.stringify({ id, first_name: 'M' }), query_id: 'q' });

  it('checks the signature and the age of init data', () => {
    expect(verifyInitData(signInitData(fields(OWNER), TOKEN), TOKEN)).toBe(OWNER);
    expect(verifyInitData(signInitData(fields(OWNER), 'other:token'), TOKEN)).toBeUndefined();
    expect(verifyInitData(signInitData(fields(OWNER, 3 * 86400), TOKEN), TOKEN)).toBeUndefined();
    const forged = signInitData(fields(OWNER), TOKEN).replace(encodeURIComponent(`"id":${OWNER}`), encodeURIComponent('"id":1'));
    expect(verifyInitData(forged, TOKEN)).toBeUndefined();
  });

  it('signs in only the linked owner', async () => {
    await linkedOwner();
    useTelegramToken(TOKEN);
    const app = client();
    const owner = await app.postJson('/tg/auth', { initData: signInitData(fields(OWNER), TOKEN) });
    expect(owner.status).toBe(200);
    expect(owner.headers.get('set-cookie')).toContain('hamdam_session=');
    const stranger = await app.postJson('/tg/auth', { initData: signInitData(fields(999), TOKEN) });
    expect(stranger.status).toBe(403);
    expect((await app.get('/tg')).status).toBe(200);
  });
});
