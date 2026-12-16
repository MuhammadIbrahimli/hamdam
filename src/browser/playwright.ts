import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { config } from '../config.ts';
import { checkUrl } from './safety.ts';
import type { BrowserDriver, BrowserTab, PageSnapshot, SignInResult } from './types.ts';

const VIEWPORT = { width: 1280, height: 800 };

/** Runs in the page: tags visible interactive elements with refs. Never reads an input's value. */
const collect = () => {
  const selector =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=searchbox],[contenteditable=true]';
  document.querySelectorAll('[data-hamdam-ref]').forEach((e) => e.removeAttribute('data-hamdam-ref'));
  const visible = [...document.querySelectorAll<HTMLElement>(selector)].filter((e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  });
  return visible.slice(0, 150).map((e, i) => {
    const ref = `e${i + 1}`;
    e.setAttribute('data-hamdam-ref', ref);
    const input = e as HTMLInputElement;
    const buttonValue = e.tagName === 'INPUT' && ['submit', 'button'].includes(input.type) ? input.value : '';
    const label =
      e.getAttribute('aria-label') ||
      (input.labels && input.labels[0]?.innerText) ||
      e.innerText ||
      e.getAttribute('placeholder') ||
      e.getAttribute('title') ||
      buttonValue ||
      e.getAttribute('name') ||
      '';
    return {
      ref,
      role: e.getAttribute('role') || e.tagName.toLowerCase(),
      type: e.getAttribute('type') || undefined,
      name: label.trim().replace(/\s+/g, ' ').slice(0, 80),
      href: (e as HTMLAnchorElement).href || undefined,
    };
  });
};

const USERNAME =
  'input[autocomplete=username]:visible, input[type=email]:visible, input[name*=user i]:visible, input[name*=login i]:visible, input[name*=email i]:visible, input[id*=user i]:visible, input[id*=email i]:visible, input[type=tel]:visible';
const PASSWORD = 'input[type=password]:visible';
const CODE =
  'input[autocomplete=one-time-code]:visible, input[name*=otp i]:visible, input[name*=code i]:visible, input[id*=code i]:visible, input[inputmode=numeric]:visible';

class PlaywrightTab implements BrowserTab {
  constructor(private page: Page) {}

  url(): string {
    return this.page.url();
  }

  viewport() {
    return this.page.viewportSize() ?? VIEWPORT;
  }

  async goto(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await this.settle();
  }

  private async settle(): Promise<void> {
    await this.page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    const check = checkUrl(this.page.url());
    if (!check.ok && this.page.url() !== 'about:blank') {
      await this.page.goto('about:blank');
      throw new Error(`Страница увела на закрытый адрес. ${check.reason}`);
    }
  }

  async snapshot(): Promise<PageSnapshot> {
    const elements = await this.page.evaluate(collect);
    const text = await this.page.evaluate(() => document.body?.innerText ?? '');
    return { url: this.page.url(), title: await this.page.title(), text: text.slice(0, 8000), elements };
  }

  private ref(ref: string) {
    return this.page.locator(`[data-hamdam-ref="${ref.replace(/[^a-z0-9]/gi, '')}"]`).first();
  }

  async click(ref: string): Promise<void> {
    await this.ref(ref).click({ timeout: 10_000 });
    await this.settle();
  }

  async type(ref: string, text: string, submit: boolean): Promise<void> {
    const field = this.ref(ref);
    await field.fill(text, { timeout: 10_000 });
    if (submit) {
      await field.press('Enter');
      await this.settle();
    }
  }

  async signIn(username: string, password: string): Promise<SignInResult> {
    const user = this.page.locator(USERNAME).first();
    let pass = this.page.locator(PASSWORD).first();
    if (!(await pass.count())) {
      if (!(await user.count())) return 'no-form';
      // Two-step sign-in: name first, then the password page.
      await user.fill(username);
      await user.press('Enter');
      pass = this.page.locator(PASSWORD).first();
      await pass.waitFor({ timeout: 15_000 }).catch(() => {});
      if (!(await pass.count())) return (await this.page.locator(CODE).count()) ? 'needs-code' : 'no-form';
    } else if (await user.count()) {
      await user.fill(username);
    }
    await pass.fill(password);
    await pass.press('Enter');
    await this.settle();
    return (await this.page.locator(CODE).count()) ? 'needs-code' : 'signed-in';
  }

  async enterCode(code: string): Promise<boolean> {
    const field = this.page.locator(CODE).first();
    if (!(await field.count())) return false;
    await field.fill(code);
    await field.press('Enter');
    await this.settle();
    return true;
  }

  screenshot(): Promise<Buffer> {
    return this.page.screenshot({ type: 'jpeg', quality: 60 });
  }

  async mouseClick(x: number, y: number): Promise<void> {
    await this.page.mouse.click(x, y);
  }

  async keyboardType(text: string): Promise<void> {
    await this.page.keyboard.type(text);
  }

  async press(key: string): Promise<void> {
    await this.page.keyboard.press(key);
  }
}

type Session = {
  userId: number;
  context: Promise<BrowserContext>;
  ready: Promise<PlaywrightTab>;
  tab?: PlaywrightTab;
};

const MAX_BROWSER_SESSIONS = 16;

/** One Chromium process per owner, an in-memory context per task.
 * No task imports a persistent profile or another task's storage. */
export class PlaywrightDriver implements BrowserDriver {
  private processes = new Map<number, Promise<Browser>>();
  private sessions = new Map<string, Session>();

  private process(userId: number): Promise<Browser> {
    const existing = this.processes.get(userId);
    if (existing) return existing;
    const launch = chromium.launch({
      headless: config.HAMDAM_BROWSER_HEADLESS,
      executablePath: config.HAMDAM_BROWSER_PATH,
    });
    this.processes.set(userId, launch);
    void launch.then((browser) => browser.once('disconnected', () => {
      if (this.processes.get(userId) === launch) this.processes.delete(userId);
    }), () => {
      if (this.processes.get(userId) === launch) this.processes.delete(userId);
    });
    return launch;
  }

  openTab(userId: number, key: string): BrowserTab | undefined {
    return this.sessions.get(`${userId}:${key}`)?.tab;
  }

  async tab(userId: number, key: string): Promise<BrowserTab> {
    const id = `${userId}:${key}`;
    const existing = this.sessions.get(id);
    if (existing) return existing.ready;
    if (this.sessions.size >= MAX_BROWSER_SESSIONS) throw new Error('Слишком много открытых браузерных задач. Заверши ненужные задачи.');

    const context = this.process(userId).then((browser) => browser.newContext({
      viewport: VIEWPORT,
      locale: config.HAMDAM_LOCALE,
      timezoneId: config.HAMDAM_TIMEZONE,
      acceptDownloads: false,
      serviceWorkers: 'block',
    }));
    const ready = context.then(async (current) => {
      // Apply the existing URL checks to all pages, including new windows.
      await current.route('**/*', (route) => {
        const url = route.request().url();
        const web = url.startsWith('http:') || url.startsWith('https:');
        return !web || checkUrl(url).ok ? route.continue() : route.abort();
      });
      const page = await current.newPage();
      if (this.sessions.get(id) !== session) {
        await current.close().catch(() => {});
        throw new Error('Браузер задачи уже закрыт.');
      }
      const tab = new PlaywrightTab(page);
      session.tab = tab;
      page.once('close', () => {
        if (this.sessions.get(id) === session) void this.dispose(userId, key);
      });
      return tab;
    });
    const session: Session = { userId, context, ready };
    this.sessions.set(id, session);
    void ready.catch(async () => {
      if (this.sessions.get(id) === session) await this.dispose(userId, key);
    });
    return ready;
  }

  async dispose(userId: number, key: string): Promise<void> {
    const id = `${userId}:${key}`;
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    await session.context.then((c) => c.close()).catch(() => {});
    if ([...this.sessions.values()].some((s) => s.userId === userId)) return;
    const process = this.processes.get(userId);
    this.processes.delete(userId);
    await process?.then((b) => b.close()).catch(() => {});
  }

  async close(): Promise<void> {
    const processes = [...this.processes.values()];
    this.sessions.clear();
    this.processes.clear();
    await Promise.allSettled(processes.map(async (p) => (await p).close()));
  }
}
