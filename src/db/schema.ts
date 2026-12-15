import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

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
    ...timestamps,
  },
  (t) => [index('conversations_user_idx').on(t.userId)],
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
    title: text('title').notNull(),
    summary: text('summary'),
    state: text('state', { enum: taskStates }).notNull().default('working'),
    question: text('question'),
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
