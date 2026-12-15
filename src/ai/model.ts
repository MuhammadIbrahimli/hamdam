import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { config } from '../config.ts';

export type ModelRole = 'chat' | 'smart';

let override: ((role: ModelRole) => LanguageModel) | undefined;

/** Tests and evals plug in a fake model here. */
export function useModel(factory: ((role: ModelRole) => LanguageModel) | undefined): void {
  override = factory;
}

/**
 * The model behind the assistant. DeepSeek by default; any OpenAI-compatible
 * API (OpenRouter, Qwen, a local Ollama) is one env change away.
 */
export function model(role: ModelRole = 'chat'): LanguageModel {
  if (override) return override(role);
  const id = role === 'smart' ? config.AI_MODEL_SMART : config.AI_MODEL_CHAT;

  if (config.AI_PROVIDER === 'openai-compatible') {
    if (!config.AI_BASE_URL) throw new Error('Set AI_BASE_URL for the openai-compatible provider.');
    return createOpenAICompatible({ name: 'custom', baseURL: config.AI_BASE_URL, apiKey: config.AI_API_KEY })(id);
  }

  if (!config.DEEPSEEK_API_KEY) throw new Error('Set DEEPSEEK_API_KEY in .env.');
  return createDeepSeek({ apiKey: config.DEEPSEEK_API_KEY, baseURL: config.DEEPSEEK_BASE_URL })(id);
}
