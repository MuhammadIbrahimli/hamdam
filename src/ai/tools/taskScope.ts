import { findChannel } from '../../channels.ts';
import type { Task, User } from '../../db/schema.ts';
import { findTask } from '../../tasks.ts';
import type { AgentContext } from './types.ts';

type TaskScope = { channelId: number | null; workerTask?: Task };

/** Runtime context is server-selected, never part of the model's tool input.
 * Read the persisted worker task because it owns the channel for queued work. */
export function taskScope(user: User, context: AgentContext): TaskScope | undefined {
  if (context.role === 'worker') {
    const workerTask = context.task && findTask(user.id, context.task.id);
    return workerTask && { channelId: workerTask.channelId, workerTask };
  }
  if (!context.channel) return { channelId: null };
  const channel = findChannel(user.id, context.channel.id);
  return channel && { channelId: channel.id };
}

export const TASK_NOT_FOUND = 'Такой задачи нет.';

/** Owner-wide task pages deliberately use findTask, not this model-facing lookup. */
export function findAgentTask(user: User, context: AgentContext, taskId?: number): Task | undefined {
  const scope = taskScope(user, context);
  if (!scope) return undefined;
  if (scope.workerTask) return taskId === undefined || taskId === scope.workerTask.id ? scope.workerTask : undefined;
  if (taskId === undefined) return undefined;
  const task = findTask(user.id, taskId);
  return task?.channelId === scope.channelId ? task : undefined;
}
