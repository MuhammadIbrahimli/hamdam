import { tool } from 'ai';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import { memoryKinds, type User } from '../../db/schema.ts';
import type { HamdamTool } from './types.ts';

export function memoryTools(user: User): Record<string, HamdamTool> {
  return {
    remember: {
      tool: tool({
        description:
          'Сохраняет короткий факт о владельце или его делах. stated: владелец сказал сам. inferred: твоя догадка по увиденному.',
        inputSchema: z.object({
          body: z.string().min(1).max(500),
          kind: z.enum(memoryKinds),
        }),
        execute: async ({ body, kind }) => {
          db().insert(schema.memories).values({ userId: user.id, body, kind }).run();
          return 'Запомнил.';
        },
      }),
    },
  };
}
