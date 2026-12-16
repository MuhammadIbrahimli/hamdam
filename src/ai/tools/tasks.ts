import { tool } from 'ai';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import type { TaskStep, User } from '../../db/schema.ts';
import { findAgentTask, TASK_NOT_FOUND } from './taskScope.ts';
import type { AgentContext, HamdamTool } from './types.ts';

const MAX_STEPS = 12;

export function parseSteps(text: string | undefined): TaskStep[] {
  return (text ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•✱○✓]|\d+[.)])\s*/, '').trim())
    .filter(Boolean)
    .slice(0, MAX_STEPS)
    .map((line) => ({ text: line, done: false }));
}

/** Compares step texts loosely: case, extra spaces and ё/е do not make a new step. */
export function normalizeStep(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

const stateNames = { working: 'в работе', needs_you: 'ждёт владельца', stopped: 'остановлена', done: 'готово' };

export function taskTools(user: User, context: AgentContext): Record<string, HamdamTool> {
  const ownTask = context.role === 'worker' ? context.task : undefined;

  const tools: Record<string, HamdamTool> = {
    updateSteps: {
      tool: tool({
        description: ownTask
          ? 'Отмечает шаги твоей задачи. finishedStep: «текст шага: что вышло». addSteps: новые шаги, по одному на строку.'
          : 'Отмечает шаги задачи владельца. finishedStep: «текст шага: что вышло». addSteps: новые шаги, по одному на строку.',
        inputSchema: z.object({
          taskId: ownTask ? z.number().int().optional() : z.number().int(),
          finishedStep: z.string().max(300).optional(),
          addSteps: z.string().max(2000).optional(),
        }),
        execute: async ({ taskId, finishedStep, addSteps }) => {
          const task = findAgentTask(user, context, taskId);
          if (!task) return TASK_NOT_FOUND;
          const steps = [...task.steps];
          if (finishedStep) {
            const [name, ...rest] = finishedStep.split(':');
            const outcome = rest.join(':').trim() || undefined;
            const step = steps.find((s) => !s.done && s.text.startsWith(name.trim()));
            if (step) Object.assign(step, { done: true, outcome });
            else steps.push({ text: name.trim(), done: true, outcome });
          }
          // Skip steps the task already has (the model sometimes repeats its plan), and keep the total within MAX_STEPS.
          const known = new Set(steps.map((s) => normalizeStep(s.text)));
          const fresh = parseSteps(addSteps).filter((s) => {
            const key = normalizeStep(s.text);
            if (known.has(key)) return false;
            known.add(key);
            return true;
          });
          steps.push(...fresh.slice(0, Math.max(0, MAX_STEPS - steps.length)));
          db().update(schema.tasks).set({ steps }).where(eq(schema.tasks.id, task.id)).run();
          return 'Шаги обновлены.';
        },
      }),
    },
  };

  if (context.role === 'coordinator') {
    tools.readTask = {
      tool: tool({
        description: 'Показывает задачу: состояние, шаги, последний отчёт исполнителя и вопрос к владельцу.',
        inputSchema: z.object({ taskId: z.number().int() }),
        execute: async ({ taskId }) => {
          const task = findAgentTask(user, context, taskId);
          if (!task) return TASK_NOT_FOUND;
          const steps = task.steps.map((s) => `${s.done ? '✓' : '○'} ${s.text}${s.outcome ? `: ${s.outcome}` : ''}`);
          return [
            `#${task.id} «${task.title}», ${stateNames[task.state]}`,
            task.question ? `Вопрос к владельцу: ${task.question}` : '',
            task.report ? `Последний отчёт: ${task.report}` : 'Отчёта пока нет.',
            steps.length ? `Шаги:\n${steps.join('\n')}` : '',
          ]
            .filter(Boolean)
            .join('\n');
        },
      }),
    };
  }

  return tools;
}
