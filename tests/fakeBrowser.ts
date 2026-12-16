import { useBrowser } from '../src/browser/index.ts';
import type { BrowserDriver, BrowserTab, PageElement, PageSnapshot, SignInResult } from '../src/browser/types.ts';

export type FakePage = { title?: string; text?: string; elements?: PageElement[]; links?: Record<string, string> };

/** A browser that serves scripted pages and records what was done in it. */
export class FakeTab implements BrowserTab {
  current = 'about:blank';
  log: string[] = [];
  signIns: { username: string; password: string }[] = [];
  codes: string[] = [];
  signInResult: SignInResult = 'signed-in';

  constructor(private pages: Record<string, FakePage>) {}

  url() {
    return this.current;
  }
  viewport() {
    return { width: 1000, height: 500 };
  }
  async goto(url: string) {
    this.current = url;
    this.log.push(`goto ${url}`);
  }
  async snapshot(): Promise<PageSnapshot> {
    const page = this.pages[this.current] ?? {};
    return { url: this.current, title: page.title ?? '', text: page.text ?? '', elements: page.elements ?? [] };
  }
  async click(ref: string) {
    this.log.push(`click ${ref}`);
    const next = this.pages[this.current]?.links?.[ref];
    if (next) this.current = next;
  }
  async type(ref: string, text: string, submit: boolean) {
    this.log.push(`type ${ref} ${text}${submit ? ' ⏎' : ''}`);
  }
  async signIn(username: string, password: string) {
    this.signIns.push({ username, password });
    return this.signInResult;
  }
  async enterCode(code: string) {
    this.codes.push(code);
    return true;
  }
  async screenshot() {
    return Buffer.from([0xff, 0xd8, 0xff]);
  }
  async mouseClick(x: number, y: number) {
    this.log.push(`mouse ${Math.round(x)},${Math.round(y)}`);
  }
  async keyboardType(text: string) {
    this.log.push(`keys ${text}`);
  }
  async press(key: string) {
    this.log.push(`press ${key}`);
  }
}

export function fakeBrowser(pages: Record<string, FakePage>) {
  const tabs = new Map<string, FakeTab>();
  const retired = new Map<string, FakeTab>();
  const driver: BrowserDriver = {
    async tab(userId, key) {
      const id = `${userId}:${key}`;
      if (!tabs.has(id)) tabs.set(id, new FakeTab(pages));
      return tabs.get(id)!;
    },
    openTab: (userId, key) => tabs.get(`${userId}:${key}`),
    async dispose(userId, key) {
      const id = `${userId}:${key}`;
      const tab = tabs.get(id);
      if (tab) retired.set(id, tab);
      tabs.delete(id);
    },
    async close() { tabs.clear(); },
  };
  useBrowser(driver);
  return { tab: (userId: number, key: string) => (tabs.get(`${userId}:${key}`) ?? retired.get(`${userId}:${key}`))! };
}
