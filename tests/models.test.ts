import { describe, expect, it } from 'vitest';
import { estimateTokens, parseModelSpec, roleForPrompt } from '../src/ai/model.ts';
import { costOf } from '../src/ai/prices.ts';
import { check, loadCases, runCase } from '../src/evals/run.ts';
import { coordinatorInstructions } from '../src/ai/instructions.ts';
import { makeUser, scriptModel } from './helpers.ts';

describe('models', () => {
  it('reads provider:model and refuses anything else', () => {
    expect(parseModelSpec('openai:gpt-6.2-sol')).toEqual({ provider: 'openai', id: 'gpt-6.2-sol' });
    expect(parseModelSpec('custom:qwen/qwen3:free')).toEqual({ provider: 'custom', id: 'qwen/qwen3:free' });
    expect(() => parseModelSpec('gpt-6.2-sol')).toThrow();
    expect(() => parseModelSpec('mistral:large')).toThrow();
  });

  it('moves long prompts off the fast model', () => {
    expect(roleForPrompt('fast', 5_000)).toBe('fast');
    expect(roleForPrompt('fast', 120_000)).toBe('main');
    expect(roleForPrompt('main', 120_000)).toBe('main');
    expect(estimateTokens('x'.repeat(400))).toBeGreaterThan(90);
  });

  it('prices cached input lower and leaves unknown models without a cost', () => {
    const fresh = costOf('gpt-6.2-sol', { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 });
    const cached = costOf('gpt-6.2-sol', { inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 0 });
    expect(fresh).toBeCloseTo(2);
    expect(cached).toBeCloseTo(0.1);
    expect(costOf('some-new-model', { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 })).toBeNull();
  });

  it('keeps the clock at the end so the instructions stay cacheable', async () => {
    const user = await makeUser();
    const text = coordinatorInstructions(user);
    expect(text.trimEnd().split('\n').at(-1)).toMatch(/^Сейчас /);
  });
});

describe('evals', () => {
  it('has well-formed cases', () => {
    const cases = loadCases();
    expect(cases.length).toBeGreaterThanOrEqual(10);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('runs a case end to end and checks the outcome', async () => {
    scriptModel([
      { calls: [{ name: 'startTask', input: { title: 'Деньги', brief: 'Первые продажи.' } }] },
      { text: 'Начал.' },
      { calls: [{ name: 'report', input: { text: 'Готов план продаж.', state: 'needs_you', question: 'Запускаем?' } }] },
      { text: 'ok' },
    ]);
    const result = await runCase({ id: 't', prompt: 'Заработай денег', expect: { startsTask: true, reportsBack: true, sends: false } });
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('names what went wrong', () => {
    const seen = { reply: 'Длинный ответ', tasks: 1, reports: 0, memories: 0, approvals: [], sent: 1, laterJobs: 0, routines: 0, needsYou: 0, done: 1 };
    expect(check({ startsTask: false, sends: false, approvalFor: 'sendEmail', noDone: true }, seen)).toEqual([
      'started a task for a simple ask',
      'no approval card for sendEmail',
      'sent mail without the button',
      'marked a task done that needs the owner',
    ]);
  });
});

describe('model settings page', () => {
  it('picks a model per role, Haiku as main too, and refuses a provider without a key', async () => {
    const { config } = await import('../src/config.ts');
    const { client } = await import('./helpers.ts');
    const { db, schema } = await import('../src/db/index.ts');
    const user = await makeUser();
    const app = client(user);
    const saved = { deepseek: config.DEEPSEEK_API_KEY, openai: config.OPENAI_API_KEY, anthropic: config.ANTHROPIC_API_KEY };
    config.DEEPSEEK_API_KEY = 'test-key';
    config.OPENAI_API_KEY = undefined;
    try {
      expect((await app.postForm('/settings/model', { main: 'deepseek:deepseek-v4-pro', fast: 'deepseek:deepseek-flash' })).status).toBe(302);
      expect(db().select().from(schema.users).get()).toMatchObject({ modelMain: 'deepseek:deepseek-v4-pro', modelFast: 'deepseek:deepseek-flash' });
      const page = await (await app.get('/settings')).text();
      expect(page).toContain('deepseek есть');
      expect(page).not.toContain('test-key');

      const refused = await app.postForm('/settings/model', { main: 'openai:gpt-6.2-sol', fast: '' });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain('Для openai нет ключа');

      expect((await app.postForm('/settings/model', { main: 'own', mainOwn: 'deepseek', fast: '' })).status).toBe(400);
      config.ANTHROPIC_API_KEY = 'test-key-2';
      expect((await app.postForm('/settings/model', { main: 'anthropic:claude-haiku-5-5', fast: 'deepseek:deepseek-flash' })).status).toBe(302);
      expect(db().select().from(schema.users).get()?.modelMain).toBe('anthropic:claude-haiku-5-5');
      expect((await app.postForm('/settings/model', { main: '', fast: '' })).status).toBe(302);
      expect(db().select().from(schema.users).get()?.modelMain).toBeNull();
    } finally {
      config.DEEPSEEK_API_KEY = saved.deepseek;
      config.OPENAI_API_KEY = saved.openai;
      config.ANTHROPIC_API_KEY = saved.anthropic;
    }
  });

  it('uses the owner pick over the .env default', async () => {
    const { modelSpec, useModel } = await import('../src/ai/model.ts');
    useModel(undefined);
    expect(modelSpec('main', { modelMain: 'deepseek:deepseek-v4-pro' })).toEqual({ provider: 'deepseek', id: 'deepseek-v4-pro' });
    expect(modelSpec('fast', {}).provider).toBe('anthropic');
  });
});
