import type { ModelMessage } from 'ai';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';

export type StoredMessage = { id: number; message: ModelMessage; hidden: boolean; suggestions: string[]; createdAt: Date };

export type PendingApproval = {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
};

/** The owner's main chat; created on first use. */
export function mainConversation(userId: number): number {
  const existing = db()
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, userId), isNull(schema.conversations.taskId), isNull(schema.conversations.channelId)))
    .orderBy(desc(schema.conversations.id))
    .get();
  if (existing) return existing.id;
  return db().insert(schema.conversations).values({ userId }).returning().get().id;
}

/** The chat of one channel; created on first use. */
export function channelConversation(userId: number, channelId: number): number {
  const existing = db()
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, userId), eq(schema.conversations.channelId, channelId), isNull(schema.conversations.taskId)))
    .get();
  if (existing) return existing.id;
  return db().insert(schema.conversations).values({ userId, channelId }).returning().get().id;
}

/** Where a task reports: its channel's chat, or the main chat. */
export function homeConversation(userId: number, channelId: number | null | undefined): number {
  return channelId ? channelConversation(userId, channelId) : mainConversation(userId);
}

/** The worker conversation of one task; created on first use. */
export function taskConversation(userId: number, taskId: number): number {
  const existing = db()
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.userId, userId), eq(schema.conversations.taskId, taskId)))
    .get();
  if (existing) return existing.id;
  return db().insert(schema.conversations).values({ userId, taskId }).returning().get().id;
}

export function userConversations(userId: number) {
  return db().select().from(schema.conversations).where(eq(schema.conversations.userId, userId)).all();
}

/** Finds an open approval request in any of this owner's conversations. */
export function findPendingApproval(userId: number, approvalId: string) {
  for (const conversation of userConversations(userId)) {
    const pending = pendingApprovals(conversation.id).find((p) => p.approvalId === approvalId);
    if (pending) return { conversationId: conversation.id, taskId: conversation.taskId, channelId: conversation.channelId, pending };
  }
  return undefined;
}

export function conversationBelongsTo(conversationId: number, userId: number): boolean {
  return !!db()
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(and(eq(schema.conversations.id, conversationId), eq(schema.conversations.userId, userId)))
    .get();
}

export function storedMessages(conversationId: number): StoredMessage[] {
  return db()
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conversationId))
    .orderBy(asc(schema.messages.id))
    .all()
    .map((row) => ({
      id: row.id,
      message: { role: row.role, content: row.content } as ModelMessage,
      hidden: row.hidden,
      suggestions: row.suggestions ?? [],
      createdAt: row.createdAt,
    }));
}

export function appendMessages(conversationId: number, list: ModelMessage[], hidden = false): number[] {
  return list.map(
    (message) =>
      db()
        .insert(schema.messages)
        .values({ conversationId, role: message.role as 'user' | 'assistant' | 'tool', content: message.content, hidden })
        .returning({ id: schema.messages.id })
        .get().id,
  );
}

export function setSuggestions(messageId: number, suggestions: string[]): void {
  db().update(schema.messages).set({ suggestions: suggestions.length ? suggestions : null }).where(eq(schema.messages.id, messageId)).run();
}

const hasText = (message: ModelMessage): boolean =>
  typeof message.content === 'string'
    ? !!message.content.trim()
    : (message.content as any[]).some((p) => p.type === 'text' && p.text?.trim());

/**
 * The one-tap answers to show now: those of the newest message the owner can
 * see, only when it is the assistant's and no approval card is waiting.
 */
export function currentSuggestions(messages: StoredMessage[]): string[] {
  const last = messages.filter((m) => !m.hidden && m.message.role !== 'tool' && hasText(m.message)).at(-1);
  if (!last || last.message.role !== 'assistant') return [];
  const open = new Set(
    messages.flatMap((m) => partsOf(m.message)).filter((p) => p.type === 'tool-approval-response').map((p) => p.approvalId),
  );
  const waiting = messages.flatMap((m) => partsOf(m.message)).some((p) => p.type === 'tool-approval-request' && !open.has(p.approvalId));
  return waiting ? [] : last.suggestions;
}

export function replaceContent(messageId: number, content: unknown): void {
  db().update(schema.messages).set({ content }).where(eq(schema.messages.id, messageId)).run();
}

type Part = { type: string; [key: string]: any };
const partsOf = (message: ModelMessage): Part[] => (Array.isArray(message.content) ? (message.content as Part[]) : []);

/** Approval requests that have no response yet, oldest first. */
export function pendingApprovals(conversationId: number): PendingApproval[] {
  const all = storedMessages(conversationId).map((m) => m.message);
  const answered = new Set(
    all.flatMap(partsOf).filter((p) => p.type === 'tool-approval-response').map((p) => p.approvalId),
  );
  const calls = new Map(
    all.flatMap(partsOf).filter((p) => p.type === 'tool-call').map((p) => [p.toolCallId, p]),
  );
  return all
    .flatMap(partsOf)
    .filter((p) => p.type === 'tool-approval-request' && !answered.has(p.approvalId))
    .map((p) => {
      const call = calls.get(p.toolCallId);
      return { approvalId: p.approvalId, toolCallId: p.toolCallId, toolName: call?.toolName, input: call?.input };
    })
    .filter((p): p is PendingApproval => !!p.toolName);
}
