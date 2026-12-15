import type { ModelMessage } from 'ai';
import { config } from '../config.ts';
import { buildAgent, type AgentRole } from '../ai/agent.ts';
import { estimateTokens, roleForPrompt, type ModelRole } from '../ai/model.ts';
import { db, schema } from '../db/index.ts';
import type { Task, Channel, User } from '../db/schema.ts';
import { loadPluginTools } from '../plugins/mcp.ts';
import { appendMessages, mainConversation, pendingApprovals, replaceContent, storedMessages } from './store.ts';

export type TurnInput =
  | { kind: 'text'; text: string; hidden?: boolean }
  | { kind: 'approval'; approvalId: string; approved: boolean; reason?: string };

export type TurnEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string }
  | { type: 'approval'; approvalId: string; toolName: string }
  | { type: 'error'; message: string }
  | { type: 'done'; text: string; stepLimited: boolean; approvals: number };

export type TurnOptions = { conversationId?: number; role?: AgentRole; task?: Task; channel?: Channel; model?: ModelRole };

const running = new Set<number>();

export class TurnError extends Error {}

/**
 * Runs one turn of the conversation and saves every message it produces.
 * An approval decision is accepted only for a request that is still open
 * in this owner's own conversation.
 */
export async function* runTurn(user: User, input: TurnInput, options: TurnOptions = {}): AsyncGenerator<TurnEvent> {
  const conversationId = options.conversationId ?? mainConversation(user.id);
  const role = options.role ?? 'coordinator';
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

    // Plugins (MCP servers) are listed before the agent is built; a dead one only loses its tools.
    await loadPluginTools(user).catch(() => undefined);
    const messages = storedMessages(conversationId).map((m) => m.message);
    const wanted = options.model ?? (role === 'worker' ? config.HAMDAM_WORKER_MODEL : 'main');
    const agent = buildAgent(user, { role, task: options.task, channel: options.channel }, { model: roleForPrompt(wanted, estimateTokens(messages)) });
    let text = '';
    let stepLimited = false;
    let approvals = 0;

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
              approvals++;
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
      const steps = await result.steps;
      stepLimited = steps.at(-1)?.finishReason === 'tool-calls' && approvals === 0;
      recordUsage(user.id, options.task?.id, response.modelId, await result.totalUsage);
      appendMessages(conversationId, dropDuplicateResults(response.messages, approvalRow?.content), input.kind === 'text' && !!input.hidden);
    } catch (error) {
      if (approvalRow) replaceContent(approvalRow.id, approvalRow.content);
      yield { type: 'error', message: errorMessage(error) };
    }

    yield { type: 'done', text, stepLimited, approvals };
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

function recordUsage(userId: number, taskId: number | undefined, model: string, total: any): void {
  db()
    .insert(schema.usage)
    .values({
      userId,
      taskId,
      model: model || 'unknown',
      inputTokens: total?.inputTokens ?? 0,
      cachedInputTokens: total?.inputTokenDetails?.cacheReadTokens ?? total?.cachedInputTokens ?? 0,
      outputTokens: total?.outputTokens ?? 0,
    })
    .run();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
