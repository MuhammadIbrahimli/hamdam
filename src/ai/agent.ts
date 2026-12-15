import { stepCountIs, ToolLoopAgent, type Tool } from 'ai';
import { config } from '../config.ts';
import type { User } from '../db/schema.ts';
import { instructions } from './instructions.ts';
import { model } from './model.ts';
import { requiresApproval } from './policy.ts';
import { emailTools } from './tools/email.ts';
import { memoryTools } from './tools/memory.ts';
import { taskTools } from './tools/tasks.ts';
import type { HamdamTool, ToolFactory } from './tools/types.ts';

const factories: ToolFactory[] = [taskTools, memoryTools, emailTools];

/** Other modules (browser, Gmail, ...) register their tools here. */
export function registerTools(factory: ToolFactory): void {
  if (!factories.includes(factory)) factories.push(factory);
}

export function toolsFor(user: User): Record<string, HamdamTool> {
  return Object.assign({}, ...factories.map((factory) => factory(user)));
}

export function actionFor(entry: HamdamTool | undefined, input: unknown) {
  if (!entry?.action) return undefined;
  return typeof entry.action === 'function' ? entry.action(input) : entry.action;
}

export function approvalReasonFor(entry: HamdamTool | undefined, input: unknown): string | undefined {
  if (!entry?.approvalReason) return undefined;
  return typeof entry.approvalReason === 'function' ? entry.approvalReason(input) : entry.approvalReason;
}

export function buildAgent(user: User) {
  const entries = toolsFor(user);
  const tools: Record<string, Tool<any, any>> = Object.fromEntries(
    Object.entries(entries).map(([name, entry]) => [name, entry.tool]),
  );

  return new ToolLoopAgent({
    model: model('chat'),
    instructions: instructions(user),
    tools,
    stopWhen: stepCountIs(config.HAMDAM_MAX_STEPS),
    // The one place that decides whether a call waits for the owner's button.
    toolApproval: ({ toolCall }) => {
      if (toolCall.dynamic) return 'user-approval';
      const kind = actionFor(entries[toolCall.toolName], toolCall.input);
      return kind && requiresApproval(user, kind) ? 'user-approval' : undefined;
    },
  });
}
