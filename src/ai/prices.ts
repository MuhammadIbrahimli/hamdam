/**
 * Dollars per million tokens, for the cost figures on the usage page and in
 * evals. Check the provider's pricing page when you change models: prices move.
 * A model missing here shows its tokens with no cost.
 */
export type Price = { input: number; cachedInput: number; output: number };

export const prices: Record<string, Price> = {
  // OpenAI: cached input is 95% cheaper than fresh input.
  'gpt-6.2-sol': { input: 2, cachedInput: 0.1, output: 10 },
  // Anthropic: cache reads cost a tenth of fresh input.
  'claude-haiku-5-5': { input: 0.1, cachedInput: 0.01, output: 0.5 },
  // DeepSeek, peak-hour prices (off-peak is half). Peak includes 10:00-14:00 in Baku on weekdays.
  'deepseek-v4-pro': { input: 1.32, cachedInput: 0.044, output: 3.96 },
  'deepseek-flash': { input: 0.3, cachedInput: 0.006, output: 1.2 },
};

export type Usage = { inputTokens: number; cachedInputTokens: number; outputTokens: number };

export function costOf(model: string, usage: Usage): number | null {
  const price = prices[model];
  if (!price) return null;
  const fresh = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  return (fresh * price.input + usage.cachedInputTokens * price.cachedInput + usage.outputTokens * price.output) / 1_000_000;
}
