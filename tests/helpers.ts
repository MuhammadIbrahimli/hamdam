import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { hashPassword } from '../src/auth/password.ts';
import { createSession } from '../src/auth/session.ts';
import { useModel } from '../src/ai/model.ts';
import { db, schema } from '../src/db/index.ts';
import type { User } from '../src/db/schema.ts';
import { useMailer, type OutgoingMail } from '../src/mail.ts';
import { createApp } from '../src/web/app.tsx';
import '../src/modules.ts';

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

export type Step = { text?: string; deltas?: string[]; calls?: { name: string; input: object; id?: string }[] };

/** A fake model that answers each call with the next scripted step. */
export function scriptModel(steps: Step[]) {
  const prompts: unknown[] = [];
  let index = 0;
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      prompts.push(prompt);
      const step = steps[Math.min(index++, steps.length - 1)];
      const chunks: any[] = [];
      const deltas = step.deltas ?? (step.text ? [step.text] : []);
      if (deltas.length) {
        chunks.push({ type: 'text-start', id: 't' }, ...deltas.map((delta) => ({ type: 'text-delta', id: 't', delta })), { type: 'text-end', id: 't' });
      }
      for (const [i, call] of (step.calls ?? []).entries()) {
        chunks.push({
          type: 'tool-call',
          toolCallId: call.id ?? `call_${index}_${i}`,
          toolName: call.name,
          input: JSON.stringify(call.input),
        });
      }
      chunks.push({
        type: 'finish',
        finishReason: { unified: step.calls?.length ? 'tool-calls' : 'stop', raw: undefined },
        usage,
      });
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  useModel(() => model);
  return { prompts, calls: () => index };
}

export async function makeUser(email = 'owner@example.com', password = 'correct horse battery'): Promise<User> {
  return db()
    .insert(schema.users)
    .values({ email, name: 'Muhammad', passwordHash: await hashPassword(password) })
    .returning()
    .get();
}

export function fakeMailer() {
  const sent: OutgoingMail[] = [];
  useMailer({ send: async (mail) => void sent.push(mail) });
  return sent;
}

/** An app client signed in as the given user. */
export function client(user?: User) {
  const app = createApp();
  const cookie = user ? `hamdam_session=${createSession(user.id).token}` : '';
  const request = (path: string, init: RequestInit = {}) =>
    app.request(`http://127.0.0.1:8080${path}`, {
      ...init,
      headers: {
        origin: 'http://127.0.0.1:8080',
        ...(cookie ? { cookie } : {}),
        ...(init.headers as Record<string, string>),
      },
    });
  return {
    get: (path: string) => request(path),
    postJson: (path: string, body: unknown) =>
      request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    postForm: (path: string, form: Record<string, string | string[]>) => {
      const body = new URLSearchParams();
      for (const [key, value] of Object.entries(form)) for (const v of ([] as string[]).concat(value)) body.append(key, v);
      return request(path, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    },
    request,
  };
}

/** Reads an SSE response into its events. */
export async function events(response: Response): Promise<any[]> {
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5)));
}
