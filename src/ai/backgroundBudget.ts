import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { wrapLanguageModel, type LanguageModel } from 'ai';
import { db, schema } from '../db/index.ts';
import { ownerClock } from '../scheduler/time.ts';
import { costOf } from './prices.ts';
import { assertBackgroundPromptSize } from './backgroundContext.ts';
import type { ModelSpec } from './model.ts';

// Direct Anthropic Haiku 5.5: 1M input tokens, premium five-minute cache
// writes $0.625/M, premium output $2.50/M. No paid provider-hosted tools.
// Reserve the provider's full input ceiling, not a characters-per-token guess.
export const MAX_OUTPUT_TOKENS = 2048;
export const REQUEST_HOLD_MICROS = 625_000 + MAX_OUTPUT_TOKENS * 2.5;
const MODEL = 'claude-haiku-5-5';
const holds = schema.modelBudgetHolds;

export class BackgroundBudgetError extends Error {}

export function reserveBackgroundRequest(userId: number, requestedMicros: number, now = new Date()): number {
  if (!Number.isSafeInteger(requestedMicros) || requestedMicros <= 0) throw new BackgroundBudgetError('Неверная сумма резерва.');
  const day = ownerClock(now).date;
  return db().transaction((tx) => {
    // Read the current owner's limit under the same write lock as the hold.
    const user = tx.select({ limit: schema.users.dailyLimitUsd }).from(schema.users).where(eq(schema.users.id, userId)).get();
    if (!user?.limit || !Number.isFinite(user.limit) || user.limit <= 0) {
      throw new BackgroundBudgetError('Платный фон выключен: установи дневной лимит на странице «Расходы».');
    }
    const limitMicros = Math.floor(user.limit * 1_000_000);
    const row = tx.select({ micros: sql<number>`coalesce(sum(coalesce(${holds.actualMicros}, ${holds.reservedMicros})), 0)` })
      .from(holds)
      .where(and(eq(holds.userId, userId), or(eq(holds.day, day), isNull(holds.actualMicros)))).get();
    if ((row?.micros ?? 0) + requestedMicros > limitMicros) {
      throw new BackgroundBudgetError('Недостаточно дневного бюджета для следующего фонового запроса. Платный запрос не отправлен.');
    }
    return tx.insert(holds).values({ userId, day, reservedMicros: requestedMicros }).returning({ id: holds.id }).get().id;
  }, { behavior: 'immediate' });
}

export function settleBackgroundRequest(userId: number, id: number, actualMicros: number): void {
  if (!Number.isSafeInteger(actualMicros) || actualMicros < 0) return;
  db().update(holds).set({ actualMicros }).where(and(eq(holds.id, id), eq(holds.userId, userId), isNull(holds.actualMicros))).run();
}

function settleUsage(userId: number, id: number, usage: {
  inputTokens: { total: number | undefined; cacheRead?: number; cacheWrite?: number };
  outputTokens: { total: number | undefined };
}) {
  const input = usage.inputTokens.total;
  const output = usage.outputTokens.total;
  if (input === undefined || output === undefined || !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input < 0 || output < 0) return;
  const dollars = costOf(MODEL, {
    inputTokens: input,
    cachedInputTokens: usage.inputTokens.cacheRead ?? 0,
    cacheWriteTokens: usage.inputTokens.cacheWrite ?? 0,
    outputTokens: output,
    meteredRequest: true,
  });
  if (dollars !== null) settleBackgroundRequest(userId, id, Math.ceil(dollars * 1_000_000));
}

export function guardBackgroundModel(lm: LanguageModel, spec: ModelSpec, userId: number): LanguageModel {
  if (typeof lm !== 'object' || lm.specificationVersion !== 'v4') {
    throw new BackgroundBudgetError('Фоновая модель несовместима с лимитом расходов.');
  }
  return wrapLanguageModel({
    model: lm,
    middleware: {
      specificationVersion: 'v4',
      transformParams: async ({ params }) => ({
        ...params, maxOutputTokens: Math.min(params.maxOutputTokens ?? MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS),
      }),
      wrapGenerate: async ({ doGenerate, params }) => {
        preflight(spec, params.tools);
        assertBackgroundPromptSize(params.prompt, params.tools);
        const id = reserveBackgroundRequest(userId, REQUEST_HOLD_MICROS);
        const response = await doGenerate();
        settleUsage(userId, id, response.usage);
        return response;
      },
      wrapStream: async ({ doStream, params }) => {
        preflight(spec, params.tools);
        assertBackgroundPromptSize(params.prompt, params.tools);
        const id = reserveBackgroundRequest(userId, REQUEST_HOLD_MICROS);
        const response = await doStream();
        let reported: Parameters<typeof settleUsage>[2] | undefined;
        let failed = false;
        return {
          ...response,
          stream: response.stream.pipeThrough(new TransformStream({
            transform(part, controller) {
              if (part.type === 'finish') reported = part.usage;
              if (part.type === 'error') failed = true;
              controller.enqueue(part);
            },
            flush() {
              // No confirmed clean end means no automatic release.
              if (!failed && reported) settleUsage(userId, id, reported);
            },
          })),
        };
      },
    },
  });
}

function preflight(spec: ModelSpec, tools: readonly { type: string }[] | undefined): void {
  if (spec.provider !== 'anthropic' || spec.id !== MODEL) {
    throw new BackgroundBudgetError('Платный фон остановлен: строгий лимит поддерживает только прямой Claude Haiku 5.5.');
  }
  if (tools?.some(tool => tool.type !== 'function')) {
    throw new BackgroundBudgetError('Фоновый запрос с инструментом провайдера не отправлен: его расходы не ограничены.');
  }
}
