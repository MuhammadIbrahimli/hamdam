import type { ModelMessage } from 'ai';
import { config } from '../config.ts';
import { BackgroundBudgetError, warnHaikuBudget } from '../scheduler/haikuBrief.ts';
import { buildAgent, type AgentRole } from '../ai/agent.ts';
import { backgroundHistory } from '../ai/backgroundContext.ts';
import { BACKGROUND_MODEL_ID, estimateTokens, modelSpec, roleForPrompt, type ModelRole } from '../ai/model.ts';
import { db, schema } from '../db/index.ts';
import type { Task, Channel, User } from '../db/schema.ts';
import { isRevokedPluginTool, loadPluginTools, MCP_REVOKED, pluginTools } from '../plugins/mcp.ts';
import { appendMessages, currentSuggestions, declinePendingApprovals, mainConversation, pendingApprovals, replaceContent, setSuggestions, storedMessages } from './store.ts';
import { splitSuggestions, visiblePrefix, withoutSuggestions } from './suggestions.ts';

export type TurnInput =
  | {
      kind: 'text';
      text: string;
      hidden?: boolean;
      /** Pictures or file contents sent with the words, seen in this turn only. */
      attachments?: UserPart[];
      /** What the saved message says about the attachments afterwards, so the history stays small. */
      attachmentNote?: string;
    }
  | { kind: 'approval'; approvalId: string; approved: boolean; reason?: string };

export type TurnEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string }
  | { type: 'approval'; approvalId: string; toolName: string }
  | { type: 'error'; message: string }
  | { type: 'done'; text: string; stepLimited: boolean; approvals: number; suggestions: string[] };

export type UserPart = { type: 'image'; image: string; mediaType: string } | { type: 'file'; data: string; mediaType: string; filename?: string } | { type: 'text'; text: string };

export type TurnOptions = {
  conversationId?: number;
  role?: AgentRole;
  task?: Task;
  channel?: Channel;
  model?: ModelRole;
  /** Stops the answer midway, as the Stop button in Telegram does. */
  signal?: AbortSignal;
};

const running = new Set<number>();

export class TurnError extends Error {}

/** The attempt was rejected before recording input or starting any tool. */
export class TurnDeferred extends TurnError {
  constructor(readonly reason: 'busy' | 'approval-pending') { super(reason); }
}

/**
 * Runs one turn of the conversation and saves every message it produces.
 * An approval decision is accepted only for a request that is still open
 * in this owner's own conversation.
 */
export async function* runTurn(user: User, input: TurnInput, options: TurnOptions = {}): AsyncGenerator<TurnEvent> {
  const conversationId = options.conversationId ?? mainConversation(user.id);
  const role = options.role ?? 'coordinator';
  const background = role === 'worker' || (input.kind === 'text' && input.hidden === true);
  if (role === 'worker') options.signal?.throwIfAborted();
  if (running.has(conversationId)) throw new TurnDeferred('busy');
  if (input.kind === 'text') declinePendingApprovals(conversationId, MCP_REVOKED, (p) => isRevokedPluginTool(user.id, p.toolName));
  // Scheduled text is not an owner response to a waiting card. It also
  // cannot pass unresolved tool calls on to the model as ordinary history.
  if (input.kind === 'text' && input.hidden && pendingApprovals(conversationId).length) {
    throw new TurnDeferred('approval-pending');
  }
  running.add(conversationId);

  try {
    let approvalRow: { id: number; content: any[]; toolCallId: string } | undefined;
    // A tapped suggestion is only words: this turn may not do any outward
    // step without its card, even a kind the owner switched to "no need to ask".
    const strict = input.kind === 'text' && currentSuggestions(storedMessages(conversationId)).includes(input.text);

    let userRow: number | undefined;
    let proposedDecision: { message: ModelMessage; toolCallId: string; toolName: string; approvalId: string } | undefined;
    if (input.kind === 'text') {
      if (!input.hidden) declinePendingApprovals(conversationId,
        'Владелец написал сообщение вместо того, чтобы нажать кнопку. Шаг не сделан; если он ещё нужен, спроси снова новой карточкой.');
      const content = input.attachments?.length ? [{ type: 'text', text: input.text }, ...input.attachments] : input.text;
      [userRow] = appendMessages(conversationId, [{ role: 'user', content } as ModelMessage], input.hidden);
    } else {
      const pending = pendingApprovals(conversationId).find((p) => p.approvalId === input.approvalId);
      if (!pending) throw new TurnError('not-pending');
      const content = [
        { type: 'tool-approval-response', approvalId: input.approvalId, approved: input.approved, reason: input.reason },
      ];
      proposedDecision = { message: { role: 'tool', content } as ModelMessage, ...pending };
    }

    // Plugins (MCP servers) are listed before the agent is built; a dead one only loses its tools.
    await loadPluginTools(user).catch(() => undefined);
    if (role === 'worker') options.signal?.throwIfAborted();
    if (proposedDecision?.toolName.startsWith('mcp_') &&
      (isRevokedPluginTool(user.id, proposedDecision.toolName) || !pluginTools(user)[proposedDecision.toolName])) {
      declinePendingApprovals(conversationId, MCP_REVOKED, (p) => p.approvalId === proposedDecision!.approvalId);
      yield { type: 'error', message: MCP_REVOKED };
      return;
    }
    const history = storedMessages(conversationId).map((m) => m.message);
    if (proposedDecision) history.push(proposedDecision.message);
    const packed = background ? backgroundHistory(history) : { messages: history, omitted: 0 };
    const messages = packed.messages;
    const wanted = options.model ?? (role === 'worker' ? config.HAMDAM_WORKER_MODEL : 'main');
    const chosen = modelSpec(wanted, user);
    const stayOnHaiku = chosen.provider === 'anthropic' && chosen.id === BACKGROUND_MODEL_ID;
    const agent = buildAgent(user, { role, task: options.task, channel: options.channel, historyBeforeMessageId: userRow }, {
      query: input.kind === 'text' && !input.hidden ? input.text : undefined,
      model: background || stayOnHaiku ? wanted : roleForPrompt(wanted, estimateTokens(messages)), strict,
      signal: role === 'worker' ? options.signal : undefined, background, historyOmitted: packed.omitted > 0,
    });
    if (proposedDecision) {
      const [id] = appendMessages(conversationId, [proposedDecision.message]);
      approvalRow = { id, content: proposedDecision.message.content as any[], toolCallId: proposedDecision.toolCallId };
    }
    let raw = '';
    let shown = 0;
    let text = '';
    let suggestions: string[] = [];
    let stepLimited = false;
    let approvals = 0;

    try {
      const result = await agent.stream({ messages, abortSignal: options.signal });
      for await (const part of result.fullStream) {
        switch (part.type) {
          case 'text-delta': {
            // The suggestion line at the end is never shown as text, not even in part.
            raw += part.text;
            const visible = visiblePrefix(raw);
            if (visible.length > shown) {
              yield { type: 'text', delta: visible.slice(shown) };
              shown = visible.length;
            }
            break;
          }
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
          case 'finish-step':
            // Store each completed request immediately; Anthropic tiers are per request.
            recordUsage(user.id, options.task?.id, part.response.modelId, part.usage);
            break;
          case 'error':
            if (background && (part as any).error instanceof BackgroundBudgetError) await warnHaikuBudget(user);
            yield { type: 'error', message: errorMessage((part as any).error) };
            break;
        }
      }
      if (approvalRow) replaceContent(approvalRow.id, approvalRow.content);
      ({ text, suggestions } = splitSuggestions(raw));
      // Text held back because it looked like the start of the marker, but was not.
      if (text.length > shown) yield { type: 'text', delta: text.slice(shown) };
      const response = await result.response;
      const steps = await result.steps;
      stepLimited = steps.at(-1)?.finishReason === 'tool-calls' && approvals === 0;
      const hidden = input.kind === 'text' && !!input.hidden;
      if (role === 'worker') options.signal?.throwIfAborted();
      const saved = dropDuplicateResults(response.messages, approvalRow?.content).map(withoutSuggestions).map(withoutSavedNotePayload);
      const ids = appendMessages(conversationId, saved, hidden);
      // Only the main chat and channels offer answers, and never beside an approval card.
      if (role !== 'coordinator' || hidden || approvals > 0) suggestions = [];
      const last = saved.map((m, i) => ({ m, id: ids[i] })).filter(({ m }) => m.role === 'assistant').at(-1);
      if (last && suggestions.length) setSuggestions(last.id, suggestions);
    } catch (error) {
      if (background && error instanceof BackgroundBudgetError) await warnHaikuBudget(user);
      if (approvalRow) replaceContent(approvalRow.id, approvalRow.content);
      text = splitSuggestions(raw).text;
      suggestions = [];
      yield { type: 'error', message: errorMessage(error) };
    }

    if (userRow !== undefined && input.kind === 'text' && input.attachments?.length) {
      const note = input.attachmentNote ? `${input.text}\n\n${input.attachmentNote}` : input.text;
      replaceContent(userRow, note);
    }

    yield { type: 'done', text, stepLimited, approvals, suggestions };
  } finally {
    running.delete(conversationId);
  }
}

// Results are valid only in the current turn. Keep the tool protocol pair on disk,
// not a second copy of a note the owner may later remove or unshare.
function withoutSavedNotePayload(message: ModelMessage): ModelMessage {
  if (message.role !== 'tool') return message;
  return { ...message, content: message.content.map((part) =>
    part.type === 'tool-result' && part.toolName === 'searchSavedNotes'
      ? { ...part, output: { type: 'text', value: 'Выдача заметок не сохраняется. Если нужно, выполни новый поиск.' } }
      : part,
  ) };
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
  // Direct Haiku is metered from the provider wire, once per paid request.
  if (model === 'claude-haiku-5-5') return;
  db()
    .insert(schema.usage)
    .values({
      userId,
      taskId,
      model: model || 'unknown',
      inputTokens: total?.inputTokens ?? 0,
      cachedInputTokens: total?.inputTokenDetails?.cacheReadTokens ?? total?.cachedInputTokens ?? 0,
      outputTokens: total?.outputTokens ?? 0,
      cacheWriteTokens: total?.inputTokenDetails?.cacheWriteTokens ?? 0,
      meteredRequest: true,
    })
    .run();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
