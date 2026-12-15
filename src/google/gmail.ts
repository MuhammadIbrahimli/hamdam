import { http } from '../http.ts';
import { accessToken } from './oauth.ts';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

async function call<T>(userId: number, path: string, init: RequestInit = {}): Promise<T> {
  const response = await http(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${await accessToken(userId)}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const data = (await response.json().catch(() => ({}))) as any;
  if (!response.ok) throw new Error(`Gmail: ${data?.error?.message ?? response.status}`);
  return data as T;
}

type Header = { name: string; value: string };
type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[]; headers?: Header[] };
type Message = { id: string; threadId: string; snippet?: string; labelIds?: string[]; payload?: Part };

export type MailSummary = { id: string; threadId: string; from: string; to: string; subject: string; date: string; snippet: string; unread: boolean };
export type MailFull = MailSummary & { body: string; messageId: string; references: string };

const header = (part: Part | undefined, name: string) =>
  part?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

const decode = (data?: string) => (data ? Buffer.from(data, 'base64url').toString('utf8') : '');

function findText(part: Part | undefined, type: string): string {
  if (!part) return '';
  if (part.mimeType === type && part.body?.data) return decode(part.body.data);
  for (const child of part.parts ?? []) {
    const found = findText(child, type);
    if (found) return found;
  }
  return '';
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function summary(message: Message): MailSummary {
  return {
    id: message.id,
    threadId: message.threadId,
    from: header(message.payload, 'From'),
    to: header(message.payload, 'To'),
    subject: header(message.payload, 'Subject'),
    date: header(message.payload, 'Date'),
    snippet: message.snippet ?? '',
    unread: message.labelIds?.includes('UNREAD') ?? false,
  };
}

/** Gmail search syntax, as in the Gmail search box: "from:ali is:unread newer_than:7d". */
export async function searchMail(userId: number, query: string, max = 10): Promise<MailSummary[]> {
  const list = await call<{ messages?: { id: string }[] }>(
    userId,
    `/messages?${new URLSearchParams({ q: query, maxResults: String(Math.min(max, 25)) })}`,
  );
  const ids = (list.messages ?? []).map((m) => m.id);
  const metadata = '&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date';
  const messages = await Promise.all(ids.map((id) => call<Message>(userId, `/messages/${id}?format=metadata${metadata}`)));
  return messages.map(summary);
}

export async function readMail(userId: number, id: string): Promise<MailFull> {
  const message = await call<Message>(userId, `/messages/${encodeURIComponent(id)}?format=full`);
  const plain = findText(message.payload, 'text/plain');
  return {
    ...summary(message),
    body: (plain || htmlToText(findText(message.payload, 'text/html'))).slice(0, 20_000),
    messageId: header(message.payload, 'Message-ID'),
    references: header(message.payload, 'References'),
  };
}

export type Draft = { to: string; subject: string; body: string; cc?: string; replyTo?: MailFull };

const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
const encodeWord = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value).toString('base64')}?=`);

/** A plain-text message in RFC 2822 form, threaded under the mail it answers. */
export function buildMime(draft: Draft): string {
  const subject = draft.replyTo && !/^re:/i.test(draft.subject) ? `Re: ${draft.subject}` : draft.subject;
  const lines = [`To: ${oneLine(draft.to)}`];
  if (draft.cc) lines.push(`Cc: ${oneLine(draft.cc)}`);
  lines.push(`Subject: ${encodeWord(oneLine(subject))}`);
  if (draft.replyTo?.messageId) {
    lines.push(`In-Reply-To: ${oneLine(draft.replyTo.messageId)}`);
    lines.push(`References: ${oneLine(`${draft.replyTo.references} ${draft.replyTo.messageId}`)}`);
  }
  lines.push('MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '');
  lines.push(Buffer.from(draft.body).toString('base64').replace(/.{76}/g, '$&\r\n'));
  return Buffer.from(lines.join('\r\n')).toString('base64url');
}

export async function createDraft(userId: number, draft: Draft): Promise<{ id: string }> {
  return call(userId, '/drafts', {
    method: 'POST',
    body: JSON.stringify({ message: { raw: buildMime(draft), threadId: draft.replyTo?.threadId } }),
  });
}

export async function sendMail(userId: number, draft: Draft): Promise<{ id: string }> {
  return call(userId, '/messages/send', {
    method: 'POST',
    body: JSON.stringify({ raw: buildMime(draft), threadId: draft.replyTo?.threadId }),
  });
}
