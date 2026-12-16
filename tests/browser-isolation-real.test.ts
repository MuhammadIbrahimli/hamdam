import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { PlaywrightDriver } from '../src/browser/playwright.ts';
import type { BrowserTab } from '../src/browser/types.ts';
import { config } from '../src/config.ts';

const base = 'https://browser-fixture.example/';
const inner = (tab: BrowserTab) => (tab as unknown as { page: Page }).page;

async function makeFixture(tab: BrowserTab) {
  const page = inner(tab);
  // Fulfil the synthetic origin entirely inside Chromium. No outgoing traffic.
  await page.route(`${base}**`, (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<title>Fixture only</title><p>Temporary browser session</p>',
  }));
  await tab.goto(base);
  return page;
}

it.runIf(!!config.HAMDAM_BROWSER_PATH)('keeps real Chromium cookies and localStorage inside one task, with no transfer after disposal or restart', async () => {
  const first = new PlaywrightDriver();
  const restarted = new PlaywrightDriver();
  try {
    const [tabA, repeated] = await Promise.all([first.tab(1, 'task-a'), first.tab(1, 'task-a')]);
    expect(repeated).toBe(tabA);
    const a = await makeFixture(tabA);
    await a.evaluate(() => {
      document.cookie = 'fixture-session=task-a; SameSite=Lax';
      localStorage.setItem('fixture-session', 'task-a');
    });
    expect(await a.evaluate(() => document.cookie)).toContain('task-a');
    expect(await a.evaluate(() => localStorage.getItem('fixture-session'))).toBe('task-a');
    const b = await makeFixture(await first.tab(1, 'task-b'));
    const c = await makeFixture(await first.tab(2, 'task-a'));
    for (const page of [b, c]) {
      expect(await page.evaluate(() => document.cookie)).toBe('');
      expect(await page.evaluate(() => localStorage.getItem('fixture-session'))).toBeNull();
    }
    await first.dispose(1, 'task-a');
    expect(a.isClosed()).toBe(true);
    expect(first.openTab(1, 'task-a')).toBeUndefined();
    expect(b.isClosed()).toBe(false);
    const fresh = await makeFixture(await first.tab(1, 'task-a'));
    expect(await fresh.evaluate(() => document.cookie)).toBe('');
    await first.close();
    const after = await makeFixture(await restarted.tab(1, 'task-a'));
    expect(await after.evaluate(() => document.cookie)).toBe('');
    expect(await after.evaluate(() => localStorage.getItem('fixture-session'))).toBeNull();
  } finally {
    await Promise.all([first.close(), restarted.close()]);
  }
}, 30_000);

it.runIf(!!config.HAMDAM_BROWSER_PATH)('accepts owner input in real Chromium and lets the worker read it only after return', async () => {
  const { useBrowser } = await import('../src/browser/index.ts');
  const { BROWSER_MANUAL } = await import('../src/browser/control.ts');
  const { toolsFor } = await import('../src/ai/agent.ts');
  const { findTask, startTask } = await import('../src/tasks.ts');
  const { client, makeUser } = await import('./helpers.ts');
  const user = await makeUser();
  const task = startTask(user, { title: 'Chromium handoff', brief: 'Local fixture' });
  const app = client(user);
  const driver = new PlaywrightDriver();
  useBrowser(driver);
  try {
    const tab = await driver.tab(user.id, `task-${task.id}`);
    const page = inner(tab);
    await page.route(`${base}**`, (route) => route.fulfill({
      status: 200, contentType: 'text/html',
      body: '<title>Handoff</title><label>Fixture<input autofocus></label>',
    }));
    await tab.goto(base);
    const path = `/browser/${task.id}`;
    expect((await app.postForm(path + '/take', {})).status).toBe(302);
    const lease = findTask(user.id, task.id)!.browserOwnerToken!;
    const tools = toolsFor(user, { role: 'worker', task });
    const options = { toolCallId: 'fixture', messages: [], context: undefined };
    expect(await tools.browserRead.tool.execute!({}, options)).toBe(BROWSER_MANUAL);
    expect((await app.postJson(path + '/input', { text: 'local only', control: lease })).status).toBe(200);
    expect(await page.locator('input').inputValue()).toBe('local only');
    expect((await app.postForm(path + '/done', { control: lease })).status).toBe(302);
    expect(await tools.browserRead.tool.execute!({}, options)).toContain('Fixture');
    expect((await app.postJson(path + '/input', { text: 'stale', control: lease })).status).toBe(409);
    expect(await page.locator('input').inputValue()).toBe('local only');
  } finally {
    useBrowser(undefined);
    await driver.close();
  }
}, 30_000);
