import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { useModel } from '../src/ai/model.ts';
import { db, schema } from '../src/db/index.ts';
import { startTask } from '../src/tasks.ts';
import { queuedFor } from '../src/workers/jobs.ts';
import { drain, tick } from '../src/workers/runner.ts';
import { client, makeUser, scriptModel } from './helpers.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const taskRow = (id: number) => db().select().from(schema.tasks).where(eq(schema.tasks.id, id)).get()!;
const jobRow = (id: number) => db().select().from(schema.jobs).where(eq(schema.jobs.id, id)).get()!;

it.each(['stopped', 'done'])('aborts a running worker when the owner marks it %s, even if they resume immediately', async (state) => {
  const user = await makeUser();
  const task = startTask(user, { title: 'Fixture', brief: 'Stop me' });
  const job = queuedFor(task.id)[0];
  const entered = deferred<AbortSignal | undefined>();
  const release = deferred<void>();
  useModel(() => new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      entered.resolve(abortSignal);
      // Deliberately ignore cancellation in the stub, as some upstreams may.
      await release.promise;
      return { stream: simulateReadableStream({ chunks: [
        { type: 'tool-call', toolCallId: 'late-report', toolName: 'report',
          input: JSON.stringify({ text: 'Stale report must not appear', state: 'done' }) },
        { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } },
      ] }) };
    },
  }));
  const old = tick();
  try {
    const signal = await entered.promise;
    expect(signal?.aborted).toBe(false);
    const app = client(user);
    await app.postForm(`/tasks/${task.id}`, { state });
    expect(signal?.aborted).toBe(true);
    expect(taskRow(task.id)).toMatchObject({ state, question: expect.stringContaining('могло выполниться') });
    await app.postForm(`/tasks/${task.id}`, { state: 'working' });
    expect(queuedFor(task.id)).toHaveLength(1);
  } finally {
    release.resolve();
    await old;
  }
  expect(jobRow(job.id)).toMatchObject({ status: 'failed', error: 'stopped by owner' });
  expect(taskRow(task.id)).toMatchObject({ state: 'working', report: null });
  expect(queuedFor(task.id)).toHaveLength(1);
  scriptModel([{ text: 'Fresh result' }]);
  await drain();
  expect(taskRow(task.id).report).toBe('Fresh result');
});

it('pauses work at the deadline and never retries automatically', async () => {
  const { vi } = await import('vitest');
  const { config } = await import('../src/config.ts');
  const user = await makeUser();
  const task = startTask(user, { title: 'Slow fixture', brief: 'Do not let me run indefinitely' });
  const job = queuedFor(task.id)[0];
  const entered = deferred<AbortSignal | undefined>();
  const release = deferred<void>();
  const oldLimit = config.HAMDAM_WORKER_TIMEOUT_MS;
  config.HAMDAM_WORKER_TIMEOUT_MS = 1000;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  useModel(() => new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      entered.resolve(abortSignal);
      await release.promise;
      throw Error('paused fixture returned after deadline');
    },
  }));
  const running = tick();
  try {
    const signal = await entered.promise;
    await vi.advanceTimersByTimeAsync(999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect(taskRow(task.id)).toMatchObject({ state: 'stopped', question: expect.stringContaining('Время фонового запуска истекло') });
    expect(queuedFor(task.id)).toHaveLength(0);
    expect(await tick()).toBe(0);
  } finally {
    release.resolve();
    vi.useRealTimers();
    config.HAMDAM_WORKER_TIMEOUT_MS = oldLimit;
    await running;
  }
  expect(jobRow(job.id)).toMatchObject({ status: 'failed', error: 'deadline exceeded; outcome unknown' });
  expect(taskRow(task.id)).toMatchObject({ state: 'stopped', report: null });
  await client(user).postForm(`/tasks/${task.id}`, { state: 'working' });
  scriptModel([{ text: 'Fresh result after explicit resume' }]);
  await drain();
  expect(taskRow(task.id).report).toBe('Fresh result after explicit resume');
});
