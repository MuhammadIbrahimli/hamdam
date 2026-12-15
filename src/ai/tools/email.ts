import { tool } from 'ai';
import { z } from 'zod';
import { db, schema } from '../../db/index.ts';
import type { User } from '../../db/schema.ts';
import { mailer } from '../../mail.ts';
import type { HamdamTool } from './types.ts';

export function emailTools(user: User): Record<string, HamdamTool> {
  return {
    sendEmail: {
      action: 'send_message',
      approvalReason: (input: { to: string }) => `Письмо уходит от твоего имени на ${input.to}`,
      tool: tool({
        description:
          'Отправляет письмо от имени владельца. Пиши от первого лица, как он. Отправка ждёт кнопки владельца, если он не разрешил иначе.',
        inputSchema: z.object({
          to: z.email(),
          subject: z.string().min(1).max(200),
          body: z.string().min(1).max(10000),
        }),
        execute: async ({ to, subject, body }) => {
          await mailer().send({ to, subject, body });
          db()
            .insert(schema.outbox)
            .values({ userId: user.id, channel: 'email', to, subject, body, sentAt: new Date() })
            .run();
          return `Письмо отправлено на ${to}.`;
        },
      }),
    },
  };
}
