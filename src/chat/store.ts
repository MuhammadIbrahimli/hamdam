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

/** On a crash an approved tool may already have run. Close the incomplete
 * transcript without handing the SDK another opportunity to execute it. */
export function markUncertainApproval(conversationId: number, approvalId: string, reason: string): void {
  const rows = storedMessages(conversationId);
  const request = rows.flatMap(({ message }) => partsOf(message))
    .find((part) => part.type === 'tool-approval-request' && part.approvalId === approvalId);
  if (!request) return;
  const all = rows.flatMap(({ message }) => partsOf(message));
  if (all.some((part) => part.type === 'tool-result' && part.toolCallId === request.toolCallId)) return;
  const call = all.find((part) => part.type === 'tool-call' && part.toolCallId === request.toolCallId);
  const decisionRow = rows.find(({ message }) => message.role === 'tool' && partsOf(message)
    .some((part) => part.type === 'tool-approval-response' && part.approvalId === approvalId));
  if (!call || !decisionRow) return;
  const response = partsOf(decisionRow.message)
    .find((part) => part.type === 'tool-approval-response' && part.approvalId === approvalId)!;
  replaceContent(decisionRow.id, [...partsOf(decisionRow.message), {
    type: 'tool-result', toolCallId: request.toolCallId, toolName: call.toolName,
    output: response.approved ? { type: 'error-text', value: reason } : { type: 'execution-denied', reason },
  }]);
}

/** Cancel unapproved requests without executing their tools. */
export function declinePendingApprovals(conversationId: number, reason: string, matches: (approval: PendingApproval) => boolean = () => true): void {
  const open = pendingApprovals(conversationId).filter(matches);
  if (!open.length) return;
  const content = open.flatMap((p) => [
    { type: 'tool-approval-response', approvalId: p.approvalId, approved: false, reason },
    { type: 'tool-result', toolCallId: p.toolCallId, toolName: p.toolName, output: { type: 'execution-denied', reason } },
  ]);
  appendMessages(conversationId, [{ role: 'tool', content } as ModelMessage]);
}
