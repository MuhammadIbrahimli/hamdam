import { streamText } from 'ai';
import { eq } from 'drizzle-orm';
import { findSecrets } from './ai/leaks.ts';
import { model } from './ai/model.ts';
import { db, schema } from './db/index.ts';
import type { User } from './db/schema.ts';
import { readMail, searchMail } from './google/gmail.ts';
import { googleConnection } from './google/oauth.ts';

export const STYLE_MAX = 2000;

/** Only what he wrote: drops quoted replies and forwarded parts. */
export function ownWords(body: string): string {
  const lines: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    if (/^(On .+wrote:|.+ написал\(а\):|.+ yazdı:|-{2,} ?(Forwarded|Пересылаемое|Original)|From: )/i.test(line.trim())) break;
    lines.push(line);
  }
  return lines.join('\n').trim();
}

const prompt = (samples: string[]) => `Ниже письма, которые написал один человек. Опиши, КАК он пишет, чтобы другой мог писать черновики от его имени так, что не отличить.

Опиши только форму:
- на каких языках пишет и когда какой;
- как начинает (приветствие, обращение) и как заканчивает (подпись, имя);
- длина писем и абзацев, «ты» или «вы», насколько формально;
- пунктуация, заглавные буквы, эмодзи, восклицательные знаки, тире;
- типичные короткие фразы, если они повторяются.

Не пересказывай содержание писем. Не пиши имена других людей, адреса, телефоны, ссылки, суммы и коды. Не советуй, как писать лучше. Пиши по-русски, коротким списком, не больше 12 строк.

Письма:
${samples.map((s, i) => `--- ${i + 1}\n${s}`).join('\n')}`;

/** Learns the owner's writing style from his sent Gmail. Returns the profile, or why it could not. */
export async function learnStyle(user: User): Promise<{ ok: true; style: string } | { ok: false; reason: string }> {
  if (!googleConnection(user.id)) return { ok: false, reason: 'Сначала подключи Gmail: стиль я беру из твоих отправленных писем.' };
  const sent = await searchMail(user.id, 'in:sent newer_than:180d', 25);
  const samples: string[] = [];
  for (const item of sent) {
    const text = ownWords((await readMail(user.id, item.id)).body);
    if (text.length >= 20 && !findSecrets(user.id, text).length) samples.push(text.slice(0, 1500));
    if (samples.length >= 15) break;
  }
  if (samples.length < 3) return { ok: false, reason: 'В отправленных мало твоих писем, чтобы понять стиль. Можно описать его самому.' };

  const result = streamText({ model: model('main', user), prompt: prompt(samples), maxRetries: 0 });
  let style = '';
  for await (const delta of result.textStream) style += delta;
  style = style.trim().slice(0, STYLE_MAX);
  if (!style) return { ok: false, reason: 'Модель не ответила. Попробуй ещё раз.' };
  if (findSecrets(user.id, style).length) return { ok: false, reason: 'В описании оказалось что-то секретное, я его не сохранил.' };
  saveStyle(user.id, style);
  return { ok: true, style };
}

export function saveStyle(userId: number, style: string | null): void {
  db()
    .update(schema.users)
    .set({ writingStyle: style?.trim().slice(0, STYLE_MAX) || null })
    .where(eq(schema.users.id, userId))
    .run();
}
