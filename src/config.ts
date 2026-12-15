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
  /** Which model the task workers use: the cheap chat model or the smart one. */
  HAMDAM_WORKER_MODEL: z.enum(['chat', 'smart']).default('chat'),
  /** Runs per task per day; protects the API budget from a worker stuck in a loop. */
  HAMDAM_TASK_RUNS_PER_DAY: z.coerce.number().default(12),
  /** Background workers that may run at the same time. */
  HAMDAM_WORKERS: z.coerce.number().default(2),
  /** Shortest gap between two runs of a routine, in minutes. */
  HAMDAM_ROUTINE_MIN_MINUTES: z.coerce.number().default(15),

  AI_PROVIDER: z.enum(['deepseek', 'openai-compatible']).default('deepseek'),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().optional(),
  AI_BASE_URL: z.string().optional(),
  AI_API_KEY: z.string().optional(),
  AI_MODEL_CHAT: z.string().default('deepseek-v4-flash'),
  AI_MODEL_SMART: z.string().default('deepseek-v4-pro'),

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
} as const;

export type ActionKind = keyof typeof actionKinds;

/** Kinds that always wait for the owner's button, whatever the settings say. */
export const alwaysAsk: readonly ActionKind[] = ['payment', 'account_security'];
