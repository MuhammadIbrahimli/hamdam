import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq, ne } from 'drizzle-orm';
import { modelSpec } from '../ai/model.ts';
import { approvalCards, routeDecision, type ApprovalCard } from '../chat/approvals.ts';
import { currentSuggestions, mainConversation, storedMessages } from '../chat/store.ts';
import { runTurn, TurnError, type TurnEvent, type TurnInput, type TurnOptions, type UserPart } from '../chat/turn.ts';
import { config } from '../config.ts';
import { db, schema } from '../db/index.ts';
import type { Task, User } from '../db/schema.ts';
import { registerNotifier, type Notification } from '../notify.ts';
import { findTask, messageTask } from '../tasks.ts';
import { downloadFile, telegramToken, tg, TelegramError, type Keyboard } from './api.ts';
import { escapeHtml, shorten, splitText, toTelegramHtml } from './format.ts';
import { speechToText, voiceReady } from './voice.ts';

/*
 * Hamdam in Telegram. The bot asks Telegram for new messages itself (long
 * polling), so the laptop needs no public address. It answers only the one
 * Telegram account linked on the settings page; everyone else gets a short
 * note and nothing more.
 *
 * Safety is the same as on the web: a press of "Да, делай" on a card is the
 * only yes. Quick-reply buttons and typed words are just words.
 */

// ---------- Linking an account ----------

const LINK_MINUTES = 10;
const codes = new Map<string, { userId: number; expires: number }>();

/** A one-time code for /start, valid for ten minutes. */
export function createLinkCode(userId: number): string {
  for (const [code, entry] of codes) if (entry.userId === userId || entry.expires < Date.now()) codes.delete(code);
  const code = randomBytes(9).toString('base64url');
  codes.set(code, { userId, expires: Date.now() + LINK_MINUTES * 60_000 });
  return code;
}

function useLinkCode(code: string, telegramId: number): User | undefined {
  const entry = codes.get(code);
  codes.delete(code);
  if (!entry || entry.expires < Date.now()) return undefined;
  const id = String(telegramId);
  // One Telegram account belongs to one owner.
  db().update(schema.users).set({ telegramId: null }).where(and(eq(schema.users.telegramId, id), ne(schema.users.id, entry.userId))).run();
  return db().update(schema.users).set({ telegramId: id }).where(eq(schema.users.id, entry.userId)).returning().get();
}

export function unlinkTelegram(userId: number): void {
  db().update(schema.users).set({ telegramId: null }).where(eq(schema.users.id, userId)).run();
}

function ownerFor(telegramId: number | undefined): User | undefined {
  if (!telegramId) return undefined;
  return db().select().from(schema.users).where(eq(schema.users.telegramId, String(telegramId))).get();
}

// ---------- Bot info and the menu ----------

export const bot: { username?: string; running: boolean; error?: string } = { running: false };

export const commands = [
  { command: 'tasks', description: 'Задачи и где они стоят' },
  { command: 'waiting', description: 'Что ждёт меня' },
  { command: 'app', description: 'Открыть Hamdam' },
  { command: 'stop', description: 'Остановить ответ' },
  { command: 'help', description: 'Что умеет бот' },
];

/** The Mini App's address, when the laptop has a public https address. */
export function miniAppUrl(): string | undefined {
  return config.HAMDAM_PUBLIC_URL ? `${config.HAMDAM_PUBLIC_URL}/tg` : undefined;
}

async function setMenuButton(chatId: number): Promise<void> {
  const url = miniAppUrl();
  const menu_button = url ? { type: 'web_app', text: config.HAMDAM_NAME, web_app: { url } } : { type: 'commands' };
  await tg('setChatMenuButton', { chat_id: chatId, menu_button }).catch(() => undefined);
}

// ---------- Sending ----------

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

type Sent = { message_id: number };

/** Sends HTML; if Telegram can't parse it, sends the same words as plain text. */
export async function sendHtml(chatId: number, html: string, keyboard?: Keyboard | Record<string, unknown>): Promise<Sent> {
  const reply_markup = Array.isArray(keyboard) ? { inline_keyboard: keyboard } : keyboard;
  const base = { chat_id: chatId, link_preview_options: { is_disabled: true }, ...(reply_markup ? { reply_markup } : {}) };
  try {
    return await tg<Sent>('sendMessage', { ...base, text: html, parse_mode: 'HTML' });
  } catch (error) {
    if (error instanceof TelegramError && error.code === 400) return tg<Sent>('sendMessage', { ...base, text: plain(html) });
    throw error;
  }
}

async function editHtml(chatId: number, messageId: number, html: string, keyboard?: Keyboard): Promise<void> {
  const base = { chat_id: chatId, message_id: messageId, link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: keyboard ?? [] } };
  try {
    await tg('editMessageText', { ...base, text: html, parse_mode: 'HTML' });
  } catch (error) {
    if (!(error instanceof TelegramError) || error.code !== 400 || /not modified/.test(error.message)) return;
    await tg('editMessageText', { ...base, text: plain(html) }).catch(() => undefined);
  }
}

/** The model's Markdown as one or more messages; the buttons go under the last one. */
async function sendAnswer(chatId: number, markdown: string, keyboard?: Keyboard): Promise<void> {
  const parts = splitText(markdown);
  for (const [i, part] of parts.entries()) await sendHtml(chatId, toTelegramHtml(part), i === parts.length - 1 ? keyboard : undefined);
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);

function suggestionKeyboard(list: string[]): Keyboard | undefined {
  if (!list.length) return undefined;
  const key = hash(list.join('\n'));
  return [list.map((text, i) => ({ text, callback_data: `s:${i}:${key}` }))];
}

// ---------- Approval cards ----------

const shownCards = new Set<string>();

function cardHtml(card: ApprovalCard): string {
  const lines = [`<b>${card.taskTitle ? `Задача «${escapeHtml(card.taskTitle)}» · ` : ''}Нужно твоё решение</b>`, '', `<b>${escapeHtml(card.label)}</b>`];
  if (card.reason) lines.push(escapeHtml(card.reason));
  if (card.input && typeof card.input === 'object') {
    lines.push('');
    for (const [key, value] of Object.entries(card.input as Record<string, unknown>).slice(0, 8)) {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      lines.push(`<b>${escapeHtml(key)}:</b> ${escapeHtml(shorten(text ?? '', 600))}`);
    }
  }
  return shorten(lines.join('\n'), 3800);
}

async function sendCard(chatId: number, card: ApprovalCard): Promise<void> {
  shownCards.add(card.approvalId);
  const key = hash(card.approvalId);
  await sendHtml(chatId, cardHtml(card), [
    [
      { text: 'Да, делай', callback_data: `a:1:${key}` },
      { text: 'Нет', callback_data: `a:0:${key}` },
    ],
  ]);
}

// ---------- One chat turn, streamed ----------

const running = new Map<number, AbortController>();
let draftsWork = true;

/** For tests: start each test with drafts on. */
export function resetTelegramState(): void {
  draftsWork = true;
  codes.clear();
  shownCards.clear();
  running.clear();
}

async function respond(user: User, chatId: number, input: TurnInput, options: TurnOptions = {}): Promise<void> {
  const controller = new AbortController();
  running.get(chatId)?.abort();
  running.set(chatId, controller);
  const conversationId = options.conversationId ?? mainConversation(user.id);
  const draftId = randomInt(1, 2 ** 31 - 1);
  let streamed: Sent | undefined;
  let text = '';
  let flushedAt = 0;
  let flushing: Promise<void> | undefined;
  let error: string | undefined;
  let done: Extract<TurnEvent, { type: 'done' }> | undefined;

  const typing = setInterval(() => void tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined), 4500);
  void tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);

  // Words appear as they are written: a draft in new Telegram, an edited message in older ones.
  const flush = async (): Promise<void> => {
    const preview = shorten(text, 4000);
    if (!preview.trim()) return;
    if (draftsWork) {
      try {
        await tg('sendMessageDraft', { chat_id: chatId, draft_id: draftId, text: preview, can_stop: true });
        return;
      } catch {
        draftsWork = false;
      }
    }
    const stop = [[{ text: 'Остановить', callback_data: 'x' }]];
    if (!streamed) streamed = await tg<Sent>('sendMessage', { chat_id: chatId, text: preview, reply_markup: { inline_keyboard: stop } }).catch(() => undefined);
    else await tg('editMessageText', { chat_id: chatId, message_id: streamed.message_id, text: preview, reply_markup: { inline_keyboard: stop } }).catch(() => undefined);
  };

  try {
    for await (const event of runTurn(user, input, { ...options, conversationId, signal: controller.signal })) {
      if (event.type === 'text') {
        text += event.delta;
        if (!flushing && Date.now() - flushedAt > (draftsWork ? 600 : 1500)) {
          flushedAt = Date.now();
          flushing = flush().finally(() => (flushing = undefined));
        }
      } else if (event.type === 'error') {
        error = event.message;
      } else if (event.type === 'done') {
        done = event;
      }
    }
  } catch (caught) {
    error = caught instanceof TurnError && caught.message === 'busy' ? 'busy' : caught instanceof Error ? caught.message : String(caught);
  } finally {
    clearInterval(typing);
    await flushing;
    if (running.get(chatId) === controller) running.delete(chatId);
  }

  const stopped = controller.signal.aborted;
  const finalText = (done?.text ?? text).trim();
  const keyboard = stopped ? undefined : suggestionKeyboard(done?.suggestions ?? []);
  let body = finalText;
  if (stopped) body = `${finalText}\n\n_Остановлено._`.trim();
  else if (error === 'busy') body = 'Я ещё отвечаю на прошлое сообщение. Напиши ещё раз через минуту.';
  else if (error && !finalText) body = `Не получилось ответить: ${shorten(error, 300)}`;
  else if (done?.stepLimited) body = `${finalText}\n\n_Я сделал много шагов подряд и остановился. Напиши «продолжай», если нужно дальше._`;

  if (streamed) {
    // The streamed message becomes the first part of the answer.
    const parts = splitText(body);
    await editHtml(chatId, streamed.message_id, toTelegramHtml(parts[0] ?? '…'), parts.length === 1 ? keyboard : undefined);
    for (const [i, part] of parts.slice(1).entries()) await sendHtml(chatId, toTelegramHtml(part), i === parts.length - 2 ? keyboard : undefined);
  } else if (body) {
    await sendAnswer(chatId, body, keyboard);
  }

  if (!stopped && (done?.approvals ?? 0) > 0) {
    for (const card of approvalCards(user).filter((c) => c.conversationId === conversationId)) await sendCard(chatId, card);
  }
}

/** Stops the answer being written in this chat, if any. */
function stopAnswer(chatId?: number): boolean {
  if (chatId !== undefined) {
    const controller = running.get(chatId);
    controller?.abort();
    return !!controller;
  }
  for (const controller of running.values()) controller.abort();
  return running.size > 0;
}

// ---------- Tasks ----------

const stateLabel: Record<Task['state'], string> = {
  working: 'Работаю',
  needs_you: 'Ждёт тебя',
  stopped: 'Остановлена',
  done: 'Готово',
};

function openTasks(user: User): Task[] {
  return db()
    .select()
    .from(schema.tasks)
    .where(and(eq(schema.tasks.userId, user.id), ne(schema.tasks.state, 'done')))
    .orderBy(desc(schema.tasks.updatedAt))
    .all();
}

async function showTasks(user: User, chatId: number): Promise<void> {
  const tasks = openTasks(user);
  if (!tasks.length) {
    await sendHtml(chatId, 'Открытых задач нет. Напиши, что сделать, и я начну.');
    return;
  }
  const order = { needs_you: 0, stopped: 1, working: 2, done: 3 } as const;
  const sorted = [...tasks].sort((a, b) => order[a.state] - order[b.state]);
  const waiting = tasks.filter((t) => t.state === 'needs_you').length;
  const lines = [`<b>Задачи: ${tasks.length}</b>${waiting ? `, ждут тебя: ${waiting}` : ''}`, ''];
  for (const task of sorted.slice(0, 15)) {
    lines.push(`<b>${escapeHtml(stateLabel[task.state])}</b> · ${escapeHtml(task.title)}`);
  }
  await sendHtml(
    chatId,
    lines.join('\n'),
    sorted.slice(0, 10).map((t) => [{ text: shorten(t.title, 40), callback_data: `t:${t.id}` }]),
  );
}

async function showTask(user: User, chatId: number, taskId: number, editId?: number): Promise<void> {
  const task = findTask(user.id, taskId);
  if (!task) {
    await sendHtml(chatId, 'Такой задачи нет.');
    return;
  }
  const lines = [`<b>${escapeHtml(task.title)}</b>`, escapeHtml(stateLabel[task.state])];
  if (task.question) lines.push('', `<b>Вопрос:</b> ${escapeHtml(task.question)}`);
  if (task.steps.length) {
    lines.push('');
    for (const step of task.steps.slice(0, 12)) lines.push(`${step.done ? '✓' : '○'} ${escapeHtml(step.text)}${step.outcome ? `: ${escapeHtml(step.outcome)}` : ''}`);
  }
  if (task.report) lines.push('', `<b>Последний отчёт</b>`, toTelegramHtml(shorten(task.report, 1500)));
  const keyboard: Keyboard = [
    [
      { text: 'Написать в задачу', callback_data: `w:${task.id}` },
      { text: 'Обновить', callback_data: `t:${task.id}` },
    ],
    [{ text: 'Все задачи', callback_data: 'l' }],
  ];
  const html = shorten(lines.join('\n'), 3900);
  if (editId) await editHtml(chatId, editId, html, keyboard);
  else await sendHtml(chatId, html, keyboard);
  for (const card of approvalCards(user, task.id)) await sendCard(chatId, card);
}

async function showWaiting(user: User, chatId: number): Promise<void> {
  const cards = approvalCards(user);
  const asking = openTasks(user).filter((t) => t.state === 'needs_you' && !cards.some((c) => c.taskId === t.id));
  if (!cards.length && !asking.length) {
    await sendHtml(chatId, 'Сейчас ничего не ждёт тебя.');
    return;
  }
  for (const card of cards) await sendCard(chatId, card);
  for (const task of asking) {
    await sendHtml(chatId, `<b>${escapeHtml(task.title)}</b>\n${escapeHtml(task.question ?? 'Ждёт твоего ответа.')}`, [
      [
        { text: 'Ответить', callback_data: `w:${task.id}` },
        { text: 'Открыть', callback_data: `t:${task.id}` },
      ],
    ]);
  }
}

// ---------- Files and voice ----------

const SAFE = /[^\p{L}\p{N}._-]+/gu;
const textTypes = /^(text\/|application\/(json|xml|csv))/;

async function saveFile(data: Buffer, name: string): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const dir = path.join(config.DATA_DIR, 'files', 'telegram', day);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${name.replace(SAFE, '_').slice(-80) || 'file'}`);
  await writeFile(file, data);
  return file;
}

/** What the model can see of a file: a picture, a PDF, or the text inside. */
function attachmentFor(user: User, data: Buffer, mediaType: string, name: string): UserPart | undefined {
  const provider = modelSpec('main', user).provider;
  const sees = provider === 'openai' || provider === 'anthropic' || provider === 'test';
  if (mediaType.startsWith('image/') && sees && data.length <= 5_000_000) return { type: 'image', image: data.toString('base64'), mediaType };
  if (mediaType === 'application/pdf' && sees && data.length <= 10_000_000) return { type: 'file', data: data.toString('base64'), mediaType, filename: name };
  if ((textTypes.test(mediaType) || /\.(md|txt|csv|json|log)$/i.test(name)) && data.length <= 100_000) {
    return { type: 'text', text: `Файл «${name}»:\n\n${data.toString('utf8')}` };
  }
  return undefined;
}

// ---------- Updates ----------

type TgUser = { id: number; is_bot?: boolean };
type TgMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  caption?: string;
  voice?: { file_id: string; mime_type?: string; file_size?: number };
  audio?: { file_id: string; mime_type?: string; file_size?: number; file_name?: string };
  photo?: { file_id: string; file_size?: number }[];
  document?: { file_id: string; mime_type?: string; file_size?: number; file_name?: string };
  reply_to_message?: TgMessage;
};
type TgCallback = { id: string; from: TgUser; data?: string; message?: TgMessage };
export type Update = {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
  stopped_message_generation?: Record<string, any>;
};

const help = [
  '<b>Я на связи.</b> Пиши как в чате: я отвечаю, веду задачи и спрашиваю кнопкой перед тем, как что-то отправить, оплатить или удалить.',
  '',
  'Голосовые и файлы тоже можно. Кнопки под ответом это быстрые ответы, а «Да, делай» на карточке это твоё согласие.',
  '',
  '/tasks задачи · /waiting что ждёт тебя · /stop остановить ответ',
].join('\n');

async function onMessage(msg: TgMessage): Promise<void> {
  if (msg.chat.type !== 'private' || !msg.from || msg.from.is_bot) return;
  const chatId = msg.chat.id;
  const text = (msg.text ?? '').trim();
  const user = ownerFor(msg.from.id);

  if (!user) {
    const code = /^\/start\s+(\S+)/.exec(text)?.[1];
    const linked = code ? useLinkCode(code, msg.from.id) : undefined;
    if (linked) {
      await setMenuButton(chatId);
      await sendHtml(chatId, `Готово, ${escapeHtml(linked.name)}, бот подключён.\n\n${help}`, appButton());
    } else {
      await sendHtml(chatId, 'Это личный бот Hamdam. Подключить его можно только в настройках Hamdam, в разделе Telegram.');
    }
    return;
  }

  const command = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
  switch (command?.[1]) {
    case 'start':
    case 'help':
      await setMenuButton(chatId);
      await sendHtml(chatId, help, appButton());
      return;
    case 'tasks':
      await showTasks(user, chatId);
      return;
    case 'waiting':
      await showWaiting(user, chatId);
      return;
    case 'app':
      await sendHtml(chatId, miniAppUrl() ? 'Hamdam целиком, как на компьютере:' : appMissing, appButton());
      return;
    case 'stop':
      if (!stopAnswer(chatId)) await sendHtml(chatId, 'Сейчас я ничего не пишу.');
      return;
  }

  // An answer to "Написать в задачу" goes to that task's worker.
  const reply = msg.reply_to_message;
  const taskRef = reply?.from?.is_bot ? /Задача #(\d+)/.exec(reply.text ?? '')?.[1] : undefined;
  if (taskRef && text) {
    const task = findTask(user.id, Number(taskRef));
    if (task) {
      messageTask(user, task, text, 'owner');
      await sendHtml(chatId, `Передал в задачу «${escapeHtml(task.title)}». Напишу, когда будет результат.`);
      return;
    }
  }

  if (msg.voice || msg.audio) {
    const voice = (msg.voice ?? msg.audio)!;
    if (!voiceReady()) {
      await sendHtml(chatId, 'Голосовые пока не включены: для них нужен OPENAI_API_KEY в файле .env на ноутбуке. Напиши текстом.');
      return;
    }
    if ((voice.file_size ?? 0) > 20_000_000) {
      await sendHtml(chatId, 'Это голосовое слишком длинное для бота. Запиши покороче.');
      return;
    }
    void tg('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
    const { data } = await downloadFile(voice.file_id);
    const heard = await speechToText(data, voice.mime_type ?? 'audio/ogg').catch(() => '');
    if (!heard) {
      await sendHtml(chatId, 'Не разобрал голосовое. Попробуй ещё раз или напиши текстом.');
      return;
    }
    await sendHtml(chatId, `<i>Ты сказал:</i> ${escapeHtml(heard)}`);
    await respond(user, chatId, { kind: 'text', text: heard });
    return;
  }

  const photo = msg.photo?.at(-1);
  const doc = msg.document;
  if (photo || doc) {
    const size = photo?.file_size ?? doc?.file_size ?? 0;
    if (size > 20_000_000) {
      await sendHtml(chatId, 'Файл больше 20 МБ, бот такие получить не может. Положи его на компьютер или в облако и скажи где.');
      return;
    }
    const name = doc?.file_name ?? 'photo.jpg';
    const mediaType = doc?.mime_type ?? 'image/jpeg';
    const { data } = await downloadFile((photo ?? doc)!.file_id);
    const saved = await saveFile(data, name);
    const part = attachmentFor(user, data, mediaType, name);
    const words = (msg.caption ?? '').trim() || 'Посмотри, что я прислал.';
    const note = `[Прислал файл «${name}», ${Math.ceil(data.length / 1024)} КБ, сохранён на ноутбуке: ${saved}]`;
    await respond(user, chatId, {
      kind: 'text',
      text: part ? words : `${words}\n\n${note}\n(Модель не может открыть этот файл прямо в чате.)`,
      attachments: part ? [part] : undefined,
      attachmentNote: note,
    });
    return;
  }

  if (!text) return;
  await respond(user, chatId, { kind: 'text', text });
}

const appMissing =
  'Hamdam внутри Telegram ещё не включён: нужен постоянный https-адрес ноутбука (HAMDAM_PUBLIC_URL в .env). Как его сделать, написано в настройках Hamdam, раздел Telegram.';

function appButton(): Record<string, unknown> | undefined {
  const url = miniAppUrl();
  return url ? { inline_keyboard: [[{ text: `Открыть ${config.HAMDAM_NAME}`, web_app: { url } }]] } : undefined;
}

async function onCallback(query: TgCallback): Promise<void> {
  const user = ownerFor(query.from.id);
  const chatId = query.message?.chat.id;
  const answer = (text?: string) => tg('answerCallbackQuery', { callback_query_id: query.id, ...(text ? { text } : {}) }).catch(() => undefined);
  if (!user || chatId === undefined || query.message?.chat.type !== 'private') {
    await answer('Это личный бот.');
    return;
  }
  const [kind, a, b] = (query.data ?? '').split(':');
  const messageId = query.message.message_id;

  switch (kind) {
    case 'a': {
      // The one yes: a press on the card itself.
      const card = approvalCards(user).find((c) => hash(c.approvalId) === b);
      if (!card) {
        await answer('Эта карточка уже неактуальна.');
        await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => undefined);
        return;
      }
      const approved = a === '1';
      const decision = routeDecision(user, card.approvalId, approved);
      if (decision.kind === 'not-pending') {
        await answer('Эта карточка уже неактуальна.');
        return;
      }
      await answer(approved ? 'Делаю' : 'Не делаю');
      await editHtml(chatId, messageId, `${cardHtml(card)}\n\n<i>${approved ? 'Ты нажал «Да, делай»' : 'Ты нажал «Нет»'}</i>`);
      if (decision.kind === 'turn') {
        await respond(user, chatId, { kind: 'approval', approvalId: card.approvalId, approved }, { conversationId: decision.conversationId, channel: decision.channel });
      } else {
        await sendHtml(chatId, `Передал в задачу «${escapeHtml(card.taskTitle ?? '')}». Напишу, когда будет результат.`);
      }
      return;
    }
    case 's': {
      // A quick reply is only words, sent as if typed; it never approves anything.
      const list = currentSuggestions(storedMessages(mainConversation(user.id)));
      const text = list[Number(a)];
      if (!text || hash(list.join('\n')) !== b) {
        await answer('Эти варианты уже устарели.');
        return;
      }
      await answer();
      await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => undefined);
      await sendHtml(chatId, `<i>Ты:</i> ${escapeHtml(text)}`);
      await respond(user, chatId, { kind: 'text', text });
      return;
    }
    case 't':
      await answer();
      await showTask(user, chatId, Number(a), messageId);
      return;
    case 'l':
      await answer();
      await showTasks(user, chatId);
      return;
    case 'w': {
      const task = findTask(user.id, Number(a));
      await answer();
      if (!task) return;
      await sendHtml(chatId, `Задача #${task.id} «${escapeHtml(task.title)}». Напиши ответом на это сообщение, что передать.`, {
        force_reply: true,
        input_field_placeholder: 'Сообщение в задачу',
      });
      return;
    }
    case 'x':
      await answer(stopAnswer(chatId) ? 'Останавливаю' : 'Уже закончил');
      return;
    default:
      await answer();
  }
}

const chains = new Map<number, Promise<void>>();

/**
 * Handles one update. Stops are handled at once; everything else waits its
 * turn per chat, so answers come in the order the messages were sent.
 */
export function handleUpdate(update: Update): Promise<void> {
  const stop = update.stopped_message_generation;
  if (stop) {
    const owner = ownerFor(stop.from?.id ?? stop.user?.id ?? stop.chat?.id ?? stop.chat_id);
    if (owner) stopAnswer(stop.chat?.id ?? stop.chat_id);
    return Promise.resolve();
  }
  const query = update.callback_query;
  if (query?.data === 'x') return onCallback(query).catch(logError);
  if (update.message?.text?.trim().startsWith('/stop')) return onMessage(update.message).catch(logError);

  const chatId = update.message?.chat.id ?? query?.message?.chat.id;
  if (chatId === undefined) return Promise.resolve();
  const work = (chains.get(chatId) ?? Promise.resolve()).then(() => (update.message ? onMessage(update.message) : query ? onCallback(query) : undefined)).catch(logError);
  chains.set(chatId, work);
  void work.finally(() => chains.get(chatId) === work && chains.delete(chatId));
  return work;
}

function logError(error: unknown): void {
  console.warn('Telegram:', error instanceof Error ? error.message : error);
}

// ---------- Notifications ----------

registerNotifier(async (user: User, notification: Notification) => {
  if (!user.telegramId || !telegramToken()) return;
  const chatId = Number(user.telegramId);
  const taskId = Number(/^\/tasks\/(\d+)/.exec(notification.url ?? '')?.[1] ?? NaN);
  const keyboard: Keyboard | undefined = Number.isFinite(taskId) ? [[{ text: 'Открыть задачу', callback_data: `t:${taskId}` }]] : undefined;
  const title = notification.title === config.HAMDAM_NAME ? '' : `<b>${escapeHtml(notification.title)}</b>\n`;
  await sendHtml(chatId, `${title}${toTelegramHtml(notification.body)}`, keyboard).catch(logError);
  if (Number.isFinite(taskId)) {
    for (const card of approvalCards(user, taskId)) if (!shownCards.has(card.approvalId)) await sendCard(chatId, card).catch(logError);
  }
});

// ---------- Long polling ----------

let stopPolling: (() => void) | undefined;

/** Starts the bot when a token is set. Returns at once; the bot runs in the background. */
export function startTelegram(): void {
  if (!telegramToken() || bot.running) return;
  bot.running = true;
  const controller = new AbortController();
  stopPolling = () => controller.abort();
  void (async () => {
    try {
      const me = await tg<{ username: string }>('getMe');
      bot.username = me.username;
    } catch (error) {
      bot.running = false;
      bot.error = 'Telegram не принял токен. Проверь TELEGRAM_BOT_TOKEN в .env.';
      logError(error);
      return;
    }
    await tg('deleteWebhook').catch(() => undefined);
    await tg('setMyCommands', { commands }).catch(() => undefined);
    for (const owner of db().select().from(schema.users).all()) if (owner.telegramId) await setMenuButton(Number(owner.telegramId));
    console.info(`Telegram bot @${bot.username} is listening.`);

    let offset = 0;
    while (!controller.signal.aborted) {
      try {
        const updates = await tg<Update[]>(
          'getUpdates',
          { offset, timeout: 30, allowed_updates: ['message', 'callback_query', 'stopped_message_generation'] },
          controller.signal,
        );
        for (const update of updates) {
          offset = update.update_id + 1;
          void handleUpdate(update);
        }
      } catch {
        if (!controller.signal.aborted) await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
}

export function stopTelegram(): void {
  stopPolling?.();
  bot.running = false;
}
