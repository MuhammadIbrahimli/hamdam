import { stepCountIs, ToolLoopAgent, type SystemModelMessage, type Tool } from 'ai';
import { config } from '../config.ts';
import type { User } from '../db/schema.ts';
import { coordinatorInstructions, workerInstructions, haikuInstructions } from './instructions.ts';
import { BACKGROUND_MODEL_ID, backgroundModelRole, model, modelSpec, type ModelRole } from './model.ts';
import { findSecrets, leakRefusal } from './leaks.ts';
import { requiresApproval } from './policy.ts';
import { waivedByRule } from '../rules.ts';
import { browserTools } from './tools/browser.ts';
import { coordinationTools } from './tools/coordination.ts';
import { emailTools } from './tools/email.ts';
import { calendarTools } from './tools/calendar.ts';
import { driveTools } from './tools/drive.ts';
import { pluginTools } from '../plugins/mcp.ts';
import { memoryTools } from './tools/memory.ts';
import { ruleTools } from './tools/rules.ts';
import { artifactTools } from './tools/artifacts.ts';
import { taskTools } from './tools/tasks.ts';
import type { AgentContext, HamdamTool, ToolFactory } from './tools/types.ts';

export type AgentRole = AgentContext['role'];

const factories: ToolFactory[] = [taskTools, artifactTools, coordinationTools, memoryTools, ruleTools, emailTools, calendarTools, driveTools, browserTools, pluginTools];

/** Other modules (browser, Gmail, ...) register their tools here. */
export function registerTools(factory: ToolFactory): void {
  if (!factories.includes(factory)) factories.push(factory);
}

export function toolsFor(user: User, context: AgentContext = { role: 'coordinator' }): Record<string, HamdamTool> {
  const entries: Record<string, HamdamTool> = Object.assign({}, ...factories.map((factory) => factory(user, context)));
  return Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, guardOutbound(user, entry)]));
}

/** Wraps a sending tool so its text is checked for secrets right before it runs, after any button. */
function guardOutbound(user: User, entry: HamdamTool): HamdamTool {
  const outbound = entry.outbound;
  const execute = entry.tool.execute;
  if (!outbound || !execute) return entry;
  return {
    ...entry,
    tool: {
      ...entry.tool,
      execute: (input: any, options: any) => {
        const found = findSecrets(user.id, outbound(input));
        return found.length ? leakRefusal(found) : execute(input, options);
      },
    },
  };
}

/** Every tool any role can have, to label approval cards. */
export function allToolEntries(user: User): Record<string, HamdamTool> {
  return { ...toolsFor(user, { role: 'coordinator' }), ...toolsFor(user, { role: 'worker' }) };
}

export function actionFor(entry: HamdamTool | undefined, input: unknown) {
  if (!entry?.action) return undefined;
  return typeof entry.action === 'function' ? entry.action(input) : entry.action;
}

export function approvalReasonFor(entry: HamdamTool | undefined, input: unknown): string | undefined {
  if (!entry?.approvalReason) return undefined;
  return typeof entry.approvalReason === 'function' ? entry.approvalReason(input) : entry.approvalReason;
}

/**
 * The instructions as one system message, marked for Anthropic's prompt cache.
 * OpenAI and DeepSeek cache a repeated prefix on their own, so the instructions
 * keep everything that changes often (the clock) at the very end.
 */
function systemMessage(text: string, provider: string): SystemModelMessage {
  return provider === 'anthropic'
    ? { role: 'system', content: text, providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } }
    : { role: 'system', content: text };
}

export type BuildOptions = {
  model?: ModelRole;
  query?: string;
  background?: boolean;
  historyOmitted?: boolean;
  signal?: AbortSignal;
  /** Every outward step waits for its card, whatever the owner relaxed; used when the owner only tapped a suggestion. */
  strict?: boolean;
};

export function buildAgent(user: User, context: AgentContext = { role: 'coordinator' }, options: BuildOptions = {}) {
  const worker = context.role === 'worker' ? context.task : undefined;
  const wanted = options.model ?? (worker ? config.HAMDAM_WORKER_MODEL : 'main');
  const background = Boolean(worker) || options.background === true;
  const role = background ? backgroundModelRole(wanted, user) : wanted;
  const spec = modelSpec(role, user);
  const directHaiku = spec.provider === 'anthropic' && spec.id === BACKGROUND_MODEL_ID;
  const entries = toolsFor(user, context);
  const q = options.query?.trim() ?? '';
  // Only high-confidence, single-intent recall narrows the tool set. Approval
  // responses have no query and keep their complete tool registry.
  const recallOnly = directHaiku && !worker && !background && q.length < 250 && /^(?:напомни|что (?:я|мы) (?:решил[и]?|сохранил[и]?)|найди (?:старую|заметку)|что я писал|remind me what|what did we decide)/i.test(q) &&
    !/(письм|email|почт|календар|calendar|отправ|публик|созда|проверь|сделай|удали|измени|позвони|запусти|найди в интернете|сайт)/i.test(q);
  const chosen = Object.entries(entries).filter(([name]) => !recallOnly || ['searchSavedNotes', 'searchChatHistory'].includes(name));
  const tools: Record<string, Tool<any, any>> = Object.fromEntries(
    chosen.map(([name, entry]) => {
      const execute = entry.tool.execute;
      if (!execute || !options.signal) return [name, entry.tool];
      return [name, {
        ...entry.tool,
        execute: (input: any, execution: Parameters<typeof execute>[1]) => {
          options.signal?.throwIfAborted();
          return execute(input, execution);
        },
      }];
    }),
  );
  const historyNote = options.historyOmitted
    ? '\nСтарая часть переписки не передана. Опирайся на бриф, шаги, отчёт и доступные сообщения; не угадывай.'
    : '';
  const [stable, changing] = directHaiku ? haikuInstructions(user, worker, context.channel, q || worker?.brief || '') : ['', ''];
  const system = directHaiku
    ? [systemMessage(stable, spec.provider), { role: 'system' as const, content: changing + historyNote }]
    : systemMessage((worker ? workerInstructions(user, worker) : coordinatorInstructions(user, new Date(), context.channel)) + historyNote, spec.provider);
  const lm = model(role, user, context.task?.id);
  return new ToolLoopAgent({
    model: lm,
    ...(background || directHaiku ? { maxRetries: 0 } : {}),
    // Keep the level constant within a run, so varying effort does not
    // invalidate the same run's conversation cache from step to step.
    ...(directHaiku ? { providerOptions: { anthropic: {
      thinking: { type: 'adaptive' },
      effort: worker && (worker.brief?.length ?? 0) > 1_600 ? 'medium' : 'low',
    } } } : {}),
    instructions: system,
    tools,
    stopWhen: stepCountIs(worker ? config.HAMDAM_WORKER_STEPS : config.HAMDAM_MAX_STEPS),
    // The one place that decides whether a call waits for the owner's button.
    toolApproval: ({ toolCall }) => {
      if (toolCall.dynamic) return 'user-approval';
      const kind = actionFor(entries[toolCall.toolName], toolCall.input);
      if (kind && options.strict) return 'user-approval';
      if (!kind || !requiresApproval(user, kind)) return undefined;
      const entry = entries[toolCall.toolName];
      return entry?.recipients && waivedByRule(user.id, kind, entry.recipients(toolCall.input)) ? undefined : 'user-approval';
    },
  });
}
