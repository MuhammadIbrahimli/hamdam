import { tool } from 'ai';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { memoryKinds, type User } from '../../db/schema.ts';
import type { AgentContext, HamdamTool } from './types.ts';

export function memoryTools(user: User, context: AgentContext): Record<string, HamdamTool> {
  const channelId = context.channel?.id ?? context.task?.channelId ?? null;
  return {
    remember: {
      tool: tool({
        description:
          'Сохраняет короткий факт о владельце или его делах. stated: владелец сказал сам. inferred: твоя догадка по увиденному.' +
          (channelId ? ' В канале факт запоминается для этого канала; everywhere: true, если он нужен везде.' : ''),
        inputSchema: z.object({
          body: z.string().min(1).max(500),
          kind: z.enum(memoryKinds),
          everywhere: z.boolean().optional(),
        }),
        execute: async ({ body, kind, everywhere }) => {
          db().insert(schema.memories).values({ userId: user.id, body, kind, channelId: everywhere ? null : channelId }).run();
          return 'Запомнил.';
        },
      }),
    },
  };
}
