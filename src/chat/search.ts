import type { ModelMessage } from 'ai';
import { and, desc, eq, inArray, isNull, lt } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';

const MESSAGE_WINDOW = 1000;
const RESULT_LIMIT = 6;
const EXCERPT_LENGTH = 320;

function folded(value: string): string {
  return value.normalize('NFKC').toLowerCase();
}

function visibleText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter((p): p is { type: 'text'; text: string } =>
    p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
}

/** Search only visible chat for this owner and channel, never task traces or attachments. */
export function searchChatHistory(userId: number, channelId: number | undefined, query: string, beforeId?: number) {
  const term = folded(query.trim());
  if (term.length < 2 || term.length > 120) return [];
  const c = schema.conversations;
  const m = schema.messages;
  const rows = db().select({ id: m.id, role: m.role, createdAt: m.createdAt, content: m.content })
    .from(c).innerJoin(m, eq(m.conversationId, c.id))
    .where(and(
      eq(c.userId, userId), isNull(c.taskId),
      channelId === undefined ? isNull(c.channelId) : eq(c.channelId, channelId),
      eq(m.hidden, false), inArray(m.role, ['user', 'assistant']),
      beforeId === undefined ? undefined : lt(m.id, beforeId),
    ))
    .orderBy(desc(m.id)).limit(MESSAGE_WINDOW).all();
  const matches: { id: number; role: string; at: string; excerpt: string; href: string }[] = [];
  for (const row of rows) {
    const normalized = visibleText(row.content as ModelMessage['content']).normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (!normalized) continue;
    const at = normalized.toLowerCase().indexOf(term);
    if (at < 0) continue;
    const start = Math.max(0, at - 70);
    const end = Math.min(normalized.length, start + EXCERPT_LENGTH);
    const excerpt = (start ? '…' : '') + normalized.slice(start, end) + (end < normalized.length ? '…' : '');
    matches.push({
      id: row.id, role: row.role, at: row.createdAt.toISOString(), excerpt,
      href: `${channelId === undefined ? '/' : `/channels/${channelId}`}#message-${row.id}`,
    });
    if (matches.length >= RESULT_LIMIT) break;
  }
  return matches;
}
