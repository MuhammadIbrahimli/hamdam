import type { ModelMessage } from 'ai';
import { buildAgent } from '../ai/agent.ts';
import type { User } from '../db/schema.ts';
import { appendMessages, currentConversation, pendingApprovals, replaceContent, storedMessages } from './store.ts';

export type TurnInput =
  | { kind: 'text'; text: string; hidden?: boolean }
  | { kind: 'approval'; approvalId: string; approved: boolean; reason?: string };

export type TurnEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string }
  | { type: 'approval'; approvalId: string; toolName: string }
  | { type: 'error'; message: string }
  | { type: 'done'; text: string };

const running = new Set<number>();

export class TurnError extends Error {}

/**
 * Runs one turn of the conversation and saves every message it produces.
 * An approval decision is accepted only for a request that is still open
 * in this owner's own conversation.
 */
export async function* runTurn(user: User, input: TurnInput): AsyncGenerator<TurnEvent> {
  const conversationId = currentConversation(user.id);
  if (running.has(conversationId)) throw new TurnError('busy');
  running.add(conversationId);

  try {
    let approvalRow: { id: number; content: any[]; toolCallId: string } | undefined;

    if (input.kind === 'text') {
      appendMessages(conversationId, [{ role: 'user', content: input.text }], input.hidden);
    } else {
      const pending = pendingApprovals(conversationId).find((p) => p.approvalId === input.approvalId);
      if (!pending) throw new TurnError('not-pending');
      const content = [
        { type: 'tool-approval-response', approvalId: input.approvalId, approved: input.approved, reason: input.reason },
      ];
      const [id] = appendMessages(conversationId, [{ role: 'tool', content } as ModelMessage]);
      approvalRow = { id, content, toolCallId: pending.toolCallId };
    }

    const messages = storedMessages(conversationId).map((m) => m.message);
    const agent = buildAgent(user);
    let text = '';

    try {
      const result = await agent.stream({ messages });
      for await (const part of result.fullStream) {
        switch (part.type) {
          case 'text-delta':
            text += part.text;
            yield { type: 'text', delta: part.text };
            break;
          case 'tool-call':
            yield { type: 'tool', name: part.toolName };
            break;
          case 'tool-approval-request':
            if (!(part as any).isAutomatic) {
              yield { type: 'approval', approvalId: part.approvalId, toolName: part.toolCall.toolName };
            }
            break;
          case 'tool-result':
          case 'tool-error':
            // A call the owner just approved runs before the first step; its
            // result is not in response.messages, so keep it with the decision.
            if (approvalRow && part.toolCallId === approvalRow.toolCallId) {
              approvalRow.content.push(resultPart(part));
            }
            break;
          case 'error':
            yield { type: 'error', message: errorMessage((part as any).error) };
            break;
        }
      }
      if (approvalRow) replaceContent(approvalRow.id, approvalRow.content);
      const response = await result.response;
      appendMessages(conversationId, dropDuplicateResults(response.messages, approvalRow?.content), input.kind === 'text' && !!input.hidden);
    } catch (error) {
      if (approvalRow) replaceContent(approvalRow.id, approvalRow.content);
      yield { type: 'error', message: errorMessage(error) };
    }

    yield { type: 'done', text };
  } finally {
    running.delete(conversationId);
  }
}

function resultPart(part: any) {
  return part.type === 'tool-error'
    ? { type: 'tool-result', toolCallId: part.toolCallId, toolName: part.toolName, output: { type: 'error-text', value: errorMessage(part.error) } }
    : { type: 'tool-result', toolCallId: part.toolCallId, toolName: part.toolName, output: toOutput(part.output) };
}

function toOutput(output: unknown) {
  return typeof output === 'string' ? { type: 'text', value: output } : { type: 'json', value: output ?? null };
}

/** Results already saved with the approval must not be saved twice. */
function dropDuplicateResults(list: ModelMessage[], saved: any[] | undefined): ModelMessage[] {
  if (!saved?.length) return list;
  const ids = new Set(saved.filter((p) => p.type === 'tool-result').map((p) => p.toolCallId));
  return list
    .map((m) =>
      m.role === 'tool' && Array.isArray(m.content)
        ? ({ ...m, content: (m.content as any[]).filter((p) => !(p.type === 'tool-result' && ids.has(p.toolCallId))) } as ModelMessage)
        : m,
    )
    .filter((m) => !(m.role === 'tool' && Array.isArray(m.content) && m.content.length === 0));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
