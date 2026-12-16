import type { ModelMessage } from 'ai';
import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { backgroundHistory, BACKGROUND_CONTEXT_TOO_LARGE, HISTORY_BYTES, promptBytes } from '../src/ai/backgroundContext.ts';
import { appendMessages, pendingApprovals, storedMessages, taskConversation } from '../src/chat/store.ts';
import { db, schema } from '../src/db/index.ts';
import { startTask } from '../src/tasks.ts';
import { drain } from '../src/workers/runner.ts';
import { client, events, fakeMailer, makeUser, scriptModel } from './helpers.ts';

const userMessage = (content: string): ModelMessage => ({ role: 'user', content });
const assistantMessage = (content: string): ModelMessage => ({ role: 'assistant', content: [{ type: 'text', text: content }] });
const old = 'old-filler-'.repeat(15_000);
const chain: ModelMessage[] = [
  userMessage('Request fixture'),
  { role: 'assistant', content: [
    { type: 'tool-call', toolCallId: 'tool-1', toolName: 'sendEmail', input: {} },
    { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'tool-1' },
  ] },
  userMessage('Message between the request and the decision'),
  { role: 'tool', content: [
    { type: 'tool-approval-response', approvalId: 'approval-1', approved: false },
    { type: 'tool-result', toolCallId: 'tool-1', toolName: 'sendEmail', output: { type: 'execution-denied' } },
  ] },
];

it('keeps pending approval, its paired result and intervening user message together', () => {
  for (const suffix of [chain, chain.slice(0, 3)]) {
    const input = [userMessage(old), assistantMessage('Old answer'), ...suffix];
    const packed = backgroundHistory(input);
    expect(packed.omitted).toBe(2);
    expect(packed.messages).toEqual(suffix);
    expect(input).toHaveLength(2 + suffix.length);
  }
});

it('does not bypass an oversized approval chain by cutting at an intervening user message', () => {
  expect(() => backgroundHistory([userMessage(old), ...chain.slice(1)]))
    .toThrow(BACKGROUND_CONTEXT_TOO_LARGE);
  expect(() => backgroundHistory([userMessage('я'.repeat(HISTORY_BYTES / 2))])).toThrow(BACKGROUND_CONTEXT_TOO_LARGE);
});

it('shrinks the actual worker prompt while keeping the brief and last saved report, without modifying the transcript', async () => {
  const user = await makeUser();
  const task = startTask(user, { title: 'Fixture project', brief: 'Retain original project constraints.' });
  const conv = taskConversation(user.id, task.id);
  db().update(schema.tasks).set({ report: 'Verified artifact: report-fixture.md' }).where(eq(schema.tasks.id, task.id)).run();
  appendMessages(conv, [assistantMessage(old), userMessage('New owner instruction: only report'), assistantMessage('Understood')]);
  const script = scriptModel([{ text: 'Compact result' }]);
  await drain();
  expect(script.calls()).toBe(1);
  const prompt = JSON.stringify(script.prompts[0]);
  expect(prompt).not.toContain('old-filler-');
  expect(prompt).toContain('Retain original project constraints.');
  expect(prompt).toContain('report-fixture.md');
  expect(prompt).toContain('New owner instruction');
  expect(prompt).toContain('Старая часть переписки не передана');
  expect(storedMessages(conv).some((m) => JSON.stringify(m.message).includes('old-filler-'))).toBe(true);
  expect(promptBytes(script.prompts[0])).toBeLessThan(30_000);
});

it('executes one still-valid approval exactly once after dropping unrelated older history', async () => {
  const user = await makeUser();
  const sent = fakeMailer();
  const task = startTask(user, { title: 'Fixture mail', brief: 'Only to the fake sender.' });
  const conv = taskConversation(user.id, task.id);
  appendMessages(conv, [assistantMessage(old)]);
  scriptModel([
    { calls: [{ name: 'sendEmail', id: 'fixture-tool', input: { to: 'test@example.test', subject: 'Fixture', body: 'In-memory only' } }] },
    { text: 'Fake mail tool completed' },
  ]);
  await drain();
  const app = client(user);
  const [{ approvalId }] = pendingApprovals(conv);
  expect(sent).toHaveLength(0);
  expect((await events(await app.postJson(`/approvals/${approvalId}`, { approved: true })))[0].type).toBe('queued');
  await drain();
  expect(sent).toHaveLength(1);
  expect((await app.postJson(`/approvals/${approvalId}`, { approved: true })).status).toBe(404);
  expect(sent[0].to).toBe('test@example.test');
});

it('does not compact interactive owner chat', async () => {
  const { mainConversation } = await import('../src/chat/store.ts');
  const user = await makeUser();
  appendMessages(mainConversation(user.id), [userMessage(old), assistantMessage('Prior answer')]);
  const script = scriptModel([{ text: 'Manual reply' }]);
  await events(await client(user).postJson('/chat', { text: 'Manual follow-up' }));
  expect(JSON.stringify(script.prompts[0])).toContain('old-filler-');
});
