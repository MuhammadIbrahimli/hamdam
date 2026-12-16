import type { Tool } from 'ai';
import type { ActionKind } from '../../config.ts';
import type { Channel, Task, User } from '../../db/schema.ts';

/**
 * A tool plus the outward action it performs, if any. The action kind is
 * what the approval policy checks; the model never sees it.
 */
export type HamdamTool = {
  tool: Tool<any, any>;
  /** Fixed kind, or a function that reads the call's input (e.g. a click's label). */
  action?: ActionKind | ((input: any) => ActionKind | undefined);
  /** Shown on the approval card. */
  approvalReason?: string | ((input: any) => string);
  /** The text this call sends outside (mail body, typed text); checked for secrets before it runs. */
  outbound?: (input: any) => string;
  /** Who receives it, for the owner's standing rules that waive the button for a recipient. */
  recipients?: (input: any) => string[];
};

/** Who is running: the main chat's coordinator, or the worker of one task. */
export type AgentContext = { role: 'coordinator' | 'worker'; task?: Task; channel?: Channel; historyBeforeMessageId?: number };

export type ToolFactory = (user: User, context: AgentContext) => Record<string, HamdamTool>;
