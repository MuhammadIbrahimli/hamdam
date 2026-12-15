import { tool } from 'ai';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { taskStates, type TaskStep, type User } from '../../db/schema.ts';
import type { HamdamTool } from './types.ts';

const MAX_STEPS = 12;

export function parseSteps(text: string | undefined): TaskStep[] {
  return (text ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•✱○✓]|\d+[.)])\s*/, '').trim())
    .filter(Boolean)
    .slice(0, MAX_STEPS)
    .map((line) => ({ text: line, done: false }));
}

export function taskTools(user: User): Record<string, HamdamTool> {
  return {
    createTask: {
      tool: tool({
        description:
          'Заводит задачу для работы дольше одного ответа. Шаги: по одному на строку, каждый начинается с глагола.',
        inputSchema: z.object({
          title: z.string().min(1).max(140),
          summary: z.string().max(500).optional(),
          steps: z.string().max(2000).optional(),
        }),
        execute: async ({ title, summary, steps }) => {
          const task = db()
            .insert(schema.tasks)
            .values({ userId: user.id, title, summary, steps: parseSteps(steps) })
            .returning()
            .get();
          return `Задача #${task.id} создана.`;
        },
      }),
    },

    updateTask: {
      tool: tool({
        description:
          'Меняет состояние задачи. needs_you: нужен ответ владельца (заполни question). finished_step: текст шага, который готов, и через двоеточие что вышло.',
        inputSchema: z.object({
          taskId: z.number().int(),
          state: z.enum(taskStates).optional(),
          question: z.string().max(300).optional(),
          finishedStep: z.string().max(300).optional(),
        }),
        execute: async ({ taskId, state, question, finishedStep }) => {
          const task = db()
            .select()
            .from(schema.tasks)
            .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.userId, user.id)))
            .get();
          if (!task) return `Задачи #${taskId} нет.`;

          const steps = [...task.steps];
          if (finishedStep) {
            const [name, ...rest] = finishedStep.split(':');
            const outcome = rest.join(':').trim() || undefined;
            const step = steps.find((s) => !s.done && s.text.startsWith(name.trim()));
            if (step) Object.assign(step, { done: true, outcome });
            else steps.push({ text: name.trim(), done: true, outcome });
          }

          db()
            .update(schema.tasks)
            .set({
              state: state ?? task.state,
              question: state && state !== 'needs_you' ? null : (question ?? task.question),
              steps,
            })
            .where(eq(schema.tasks.id, task.id))
            .run();
          return `Задача #${task.id} обновлена.`;
        },
      }),
    },
  };
}
