import { and, eq } from 'drizzle-orm';
import type { ActionKind } from './config.ts';
import { db, schema } from './db/index.ts';
import type { Rule } from './db/schema.ts';

/** The only kind a rule may waive: messages to a named address or domain. */
export const waivableKinds: readonly ActionKind[] = ['send_message'];

export function normalizeTarget(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (/^[^\s@<>,]+@[^\s@<>,]+\.[a-z]{2,}$/.test(value)) return value;
  const domain = value.replace(/^@/, '');
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(domain)) return `@${domain}`;
  return null;
}

export function userRules(userId: number, status?: Rule['status']): Rule[] {
  return db()
    .select()
    .from(schema.rules)
    .where(status ? and(eq(schema.rules.userId, userId), eq(schema.rules.status, status)) : eq(schema.rules.userId, userId))
    .all();
}

export function addRule(userId: number, input: { text: string; noAskFor?: string | null; status: Rule['status'] }): Rule {
  const target = input.noAskFor ? normalizeTarget(input.noAskFor) : null;
  if (input.noAskFor && !target) throw new Error('Адрес для «не спрашивать» не похож на почту или домен.');
  return db()
    .insert(schema.rules)
    .values({ userId, text: input.text.trim(), status: input.status, waiveKind: target ? 'send_message' : null, waiveFor: target })
    .returning()
    .get();
}

export function acceptRule(userId: number, id: number): boolean {
  const updated = db()
    .update(schema.rules)
    .set({ status: 'active' })
    .where(and(eq(schema.rules.id, id), eq(schema.rules.userId, userId)))
    .returning()
    .get();
  return !!updated;
}

export function deleteRule(userId: number, id: number): void {
  db().delete(schema.rules).where(and(eq(schema.rules.id, id), eq(schema.rules.userId, userId))).run();
}

const covers = (target: string, address: string) => (target.startsWith('@') ? address.endsWith(target) : address === target);

/** True only when every recipient is covered by an active rule of the owner for this kind. */
export function waivedByRule(userId: number, kind: ActionKind, recipients: string[]): boolean {
  if (!waivableKinds.includes(kind) || recipients.length === 0) return false;
  const targets = userRules(userId, 'active')
    .filter((r) => r.waiveKind === kind && r.waiveFor)
    .map((r) => r.waiveFor!);
  return recipients.every((address) => targets.some((target) => covers(target, address.trim().toLowerCase())));
}
