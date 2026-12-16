import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { useBrowser } from '../src/browser/index.ts';
import { PlaywrightDriver } from '../src/browser/playwright.ts';
import type { BrowserTab } from '../src/browser/types.ts';
import { config } from '../src/config.ts';
import { drain } from '../src/workers/runner.ts';
import { client, events, makeUser, scriptModel } from './helpers.ts';

const origin = 'https://demand-fixture.example/';
const fixturePage = '<h1>Synthetic customer interviews</h1><p>Shops want a price for five portions; baseline is 2 AZN per portion.</p>';
const trustedPrototype = `<!doctype html><title>Pilot calculator</title>
  <input id="portions" type="number" min="0" value="0">
  <button id="calculate">Calculate</button><output id="total"></output>
  <script>document.querySelector('#calculate').onclick = () => {
    const units = Math.max(0, Number(document.querySelector('#portions').value) || 0);
    document.querySelector('#total').textContent = (2 * units).toFixed(2) + ' AZN';
  };</script>`;
const pageOf = (tab: BrowserTab) => (tab as unknown as { page: Page }).page;

it.runIf(!!config.HAMDAM_BROWSER_PATH)('runs a scripted product pilot from owner chat to source evidence and a real browser-tested downloadable prototype', async () => {
  const research = new PlaywrightDriver();
  const preview = new PlaywrightDriver();
  try {
    useBrowser({
      tab: async (userId, key) => {
        const tab = await research.tab(userId, key);
        await pageOf(tab).route('**/*', (route) => route.request().url() === origin
          ? route.fulfill({ status: 200, contentType: 'text/html', body: fixturePage })
          : route.abort());
        return tab;
      },
      openTab: (userId, key) => research.openTab(userId, key),
      dispose: (userId, key) => research.dispose(userId, key),
      close: () => research.close(),
    });
    const owner = await makeUser();
    const app = client(owner);
    const script = scriptModel([
      { calls: [{ name: 'startTask', input: { title: 'Pilot calculator', brief: 'Inspect only the synthetic source and save a test prototype. Do not publish.' } }] },
      { text: 'Starting local pilot.' },
      { calls: [{ name: 'browserOpen', input: { url: origin } }] },
      { calls: [{ name: 'saveArtifact', input: { name: 'research.md', content: `Synthetic findings from ${origin}: 2 AZN per portion.` } }] },
      { calls: [{ name: 'saveArtifact', input: { name: 'calculator.html', content: trustedPrototype } }] },
      { calls: [{ name: 'report', input: { text: 'Saved research.md and calculator.html for review.', state: 'done' } }] },
      { text: 'Local artifacts only.' },
    ]);
    await events(await app.postJson('/chat', { text: 'Produce a local product pilot from neutral inputs.' }));
    await drain();
    expect(JSON.stringify(script.prompts)).toContain('Shops want a price for five portions');
    expect(await (await app.get('/tasks/1')).text()).toContain('Saved research.md and calculator.html');
    expect(await (await app.get('/tasks/1/artifacts/research.md')).text()).toContain(origin);

    const download = await app.get('/tasks/1/artifacts/calculator.html');
    const html = await download.text();
    expect(download.headers.get('content-disposition')).toMatch(/^attachment/);
    // Execute only the exact, known safe fixture authored in this test.
    expect(html).toBe(trustedPrototype);
    const page = pageOf(await preview.tab(owner.id, 'verified-fixture-preview'));
    await page.route('**/*', (route) => route.abort());
    await page.setContent(trustedPrototype);
    await page.locator('#portions').fill('5');
    await page.locator('#calculate').click();
    expect(await page.locator('#total').innerText()).toBe('10.00 AZN');
  } finally {
    useBrowser(undefined);
    await Promise.all([research.close(), preview.close()]);
  }
}, 30_000);
