import { actionKinds, alwaysAsk, type ActionKind } from '../config.ts';
import type { User } from '../db/schema.ts';

/**
 * Decides in code, never in the model, whether an outward action waits for
 * the owner's button. The model cannot see or change this decision.
 */
export function requiresApproval(user: Pick<User, 'autoApprove'>, kind: ActionKind): boolean {
  if (!(kind in actionKinds)) throw new Error(`Unknown action kind: ${kind}`);
  if (alwaysAsk.includes(kind)) return true;
  return !user.autoApprove.includes(kind);
}

/** Kinds the owner may switch to "no need to ask". */
export function relaxableKinds(): ActionKind[] {
  return (Object.keys(actionKinds) as ActionKind[]).filter((kind) => !alwaysAsk.includes(kind));
}
