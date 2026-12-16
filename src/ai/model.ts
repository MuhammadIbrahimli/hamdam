import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { config } from '../config.ts';
import { haikuFetch } from './haikuTransport.ts';

/** Main does the thinking; fast takes simple, frequent steps. */
export type ModelRole = 'main' | 'fast';
export const providers = ['openai', 'anthropic', 'deepseek', 'custom'] as const;
export type Provider = (typeof providers)[number] | 'test';
export type ModelSpec = { provider: Provider; id: string };
export const BACKGROUND_MODEL_ID = 'claude-haiku-5-5';

let override: ((role: ModelRole) => LanguageModel) | undefined;

/** Tests plug in a fake model here. */
export function useModel(factory: ((role: ModelRole) => LanguageModel) | undefined): void {
  override = factory;
}

/** Reads "provider:model", such as "openai:gpt-6.2-sol". */
export function parseModelSpec(spec: string): ModelSpec {
  const at = spec.indexOf(':');
  const provider = spec.slice(0, at).trim() as Provider;
  const id = spec.slice(at + 1).trim();
  if (at < 1 || !id || !(providers as readonly string[]).includes(provider)) {
    throw new Error(`Model "${spec}" must look like provider:model, with provider one of ${providers.join(', ')}.`);
  }
  return { provider, id };
}

/** Models the settings page offers for either role; any other goes in by hand. */
export const knownModels = {
  'openai:gpt-6.2-sol': 'GPT-6.2 Sol (OpenAI)',
  'anthropic:claude-haiku-5-5': 'Claude Haiku 5.5 (Anthropic)',
  'deepseek:deepseek-v4-pro': 'DeepSeek V4 Pro',
  'deepseek:deepseek-flash': 'DeepSeek Flash',
} as const;

/** Ready-made pairs for evals: main model, then the one for simple steps. */
export const presets = {
  sol: { label: 'GPT-6.2 Sol + Claude Haiku 5.5', main: 'openai:gpt-6.2-sol', fast: 'anthropic:claude-haiku-5-5' },
  haiku: { label: 'Claude Haiku 5.5 for everything', main: 'anthropic:claude-haiku-5-5', fast: 'anthropic:claude-haiku-5-5' },
  deepseek: { label: 'DeepSeek V4 Pro + Flash', main: 'deepseek:deepseek-v4-pro', fast: 'deepseek:deepseek-flash' },
} as const;
export type PresetName = keyof typeof presets;

type ModelChoice = { modelMain?: string | null; modelFast?: string | null };

/** The owner's pick from the settings page wins over the .env default. */
export function modelSpec(role: ModelRole, user?: ModelChoice): ModelSpec {
  if (override) return { provider: 'test', id: role };
  const picked = role === 'fast' ? user?.modelFast : user?.modelMain;
  return parseModelSpec(picked || (role === 'fast' ? config.AI_MODEL_FAST : config.AI_MODEL_MAIN));
}

/** Which providers have a key in .env. Values never leave the server. */
export function keyStatus(): Record<(typeof providers)[number], boolean> {
  return {
    openai: !!config.OPENAI_API_KEY,
    anthropic: !!config.ANTHROPIC_API_KEY,
    deepseek: !!config.DEEPSEEK_API_KEY,
    custom: !!config.AI_BASE_URL,
  };
}

function need(key: string | undefined, name: string): string {
  if (!key) throw new Error(`Set ${name} in .env.`);
  return key;
}

/** Builds the model for a spec. Swapping providers is a change in .env only. */
export function modelFor({ provider, id }: ModelSpec, owner?: { id: number; taskId?: number }): LanguageModel {
  switch (provider) {
    case 'openai':
      return createOpenAI({ apiKey: need(config.OPENAI_API_KEY, 'OPENAI_API_KEY') })(id);
    case 'anthropic':
      if (id === BACKGROUND_MODEL_ID && !owner) throw new Error('Haiku требует владельца для дневного лимита.');
      return createAnthropic({ apiKey: need(config.ANTHROPIC_API_KEY, 'ANTHROPIC_API_KEY'),
        ...(id === BACKGROUND_MODEL_ID && owner ? { fetch: haikuFetch(owner) } : {}),
      })(id);
    case 'deepseek':
      return createDeepSeek({ apiKey: need(config.DEEPSEEK_API_KEY, 'DEEPSEEK_API_KEY'), baseURL: config.DEEPSEEK_BASE_URL })(id);
    case 'custom':
      return createOpenAICompatible({ name: 'custom', baseURL: need(config.AI_BASE_URL, 'AI_BASE_URL'), apiKey: config.AI_API_KEY })(id);
    case 'test':
      throw new Error('The test provider comes only from useModel().');
  }
}

export function model(role: ModelRole = 'main', user?: ModelChoice & { id?: number }, taskId?: number): LanguageModel {
  if (override) return override(role);
  return modelFor(modelSpec(role, user), user?.id === undefined ? undefined : { id: user.id, taskId });
}

/** A rough token count (about four characters a token), enough to pick a model. */
export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value ?? '').length / 4);
}

/**
 * The fast model only while the prompt stays short: small models get slow,
 * costly and less reliable on long prompts, so a long one goes to main.
 */
export function roleForPrompt(wanted: ModelRole, promptTokens: number): ModelRole {
  return wanted === 'fast' && promptTokens > config.HAMDAM_FAST_MAX_TOKENS ? 'main' : wanted;
}


/** Prefer the requested role, but only an already configured and priced
 * background model may run. Never upgrade to an uncapped provider. */
export function backgroundModelRole(wanted: ModelRole, user?: ModelChoice): ModelRole {
  const other = wanted === 'main' ? 'fast' : 'main';
  for (const role of [wanted, other] as const) {
    const spec = modelSpec(role, user);
    if (spec.provider === 'test' || (spec.provider === 'anthropic' && spec.id === BACKGROUND_MODEL_ID)) return role;
  }
  throw new Error('Фон остановлен: выбери прямой Claude Haiku 5.5 в настройках одной из моделей.');
}
