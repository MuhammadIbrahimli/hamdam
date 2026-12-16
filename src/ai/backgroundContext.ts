import type { ModelMessage } from 'ai';

// Byte limits are local resource controls, not provider token estimates or prices.
export const HISTORY_BYTES = 120_000;
export const PROVIDER_PROMPT_BYTES = 240_000;
export const BACKGROUND_CONTEXT_TOO_LARGE =
  'Контекст фона слишком большой. Продолжи с коротким брифом и ссылками на материалы. Новый платный запрос не отправлен.';

export class BackgroundContextError extends Error {}

export function promptBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8');
}

/** Take the longest recent suffix that starts with a user message after
 * the preceding tools and confirmations have finished. Never alter storage,
 * manufacture a summary, or split a paired result or pending decision. */
export function backgroundHistory(messages: ModelMessage[], limit = HISTORY_BYTES): {
  messages: ModelMessage[]; omitted: number;
} {
  // 2 brackets plus a conservative extra comma per message.
  const sizes = messages.map((message) => promptBytes(message) + 1);
  let size = 2 + sizes.reduce((sum, bytes) => sum + bytes, 0);
  if (size <= limit) return { messages, omitted: 0 };

  const calls = new Set<string>();
  const approvals = new Set<string>();
  for (const [i, message] of messages.entries()) {
    if (message.role === 'user' && calls.size === 0 && approvals.size === 0 && size <= limit) {
      return { messages: messages.slice(i), omitted: i };
    }
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === 'tool-call') calls.add(part.toolCallId);
        if (part.type === 'tool-result') calls.delete(part.toolCallId);
        if (part.type === 'tool-approval-request') approvals.add(part.approvalId);
        if (part.type === 'tool-approval-response') approvals.delete(part.approvalId);
      }
    }
    size -= sizes[i];
  }
  throw new BackgroundContextError(BACKGROUND_CONTEXT_TOO_LARGE);
}

export function assertBackgroundPromptSize(prompt: unknown, tools: unknown): void {
  if (promptBytes(prompt) + promptBytes(tools) > PROVIDER_PROMPT_BYTES) {
    throw new BackgroundContextError(BACKGROUND_CONTEXT_TOO_LARGE);
  }
}
