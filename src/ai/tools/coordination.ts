import { tool } from 'ai';
import { Cron } from 'croner';
import { z } from 'zod';
import { config } from '../../config.ts';
import { db, schema } from '../../db/index.ts';
import { taskStates, type User } from '../../db/schema.ts';
import { depthOf, MAX_DEPTH, MAX_OPEN_SUBTASKS, messageTask, postReport, startTask } from '../../tasks.ts';
import { enqueue } from '../../workers/jobs.ts';
import { and, eq, ne } from 'drizzle-orm';
import { findAgentTask, taskScope, TASK_NOT_FOUND } from './taskScope.ts';
import type { AgentContext, HamdamTool } from './types.ts';

/** Checks a cron schedule and that its runs are not closer than the minimum gap. */
export function checkSchedule(cron: string): string | undefined {
  let job: Cron;
  try {
    job = new Cron(cron, { timezone: config.HAMDAM_TIMEZONE, paused: true });
  } catch {
    return 'Неверное расписание. Нужен формат cron из 5 полей, например «0 9 * * 1-5».';
  }
  const [a, b, c] = job.nextRuns(3);
  if (!a || !b) return 'По этому расписанию нет будущих запусков.';
  const gap = Math.min(b.getTime() - a.getTime(), c ? c.getTime() - b.getTime() : Infinity);
  if (gap < config.HAMDAM_ROUTINE_MIN_MINUTES * 60_000) {
    return `Запуски чаще раза в ${config.HAMDAM_ROUTINE_MIN_MINUTES} минут слишком дороги. Выбери реже.`;
  }
  return undefined;
}

export function coordinationTools(user: User, context: AgentContext): Record<string, HamdamTool> {
  const ownTask = context.role === 'worker' ? context.task : undefined;
  const tools: Record<string, HamdamTool> = {};

  tools.startTask = {
    tool: tool({
      description: ownTask
        ? 'Заводит подзадачу со своим исполнителем в фоне, когда часть работы можно делать отдельно. Бриф должен быть понятен без твоего разговора.'
        : 'Заводит задачу и отдаёт её исполнителю, который работает в фоне и сам отчитается в чат. Для любой цели или работы дольше пары минут. Бриф: цель, что уже известно, ограничения владельца, что вернуть.',
      inputSchema: z.object({
        title: z.string().min(1).max(140),
        brief: z.string().min(1).max(6000),
        steps: z.string().max(2000).optional().describe('План, по одному шагу на строку'),
      }),
      execute: async ({ title, brief, steps }) => {
        const scope = taskScope(user, context);
        if (!scope) return TASK_NOT_FOUND;
        const workerTask = scope.workerTask;
        if (workerTask) {
          if (depthOf(workerTask) + 1 > MAX_DEPTH) return 'Подзадачи этого уровня заводить нельзя. Сделай эту часть сам.';
          const open = db()
            .select()
            .from(schema.tasks)
            .where(and(eq(schema.tasks.parentId, workerTask.id), ne(schema.tasks.state, 'done')))
            .all();
          if (open.length >= MAX_OPEN_SUBTASKS) return 'Открытых подзадач уже много. Дождись их отчётов.';
        }
        const task = startTask(user, { title, brief, steps, parentId: workerTask?.id, channelId: scope.channelId });
        return `Задача #${task.id} заведена, исполнитель начнёт работу.`;
      },
    }),
  };

  if (context.role === 'coordinator') {
    tools.messageTask = {
      tool: tool({
        description: 'Передаёт исполнителю задачи новое указание или ответ владельца и будит его.',
        inputSchema: z.object({ taskId: z.number().int(), text: z.string().min(1).max(4000) }),
        execute: async ({ taskId, text }) => {
          const task = findAgentTask(user, context, taskId);
          if (!task) return TASK_NOT_FOUND;
          if (task.state === 'stopped' || task.state === 'done') return 'Задача закрыта. Только владелец может возобновить её со страницы задачи.';
          messageTask(user, task, text, 'coordinator');
          return `Передал исполнителю задачи #${task.id}.`;
        },
      }),
    };
  }

  if (ownTask) {
    tools.report = {
      tool: tool({
        description:
          'Отчёт владельцу по твоей задаче. Вызывай в конце каждого хода. Первая фраза: результат или что нужно от владельца. state: done (всё сделано), needs_you (нужен его выбор, логин, деньги; заполни question), working (работа продолжится по расписанию), stopped (упёрся, объясни почему).',
        inputSchema: z.object({
          text: z.string().min(1).max(3000),
          state: z.enum(taskStates),
          question: z.string().max(300).optional(),
        }),
        execute: async ({ text, state, question }) => {
          const task = findAgentTask(user, context);
          if (!task) return TASK_NOT_FOUND;
          if (task.browserOwnerToken) return 'Управление браузером у владельца. Закончи ход, не закрывая задачу.';
          await postReport(user, task, { text, state, question });
          return 'Отчёт отправлен владельцу. Закончи ход.';
        },
      }),
    };
  }

  tools.scheduleFollowUp = {
    tool: tool({
      description:
        'Ставит повторную проверку задачи на потом: исполнитель проснётся в это время с твоей заметкой. Для ожидания ответа, цены, публикации.',
      inputSchema: z.object({
        taskId: ownTask ? z.number().int().optional() : z.number().int(),
        inMinutes: z.number().int().min(5).max(60 * 24 * 30),
        note: z.string().min(1).max(500),
      }),
      execute: async ({ taskId, inMinutes, note }) => {
        const task = findAgentTask(user, context, taskId);
        if (!task) return TASK_NOT_FOUND;
        const at = new Date(Date.now() + inMinutes * 60_000);
        enqueue(user.id, task.id, { kind: 'text', text: `[Повторная проверка] ${note}` }, at);
        return `Проверка поставлена через ${inMinutes} мин.`;
      },
    }),
  };

  tools.createRoutine = {
    tool: tool({
      description:
        'Заводит регулярную работу или наблюдение по расписанию cron во времени владельца, например «0 9 * * *» каждый день в 9:00. endsInDays: когда остановить наблюдение.',
      inputSchema: z.object({
        title: z.string().min(1).max(140),
        cron: z.string().min(9).max(100),
        prompt: z.string().min(1).max(2000).describe('Что делать при каждом запуске'),
        endsInDays: z.number().int().min(1).max(365).optional(),
      }),
      execute: async ({ title, cron, prompt, endsInDays }) => {
        const scope = taskScope(user, context);
        if (!scope) return TASK_NOT_FOUND;
        const problem = checkSchedule(cron);
        if (problem) return problem;
        const task =
          scope.workerTask ??
          startTask(user, {
            title: `Рутина: ${title}`,
            brief: `Регулярная работа по расписанию «${cron}». При каждом запуске: ${prompt}`,
            channelId: scope.channelId,
          });
        db()
          .insert(schema.routines)
          .values({
            userId: user.id,
            taskId: task.id,
            title,
            cron,
            prompt,
            endsAt: endsInDays ? new Date(Date.now() + endsInDays * 86_400_000) : null,
          })
          .run();
        return `Рутина «${title}» заведена.`;
      },
    }),
  };

  return tools;
}
