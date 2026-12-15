import type { ModelMessage } from 'ai';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';

export type StoredMessage = { id: number; message: ModelMessage; hidden: boolean; createdAt: Date };

export type PendingApproval = {
  approvalId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
};

/** The owner's current conversation; one is created on first use. */
export function currentConversation(userId: number): number {
  const existing = db()
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(eq(schema.conversations.userId, userId))
    .orderBy(desc(schema.conversations.id))
    .get();
  if (existing) return existing.id;
  return db().insert(schema.conversations).values({ userId }).returning().get().id;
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
