import { z } from 'zod';

/**
 * All settings come from the environment, so the same code runs on the
 * laptop, in tests and later on a hosted server. Nothing here is a secret
 * baked into the code.
 */
const list = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(8080),
  HOST: z.string().default('127.0.0.1'),
  APP_URL: z.string().default('http://127.0.0.1:8080'),
  DATA_DIR: z.string().default('./data'),
  DATABASE_FILE: z.string().optional(),

  HAMDAM_NAME: z.string().default('Hamdam'),
  HAMDAM_TIMEZONE: z.string().default('Asia/Baku'),
  HAMDAM_LOCALE: z.string().default('ru-RU'),
  HAMDAM_QUIET_START: z.coerce.number().min(0).max(23).default(22),
  HAMDAM_QUIET_END: z.coerce.number().min(0).max(23).default(9),
  HAMDAM_MORNING_BRIEF_AT: z.string().default('09:00'),
  HAMDAM_CHECK_INS_AT: list('13:00,18:00'),
  HAMDAM_MEMORY_LIMIT: z.coerce.number().default(60),
  HAMDAM_MAX_STEPS: z.coerce.number().default(20),
  /** Steps a task worker may take in one run before it is resumed. */
  HAMDAM_WORKER_STEPS: z.coerce.number().default(30),
  /** Wall-clock limit on launching further work in one background run. */
  HAMDAM_WORKER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(300_000),
  /** Which model the task workers use: the main one or the cheap fast one. */
  HAMDAM_BATCH_MORNING_BRIEF: z.enum(['0', '1']).default('0'),
  HAMDAM_WORKER_MODEL: z.enum(['main', 'fast']).default('main'),
  /** Above this many prompt tokens a fast-model turn moves to the main model. */
  HAMDAM_FAST_MAX_TOKENS: z.coerce.number().default(100_000),
  /** Runs per task per day; protects the API budget from a worker stuck in a loop. */
  HAMDAM_TASK_RUNS_PER_DAY: z.coerce.number().default(12),
  /** Background workers that may run at the same time. */
  HAMDAM_WORKERS: z.coerce.number().default(2),
  /** Shortest gap between two runs of a routine, in minutes. */
  HAMDAM_ROUTINE_MIN_MINUTES: z.coerce.number().default(15),

  /**
   * Models as "provider:model". Providers: openai, anthropic, deepseek, and
   * custom (any OpenAI-compatible API at AI_BASE_URL). Main does the thinking:
   * the chat, task workers, the morning brief. Fast takes the simple steps.
   */
  AI_MODEL_MAIN: z.string().default('anthropic:claude-haiku-5-5'),
  AI_MODEL_FAST: z.string().default('anthropic:claude-haiku-5-5'),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().optional(),
  AI_BASE_URL: z.string().optional(),
  AI_API_KEY: z.string().optional(),

  /**
   * 32 random bytes in base64 that lock the saved logins. Keep it out of the
   * data folder and back it up separately: without it the logins can't be read.
   * `npm run vault:key` makes one.
   */
  HAMDAM_VAULT_KEY: z.string().optional(),
  /** false shows the browser window on the laptop (handy while setting up). */
  HAMDAM_BROWSER_HEADLESS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /** Optional path to a Chrome or Chromium to use instead of Playwright's own. */
  HAMDAM_BROWSER_PATH: z.string().optional(),

  /** A Google Cloud OAuth client (Web application) for Gmail; see README. */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** Contact for push services, as mailto: or https: (required by web push). */
  PUSH_CONTACT: z.string().default('mailto:owner@example.com'),

  /**
   * The Telegram bot's token from @BotFather. Empty means no bot. The bot
   * fetches messages itself (long polling), so no public address is needed,
   * and it answers only the Telegram account linked on the settings page.
   */
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  /**
   * The laptop's public https address for the Telegram Mini App, such as the
   * Tailscale Funnel one (https://laptop.tail1234.ts.net). Empty: no Mini App.
   */
  HAMDAM_PUBLIC_URL: z
    .string()
    .optional()
    .transform((v) => (v ? v.replace(/\/+$/, '') : undefined))
    .refine((v) => !v || v.startsWith('https://'), 'HAMDAM_PUBLIC_URL must start with https://'),
  /** Speech to text for voice messages, as "provider:model" (OpenAI only for now). */
  HAMDAM_VOICE_MODEL: z.string().default('openai:gpt-4o-mini-transcribe'),

  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}

export const config: Config = loadConfig();

export const actionKinds = {
  send_message: 'Отправить сообщение или письмо',
  public_post: 'Опубликовать пост или статью',
  payment: 'Оплатить или перевести деньги',
  account_security: 'Сменить пароль, почту или 2FA',
  delete: 'Удалить данные',
  plugin_write: 'Изменить что-то через плагин',
} as const;

export type ActionKind = keyof typeof actionKinds;

/** Kinds that always wait for the owner's button, whatever the settings say. */
export const alwaysAsk: readonly ActionKind[] = ['payment', 'account_security', 'plugin_write'];
