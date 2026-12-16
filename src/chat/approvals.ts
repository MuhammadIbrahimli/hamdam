import { and, eq, inArray } from 'drizzle-orm';
import { actionFor, allToolEntries, approvalReasonFor, toolsFor } from '../ai/agent.ts';
import { isRevokedPluginTool, MCP_REVOKED } from '../plugins/mcp.ts';
import { findChannel } from '../channels.ts';
import { actionKinds } from '../config.ts';
import { db, schema } from '../db/index.ts';
import type { Channel, User } from '../db/schema.ts';
import { findTask, setTaskState } from '../tasks.ts';
import { enqueue } from '../workers/jobs.ts';
import { declinePendingApprovals, findPendingApproval, pendingApprovals, userConversations, type PendingApproval } from './store.ts';

export type ApprovalCard = PendingApproval & {
  label: string;
  reason?: string;
  taskTitle?: string;
  taskId?: number | null;
  channelId?: number | null;
  conversationId: number;
};

/** Open approval requests in all of this owner's conversations, main chat first. */
export function approvalCards(user: User, onlyTaskId?: number, onlyChannelId?: number): ApprovalCard[] {
  const tasks = new Map(db().select().from(schema.tasks).where(eq(schema.tasks.userId, user.id)).all().map((t) => [t.id, t]));
  const mainEntries = allToolEntries(user);
  return userConversations(user.id)
    .filter((c) => onlyTaskId === undefined || c.taskId === onlyTaskId)
    .filter((c) => onlyChannelId === undefined || (c.channelId === onlyChannelId && c.taskId === null))
    .sort((a, b) => (a.taskId ?? 0) - (b.taskId ?? 0))
    .flatMap((conversation) => {
      // A task's tools (the browser) know their own tab, so label its cards with them.
      const task = conversation.taskId ? tasks.get(conversation.taskId) : undefined;
      if (task?.browserOwnerToken || task?.state === 'stopped' || task?.state === 'done') return [];
      const entries = task ? { ...mainEntries, ...toolsFor(user, { role: 'worker', task }) } : mainEntries;
      return pendingApprovals(conversation.id).filter((p) => !isRevokedPluginTool(user.id, p.toolName)).map((p) => {
        const kind = actionFor(entries[p.toolName], p.input);
        return {
          ...p,
          label: kind ? actionKinds[kind] : p.toolName,
          reason: approvalReasonFor(entries[p.toolName], p.input),
          taskTitle: task?.title,
          taskId: conversation.taskId,
          channelId: conversation.channelId,
          conversationId: conversation.id,
        };
      });
    });
}

export type Decision =
  | { kind: 'not-pending' }
  | { kind: 'turn'; conversationId: number; channel?: Channel }
  | { kind: 'queued'; taskId: number };

/**
 * Where the owner's press on an approval card goes. The main chat and a
 * channel answer right away in a turn; a task's worker applies it in the
 * background. Only a request that is still open in this owner's own
 * conversations is accepted.
 */
export function routeDecision(user: User, approvalId: string, approved: boolean): Decision {
  const found = findPendingApproval(user.id, approvalId);
  if (!found) return { kind: 'not-pending' };
  if (isRevokedPluginTool(user.id, found.pending.toolName)) {
    declinePendingApprovals(found.conversationId, MCP_REVOKED, (p) => p.approvalId === approvalId);
    return { kind: 'not-pending' };
  }
  if (found.taskId === null) {
    const channel = found.channelId ? findChannel(user.id, found.channelId) : undefined;
    if (found.channelId && !channel) return { kind: 'not-pending' };
    return { kind: 'turn', conversationId: found.conversationId, channel };
  }
  // Serialize duplicate decisions and atomic job + task-state updates.
  const taskId = found.taskId;
  return db().transaction(() => {
    const task = findTask(user.id, taskId);
    if (!task || task.browserOwnerToken || task.state === 'stopped' || task.state === 'done') return { kind: 'not-pending' };
    if (!findPendingApproval(user.id, approvalId)) return { kind: 'not-pending' };
    const active = db().select().from(schema.jobs).where(and(eq(schema.jobs.taskId, taskId), inArray(schema.jobs.status, ['queued', 'running']))).all();
    if (active.some((j) => j.input.kind === 'approval' && j.input.approvalId === approvalId)) return { kind: 'not-pending' };
    enqueue(user.id, taskId, { kind: 'approval', approvalId, approved });
    setTaskState(task, 'working', null);
    return { kind: 'queued', taskId };
  }, { behavior: 'immediate' });
}
