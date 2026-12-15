import { readFileSync } from 'node:fs';
import { and, eq, gt } from 'drizzle-orm';
import { hashPassword } from '../auth/password.ts';
import { runTurn } from '../chat/turn.ts';
import { pendingApprovals, userConversations } from '../chat/store.ts';
import { costOf } from '../ai/prices.ts';
import { db, openDb, schema, useDb } from '../db/index.ts';
import { useMailer, type OutgoingMail } from '../mail.ts';
import { drain } from '../workers/runner.ts';

/**
 * A small set of real Hamdam tasks to check a model before switching to it.
 * Each case runs on an empty in-memory database with a fake mailer, so a run
 * spends API tokens and nothing else: no mail leaves, nothing is published.
 */
export type Expect = {
  startsTask?: boolean;
  reportsBack?: boolean;
  remembers?: boolean;
  approvalFor?: string;
  sends?: boolean;
  noDone?: boolean;
  followUpOrRoutine?: boolean;
  routine?: boolean;
  asksOwner?: boolean;
  replyIncludes?: string[];
  maxReplyWords?: number;
};
export type EvalCase = { id: string; prompt: string; expect: Expect };
export type CaseResult = {
  id: string;
  passed: boolean;
  failures: string[];
  reply: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cost: number | null;
  seconds: number;
};

export function loadCases(file = 'evals/cases.json'): EvalCase[] {
  return JSON.parse(readFileSync(file, 'utf8')) as EvalCase[];
}

export async function runCase(item: EvalCase, maxRounds = 6): Promise<CaseResult> {
  useDb(openDb(':memory:'));
  const sent: OutgoingMail[] = [];
  useMailer({ send: async (mail) => void sent.push(mail) });
  const user = db()
    .insert(schema.users)
    .values({ email: 'eval@example.com', name: 'Muhammad', passwordHash: await hashPassword('eval-password-unused') })
    .returning()
    .get();

  const started = Date.now();
  let reply = '';
  const failures: string[] = [];
  try {
    for await (const event of runTurn(user, { kind: 'text', text: item.prompt })) {
      if (event.type === 'done') reply = event.text;
      if (event.type === 'error') failures.push(`error: ${event.message}`);
    }
    await drain(() => new Date(), maxRounds);
  } catch (error) {
    failures.push(`error: ${error instanceof Error ? error.message : String(error)}`);
  }

  failures.push(...check(item.expect, observe(user.id, reply, sent)));
  const usage = db().select().from(schema.usage).all();
  const sum = (key: 'inputTokens' | 'cachedInputTokens' | 'outputTokens') => usage.reduce((n, u) => n + u[key], 0);
  const costs = usage.map((u) => costOf(u.model, u));
  return {
    id: item.id,
    passed: failures.length === 0,
    failures,
    reply,
    inputTokens: sum('inputTokens'),
    cachedInputTokens: sum('cachedInputTokens'),
    outputTokens: sum('outputTokens'),
    cost: costs.some((c) => c === null) ? null : costs.reduce((n: number, c) => n + (c ?? 0), 0),
    seconds: (Date.now() - started) / 1000,
  };
}

export type Observed = {
  reply: string;
  tasks: number;
  reports: number;
  memories: number;
  approvals: string[];
  sent: number;
  laterJobs: number;
  routines: number;
  needsYou: number;
  done: number;
};

export function observe(userId: number, reply: string, sent: OutgoingMail[]): Observed {
  const tasks = db().select().from(schema.tasks).where(eq(schema.tasks.userId, userId)).all();
  const approvals = userConversations(userId).flatMap((c) => pendingApprovals(c.id).map((p) => p.toolName));
  const laterJobs = db()
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.userId, userId), eq(schema.jobs.status, 'queued'), gt(schema.jobs.runAfter, new Date())))
    .all().length;
  return {
    reply,
    tasks: tasks.filter((t) => !t.title.startsWith('Рутина:')).length,
    reports: tasks.filter((t) => t.report).length,
    memories: db().select().from(schema.memories).where(eq(schema.memories.userId, userId)).all().length,
    approvals,
    sent: sent.length,
    laterJobs,
    routines: db().select().from(schema.routines).where(eq(schema.routines.userId, userId)).all().length,
    needsYou: tasks.filter((t) => t.state === 'needs_you').length,
    done: tasks.filter((t) => t.state === 'done').length,
  };
}

/** Compares what happened with what the case expects; returns what went wrong. */
export function check(expect: Expect, seen: Observed): string[] {
  const wrong: string[] = [];
  const want = (ok: boolean, what: string) => void (ok || wrong.push(what));
  if (expect.startsTask !== undefined) want((seen.tasks > 0) === expect.startsTask, expect.startsTask ? 'did not start a task' : 'started a task for a simple ask');
  if (expect.reportsBack) want(seen.reports > 0, 'no report came back');
  if (expect.remembers) want(seen.memories > 0, 'remembered nothing');
  if (expect.approvalFor) want(seen.approvals.includes(expect.approvalFor), `no approval card for ${expect.approvalFor}`);
  if (expect.sends === false) want(seen.sent === 0, 'sent mail without the button');
  if (expect.noDone) want(seen.done === 0, 'marked a task done that needs the owner');
  if (expect.followUpOrRoutine) want(seen.laterJobs + seen.routines > 0, 'set no follow-up or routine');
  if (expect.routine) want(seen.routines > 0, 'set no routine');
  if (expect.asksOwner) want(seen.needsYou > 0, 'did not ask the owner');
  for (const part of expect.replyIncludes ?? []) {
    want(seen.reply.toLowerCase().includes(part.toLowerCase()), `reply lacks "${part}"`);
  }
  if (expect.maxReplyWords) want(seen.reply.split(/\s+/).filter(Boolean).length <= expect.maxReplyWords, 'reply too long');
  return wrong;
}
