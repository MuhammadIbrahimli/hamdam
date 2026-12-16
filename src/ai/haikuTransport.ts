import { and, eq, isNull } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { reserveBackgroundRequest, BackgroundBudgetError, MAX_OUTPUT_TOKENS, REQUEST_HOLD_MICROS } from './backgroundBudget.ts';
import { costOf } from './prices.ts';
import { compactAnthropicMessages, compactToolContent, hasActiveThinking, withoutCompletedThinking } from './haikuContext.ts';

export const HAIKU = 'claude-haiku-5-5';
export const ENDPOINT = 'https://api.anthropic.com/v1/messages';
export const VERSION = '2026-10-21';
export const INPUT_TARGET = 60_000;
const COUNT_FIELDS = ['model', 'messages', 'system', 'tools', 'tool_choice', 'thinking', 'output_config', 'cache_control', 'speed'] as const;

// Only the exact direct API path and client-side tools are allowed. No fallback
// to model routing, hosted tools, alternate API tiers, or an uncounted request.
export function haikuFetch(owner: { id: number; taskId?: number }, transport: typeof fetch = fetch): typeof fetch {
  // A model instance is scoped to a single turn. Preserve its chosen
  // history layout across subsequent steps with signed thinking.
  let aggressive = false;
  return async (input, init) => {
    if (String(input) !== ENDPOINT || init?.method !== 'POST' || typeof init.body !== 'string') {
      throw new Error('Haiku: неизвестный адрес или формат запроса. Отправка остановлена.');
    }
    const user = db().select({ cap: schema.users.dailyLimitUsd }).from(schema.users).where(eq(schema.users.id, owner.id)).get();
    if (!user?.cap || user.cap <= 0) throw new BackgroundBudgetError('Haiku остановлен: дневной лимит не задан или равен $0. См. «Расходы».');
    const body = JSON.parse(init.body);
    if (body.model !== HAIKU || body.mcp_servers?.length || body.container || body.speed === 'fast' || body.inference_geo ||
      body.tools?.some((t: any) => !t.input_schema || (t.type != null && t.type !== 'custom')) ||
      JSON.stringify(body).includes('"ttl":"1h"')) {
      throw new Error('Haiku: этот режим не покрыт лимитом расходов. Запрос не отправлен.');
    }
    body.thinking = { type: 'adaptive' };
    body.output_config = { ...body.output_config, effort: body.output_config?.effort === 'medium' ? 'medium' : 'low' };
    body.max_tokens = Math.min(body.max_tokens ?? MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
    if (!Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1) throw new Error('Haiku: неверный лимит ответа.');
    const headers = new Headers(init.headers);
    headers.set('anthropic-version', VERSION);
    headers.delete('content-length');
    const opts: RequestInit = { ...init, headers, redirect: 'error' };
    body.messages = withoutCompletedThinking(compactToolContent(body.messages));
    // Pre-trim old turns on long chats. The counter sees the same serialized
    // messages, media, tools, system and effort that the generation will see.
    body.messages = compactAnthropicMessages(body.messages, 8);
    if (aggressive) body.messages = compactAnthropicMessages(body.messages, 2, 300, 800);
    const count = async () => {
      const payload = Object.fromEntries(COUNT_FIELDS.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));
      const signal = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
      const response = await transport(ENDPOINT + '/count_tokens', { ...opts, signal, body: JSON.stringify(payload) });
      if (!response.ok) throw new Error(`Haiku: подсчёт токенов недоступен (HTTP ${response.status}). Платный запрос не отправлен.`);
      const n = (await response.json()).input_tokens;
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw new Error('Haiku: недействительный подсчёт. Запрос не отправлен.');
      return n;
    };
    let counted = await count();
    if (counted > INPUT_TARGET && !hasActiveThinking(body.messages)) {
      const shorter = compactAnthropicMessages(body.messages, 2, 300, 800);
      if (JSON.stringify(shorter) !== JSON.stringify(body.messages)) {
        body.messages = shorter;
        aggressive = true;
        counted = await count();
      }
    }
    if (counted > INPUT_TARGET) throw new Error('Haiku: даже после сжатия больше 60 000 входных токенов. Разбей сообщение или вложение. Запрос не отправлен.');
    // The count is an estimate. Deliberately keep the previous proven
    // conservative reservation at the provider ceiling and premium prices.
    const id = reserveBackgroundRequest(owner.id, REQUEST_HOLD_MICROS);
    const response = await transport(ENDPOINT, { ...opts, body: JSON.stringify(body) });
    // Do not release an ambiguous in-flight charge on timeout, abort, etc.
    if (!response.ok) {
      // Only explicitly unprocessed requests can release a hold. Preserve
      // uncertain transport/server failures; no automatic generation retry.
      if ([400, 401, 403, 404, 413, 429].includes(response.status)) {
        db().update(schema.modelBudgetHolds).set({ actualMicros: 0 })
          .where(and(eq(schema.modelBudgetHolds.id, id), eq(schema.modelBudgetHolds.userId, owner.id), isNull(schema.modelBudgetHolds.actualMicros))).run();
      }
      return response;
    }
    if (!body.stream) {
      const completed = await response.clone().json();
      finalize(owner, id, completed.usage);
      return response;
    }
    if (!response.body) return response;
    let data = '', failed = false, stopped = false;
    let usage: Record<string, unknown> = {};
    const decoder = new TextDecoder();
    const frame = (s: string) => {
      const json = s.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      if (!json) return;
      try {
        const evt = JSON.parse(json);
        if (evt.type === 'message_start') usage = { ...usage, ...evt.message?.usage };
        if (evt.type === 'message_delta') usage = { ...usage, ...evt.usage };
        if (evt.type === 'message_stop') stopped = true;
        if (evt.type === 'error') failed = true;
      } catch { failed = true; }
    };
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        data += decoder.decode(chunk, { stream: true });
        const frames = data.split(/\r?\n\r?\n/);
        data = frames.pop()!;
        for (const item of frames) frame(item);
        // Even if a proxy breaks SSE framing it can't grow our metering buffer indefinitely.
        if (data.length > 1_000_000) { failed = true; data = ''; }
        c.enqueue(chunk);
      },
      flush() {
        if (data) frame(data + decoder.decode());
        if (!failed && stopped) finalize(owner, id, usage);
      },
    }));
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

export function finalize(owner: { id: number; taskId?: number }, holdId: number, raw: Record<string, unknown> | undefined, transport: 'direct' | 'batch' = 'direct'): boolean {
  const nums = [raw?.input_tokens, raw?.cache_read_input_tokens ?? 0, raw?.cache_creation_input_tokens ?? 0, raw?.output_tokens];
  if (!nums.every((n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) return false;
  const [fresh, read, write, out] = nums as number[];
  if (![fresh + read + write, out].every(Number.isSafeInteger)) return false;
  const usage = { inputTokens: fresh + read + write, cachedInputTokens: read, cacheWriteTokens: write, outputTokens: out, meteredRequest: true };
  const dollars = costOf(HAIKU, usage);
  if (dollars === null) return false;
  const costMicros = Math.ceil(dollars * (transport === 'batch' ? 500_000 : 1_000_000));
  const h = schema.modelBudgetHolds;
  return db().transaction((tx) => {
    const updated = tx.update(h).set({ actualMicros: costMicros })
      .where(and(eq(h.id, holdId), eq(h.userId, owner.id), isNull(h.actualMicros))).run();
    if (updated.changes) tx.insert(schema.usage).values({ userId: owner.id, taskId: owner.taskId, model: HAIKU, costMicros, transport, ...usage }).run();
    return true;
  }, { behavior: 'immediate' });
}
