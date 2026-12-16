import { and, desc, eq, isNotNull, isNull, or } from 'drizzle-orm';
import { findSecrets } from './ai/leaks.ts';
import { db, schema } from './db/index.ts';
import type { Memory } from './db/schema.ts';

export function noteSourceLink(note: Pick<Memory, 'sourceMessageId' | 'channelId'>): string | undefined {
  if (!note.sourceMessageId) return undefined;
  const path = note.channelId === null ? '/' : `/channels/${note.channelId}`;
  return `${path}#message-${note.sourceMessageId}`;
}

export function noteSourceLabel(note: Pick<Memory, 'ownerConfirmed' | 'sourceMessageId' | 'kind'>): string {
  if (note.ownerConfirmed) return 'подтверждено владельцем';
  if (note.sourceMessageId) return 'цитата из твоего сообщения';
  return note.kind === 'inferred' ? 'догадка' : 'старая заметка без источника';
}

/** Only the complete, plain visible owner message can become a verbatim source.
 * Hidden schedules, worker briefs, multimodal attachments and foreign chats cannot. */
export function verifiedOwnerMessage(userId: number, channelId: number | null, id: number, body: string): number | undefined {
  const m = schema.messages, c = schema.conversations;
  const row = db().select({ id: m.id, content: m.content }).from(m)
    .innerJoin(c, eq(c.id, m.conversationId))
    .where(and(eq(m.id, id), eq(m.role, 'user'), eq(m.hidden, false), eq(c.userId, userId),
      isNull(c.taskId), channelId === null ? isNull(c.channelId) : eq(c.channelId, channelId))).get();
  return row && typeof row.content === 'string' && row.content.trim() === body ? row.id : undefined;
}

export type ReviewMemory = 'confirm' | 'share' | 'unshare';

export function reviewMemory(userId: number, id: number, action: ReviewMemory): 'saved' | 'blocked' | 'missing' {
  if (!Number.isSafeInteger(id)) return 'missing';
  const where = and(eq(schema.memories.id, id), eq(schema.memories.userId, userId));
  const note = db().select().from(schema.memories).where(where).get();
  if (!note) return 'missing';
  if (action !== 'unshare' && findSecrets(userId, note.body).length) return 'blocked';
  if (action === 'share' && !note.ownerConfirmed && !note.sourceMessageId) return 'blocked';
  db().update(schema.memories)
    .set(action === 'confirm' ? { ownerConfirmed: true } : { shared: action === 'share' })
    .where(where).run();
  return 'saved';
}


const normalized = (text: string) => text.normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
  .match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';

/** Local, lexical retrieval. Never fetch other owners' data or unconfirmed guesses. */
export function searchSavedNotes(userId: number, channelId: number | null, query: string) {
  const phrase = normalized(query.trim().slice(0, 120));
  const terms = [...new Set(phrase.split(' ').filter((t) => t.length >= 2))];
  if (!terms.length || terms.length > 12) return [];
  const m = schema.memories;
  const sameChat = channelId === null ? isNull(m.channelId) : eq(m.channelId, channelId);
  const rows = db().select().from(m).where(and(eq(m.userId, userId),
    or(sameChat, eq(m.shared, true)), or(eq(m.ownerConfirmed, true), isNotNull(m.sourceMessageId))))
    .orderBy(desc(m.id)).limit(5_000).all();
  return rows.flatMap((note) => {
    const words = normalized(note.body);
    const tokens = new Set(words.split(' '));
    if (!terms.every((term) => tokens.has(term)) || findSecrets(userId, note.body).length) return [];
    const same = note.channelId === channelId;
    const quoted = note.sourceMessageId !== null &&
      verifiedOwnerMessage(userId, note.channelId, note.sourceMessageId, note.body) !== undefined;
    if (!note.ownerConfirmed && !quoted) return [];
    const isPhrase = ` ${words} `.includes(` ${phrase} `);
    return [{
      quote: note.body.slice(0, 500),
      savedAt: note.createdAt.toISOString(),
      scope: same ? 'текущий чат' : 'открыто владельцем',
      source: note.ownerConfirmed ? 'подтверждено владельцем' : 'дословная цитата владельца',
      href: (same && quoted ? noteSourceLink(note) : undefined) ?? `/memory#memory-${note.id}`,
      rank: (isPhrase ? 2 : 0) + (same ? 1 : 0),
    }];
  }).sort((a, b) => b.rank - a.rank).slice(0, 6)
    .map(({ rank: _rank, ...match }) => match);
}
