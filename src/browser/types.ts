/** One clickable or typable thing on the page, as the model sees it. */
export type PageElement = { ref: string; role: string; name: string; type?: string; href?: string };
export type PageSnapshot = { url: string; title: string; text: string; elements: PageElement[] };
export type SignInResult = 'signed-in' | 'no-form' | 'needs-code';

/**
 * One browser tab, kept per owner and per task. The Playwright version runs a
 * real Chromium; tests use a fake. Nothing here returns a saved secret.
 */
export interface BrowserTab {
  goto(url: string): Promise<void>;
  snapshot(): Promise<PageSnapshot>;
  click(ref: string): Promise<void>;
  type(ref: string, text: string, submit: boolean): Promise<void>;
  /** Fills a sign-in form (one or two steps) and submits it. */
  signIn(username: string, password: string): Promise<SignInResult>;
  /** Fills a one-time code field and submits it. */
  enterCode(code: string): Promise<boolean>;
  url(): string;
  /** For the owner's live view. */
  screenshot(): Promise<Buffer>;
  viewport(): { width: number; height: number };
  mouseClick(x: number, y: number): Promise<void>;
  keyboardType(text: string): Promise<void>;
  press(key: string): Promise<void>;
}

export interface BrowserDriver {
  tab(userId: number, key: string): Promise<BrowserTab>;
  /** Tabs already open, so the live view never starts a browser by itself. */
  openTab(userId: number, key: string): BrowserTab | undefined;
  dispose(userId: number, key: string): Promise<void>;
  close(): Promise<void>;
}
