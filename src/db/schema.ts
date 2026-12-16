import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Every row that holds the owner's data carries user_id, so one install can
 * serve several people later without a data migration.
 */
const timestamps = {
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`)
    .$onUpdate(() => new Date()),
};

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  autoApprove: text('auto_approve', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** "provider:model" picked on the settings page; empty means the .env default. */
  modelMain: text('model_main'),
  modelFast: text('model_fast'),
  /** Dollars per day the background work may spend; null means no limit. */
  dailyLimitUsd: real('daily_limit_usd'),
  /** How he writes, for drafts in his name: form only, never content. */
  writingStyle: text('writing_style'),
  /** The owner's Telegram user id once linked; the bot answers nobody else. */
  telegramId: text('telegram_id').unique(),
  ...timestamps,
});

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    ...timestamps,
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const loginAttempts = sqliteTable('login_attempts', {
  key: text('key').primaryKey(),
  count: integer('count').notNull().default(0),
  lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
});

export const conversations = sqliteTable(
  'conversations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title'),
    /** Null for the owner's main chat; set for a task's own worker conversation. */
    taskId: integer('task_id'),
    /** Set for the chat of one channel. */
    channelId: integer('channel_id'),
    ...timestamps,
  },
  (t) => [index('conversations_user_idx').on(t.userId), index('conversations_task_idx').on(t.taskId)],
);

/** One AI SDK ModelMessage per row, in order. `hidden` rows are scheduler prompts. */
export const messages = sqliteTable(
  'messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    conversationId: integer('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant', 'tool'] }).notNull(),
    content: text('content', { mode: 'json' }).notNull(),
    hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
    /** One-tap answers shown under this assistant message while it is the newest. */
    suggestions: text('suggestions', { mode: 'json' }).$type<string[]>(),
    ...timestamps,
  },
  (t) => [index('messages_conversation_idx').on(t.conversationId)],
);

export const taskStates = ['working', 'needs_you', 'stopped', 'done'] as const;
export type TaskState = (typeof taskStates)[number];

export type TaskStep = { text: string; done: boolean; outcome?: string };

export const tasks = sqliteTable(
  'tasks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: integer('parent_id'),
    /** The channel the task belongs to; its reports go to that channel's chat. */
    channelId: integer('channel_id'),
    title: text('title').notNull(),
    summary: text('summary'),
    /** What the worker was asked to do, in the coordinator's words. */
    brief: text('brief'),
    /** The worker's latest report to the owner. */
    report: text('report'),
    runsToday: integer('runs_today').notNull().default(0),
    runsDay: text('runs_day'),
    state: text('state', { enum: taskStates }).notNull().default('working'),
    question: text('question'),
    /** Persists the owner hold even if the temporary browser is lost on restart. */
    browserOwnerToken: text('browser_owner_token'),
    steps: text('steps', { mode: 'json' }).$type<TaskStep[]>().notNull().default([]),
    ...timestamps,
  },
  (t) => [index('tasks_user_idx').on(t.userId)],
);

export const memoryKinds = ['stated', 'inferred'] as const;
export type MemoryKind = (typeof memoryKinds)[number];

export const memories = sqliteTable(
  'memories',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: memoryKinds }).notNull(),
    body: text('body').notNull(),
    /** Null means originating in the main chat; only shared notes cross chats. */
    channelId: integer('channel_id'),
    shared: integer('shared', { mode: 'boolean' }).notNull().default(false),
    ownerConfirmed: integer('owner_confirmed', { mode: 'boolean' }).notNull().default(false),
    /** Only an entire verified visible message can be cited as the owner's words. */
    sourceMessageId: integer('source_message_id').references(() => messages.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index('memories_user_idx').on(t.userId)],
);

export const outbox = sqliteTable(
  'outbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    to: text('to').notNull(),
    subject: text('subject'),
    body: text('body').notNull(),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (t) => [index('outbox_user_idx').on(t.userId)],
);

export const schedulerRuns = sqliteTable(
  'scheduler_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    slot: text('slot').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('scheduler_runs_slot_idx').on(t.userId, t.kind, t.slot)],
);

export type User = typeof users.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Memory = typeof memories.$inferSelect;

export const jobStatuses = ['queued', 'running', 'done', 'failed'] as const;

/** Background work for task workers; kept in the database so a restart resumes it. */
export const jobs = sqliteTable(
  'jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    /** A hidden prompt for the worker, or an approval decision to apply. */
    input: text('input', { mode: 'json' }).$type<JobInput>().notNull(),
    status: text('status', { enum: jobStatuses }).notNull().default('queued'),
    runAfter: integer('run_after', { mode: 'timestamp_ms' }).notNull(),
    error: text('error'),
    ...timestamps,
  },
  (t) => [index('jobs_due_idx').on(t.status, t.runAfter)],
);

export type JobInput =
  | { kind: 'text'; text: string }
  | { kind: 'approval'; approvalId: string; approved: boolean };

/** Recurring work: a prompt that runs in a task on a cron schedule (owner's time zone). */
export const routines = sqliteTable(
  'routines',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    cron: text('cron').notNull(),
    prompt: text('prompt').notNull(),
    /** Stop after this time (a watch with an end), or null to run until switched off. */
    endsAt: integer('ends_at', { mode: 'timestamp_ms' }),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    lastRunAt: integer('last_run_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (t) => [index('routines_user_idx').on(t.userId)],
);

/** Tokens spent per model call, to show the owner what the assistant costs. */
export const usage = sqliteTable(
  'usage',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskId: integer('task_id'),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    costMicros: integer('cost_micros'),
    transport: text('transport', { enum: ['direct', 'batch'] }),
    meteredRequest: integer('metered_request', { mode: 'boolean' }).notNull().default(false),
    outputTokens: integer('output_tokens').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('usage_user_idx').on(t.userId, t.createdAt)],
);

/** Persistent per-request holds for the automatic model budget. */
export const modelBudgetHolds = sqliteTable(
  'model_budget_holds',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    day: text('day').notNull(),
    reservedMicros: integer('reserved_micros').notNull(),
    actualMicros: integer('actual_micros'),
  },
  (t) => [index('model_budget_owner_day_idx').on(t.userId, t.day)],
);

export type Job = typeof jobs.$inferSelect;
export type Routine = typeof routines.$inferSelect;

/** Rights on a site: read only looks and searches; act may type and click, risky clicks still ask. */
export const siteRights = ['read', 'act'] as const;
export type SiteRights = (typeof siteRights)[number];

/** Sites the owner set up, with what the assistant may do there. */
export const sites = sqliteTable(
  'sites',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    rights: text('rights', { enum: siteRights }).notNull().default('act'),
    ...timestamps,
  },
  (t) => [uniqueIndex('sites_user_domain').on(t.userId, t.domain)],
);

/**
 * Saved logins. Every secret column is sealed with HAMDAM_VAULT_KEY; the
 * model only ever sees the label and the site.
 */
export const logins = sqliteTable('logins', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  siteId: integer('site_id')
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  username: text('username').notNull(),
  password: text('password').notNull(),
  totp: text('totp'),
  lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
  ...timestamps,
});

export type Site = typeof sites.$inferSelect;
export type Login = typeof logins.$inferSelect;

/** Accounts the owner connected (Google for now). The refresh token is sealed with the vault key. */
export const connections = sqliteTable(
  'connections',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider', { enum: ['google'] }).notNull(),
    account: text('account').notNull(),
    refreshToken: text('refresh_token').notNull(),
    scopes: text('scopes').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('connections_user_provider').on(t.userId, t.provider)],
);

/** Phones and browsers that asked for push notifications. */
export const pushSubscriptions = sqliteTable('push_subscriptions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  ...timestamps,
});

/** Small app-wide values the app makes for itself, such as the push keys. */
export const appValues = sqliteTable('app_values', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export type Connection = typeof connections.$inferSelect;

export const ruleStatuses = ['proposed', 'active'] as const;

/**
 * The owner's standing rules, in his words. Only rules he wrote or accepted
 * are active. A rule may waive the button for messages to one address or
 * domain; nothing else can be waived, and payments never.
 */
export const rules = sqliteTable(
  'rules',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    status: text('status', { enum: ruleStatuses }).notNull(),
    /** "send_message" or null. */
    waiveKind: text('waive_kind'),
    /** An address (ali@x.com) or a domain (@x.com) the waiver covers. */
    waiveFor: text('waive_for'),
    ...timestamps,
  },
  (t) => [index('rules_user_idx').on(t.userId)],
);

export type Rule = typeof rules.$inferSelect;

/**
 * A separate chat for one lasting subject (a launch, a move), with its own
 * tasks and notes. The main chat stays for everything else.
 */
export const channels = sqliteTable(
  'channels',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** What the channel is for, in the owner's words. */
    topic: text('topic'),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    ...timestamps,
  },
  (t) => [index('channels_user_idx').on(t.userId)],
);

export type Channel = typeof channels.$inferSelect;

/**
 * MCP servers the owner added on the plugins page. The token, if any, is
 * sealed with the vault key; the app sends it only to that server's own URL.
 */
export const plugins = sqliteTable(
  'plugins',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Human-readable hint in generated tool names. */
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    url: text('url').notNull(),
    token: text('token'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    bindingVersion: integer('binding_version').notNull().default(1),
    githubRepositoryReads: integer('github_repository_reads', { mode: 'boolean' }).notNull().default(false),
    toolCount: integer('tool_count').notNull().default(0),
    lastError: text('last_error'),
    ...timestamps,
  },
  (t) => [uniqueIndex('plugins_user_slug').on(t.userId, t.slug)],
);

export type Plugin = typeof plugins.$inferSelect;

/** Small downloadable work products, stored as data and never executed. */
export const taskArtifacts = sqliteTable(
  'task_artifacts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    taskId: integer('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    content: text('content').notNull(),
    byteLength: integer('byte_length').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('task_artifacts_name_idx').on(t.taskId, t.name)],
);


export const haikuBriefs = sqliteTable('haiku_briefs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  slot: text('slot').notNull(),
  state: text('state', { enum: ['submitting', 'submitted', 'complete', 'failed', 'unknown'] }).notNull(),
  holdId: integer('hold_id').notNull(),
  providerId: text('provider_id'),
  ...timestamps,
}, (t) => [uniqueIndex('haiku_brief_owner_slot_unq').on(t.userId, t.slot)]);
