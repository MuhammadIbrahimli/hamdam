import type { Tool } from 'ai';
import type { ActionKind } from '../../config.ts';
import type { User } from '../../db/schema.ts';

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
};

export type ToolFactory = (user: User) => Record<string, HamdamTool>;
